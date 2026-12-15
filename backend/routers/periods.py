# path: gold/backend/routers/periods.py
# 🗓️ ที่เดียวสำหรับ "วันของร้าน" — ทุก router ใช้ชุดนี้ ให้ยอดวัน/สัปดาห์/เดือนตรงกันทุกหน้า
#
# - DB เก็บเวลาเป็น UTC (naive) / ร้านใช้เวลาไทย (UTC+7)
# - สัปดาห์ของร้าน = อาทิตย์ → เสาร์ (ร้านปิดวันเสาร์, ของมาส่งวันอาทิตย์ = วันแรกของสัปดาห์)
#   ตรงกับหน้าเว็บ (dayjs locale th เริ่มสัปดาห์วันอาทิตย์)

from datetime import datetime, timedelta, timezone

BKK_TZ = timezone(timedelta(hours=7))
BKK_OFFSET = timedelta(hours=7)

# weekday() ของ Python: จันทร์=0 … อาทิตย์=6
WEEK_START_WEEKDAY = 6   # อาทิตย์


def start_of_week(d: datetime) -> datetime:
    """วันแรกของสัปดาห์ร้าน (อาทิตย์) ของวันที่ d — คงเวลาเดิมไว้ ผู้เรียกตัดเวลาเอง"""
    return d - timedelta(days=(d.weekday() - WEEK_START_WEEKDAY) % 7)


def now_bkk() -> datetime:
    """เวลาไทยตอนนี้ แบบ naive (ไว้คำนวณช่วงวัน/สัปดาห์/เดือน)"""
    return datetime.now(BKK_TZ).replace(tzinfo=None)


def bkk_to_utc(dt: datetime) -> datetime:
    """เวลาไทย (naive) → UTC (naive) สำหรับเทียบกับค่าใน DB"""
    return dt - BKK_OFFSET


def utc_to_bkk(dt: datetime) -> datetime:
    """ค่าใน DB (UTC naive) → เวลาไทย (naive) สำหรับจัดกลุ่มตามวันของร้าน"""
    if dt.tzinfo is not None:
        dt = dt.astimezone(timezone.utc).replace(tzinfo=None)
    return dt + BKK_OFFSET
