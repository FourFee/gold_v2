# Read-only server check — runs on the server via: ssh root@server "bash -s" < check_server.sh
echo ===NGINX-FASTAPI===; cat /etc/nginx/sites-available/fastapi 2>&1 | grep -vE '^\s*#|^\s*$'
echo; echo ===FOLDERS===; du -sh /root/.npm /gold /var/www/html/build /var/www/html/frontend 2>&1
ls -la --time-style=+%F /gold 2>&1
echo; echo ===FIREWALL===; ufw status verbose 2>&1 | head -20
echo; echo ===LISTEN===; ss -tlnp 2>/dev/null
echo; echo ===AUTOSTART===; systemctl list-unit-files --no-pager 2>/dev/null | grep -iE 'gold|uvicorn|backend|fastapi'; crontab -l 2>/dev/null | grep -i reboot; ls /etc/systemd/system/*.service 2>/dev/null
echo; echo ===UPTIME===; uptime -s; last reboot 2>/dev/null | head -3
echo; echo ===UPDATES===; apt list --upgradable 2>/dev/null | tail -n +2 | wc -l; apt list --upgradable 2>/dev/null | grep -iE 'security|openssh|nginx|linux-image' | head
echo; echo ===GDRIVE===; ls -la /root/gold_backup_gdrive.sh; ls -la /root/*.log 2>/dev/null
echo; echo ===MEM===; free -h
