#!/bin/bash
# =====================================================================
# server_setup.sh — ตั้งค่าเซิร์ฟเวอร์ (รันผ่าน server_setup.bat)
#   1) backup ฐานข้อมูลก่อนทำอะไร
#   2) สร้าง service gold-backend ให้ backend เปิดเองตอนบูต / ล่มแล้วเปิดใหม่เอง
#   3) เพิ่ม swap 2 GB
#   4) ตั้งเพดาน log ระบบ 200 MB
# ไม่ลบไฟล์ของร้าน · รันซ้ำได้ (ข้ามขั้นที่ทำไปแล้ว)
# =====================================================================
set -u
say(){ echo; echo "=== $* ==="; }
APP=/root/gold/backend
PY=$APP/.env/bin/python3
UVICORN=$APP/.env/bin/uvicorn

say "0) ตรวจก่อนเริ่ม"
[ -x "$UVICORN" ] || { echo "ไม่พบ $UVICORN — หยุด ไม่ได้ทำอะไร"; exit 1; }
[ -f "$APP/gold_data.db" ] || { echo "ไม่พบ $APP/gold_data.db — หยุด ไม่ได้ทำอะไร"; exit 1; }
echo "OK"

say "1) backup ฐานข้อมูล"
mkdir -p /root/gold_backups/manual
B=/root/gold_backups/manual/gold_data_before_setup_$(date +%Y%m%d_%H%M%S).db
cp -p "$APP/gold_data.db" "$B" && ls -lh "$B" || { echo "backup ไม่สำเร็จ — หยุด"; exit 1; }

say "2) service gold-backend"
OLD_PIDS=$(pgrep -f "$UVICORN main:app" || true)
# เก็บ environment ของ process เดิม (เช่น FRONTEND_URL / DATABASE_URL) ไปใส่ใน service ให้เหมือนเดิม
ENVFILE=/etc/gold-backend.env
if [ -n "$OLD_PIDS" ] && [ ! -f "$ENVFILE" ]; then
  P=$(echo "$OLD_PIDS" | head -1)
  tr '\0' '\n' < /proc/$P/environ | grep -E '^(FRONTEND_URL|DATABASE_URL|TZ|[A-Z_]*API[A-Z_]*|[A-Z_]*KEY[A-Z_]*|[A-Z_]*TOKEN[A-Z_]*)=' > "$ENVFILE" || true
  chmod 600 "$ENVFILE"
  echo "คัดลอกค่า environment เดิม: $(cut -d= -f1 "$ENVFILE" | tr '\n' ' ')"
fi
touch "$ENVFILE"; chmod 600 "$ENVFILE"

if [ ! -f /etc/systemd/system/gold-backend.service ]; then
cat > /etc/systemd/system/gold-backend.service <<UNIT
[Unit]
Description=Jinda gold shop backend (FastAPI/uvicorn)
After=network-online.target
Wants=network-online.target

[Service]
WorkingDirectory=$APP
EnvironmentFile=-$ENVFILE
ExecStart=$UVICORN main:app --host 0.0.0.0 --port 8000
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
UNIT
  echo "สร้าง /etc/systemd/system/gold-backend.service แล้ว"
else
  echo "มี service อยู่แล้ว ข้าม"
fi
systemctl daemon-reload
systemctl enable gold-backend >/dev/null 2>&1 && echo "ตั้งให้เปิดเองตอนบูตแล้ว"

if ! systemctl is-active --quiet gold-backend; then
  echo "ปิดตัวเดิมที่สั่งรันด้วยมือ (PID: $OLD_PIDS) แล้วเปิดผ่าน service — เว็บหยุดไม่กี่วินาที"
  [ -n "$OLD_PIDS" ] && kill $OLD_PIDS
  sleep 3
  # ลูกของตัวเดิม (worker / resource_tracker) ที่ยังค้างอยู่ — เป็นของ venv นี้ทั้งหมด เพราะ service ยังไม่ได้เริ่ม
  LEFT=$(pgrep -f "$APP/.env/bin/python3" || true)
  [ -n "$LEFT" ] && kill $LEFT 2>/dev/null; sleep 1
  systemctl start gold-backend
  sleep 5
fi

CODE=$(curl -s -o /dev/null -w '%{http_code}' 'http://127.0.0.1:8000/aml/list?entity=check')
if systemctl is-active --quiet gold-backend && [ "$CODE" != "000" ]; then
  echo "✅ backend ทำงานผ่าน service แล้ว (ทดสอบได้ HTTP $CODE)"
else
  echo "❌ service เปิดไม่ขึ้น — เปิดตัวเดิมกลับมาให้ก่อน"
  journalctl -u gold-backend -n 20 --no-pager
  systemctl stop gold-backend 2>/dev/null
  cd "$APP" && nohup "$UVICORN" main:app --host 0.0.0.0 --port 8000 --reload > /root/uvicorn_fallback.log 2>&1 &
  sleep 4
  echo "ตัวเดิมกลับมาแล้ว: HTTP $(curl -s -o /dev/null -w '%{http_code}' 'http://127.0.0.1:8000/aml/list?entity=check')"
  echo "ส่งผลนี้ให้ Claude ดู"
fi

say "3) swap 2 GB"
if swapon --show | grep -q swapfile; then
  echo "มี swap อยู่แล้ว ข้าม"
else
  fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile >/dev/null && swapon /swapfile
  grep -q '^/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
  echo "เพิ่ม swap แล้ว"
fi
free -h | sed -n '1,3p'

say "4) เพดาน log ระบบ 200 MB"
mkdir -p /etc/systemd/journald.conf.d
printf '[Journal]\nSystemMaxUse=200M\n' > /etc/systemd/journald.conf.d/size.conf
systemctl restart systemd-journald
journalctl --vacuum-size=200M 2>&1 | tail -1
journalctl --disk-usage

say "สรุป"
df -h / | tail -1
systemctl is-enabled gold-backend; systemctl is-active gold-backend
echo "backup ก่อนเริ่ม: $B"
