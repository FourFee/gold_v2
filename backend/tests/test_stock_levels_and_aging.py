# path: gold/backend/tests/test_stock_levels_and_aging.py
# รัน:  cd backend && python -m pytest tests -q
# ทดสอบ 2 ฟีเจอร์: (1) Low-stock levels  (2) Deposit aging FIFO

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


# ────────────────────────────────────────────────────────────────────────────
# Feature 1 — Low-stock levels
# ────────────────────────────────────────────────────────────────────────────

def test_levels_happy_path_persists_and_returns(client):
    sid5 = sid(client, "5 บาท")
    r = client.put(f"/bar-stock/sizes/{sid5}/levels", json={"min_qty": 3, "target_qty": 10})
    assert r.status_code == 200, r.text
    j = r.json()
    assert j["id"] == sid5
    assert j["min_qty"] == 3 and j["target_qty"] == 10
    # GET /bar-stock/sizes should include new levels
    row = next(s for s in client.get("/bar-stock/sizes").json() if s["id"] == sid5)
    assert row["min_qty"] == 3 and row["target_qty"] == 10
    # GET /bar-stock sizes row should also include them
    r2 = size_row(client, "5 บาท")
    assert r2["min_qty"] == 3 and r2["target_qty"] == 10


def test_levels_target_less_than_min_returns_400(client):
    sid1 = sid(client, "1 บาท")
    r = client.put(f"/bar-stock/sizes/{sid1}/levels", json={"min_qty": 5, "target_qty": 2})
    assert r.status_code == 400
    assert "target_qty" in r.json()["detail"] or "min_qty" in r.json()["detail"]


def test_levels_negative_returns_422(client):
    sid1 = sid(client, "1 บาท")
    r = client.put(f"/bar-stock/sizes/{sid1}/levels", json={"min_qty": -1, "target_qty": 5})
    assert r.status_code == 422
    r = client.put(f"/bar-stock/sizes/{sid1}/levels", json={"min_qty": 1, "target_qty": -3})
    assert r.status_code == 422


def test_levels_size_not_found_returns_404(client):
    r = client.put("/bar-stock/sizes/99999/levels", json={"min_qty": 1, "target_qty": 2})
    assert r.status_code == 404


def test_is_low_min_zero_never_flags(client):
    # min_qty = 0 → is_low must be False regardless of qty
    sid1 = sid(client, "1 บาท")
    _open(client, {"1 บาท": 0})
    # ensure levels = 0
    client.put(f"/bar-stock/sizes/{sid1}/levels", json={"min_qty": 0, "target_qty": 0})
    row = size_row(client, "1 บาท")
    assert row["qty"] == 0 and row["min_qty"] == 0
    assert row["is_low"] is False


def test_is_low_qty_equals_min_not_low(client):
    sid5 = sid(client, "5 บาท")
    _open(client, {"5 บาท": 3})
    client.put(f"/bar-stock/sizes/{sid5}/levels", json={"min_qty": 3, "target_qty": 10})
    row = size_row(client, "5 บาท")
    assert row["qty"] == 3 and row["min_qty"] == 3
    assert row["is_low"] is False


def test_is_low_qty_below_min_flags(client):
    sid5 = sid(client, "5 บาท")
    sid10 = sid(client, "10 บาท")
    _open(client, {"5 บาท": 2, "10 บาท": 5})
    client.put(f"/bar-stock/sizes/{sid5}/levels", json={"min_qty": 3, "target_qty": 10})
    client.put(f"/bar-stock/sizes/{sid10}/levels", json={"min_qty": 10, "target_qty": 20})
    stock = client.get("/bar-stock").json()
    r5 = next(s for s in stock["sizes"] if s["label"] == "5 บาท")
    r10 = next(s for s in stock["sizes"] if s["label"] == "10 บาท")
    assert r5["is_low"] is True       # 2 < 3
    assert r10["is_low"] is True      # 5 < 10
    assert stock["low_count"] == 2


def test_low_count_matches_flagged(client):
    sid1 = sid(client, "1 บาท")
    sid2 = sid(client, "2 บาท")
    sid5 = sid(client, "5 บาท")
    _open(client, {"1 บาท": 1, "2 บาท": 5, "5 บาท": 0})
    client.put(f"/bar-stock/sizes/{sid1}/levels", json={"min_qty": 3, "target_qty": 5})  # low
    client.put(f"/bar-stock/sizes/{sid2}/levels", json={"min_qty": 3, "target_qty": 5})  # not low (5 > 3)
    client.put(f"/bar-stock/sizes/{sid5}/levels", json={"min_qty": 1, "target_qty": 5})  # low
    stock = client.get("/bar-stock").json()
    flagged = [s for s in stock["sizes"] if s["is_low"]]
    assert len(flagged) == stock["low_count"] == 2
    labels = {s["label"] for s in flagged}
    assert labels == {"1 บาท", "5 บาท"}


# ────────────────────────────────────────────────────────────────────────────
# Feature 2 — Deposit aging
# ────────────────────────────────────────────────────────────────────────────

def _iso_naive(dt: datetime) -> str:
    """Return naive ISO string (no tzinfo) for backdated pickup_date."""
    if dt.tzinfo is not None:
        dt = dt.astimezone(timezone.utc).replace(tzinfo=None)
    return dt.isoformat()


def test_deposit_aging_empty(client):
    r = client.get("/wholesaler-pickup/deposit-aging")
    assert r.status_code == 200
    assert r.json() == []


def test_deposit_aging_single_deposit_fresh_bucket(client):
    """Single deposit via bar_lines → wholesaler appears with correct balance/bucket."""
    _open(client, {"5 บาท": 2})
    ws = mk_ws(client, "ร้านส่งเฟรช")
    b5 = sid(client, "5 บาท")
    # Backdate 5 days — within fresh
    d = datetime.utcnow() - timedelta(days=5)
    r = client.post("/wholesaler-pickup/create", json={
        "wholesaler_id": ws,
        "pickup_date": _iso_naive(d),
        "bar_lines": [{"size_id": b5, "qty": 1}],
        "making_fee": 0,
    })
    assert r.status_code == 200, r.text
    aging = client.get("/wholesaler-pickup/deposit-aging").json()
    assert len(aging) == 1
    row = aging[0]
    assert row["wholesaler_id"] == ws
    assert row["bucket"] == "fresh"
    assert row["days_outstanding"] == 5
    # 1 bar of 5 baht = 5 * 15.244 gram
    assert row["balance_965_gram"] == pytest.approx(5 * 15.244, abs=0.01)


def test_deposit_aging_watch_bucket_30_days(client):
    _open(client, {"5 บาท": 2})
    ws = mk_ws(client, "ร้านส่งวอทช์")
    b5 = sid(client, "5 บาท")
    d = datetime.utcnow() - timedelta(days=35)
    client.post("/wholesaler-pickup/create", json={
        "wholesaler_id": ws,
        "pickup_date": _iso_naive(d),
        "bar_lines": [{"size_id": b5, "qty": 1}],
    })
    aging = client.get("/wholesaler-pickup/deposit-aging").json()
    assert len(aging) == 1
    assert aging[0]["bucket"] == "watch"
    assert 30 <= aging[0]["days_outstanding"] < 60


def test_deposit_aging_overdue_bucket_60_days(client):
    _open(client, {"5 บาท": 2})
    ws = mk_ws(client, "ร้านส่งโอเวอร์ดิว")
    b5 = sid(client, "5 บาท")
    d = datetime.utcnow() - timedelta(days=90)
    client.post("/wholesaler-pickup/create", json={
        "wholesaler_id": ws,
        "pickup_date": _iso_naive(d),
        "bar_lines": [{"size_id": b5, "qty": 1}],
    })
    aging = client.get("/wholesaler-pickup/deposit-aging").json()
    assert len(aging) == 1
    assert aging[0]["bucket"] == "overdue"
    assert aging[0]["days_outstanding"] >= 60


def test_deposit_aging_fifo_oldest_unmatched_is_second_deposit(client):
    """Two deposits; withdrawal exactly consumes the first → oldest_unmatched = second deposit date."""
    _open(client, {"5 บาท": 5})
    ws = mk_ws(client, "ร้าน FIFO")
    b5 = sid(client, "5 บาท")
    # Deposit 1: 50 days ago, 1 bar 5-baht = 76.22 gram
    d1 = datetime.utcnow() - timedelta(days=50)
    client.post("/wholesaler-pickup/create", json={
        "wholesaler_id": ws,
        "pickup_date": _iso_naive(d1),
        "bar_lines": [{"size_id": b5, "qty": 1}],
    })
    # Deposit 2: 20 days ago, 2 bars 5-baht = 152.44 gram
    d2 = datetime.utcnow() - timedelta(days=20)
    client.post("/wholesaler-pickup/create", json={
        "wholesaler_id": ws,
        "pickup_date": _iso_naive(d2),
        "bar_lines": [{"size_id": b5, "qty": 2}],
    })
    # Withdrawal that consumes exactly first deposit: 5 baht of jewelry = 76.22 gram (received)
    d3 = datetime.utcnow() - timedelta(days=10)
    r = client.post("/wholesaler-pickup/create", json={
        "wholesaler_id": ws,
        "pickup_date": _iso_naive(d3),
        "weight_baht": 5,
        "weight_gram": 76.22,
    })
    assert r.status_code == 200, r.text
    aging = client.get("/wholesaler-pickup/deposit-aging").json()
    assert len(aging) == 1
    row = aging[0]
    # oldest unmatched should correspond to d2 (second deposit), ~20 days
    assert 19 <= row["days_outstanding"] <= 21
    # balance = deposit2 (two 5-baht bars) = 2 * 5 * 15.244 gram
    assert row["balance_965_gram"] == pytest.approx(2 * 5 * 15.244, abs=0.01)


def test_deposit_aging_excludes_zero_or_negative_balance(client):
    """If balance <= 0 the wholesaler is excluded from response."""
    _open(client, {"5 บาท": 2})
    ws = mk_ws(client, "ร้านสมดุล")
    b5 = sid(client, "5 บาท")
    d1 = datetime.utcnow() - timedelta(days=30)
    client.post("/wholesaler-pickup/create", json={
        "wholesaler_id": ws, "pickup_date": _iso_naive(d1),
        "bar_lines": [{"size_id": b5, "qty": 1}],
    })
    # Withdrawal exactly equal: 5 baht jewelry = 76.22 g (matches 1 x 5-baht bar deposit)
    d2 = datetime.utcnow() - timedelta(days=5)
    client.post("/wholesaler-pickup/create", json={
        "wholesaler_id": ws, "pickup_date": _iso_naive(d2),
        "weight_baht": 5,
        "weight_gram": 76.22,
    })
    aging = client.get("/wholesaler-pickup/deposit-aging").json()
    assert aging == []

    # Over-withdrawal → balance negative → still excluded
    ws2 = mk_ws(client, "ร้านลบ")
    _open(client, {"1 บาท": 2})
    b1 = sid(client, "1 บาท")
    d3 = datetime.utcnow() - timedelta(days=10)
    client.post("/wholesaler-pickup/create", json={
        "wholesaler_id": ws2, "pickup_date": _iso_naive(d3),
        "bar_lines": [{"size_id": b1, "qty": 1}],   # ~15.244 g deposit
    })
    d4 = datetime.utcnow() - timedelta(days=1)
    client.post("/wholesaler-pickup/create", json={
        "wholesaler_id": ws2, "pickup_date": _iso_naive(d4),
        "weight_baht": 2,   # 30.488 g received > 15.244 g deposit → balance negative
        "weight_gram": 30.488,
    })
    aging2 = client.get("/wholesaler-pickup/deposit-aging").json()
    assert all(a["wholesaler_id"] != ws2 for a in aging2)


def test_deposit_aging_sorted_desc_by_days(client):
    """Response sorted by days_outstanding DESC."""
    _open(client, {"5 บาท": 10})
    b5 = sid(client, "5 บาท")

    ws_old = mk_ws(client, "เก่าสุด")
    ws_mid = mk_ws(client, "กลาง")
    ws_new = mk_ws(client, "ใหม่สุด")

    for ws, days in ((ws_old, 70), (ws_mid, 40), (ws_new, 10)):
        d = datetime.utcnow() - timedelta(days=days)
        client.post("/wholesaler-pickup/create", json={
            "wholesaler_id": ws, "pickup_date": _iso_naive(d),
            "bar_lines": [{"size_id": b5, "qty": 1}],
        })
    aging = client.get("/wholesaler-pickup/deposit-aging").json()
    assert len(aging) == 3
    days_list = [a["days_outstanding"] for a in aging]
    assert days_list == sorted(days_list, reverse=True)
    assert aging[0]["wholesaler_id"] == ws_old
    assert aging[-1]["wholesaler_id"] == ws_new
    # Also verify buckets
    buckets = {a["wholesaler_id"]: a["bucket"] for a in aging}
    assert buckets[ws_old] == "overdue"
    assert buckets[ws_mid] == "watch"
    assert buckets[ws_new] == "fresh"


def test_deposit_aging_legacy_bar_used_baht_counted(client):
    """Legacy fallback — deposit recorded via bar_used_baht only (no bar_lines) counts as deposit."""
    ws = mk_ws(client, "ร้านส่งเก่า")
    d1 = datetime.utcnow() - timedelta(days=45)
    # bar_used_baht only, no bar_lines → legacy path (no stock change)
    r = client.post("/wholesaler-pickup/create", json={
        "wholesaler_id": ws, "pickup_date": _iso_naive(d1),
        "bar_used_baht": 2,   # legacy: 2 baht × 15.244 g = 30.488 g
    })
    assert r.status_code == 200, r.text
    aging = client.get("/wholesaler-pickup/deposit-aging").json()
    assert len(aging) == 1
    assert aging[0]["balance_965_gram"] == pytest.approx(2 * 15.244, abs=0.01)
    assert aging[0]["bucket"] == "watch"


def test_deposit_aging_days_outstanding_matches_date_diff(client):
    """days_outstanding equals the floor of (now - pickup_date) in days."""
    _open(client, {"5 บาท": 2})
    b5 = sid(client, "5 บาท")
    ws = mk_ws(client, "ร้านตรวจวัน")
    # Pick 15 days ago
    d = datetime.utcnow() - timedelta(days=15)
    client.post("/wholesaler-pickup/create", json={
        "wholesaler_id": ws, "pickup_date": _iso_naive(d),
        "bar_lines": [{"size_id": b5, "qty": 1}],
    })
    aging = client.get("/wholesaler-pickup/deposit-aging").json()
    assert len(aging) == 1
    # days diff should be exactly 15 (may be 14 depending on microseconds; allow 14-15)
    assert aging[0]["days_outstanding"] in (14, 15)
    assert aging[0]["bucket"] == "fresh"
