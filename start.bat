@echo off
cd /d %~dp0
echo ============================================================
echo   Binance Copy-Trading Signal Monitor
echo   Leader: see config.json (leadId)
echo   Output: signals.jsonl   State: monitor_state.json
echo   Stop:   close this window or press Ctrl+C
echo ============================================================
echo.
node monitor.js
echo.
echo Monitor exited unexpectedly.
pause
