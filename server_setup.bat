@echo off
rem Server setup: backup DB, backend auto-start service, 2GB swap, 200MB log cap. Read server_setup.sh first.
cd /d "%~dp0"
echo This will change server settings (see server_setup.sh). The website may pause for a few seconds.
pause
ssh root@178.128.80.147 "bash -s" < server_setup.sh > server_setup_result.txt 2>&1
type server_setup_result.txt
echo.
echo Saved to server_setup_result.txt - tell Claude "done".
pause
