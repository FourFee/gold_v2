# path: gold/backend/tests/test_stock_tools.py
# รัน:  cd backend && python -m pytest tests -q
# ทดสอบฟีเจอร์ 2, 4, 5, 6: ประวัติการนับ, แนะนำเติมสต๊อก, แปลงแท่ง, สต๊อกย้อนหลัง

import os
import sys
import tempfile
from datetime import datetime, timedelta, timezone

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
os.environ["DATABASE_URL"] = f"sqlite:///{tempfile.mkdtemp()}/guard.db"

from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

import database
from models import Base
from bar_stock_service import seed_sizes
from routers import bar_gold, bar_stock, dashboard, wholesaler
from audit import install_listeners

install_listeners()

FINE_TO_965 = 0.9999 / 0.965


@pytest.fixture()
def client():
    tmp = tempfile.mkdtemp()
    engine = create_engine(f"sqlite:///{tmp}/test.db", connect_args={"check_same_thread": False})
    Session = sessionmaker(bind=engine)
    Base.metadata.create_all(bind=engine)
    s = Session(); seed_sizes(s); s.close()

    def _get_db():
        db = Session()
        try:
            yield db
        finally:
            db.close()

    app = FastAPI()
    for r in (bar_gold, bar_stock, dashboard, wholesaler):
        app.include_router(r.router)
    app.dependency_overrides[database.get_db] = _get_db
    c = TestClient(app)
    c.app = app
    c.Session = Session
    return c


def sid(c, label):
    return next(s["id"] for s in c.get("/bar-stock/sizes").json() if s["label"] == label)


def size_row(c, label):
    return next(s for s in c.get("/bar-stock").json()["sizes"] if s["label"] == label)


def mk_ws(c, name="ร้านส่ง A"):
    return c.post("/wholesalers/create", json={"name": name}).json()["id"]


def _open(c, counts):
    """Set opening stock for given {label: qty}."""
    body = {"counts": [{"size_id": sid(c, k), "qty": v} for k, v in counts.items()]}
    c.post("/bar-stock/count", json=body)



from datetime import date


def _count(c, counts, note=None):
    body = {"counts": [{"size_id": sid(c, k), "qty": v} for k, v in counts.items()], "note": note}
    r = c.post("/bar-stock/count", json=body)
    assert r.status_code == 200, r.text
    return r.json()


def _deposit(c, ws, counts):
    """ฝากแท่งจากตู้ไปร้านส่ง {label: qty}"""
    lines = [{"size_id": sid(c, k), "qty": v} for k, v in counts.items()]
    r = c.post("/wholesaler-pickup/create", json={"wholesaler_id": ws, "bar_lines": lines})
    assert r.status_code == 200, r.text
    return r.json()


def _levels(c, label, mn, tg):
    r = c.put(f"/bar-stock/sizes/{sid(c, label)}/levels", json={"min_qty": mn, "target_qty": tg})
    assert r.status_code == 200, r.text


# ── Feature 2: count history ─────────────────────────────────────────────

def test_count_history_empty(client):
    j = client.get("/bar-stock/count-history").json()
    assert j["sessions"] == [] and j["by_size"] == []
    assert j["total_short_pieces"] == 0


def test_count_history_groups_sessions_and_sums_by_size(client):
    _count(client, {"1 บาท": 10, "5 บาท": 4})          # opening
    _count(client, {"1 บาท": 9, "5 บาท": 4}, "รอบ 1")   # 1 บาท ขาด 1
    _count(client, {"1 บาท": 7, "5 บาท": 5}, "รอบ 2")   # 1 บาท ขาด 2, 5 บาท เกิน 1
    _count(client, {"1 บาท": 7})                         # ตรง → ไม่มีแถว
    j = client.get("/bar-stock/count-history").json()
    assert len(j["sessions"]) == 3
    newest = j["sessions"][0]
    assert newest["source"] == "adjust" and newest["note"] == "รอบ 2"
    assert newest["short_pieces"] == 2 and newest["over_pieces"] == 1
    assert j["sessions"][-1]["source"] == "opening"
    one = next(r for r in j["by_size"] if r["label"] == "1 บาท")
    assert one["short_times"] == 2 and one["short_pieces"] == 3 and one["net_pieces"] == -3
    assert one["net_gram"] == pytest.approx(-3 * 15.244, abs=1e-3)
    five = next(r for r in j["by_size"] if r["label"] == "5 บาท")
    assert five["over_pieces"] == 1 and five["short_times"] == 0
    assert j["total_short_pieces"] == 3 and j["total_over_pieces"] == 1


def test_count_history_limit(client):
    _count(client, {"1 บาท": 10})
    for q in (9, 8, 7):
        _count(client, {"1 บาท": q})
    j = client.get("/bar-stock/count-history?limit=2").json()
    assert len(j["sessions"]) == 2


# ── Feature 6: snapshot ──────────────────────────────────────────────────

def test_snapshot_past_and_today(client):
    _count(client, {"1 บาท": 10})
    with client.Session() as s:   # ย้อนยอดยกมาไป 10 วันก่อน
        from models import BarStockMove
        for m in s.query(BarStockMove).all():
            m.date = datetime.now(timezone.utc).replace(tzinfo=None) - timedelta(days=10)
        s.commit()
    _count(client, {"1 บาท": 6})   # วันนี้ ปรับ −4
    old = (datetime.now(timezone.utc) + timedelta(hours=7) - timedelta(days=5)).date()
    j = client.get(f"/bar-stock/snapshot?date={old.isoformat()}").json()
    assert next(r for r in j["sizes"] if r["label"] == "1 บาท")["qty"] == 10
    today = (datetime.now(timezone.utc) + timedelta(hours=7)).date()
    j = client.get(f"/bar-stock/snapshot?date={today.isoformat()}").json()
    row = next(r for r in j["sizes"] if r["label"] == "1 บาท")
    assert row["qty"] == 6 and j["total_gram"] == pytest.approx(6 * 15.244, abs=1e-2)
    before = (datetime.now(timezone.utc) + timedelta(hours=7) - timedelta(days=30)).date()
    j = client.get(f"/bar-stock/snapshot?date={before.isoformat()}").json()
    assert all(r["qty"] == 0 for r in j["sizes"])


def test_snapshot_bad_date_422(client):
    assert client.get("/bar-stock/snapshot?date=abc").status_code == 422


# ── Feature 5: recast ────────────────────────────────────────────────────

def test_recast_moves_stock_and_can_be_undone(client):
    _count(client, {"10 บาท": 2, "1 บาท": 0})
    r = client.post("/bar-stock/recast", json={"from_size_id": sid(client, "10 บาท"), "from_qty": 1,
                                               "to_size_id": sid(client, "1 บาท"), "to_qty": 10})
    assert r.status_code == 200, r.text
    assert r.json()["diff_gram"] == pytest.approx(0, abs=1e-3)
    assert size_row(client, "10 บาท")["qty"] == 1 and size_row(client, "1 บาท")["qty"] == 10
    lst = client.get("/bar-stock/recast").json()
    assert len(lst) == 1 and lst[0]["from"]["qty"] == 1 and lst[0]["to"]["qty"] == 10
    moves = client.get("/bar-stock/moves").json()
    assert any(m["source_label"] == "แปลงขนาดแท่ง" for m in moves)
    d = client.delete(f"/bar-stock/recast/{lst[0]['id']}")
    assert d.status_code == 200, d.text
    assert size_row(client, "10 บาท")["qty"] == 2 and size_row(client, "1 บาท")["qty"] == 0
    assert client.get("/bar-stock/recast").json() == []


def test_recast_not_enough_stock_400(client):
    _count(client, {"10 บาท": 0})
    r = client.post("/bar-stock/recast", json={"from_size_id": sid(client, "10 บาท"), "from_qty": 1,
                                               "to_size_id": sid(client, "1 บาท"), "to_qty": 10})
    assert r.status_code == 400 and "สต๊อกไม่พอ" in r.json()["detail"]


def test_recast_same_size_400(client):
    s = sid(client, "1 บาท")
    r = client.post("/bar-stock/recast", json={"from_size_id": s, "from_qty": 1, "to_size_id": s, "to_qty": 1})
    assert r.status_code == 400


def test_recast_undo_blocked_when_result_sold(client):
    _count(client, {"10 บาท": 1, "1 บาท": 0})
    client.post("/bar-stock/recast", json={"from_size_id": sid(client, "10 บาท"), "from_qty": 1,
                                           "to_size_id": sid(client, "1 บาท"), "to_qty": 10})
    _count(client, {"1 บาท": 5})   # 1 บาท หายไป 5 แท่ง
    mid = client.get("/bar-stock/recast").json()[0]["id"]
    assert client.delete(f"/bar-stock/recast/{mid}").status_code == 400


def test_recast_delete_unknown_404(client):
    assert client.delete("/bar-stock/recast/9999").status_code == 404


# ── Feature 4: suggest refill ────────────────────────────────────────────

def test_suggest_refill_within_balance(client):
    ws = mk_ws(client)
    _count(client, {"10 บาท": 3, "1 บาท": 2, "2 สลึง": 3})
    _deposit(client, ws, {"10 บาท": 2})          # ฝาก 304.88 ก.
    _levels(client, "1 บาท", 3, 10)
    _levels(client, "2 สลึง", 2, 6)
    j = client.get(f"/wholesaler-pickup/suggest-refill?wholesaler_id={ws}").json()
    assert j["balance_965_gram"] == pytest.approx(2 * 152.44, abs=1e-2)
    lines = {l["label"]: l for l in j["lines"]}
    assert lines["1 บาท"]["need"] == 8 and lines["1 บาท"]["suggest"] == 8
    assert lines["2 สลึง"]["need"] == 3 and lines["2 สลึง"]["suggest"] == 3
    assert j["short_gram"] == pytest.approx(0, abs=1e-3)
    assert j["remaining_gram"] == pytest.approx(304.88 - 8 * 15.244 - 3 * 7.622, abs=1e-2)


def test_suggest_refill_limited_by_balance_biggest_gap_first(client):
    ws = mk_ws(client)
    _count(client, {"1 บาท": 6, "2 สลึง": 0})
    _deposit(client, ws, {"1 บาท": 2})           # ฝาก 30.488 ก.
    _levels(client, "1 บาท", 1, 10)               # ขาด 6/10 = 60%
    _levels(client, "2 สลึง", 1, 4)               # ขาด 4/4 = 100% → เติมก่อน
    j = client.get(f"/wholesaler-pickup/suggest-refill?wholesaler_id={ws}").json()
    lines = {l["label"]: l for l in j["lines"]}
    assert lines["2 สลึง"]["suggest"] == 4         # 30.488 ก. = 2 สลึง × 4 พอดี
    assert lines["1 บาท"]["suggest"] == 0 and lines["1 บาท"]["short"] == 6
    assert j["short_gram"] == pytest.approx(6 * 15.244, abs=1e-2)


def test_suggest_refill_no_deposit_or_no_targets(client):
    ws = mk_ws(client)
    _levels(client, "1 บาท", 1, 5)
    j = client.get(f"/wholesaler-pickup/suggest-refill?wholesaler_id={ws}").json()
    assert j["balance_965_gram"] == 0
    assert j["lines"][0]["suggest"] == 0 and j["lines"][0]["need"] == 5
    _levels(client, "1 บาท", 0, 0)
    assert client.get(f"/wholesaler-pickup/suggest-refill?wholesaler_id={ws}").json()["lines"] == []


def test_suggest_refill_counts_reserved_as_out(client):
    """บิลรอรับทองตัดสต๊อกแล้ว → ระบบต้องแนะนำให้เติมส่วนนั้นด้วย"""
    ws = mk_ws(client)
    _count(client, {"10 บาท": 1, "1 บาท": 5})
    _deposit(client, ws, {"10 บาท": 1})
    _levels(client, "1 บาท", 1, 5)
    with client.Session() as s:
        from models import BarGold, BarStockMove
        b = BarGold(firstname="x", mode="buy", pickup_status="pending", weightBaht=2, weightGram=30.488)
        s.add(b); s.flush()
        s.add(BarStockMove(bar_gold_id=b.id, size_id=sid(client, "1 บาท"), qty=-2,
                           weight_gram=30.488, source="sell_out"))
        s.commit()
    j = client.get(f"/wholesaler-pickup/suggest-refill?wholesaler_id={ws}").json()
    assert next(l for l in j["lines"] if l["label"] == "1 บาท")["suggest"] == 2


def test_suggest_refill_unknown_wholesaler_404(client):
    assert client.get("/wholesaler-pickup/suggest-refill?wholesaler_id=999").status_code == 404
