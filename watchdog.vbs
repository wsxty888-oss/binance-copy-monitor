' Binance monitor watchdog (VBS) - called by scheduled task every 5 min
' wscript.exe host -> no console window ever appears
' If monitor.js already running (and heartbeat fresh) -> do nothing; else start it hidden.
Option Explicit

Dim dir, lockFile, hbFile, logFile, fso, sh
Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")
' 脚本所在目录，整个目录可以随意搬动
dir = fso.GetParentFolderName(WScript.ScriptFullName)
lockFile = dir & "\monitor.lock"
hbFile = dir & "\monitor.heartbeat"
logFile = dir & "\watchdog.log"

Function Log(msg)
  Dim ts
  On Error Resume Next
  ts = Year(Now) & "-" & Right("0" & Month(Now),2) & "-" & Right("0" & Day(Now),2) & " " & Right("0" & Hour(Now),2) & ":" & Right("0" & Minute(Now),2) & ":" & Right("0" & Second(Now),2)
  Dim f
  Set f = fso.OpenTextFile(logFile, 8, True)
  f.WriteLine "[" & ts & "] " & msg
  f.Close
  On Error GoTo 0
End Function

Function ProcessAlive(pid)
  Dim wmi, procs
  ProcessAlive = False
  If IsNumeric(pid) And CLng(pid) > 0 Then
    On Error Resume Next
    Set wmi = GetObject("winmgmts:\\.\root\cimv2")
    Set procs = wmi.ExecQuery("SELECT ProcessId FROM Win32_Process WHERE ProcessId=" & CLng(pid) & " AND Name='node.exe'")
    If Not procs Is Nothing Then
      If procs.Count > 0 Then ProcessAlive = True
    End If
    On Error GoTo 0
  End If
End Function

Function LockPid()
  Dim txt, re, m
  LockPid = 0
  If fso.FileExists(lockFile) Then
    On Error Resume Next
    txt = fso.OpenTextFile(lockFile, 1).ReadAll
    Set re = New RegExp
    re.Pattern = """pid""\s*:\s*(\d+)"
    Set m = re.Execute(txt)
    If m.Count > 0 Then LockPid = CLng(m(0).SubMatches(0))
    On Error GoTo 0
  End If
End Function

Function MonitorRunning()
  Dim wmi, procs, p
  MonitorRunning = False
  ' 1) check lock file pid
  If ProcessAlive(LockPid()) Then
    MonitorRunning = True
    Exit Function
  End If
  ' 2) fallback: scan node.exe command lines
  On Error Resume Next
  Set wmi = GetObject("winmgmts:\\.\root\cimv2")
  Set procs = wmi.ExecQuery("SELECT CommandLine FROM Win32_Process WHERE Name='node.exe'")
  If Not procs Is Nothing Then
    For Each p In procs
      If InStr(p.CommandLine, "monitor.js") > 0 Then
        MonitorRunning = True
        Exit Function
      End If
    Next
  End If
  On Error GoTo 0
End Function

Sub StartMonitor()
  On Error Resume Next
  fso.DeleteFile lockFile, True
  On Error GoTo 0
  sh.CurrentDirectory = dir
  ' 走 start_hidden.cmd，保证 stdout/stderr 落进 monitor.log
  sh.Run "cmd /c """ & dir & "\start_hidden.cmd""", 0, False
  Log "launched monitor"
End Sub

Log "check start"
If MonitorRunning() Then
  Dim age
  age = -1
  If fso.FileExists(hbFile) Then age = DateDiff("n", fso.GetFile(hbFile).DateLastModified, Now)
  If age = -1 Then
    Log "already running, no heartbeat yet"
  ElseIf age > 5 Then
    Log "heartbeat stale (" & age & " min), restarting"
    Dim kpid
    kpid = LockPid()
    If kpid > 0 Then
      On Error Resume Next
      sh.Run "taskkill /f /pid " & kpid, 0, True
      On Error GoTo 0
    End If
    StartMonitor()
  Else
    Log "already running, skip"
  End If
  WScript.Quit 0
End If

StartMonitor()
WScript.Quit 0
