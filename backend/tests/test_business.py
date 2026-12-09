# path: gold/backend/tests/test_business.py
# เทสต์ส่วนที่คำนวณเงิน/น้ำหนัก: ใบกำกับภาษี, Dashboard, พอร์ตเว็บ, ยอดฝากร้านส่ง
# รัน:  cd backend && python -m pytest tests -q   (ใช้ SQLite ชั่วคราว ไม่แตะ gold_data.db จริง)

import os
import sys
import tempfile

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
os.environ.setdefault("DATABASE_URL", f"sqlite:///{tempfile.mkdtemp()}/guard.db")

from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

import database
from models import Base
from bar_stock_service import seed_sizes
from routers import (bar_gold, bar_stock, dashboard, wholesaler, web_port,
                     ornament_gold, tax_invoice, audit_log)
from audit import install_listeners

install_listeners()

FINE_TO_965 = 0.9999 / 0.965


@pytest.fixture()
def c():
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
    for r in (bar_gold, bar_stock, dashboard, wholesaler, web_port, ornament_gold, tax_invoice, audit_log):
        app.include_router(r.router)
    app.dependency_overrides[database.get_db] = _get_db
    return TestClient(app)


# ---------- helpers ----------
def tax_id(prefix12="010555000123"):
    s = sum(int(d) * (13 - i) for i, d in enumerate(prefix12))
    return prefix12 + str((11 - s % 11) % 10)


def sid(c, label):
    return next(s["id"] for s in c.get("/bar-stock/sizes").json() if s["label"] == label)


def bar_bill(c, mode, lines, amount, first="สมชาย", last="ใจดี", date="2026-11-10T03:00:00Z"):
    r = c.post("/bar-gold/create", json={
        "date": date, "firstname": first, "lastname": last, "idcard": "", "address": "",
        "phone": "", "amount": amount, "remark": "", "mode": mode, "lines": lines})
    assert r.status_code == 200, r.text
    return r.json()


def orn_bill(c, weight_gram, amount):
    r = c.post("/ornament-gold/create", json={
        "date": "2026-11-10T03:00:00Z", "firstname": "สมหญิง", "lastname": "รักดี",
        "weight": weight_gram, "amount": amount, "mode": "buy"})
    assert r.status_code == 200, r.text
    return r.json()


def customer(c):
    r = c.post("/tax-customers", json={"name": "บริษัท ทดสอบ จำกัด", "tax_id": tax_id(),
                                       "branch": "0", "address": "พัทยา ชลบุรี"})
    assert r.status_code == 200, r.text
    return r.json()["id"]


def month_summary(c):
    r = c.get("/dashboard/summary?period=month&start_date=2026-11-01&end_date=2026-11-30")
    assert r.status_code == 200, r.text
    return r.json()


# ---------- 🧾 ใบกำกับภาษี ----------
def test_ornament_vat_is_on_margin(c):
    b = orn_bill(c, 15.16, 50000)                     # 1 บาทรูปพรรณ ขาย 50,000
    r = c.post("/tax-invoice/preview", json={
        "entity": "ornament_gold", "bills": [{"entity_id": b["id"]}], "buyback_price_per_baht": 45000})
    assert r.status_code == 200, r.text
    p = r.json()
    assert p["buyback_value"] == 45000.0
    assert p["margin"] == 5000.0
    assert p["vat_amount"] == 327.10                   # 5,000 × 7/107


def test_bar_vat_only_on_labor(c):
    b = bar_bill(c, "buy", [{"size_id": sid(c, "1 บาท"), "qty": 1}], 52000)
    r = c.post("/tax-invoice/preview", json={"entity": "bar_gold", "bills": [{"entity_id": b["id"], "labor_fee": 500}]})
    assert r.status_code == 200, r.text
    assert r.json()["vat_amount"] == 32.71             # 500 × 7/107
    r = c.post("/tax-invoice/preview", json={"entity": "bar_gold", "bills": [{"entity_id": b["id"]}]})
    assert r.json()["vat_amount"] == 0.0


def test_invoice_numbering_void_and_monthly_report(c):
    cid = customer(c)
    b1 = orn_bill(c, 15.16, 50000)
    b2 = orn_bill(c, 15.16, 50000)
    body = lambda bid: {"entity": "ornament_gold", "bills": [{"entity_id": bid}],
                        "buyback_price_per_baht": 45000, "customer_id": cid,
                        "date": "2026-11-15T03:00:00Z"}
    i1 = c.post("/tax-invoice/create", json=body(b1["id"])).json()
    assert i1["number"] == "2569/4"                    # ต่อจากเลขที่ออกด้วยมือก่อนใช้ระบบ (2569/3)
    # บิลเดิมออกซ้ำไม่ได้
    assert c.post("/tax-invoice/create", json=body(b1["id"])).status_code in (400, 409)
    assert c.post(f"/tax-invoice/{i1['id']}/void", json={"reason": "ชื่อผิด"}).status_code == 200
    i2 = c.post("/tax-invoice/create", json=body(b2["id"])).json()
    assert i2["number"] == "2569/5"                    # เลขไม่ย้อนกลับมาใช้ซ้ำ

    rep = c.get("/tax-invoice/report?year_be=2569&month=11").json()
    assert [r["number"] for r in rep["rows"]] == ["2569/4", "2569/5"]
    assert rep["count_issued"] == 1 and rep["count_void"] == 1
    assert rep["total_amount"] == 50000.0              # ใบที่ยกเลิกไม่นับยอด
    assert rep["vat_amount"] == 327.10
    assert rep["rows"][0]["customer_tax_id"] == tax_id()


def test_invoice_changes_are_audited(c):
    cid = customer(c)
    b = orn_bill(c, 15.16, 50000)
    inv = c.post("/tax-invoice/create", json={"entity": "ornament_gold", "bills": [{"entity_id": b["id"]}],
                                              "buyback_price_per_baht": 45000, "customer_id": cid}).json()
    c.post(f"/tax-invoice/{inv['id']}/void", json={"reason": "ทดสอบ"})
    logs = c.get("/audit-log/list?entity=tax_invoice").json()
    actions = {l["action"] for l in logs}
    assert "CREATE" in actions and "UPDATE" in actions


# ---------- 📊 Dashboard ----------
def test_dashboard_bad_date_is_400_not_500(c):
    r = c.get("/dashboard/summary?period=month&start_date=2026-13-01&end_date=2026-11-30")
    assert r.status_code == 400
    assert "YYYY-MM-DD" in r.json()["detail"]


def test_dashboard_splits_web_bills_from_customers(c):
    one = sid(c, "1 บาท")
    bar_bill(c, "sell", [{"size_id": one, "qty": 2}], 120000, first="จินดา", last="Cs")   # ซื้อจากเว็บ 2 บาท @60,000
    bar_bill(c, "sell", [{"size_id": one, "qty": 1}], 59000)                              # รับซื้อลูกค้า 1 บาท @59,000
    bar_bill(c, "buy", [{"size_id": one, "qty": 2}], 122000)                              # ขายลูกค้า 2 บาท @61,000
    bar_bill(c, "buy", [{"size_id": one, "qty": 1}], 60500, first="จินดา", last="")       # ขายคืนเว็บ 1 บาท
    d = month_summary(c)
    assert d["web_buy_baht"] == 2 and d["web_buy_amount"] == 120000
    assert d["bar_buy_amount"] == 59000                   # ลูกค้าจริงเท่านั้น
    assert round(d["bar_cost_per_baht"], 2) == round(179000 / 3, 2)
    cost = 179000 / 3
    assert round(d["bar_real_profit"], 2) == round((61000 - cost) * 2, 2)
    assert round(d["web_sell_profit"], 2) == round(60500 - cost, 2)


def test_dashboard_all_period_works(c):
    bar_bill(c, "buy", [{"size_id": sid(c, "1 บาท"), "qty": 1}], 61000)
    r = c.get("/dashboard/summary?period=all")
    assert r.status_code == 200 and "bar_real_profit" in r.json()


# ---------- 🌐 พอร์ตเว็บ ----------
def port(c, **kw):
    body = {"date": "2026-11-10T03:00:00Z", "note": "", "ref_no": "", **kw}
    return c.post("/web-port/create", json=body)


def test_withdraw_9999_moves_to_hand_and_delete_is_guarded(c):
    assert port(c, port="9999", type="adjust", weight=1000).status_code == 200
    w = port(c, port="9999", type="withdraw", weight=1000)
    assert w.status_code == 200, w.text
    s = c.get("/web-port/summary?period=all").json()
    assert s["port_9999"]["balance_gram"] == 0
    assert s["hand_9999"]["balance_gram"] == 1000
    # เอา 1 กิโลไปฝากร้านส่ง → ในมือเหลือ 0 → ลบรายการเบิกไม่ได้ (ในมือจะติดลบ)
    ws = c.post("/wholesalers/create", json={"name": "คุณฮั้ว"}).json()
    assert c.post("/wholesaler-pickup/create", json={"wholesaler_id": ws["id"], "fine_gram_used": 1000}).status_code == 200
    assert c.delete(f"/web-port/delete/{w.json()['id']}").status_code == 400


def test_net_all_includes_9999_by_fine_gold(c):
    port(c, port="965", type="adjust", weight=2)
    port(c, port="9999h", type="adjust", weight=1000)
    s = c.get("/web-port/summary?period=all").json()
    assert round(s["net_all_baht"], 3) == round(2 + 1000 * FINE_TO_965 / 15.244, 3)


# ---------- 🏦 ยอดฝากร้านส่ง ----------
def test_wholesaler_deposit_then_pickups(c):
    port(c, port="9999h", type="adjust", weight=1000)
    ws = c.post("/wholesalers/create", json={"name": "คุณฮั้ว"}).json()
    r = c.post("/wholesaler-pickup/create", json={"wholesaler_id": ws["id"], "fine_gram_used": 1000})
    assert r.status_code == 200, r.text
    bal = lambda: next(b for b in c.get("/wholesaler-pickup/balances").json() if b["wholesaler_id"] == ws["id"])
    assert round(bal()["balance_965_gram"], 2) == 1036.17
    # หยิบรูปพรรณ 20 บาท (304 ก.) + แท่ง 1 บาท × 10
    r = c.post("/wholesaler-pickup/create", json={
        "wholesaler_id": ws["id"], "weight_baht": 20, "weight_gram": 304, "making_fee": 2000,
        "received_lines": [{"size_id": sid(c, "1 บาท"), "qty": 10}]})
    assert r.status_code == 200, r.text
    assert round(bal()["balance_965_gram"], 2) == round(1036.17 - 304 - 152.44, 2)


def test_cannot_deposit_more_99_99_than_in_hand(c):
    ws = c.post("/wholesalers/create", json={"name": "คุณฮั้ว"}).json()
    r = c.post("/wholesaler-pickup/create", json={"wholesaler_id": ws["id"], "fine_gram_used": 1000})
    assert r.status_code == 400
