# path: gold/backend/tests/test_dashboard_fix.py
# เทสต์ dashboard: แบ่งวันตามเวลาไทย + กราฟรวมวันสุดท้าย + สัปดาห์ร้าน อาทิตย์–เสาร์ (2026-12-15)
# รัน:  cd backend && python -m pytest tests -q

from datetime import datetime

from test_business import c, sid, bar_bill  # noqa: F401  (c = fixture)
from routers.periods import start_of_week, bkk_to_utc, utc_to_bkk


# ── วันของร้าน ─────────────────────────────────────────────────────────────
def test_shop_week_is_sunday_to_saturday():
    # 15 พ.ย. 2026 = อาทิตย์, 21 พ.ย. 2026 = เสาร์
    assert datetime(2026, 11, 15).weekday() == 6 and datetime(2026, 11, 21).weekday() == 5
    for day in range(15, 22):                                   # อาทิตย์ … เสาร์ อยู่สัปดาห์เดียวกัน
        assert start_of_week(datetime(2026, 11, day)).date() == datetime(2026, 11, 15).date()
    assert start_of_week(datetime(2026, 11, 22)).date() == datetime(2026, 11, 22).date()   # อาทิตย์ถัดไป = สัปดาห์ใหม่


def test_bkk_utc_roundtrip():
    t = datetime(2026, 11, 11, 1, 30)            # 01:30 ไทย
    assert bkk_to_utc(t) == datetime(2026, 11, 10, 18, 30)
    assert utc_to_bkk(bkk_to_utc(t)) == t


# ── สรุป: รายการช่วง 00:00–07:00 ไทย ต้องอยู่วันที่ถูก ───────────────────────────
def test_summary_day_uses_thai_day(c):
    one = sid(c, "1 บาท")
    bar_bill(c, "buy", [{"size_id": one, "qty": 1}], 61000, date="2026-11-10T18:30:00Z")   # = 01:30 ไทย 11 พ.ย.
    d11 = c.get("/dashboard/summary?period=day&date_str=2026-11-11").json()
    d10 = c.get("/dashboard/summary?period=day&date_str=2026-11-10").json()
    assert d11["bar_sell_amount"] == 61000
    assert d10["bar_sell_amount"] == 0


def test_summary_range_uses_thai_day_end(c):
    one = sid(c, "1 บาท")
    bar_bill(c, "buy", [{"size_id": one, "qty": 1}], 61000, date="2026-11-30T20:00:00Z")   # = 03:00 ไทย 1 ธ.ค.
    nov = c.get("/dashboard/summary?period=month&start_date=2026-11-01&end_date=2026-11-30").json()
    dec = c.get("/dashboard/summary?period=month&start_date=2026-12-01&end_date=2026-12-31").json()
    assert nov["bar_sell_amount"] == 0 and dec["bar_sell_amount"] == 61000


# ── กราฟ ────────────────────────────────────────────────────────────────────
def _point(rows, date):
    return next(r for r in rows if r["date"] == date)


def test_graph_includes_last_day_and_thai_day(c):
    one = sid(c, "1 บาท")
    bar_bill(c, "buy", [{"size_id": one, "qty": 1}], 61000, date="2026-11-11T05:00:00Z")   # 12:00 ไทย 11 พ.ย. (วันสุดท้าย)
    bar_bill(c, "buy", [{"size_id": one, "qty": 1}], 60000, date="2026-11-10T18:30:00Z")   # 01:30 ไทย 11 พ.ย.
    rows = c.get("/dashboard/all-transactions-graph?period=day&start_date=2026-11-09&end_date=2026-11-11").json()
    assert [r["date"] for r in rows] == ["2026-11-09", "2026-11-10", "2026-11-11"]
    assert _point(rows, "2026-11-11")["bar_sell_amount"] == 121000
    assert _point(rows, "2026-11-10")["bar_sell_amount"] == 0


def test_graph_week_buckets_start_on_sunday(c):
    one = sid(c, "1 บาท")
    bar_bill(c, "buy", [{"size_id": one, "qty": 1}], 61000, date="2026-11-21T05:00:00Z")   # เสาร์ 21 พ.ย.
    bar_bill(c, "buy", [{"size_id": one, "qty": 1}], 60000, date="2026-11-22T05:00:00Z")   # อาทิตย์ 22 พ.ย. = สัปดาห์ใหม่
    rows = c.get("/dashboard/all-transactions-graph?period=week&start_date=2026-11-15&end_date=2026-11-28").json()
    assert all(datetime.strptime(r["date"], "%Y-%m-%d").weekday() == 6 for r in rows)    # ทุกแท่งเริ่มวันอาทิตย์
    assert _point(rows, "2026-11-15")["bar_sell_amount"] == 61000
    assert _point(rows, "2026-11-22")["bar_sell_amount"] == 60000


def test_summary_week_matches_graph_week(c):
    """ยอดสรุปสัปดาห์ (ช่วงที่หน้าเว็บส่งมา อาทิตย์–เสาร์) ต้องเท่ากับแท่งกราฟสัปดาห์เดียวกัน"""
    one = sid(c, "1 บาท")
    for d, amt in (("2026-11-15T02:00:00Z", 1000), ("2026-11-18T10:00:00Z", 2000), ("2026-11-21T10:00:00Z", 4000),
                   ("2026-11-21T18:00:00Z", 8000)):                                      # อันสุดท้าย = 01:00 อาทิตย์ 22 ไทย
        bar_bill(c, "buy", [{"size_id": one, "qty": 1}], amt, date=d)
    s = c.get("/dashboard/summary?period=week&start_date=2026-11-15&end_date=2026-11-21").json()
    g = c.get("/dashboard/all-transactions-graph?period=week&start_date=2026-11-15&end_date=2026-11-21").json()
    assert s["bar_sell_amount"] == 7000 == _point(g, "2026-11-15")["bar_sell_amount"]


# ── กราฟไม่นับบิลเว็บ (ชื่อ "จินดา") เหมือนการ์ดสรุป ─────────────────────────────
def test_graph_excludes_web_bills_like_summary(c):
    one = sid(c, "1 บาท")
    bar_bill(c, "buy", [{"size_id": one, "qty": 1}], 61000, date="2026-11-23T05:00:00Z")                 # ลูกค้า
    bar_bill(c, "buy", [{"size_id": one, "qty": 1}], 60500, first="จินดา", last="", date="2026-11-23T06:00:00Z")   # ขายคืนเว็บ
    bar_bill(c, "sell", [{"size_id": one, "qty": 2}], 120000, first="จินดา", last="Cs", date="2026-11-23T07:00:00Z")  # ซื้อจากเว็บ
    s = c.get("/dashboard/summary?period=week&start_date=2026-11-22&end_date=2026-11-28").json()
    g = c.get("/dashboard/all-transactions-graph?period=week&start_date=2026-11-22&end_date=2026-11-28").json()
    wk = _point(g, "2026-11-22")
    assert s["bar_sell_amount"] == wk["bar_sell_amount"] == 61000
    assert s["bar_buy_amount"] == wk["bar_buy_amount"] == 0
    allg = c.get("/dashboard/all-transactions-graph?period=all").json()
    assert sum(r["bar_sell_amount"] for r in allg) == 61000
