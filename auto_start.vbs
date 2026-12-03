' 币安跟单信号监控 - 开机静默启动（由启动文件夹快捷方式调用）
' 无窗口运行 start_hidden.cmd；日志在脚本目录下的 monitor.log
Set fso = CreateObject("Scripting.FileSystemObject")
Set WshShell = CreateObject("WScript.Shell")
dir = fso.GetParentFolderName(WScript.ScriptFullName)
WshShell.Run """" & dir & "\start_hidden.cmd""", 0, False
