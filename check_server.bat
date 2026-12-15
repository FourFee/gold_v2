@echo off
rem Read-only server check. Runs check_server.sh on the server, saves server_report.txt. Deletes/changes nothing.
cd /d "%~dp0"
echo Checking server (read-only)...
ssh root@178.128.80.147 "bash -s" < check_server.sh > server_report.txt 2>&1
echo Saved to server_report.txt - tell Claude "done".
pause
