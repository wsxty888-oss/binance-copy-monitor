@echo off
rem 币安跟单信号监控 - 静默启动（无窗口，日志写入 monitor.log）
rem 需要在 PATH 里有 node，或把下面的 node 换成 node.exe 的完整路径
cd /d "%~dp0"
node monitor.js >> monitor.log 2>&1
