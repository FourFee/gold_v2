# path: gold/backend/tests/test_bar_stock.py
# รัน:  cd backend && python -m pytest tests -q
# ใช้ฐานข้อมูล SQLite ชั่วคราว ไม่แตะ gold_data.db จริง

import os
import sys
import tempfile

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
# 🛡️ กันพลาด: ให้ engine ของ database.py ชี้ไฟล์ชั่วคราวเสมอ ไม่ใช่ gold_data.db
os.environ["DATABASE_URL"] = f"sqlite:///{tempfile.mkdtemp()}/guard.db"

from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

import database
from models import Base, BarGold
from bar_stock_service import seed_sizes
from routers import bar_gold, bar_gold_exchange, bar_stock, dashboard, wholesaler
from audit import install_listeners

install_listeners()   # ทดสอบพร้อม audit log เหมือนเซิร์ฟเวอร์จริง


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
    for r in (bar_gold, bar_gold_exchange, bar_stock, dashboard, wholesaler):
        app.include_router(r.router)
    app.dependency_overrides[database.get_db] = _get_db
    c = TestClient(app)
    c.app = app
    c.Session = Session
    return c


def sid(c, label):
    return next(s["id"] for s in c.get("/bar-stock/sizes").json() if s["label"] == label)


def qty(c, label):
    return next(s["qty"] for s in c.get("/bar-stock").json()["sizes"] if s["label"] == label)


def bill(mode, lines, amount=1000):
    return {"date": "2026-11-25T03:00:00Z", "firstname": "สมชาย", "lastname": "ใจดี",
            "idcard": "", "address": "", "phone": "", "amount": amount, "remark": "",
            "mode": mode, "lines": lines}


def test_ten_sizes_seeded(client):
    labels = [s["label"] for s in client.get("/bar-stock/sizes").json()]
    assert labels == ["0.3 กรัม", "0.6 กรัม", "1 กรัม", "ครึ่งสลึง", "1 สลึง", "2 สลึง",
                      "1 บาท", "2 บาท", "5 บาท", "10 บาท"]


def test_buy_in_adds_stock_and_computes_weight(client):
    r = client.post("/bar-gold/create", json=bill("sell", [
        {"size_id": sid(client, "1 บาท"), "qty": 2},
        {"size_id": sid(client, "1 สลึง"), "qty": 1},
    ]))
    assert r.status_code == 200, r.text
    b = r.json()
    assert b["weightBaht"] == pytest.approx(2.25)
    assert b["weightGram"] == pytest.approx(2.25 * 15.244, abs=0.001)
    assert len(b["items"]) == 2
    assert qty(client, "1 บาท") == 2 and qty(client, "1 สลึง") == 1


def test_small_bills_now_count(client):
    # เดิม: บิล < 5 บาทไม่เข้าสต๊อก — ตอนนี้ต้องนับ
    client.post("/bar-gold/create", json=bill("sell", [{"size_id": sid(client, "0.3 กรัม"), "qty": 3}]))
    assert qty(client, "0.3 กรัม") == 3
    assert client.get("/dashboard/bar-gold-stock").json()["remaining_grams"] == pytest.approx(0.9)


def test_other_weight_recorded_but_not_in_stock(client):
    r = client.post("/bar-gold/create", json=bill("sell", [
        {"size_id": None, "qty": 1, "weight_gram": 12.5},
        {"size_id": sid(client, "5 บาท"), "qty": 1},
    ]))
    b = r.json()
    assert b["weightGram"] == pytest.approx(12.5 + 5 * 15.244, abs=0.001)
    assert any(i["label"] == "อื่นๆ" and not i["in_stock"] for i in b["items"])
    stock = client.get("/bar-stock").json()
    assert stock["total_gram"] == pytest.approx(5 * 15.244, abs=0.001)   # ไม่รวม 12.5 g


def test_other_requires_weight(client):
    r = client.post("/bar-gold/create", json=bill("sell", [{"size_id": None, "qty": 1}]))
    assert r.status_code == 422


def test_sell_out_before_opening_allowed_negative(client):
    r = client.post("/bar-gold/create", json=bill("buy", [{"size_id": sid(client, "2 บาท"), "qty": 1}]))
    assert r.status_code == 200
    assert qty(client, "2 บาท") == -1


def test_opening_count_then_block_oversell(client):
    b1 = sid(client, "1 บาท")
    # มีบิลก่อนนับ → การนับต้องตั้งยอดให้เท่าที่นับได้
    client.post("/bar-gold/create", json=bill("buy", [{"size_id": b1, "qty": 1}]))
    r = client.post("/bar-stock/count", json={"counts": [{"size_id": b1, "qty": 3}]})
    assert r.json()["source"] == "opening"
    assert qty(client, "1 บาท") == 3

    r = client.post("/bar-gold/create", json=bill("buy", [{"size_id": b1, "qty": 4}]))
    assert r.status_code == 400 and "สต๊อกไม่พอ" in r.json()["detail"]
    assert qty(client, "1 บาท") == 3                     # บิลที่ไม่ผ่านต้องไม่ถูกบันทึก

    r = client.post("/bar-gold/create", json=bill("buy", [{"size_id": b1, "qty": 3}]))
    assert r.status_code == 200
    assert qty(client, "1 บาท") == 0


def test_adjust_only_records_differences(client):
    b1, b5 = sid(client, "1 บาท"), sid(client, "5 บาท")
    client.post("/bar-stock/count", json={"counts": [{"size_id": b1, "qty": 2}, {"size_id": b5, "qty": 1}]})
    r = client.post("/bar-stock/count", json={"counts": [{"size_id": b1, "qty": 2}, {"size_id": b5, "qty": 3}],
                                              "note": "นับสิ้นเดือน"})
    j = r.json()
    assert j["source"] == "adjust"
    assert j["changes"] == [{"label": "5 บาท", "system": 1, "counted": 3, "diff": 2}]
    assert qty(client, "5 บาท") == 3


def test_edit_lines_and_mode(client):
    b1, b2 = sid(client, "1 บาท"), sid(client, "2 บาท")
    bid = client.post("/bar-gold/create", json=bill("sell", [{"size_id": b1, "qty": 2}])).json()["id"]
    # เปลี่ยนรายการแท่ง
    r = client.put(f"/bar-gold/update/{bid}", json={"lines": [{"size_id": b2, "qty": 1}]})
    assert r.status_code == 200
    assert qty(client, "1 บาท") == 0 and qty(client, "2 บาท") == 1
    # แก้แค่ชื่อ → สต๊อกไม่เปลี่ยน
    client.put(f"/bar-gold/update/{bid}", json={"firstname": "สมหญิง"})
    assert qty(client, "2 บาท") == 1
    # เปลี่ยนซื้อเข้า → ขายออก → สต๊อกกลับทิศ
    client.put(f"/bar-gold/update/{bid}", json={"mode": "buy"})
    assert qty(client, "2 บาท") == -1


def test_edit_cannot_make_stock_negative_after_opening(client):
    b1 = sid(client, "1 บาท")
    client.post("/bar-stock/count", json={"counts": [{"size_id": b1, "qty": 0}]})
    bid = client.post("/bar-gold/create", json=bill("sell", [{"size_id": b1, "qty": 3}])).json()["id"]
    client.post("/bar-gold/create", json=bill("buy", [{"size_id": b1, "qty": 2}]))
    # ลดบิลซื้อเข้าเหลือ 1 แท่ง ทั้งที่ขายไปแล้ว 2 → ติดลบ → ต้องไม่ยอม
    r = client.put(f"/bar-gold/update/{bid}", json={"lines": [{"size_id": b1, "qty": 1}]})
    assert r.status_code == 400
    # ลบบิลซื้อเข้าก็ต้องไม่ยอม
    assert client.delete(f"/bar-gold/delete/{bid}").status_code == 400
    assert qty(client, "1 บาท") == 1


def test_delete_returns_stock(client):
    b5 = sid(client, "5 บาท")
    client.post("/bar-gold/create", json=bill("sell", [{"size_id": b5, "qty": 2}]))
    bid = client.post("/bar-gold/create", json=bill("buy", [{"size_id": b5, "qty": 1}])).json()["id"]
    assert qty(client, "5 บาท") == 1
    client.delete(f"/bar-gold/delete/{bid}")
    assert qty(client, "5 บาท") == 2


def test_exchange_any_size_and_no_other(client):
    s1 = sid(client, "1 สลึง")
    client.post("/bar-gold/create", json=bill("sell", [{"size_id": s1, "qty": 4}]))
    r = client.post("/bar-gold-exchange", json={"customerName": "สมชาย ใจดี",
                                                "lines": [{"size_id": s1, "qty": 2}]})
    assert r.status_code == 200, r.text          # เดิมต้อง >= 5 บาท — ยกเลิกแล้ว
    assert r.json()["weightBaht"] == pytest.approx(0.5)
    assert qty(client, "1 สลึง") == 2
    hist = client.get("/bar-gold-exchange-history").json()
    assert hist[0]["items"][0]["label"] == "1 สลึง"
    # ลบรายการแลก → คืนสต๊อก
    client.delete(f"/bar-gold-exchange/delete/{r.json()['id']}")
    assert qty(client, "1 สลึง") == 4


def test_list_includes_items_and_old_bills(client):
    # บิลเก่าก่อนแยกขนาด (ไม่มีรายการแท่ง) ต้องยังแสดงได้
    s = client.Session()
    from datetime import datetime
    s.add(BarGold(date=datetime.utcnow(), firstname="เก่า", lastname="บิล", idcard="", address="",
                  phone="", weightBaht=10, weightGram=152.4, amount=1, remark="", mode="sell"))
    s.commit(); s.close()
    client.post("/bar-gold/create", json=bill("sell", [{"size_id": sid(client, "1 กรัม"), "qty": 5}]))
    rows = client.get("/bar-gold/list?period=month").json()
    old = next(r for r in rows if r["firstname"] == "เก่า")
    assert old["items"] == [] and old["weightBaht"] == 10
    assert qty(client, "1 กรัม") == 5                 # บิลเก่าไม่กระทบสต๊อก


def test_moves_history(client):
    b1 = sid(client, "1 บาท")
    client.post("/bar-gold/create", json=bill("sell", [{"size_id": b1, "qty": 1}]))
    client.post("/bar-stock/count", json={"counts": [{"size_id": b1, "qty": 1}]})
    moves = client.get(f"/bar-stock/moves?size_id={b1}").json()
    assert {m["source"] for m in moves} == {"buy_in", "opening"}
    assert any(m["customer"] == "สมชาย ใจดี" for m in moves)


def test_exchange_update_name_and_lines(client):
    b1, b2 = sid(client, "1 บาท"), sid(client, "2 บาท")
    client.post("/bar-gold/create", json=bill("sell", [{"size_id": b1, "qty": 3}, {"size_id": b2, "qty": 1}]))
    ex = client.post("/bar-gold-exchange", json={"customerName": "ก ข", "lines": [{"size_id": b1, "qty": 1}]}).json()
    r = client.put(f"/bar-gold-exchange/update/{ex['id']}", json={
        "customerName": "สมศรี มีทอง", "date": "2026-11-20T05:00:00Z",
        "lines": [{"size_id": b2, "qty": 1}]})
    assert r.status_code == 200, r.text
    j = r.json()
    assert (j["firstname"], j["lastname"]) == ("สมศรี", "มีทอง")
    assert j["weightBaht"] == pytest.approx(2.0)
    assert qty(client, "1 บาท") == 3 and qty(client, "2 บาท") == 0


def test_audit_log_records_stock_moves(client):
    from models import AuditLog
    b1 = sid(client, "1 บาท")
    client.post("/bar-gold/create", json=bill("sell", [{"size_id": b1, "qty": 2}]))
    client.post("/bar-stock/count", json={"counts": [{"size_id": b1, "qty": 1}], "note": "นับ"})
    s = client.Session()
    ents = {(a.action, a.entity) for a in s.query(AuditLog).all()}
    s.close()
    assert ("CREATE", "bar_gold") in ents and ("CREATE", "bar_stock_move") in ents


def test_create_with_aml_still_works(client):
    b10 = sid(client, "10 บาท")
    body = bill("sell", [{"size_id": b10, "qty": 1}], amount=2_500_000)
    body["aml"] = {"status": "exempt_transfer", "reason": "โอน", "data": {}}
    r = client.post("/bar-gold/create", json=body)
    assert r.status_code == 200, r.text
    j = r.json()
    assert j["aml"]["status"] == "exempt_transfer" and j["items"][0]["label"] == "10 บาท"


# ── หยิบทองจากร้านส่ง: เอาแท่งจากตู้ไปแลกรูปพรรณ ─────────────────────────────
def _ws(client):
    return client.post("/wholesalers/create", json={"name": "ร้านส่ง ก"}).json()["id"]


def test_pickup_cuts_stock_and_computes_bar_used(client):
    b5, b1 = sid(client, "5 บาท"), sid(client, "1 บาท")
    client.post("/bar-gold/create", json=bill("sell", [{"size_id": b5, "qty": 2}, {"size_id": b1, "qty": 3}]))
    r = client.post("/wholesaler-pickup/create", json={
        "wholesaler_id": _ws(client), "weight_baht": 6, "making_fee": 1200, "bar_used_baht": 999,
        "bar_lines": [{"size_id": b5, "qty": 1}, {"size_id": b1, "qty": 1}]})
    assert r.status_code == 200, r.text
    j = r.json()
    assert j["bar_used_baht"] == pytest.approx(6.0)          # คำนวณจากแท่ง ไม่ใช่ 999 ที่ส่งมา
    assert {i["label"] for i in j["bar_items"]} == {"5 บาท", "1 บาท"}
    assert qty(client, "5 บาท") == 1 and qty(client, "1 บาท") == 2
    moves = client.get(f"/bar-stock/moves?size_id={b5}").json()
    assert any(m["source"] == "wholesaler" and m["customer"] == "ร้านส่ง: ร้านส่ง ก" for m in moves)


def test_pickup_blocked_when_not_enough_after_opening(client):
    b10 = sid(client, "10 บาท")
    client.post("/bar-stock/count", json={"counts": [{"size_id": b10, "qty": 1}]})
    r = client.post("/wholesaler-pickup/create", json={
        "wholesaler_id": _ws(client), "weight_baht": 20, "bar_lines": [{"size_id": b10, "qty": 2}]})
    assert r.status_code == 400 and "สต๊อกไม่พอ" in r.json()["detail"]
    assert client.get("/wholesaler-pickup/list?period=all").json() == []   # ไม่บันทึกครึ่งๆ กลางๆ


def test_pickup_delete_returns_bars_and_old_pickups_untouched(client):
    b2 = sid(client, "2 บาท")
    client.post("/bar-gold/create", json=bill("sell", [{"size_id": b2, "qty": 2}]))
    ws = _ws(client)
    old = client.post("/wholesaler-pickup/create", json={"wholesaler_id": ws, "weight_baht": 3, "bar_used_baht": 3}).json()
    assert old["bar_used_baht"] == 3 and old["bar_items"] == []     # แบบเดิม: ไม่ตัดสต๊อก
    new = client.post("/wholesaler-pickup/create", json={
        "wholesaler_id": ws, "weight_baht": 4, "bar_lines": [{"size_id": b2, "qty": 2}]}).json()
    assert qty(client, "2 บาท") == 0
    client.delete(f"/wholesaler-pickup/delete/{new['id']}")
    assert qty(client, "2 บาท") == 2


def test_pickup_rejects_other_weight(client):
    r = client.post("/wholesaler-pickup/create", json={
        "wholesaler_id": _ws(client), "weight_baht": 1, "bar_lines": [{"size_id": None, "qty": 1, "weight_gram": 5}]})
    assert r.status_code == 400


# ── 💵 ลิ้นชักเงินสด ────────────────────────────────────────────────────────
def test_cash_drawer_bangkok_day_and_difference(client):
    from fastapi.testclient import TestClient
    from routers import all_gold_transactions
    client.app.include_router(all_gold_transactions.router)
    # 2026-11-24T18:30Z = 25 พ.ย. 01:30 เวลาไทย → ต้องนับเป็นวันที่ 25
    r = client.post("/all-gold-transactions/create", json={
        "date": "2026-11-24T18:30:00Z", "redeem": 1000, "interest": 200, "pawn": 3000,
        "sellOutAmount": 50000, "buyInAmount": 20000, "transferIn": 10000,
        "openingCash": 100000, "countedCash": 127000})
    assert r.status_code == 200, r.text
    b1 = sid(client, "1 บาท")
    body = bill("buy", [{"size_id": b1, "qty": 1}], amount=40000)
    body["date"] = "2026-11-25T03:00:00Z"
    client.post("/bar-gold/create", json=body)                      # ขายทองแท่ง 40,000
    s = client.get("/dashboard/cash-drawer?start_date=2026-11-25").json()["summary"]
    # เงินเข้า 1000+200+50000+40000 = 91200, ออก 3000+20000 = 23000, เงินสดเข้า = 91200-10000
    assert s["total_in"] == 91200 and s["total_out"] == 23000
    assert s["net_cash"] == 81200 - 23000
    assert s["expected_cash"] == 100000 + 58200
    assert s["difference"] == 127000 - 158200                        # ขาด 31,200
    assert client.get("/dashboard/cash-drawer?start_date=2026-11-24").json()["summary"]["total_in"] == 0


def test_small_sizes_flagged_soft(client):
    sizes = {s["label"]: s["enforce_stock"] for s in client.get("/bar-stock/sizes").json()}
    for label in ("0.3 กรัม", "0.6 กรัม", "1 กรัม", "ครึ่งสลึง", "1 สลึง", "2 สลึง"):
        assert sizes[label] is False, label
    for label in ("1 บาท", "2 บาท", "5 บาท", "10 บาท"):
        assert sizes[label] is True, label


def test_small_sizes_can_oversell_after_opening_but_big_blocked(client):
    s1, b1 = sid(client, "1 สลึง"), sid(client, "1 บาท")
    client.post("/bar-stock/count", json={"counts": [{"size_id": s1, "qty": 2}, {"size_id": b1, "qty": 1}]})
    r = client.post("/bar-gold/create", json=bill("buy", [{"size_id": s1, "qty": 5}]))
    assert r.status_code == 200, r.text
    assert qty(client, "1 สลึง") == -3                       # นับต่อ ติดลบได้ ไว้ปรับยอดทีหลัง
    r = client.post("/bar-gold/create", json=bill("buy", [{"size_id": b1, "qty": 2}]))
    assert r.status_code == 400 and "1 บาท" in r.json()["detail"]
    # บิลผสม: แท่งเล็กเกินได้ แต่ 1 บาทเกิน → ทั้งบิลไม่ผ่าน
    r = client.post("/bar-gold/create", json=bill("buy", [{"size_id": s1, "qty": 1}, {"size_id": b1, "qty": 2}]))
    assert r.status_code == 400 and "1 สลึง" not in r.json()["detail"]
    summary = {s["label"]: s for s in client.get("/bar-stock").json()["sizes"]}
    assert summary["1 สลึง"]["enforce_stock"] is False and summary["1 บาท"]["enforce_stock"] is True


def test_soft_pickup_and_exchange_allowed_over_stock(client):
    s2 = sid(client, "2 สลึง")
    client.post("/bar-stock/count", json={"counts": [{"size_id": s2, "qty": 0}]})
    r = client.post("/wholesaler-pickup/create", json={
        "wholesaler_id": _ws(client), "weight_baht": 1, "bar_lines": [{"size_id": s2, "qty": 2}]})
    assert r.status_code == 200, r.text
    r = client.post("/bar-gold-exchange", json={"customerName": "ทดสอบ ระบบ", "lines": [{"size_id": s2, "qty": 1}]})
    assert r.status_code == 200, r.text
    assert qty(client, "2 สลึง") == -3



# ── 📦 รอรับทอง (ลูกค้าจ่ายก่อน รับทองทีหลัง) ─────────────────────────────
def _open(client, counts):
    client.post("/bar-stock/count", json={"counts": [{"size_id": sid(client, k), "qty": v} for k, v in counts.items()]})


def test_pending_pickup_allows_oversell_big_bar_and_cuts_stock(client):
    _open(client, {"10 บาท": 0})
    b10 = sid(client, "10 บาท")
    r = client.post("/bar-gold/create", json=bill("buy", [{"size_id": b10, "qty": 1}]))
    assert r.status_code == 400                                  # ไม่ติ๊ก = บล็อกเหมือนเดิม
    r = client.post("/bar-gold/create", json={**bill("buy", [{"size_id": b10, "qty": 1}], 400000),
                                              "pending_pickup": True})
    assert r.status_code == 200, r.text
    j = r.json()
    assert j["pickup_status"] == "pending"
    assert qty(client, "10 บาท") == -1                           # ติดลบ = ค้างลูกค้า 1 แท่ง
    pend = client.get("/bar-gold/pending-pickups").json()
    assert [b["id"] for b in pend] == [j["id"]] and pend[0]["items"][0]["label"] == "10 บาท"
    s = client.get("/dashboard/bar-gold-stock").json()["pending_pickup"]
    assert s["bills"] == 1 and s["pieces"] == 1 and s["total_baht"] == pytest.approx(10.0)


def test_pending_only_for_sell_out(client):
    r = client.post("/bar-gold/create", json={**bill("sell", [{"size_id": sid(client, "1 บาท"), "qty": 1}]),
                                              "pending_pickup": True})
    assert r.status_code == 400


def test_deliver_does_not_touch_stock_and_undo(client):
    b5 = sid(client, "5 บาท")
    client.post("/bar-gold/create", json=bill("sell", [{"size_id": b5, "qty": 2}]))
    bid = client.post("/bar-gold/create", json={**bill("buy", [{"size_id": b5, "qty": 1}]),
                                                "pending_pickup": True}).json()["id"]
    assert qty(client, "5 บาท") == 1
    r = client.post(f"/bar-gold/{bid}/deliver")
    assert r.status_code == 200 and r.json()["pickup_status"] == "delivered" and r.json()["pickup_closed_at"]
    assert qty(client, "5 บาท") == 1                             # ไม่ตัดซ้ำ
    assert client.get("/bar-gold/pending-pickups").json() == []
    assert [b["id"] for b in client.get("/bar-gold/pending-pickups?status=closed").json()] == [bid]
    assert client.post(f"/bar-gold/{bid}/deliver").status_code == 400   # กดซ้ำไม่ได้
    assert client.post(f"/bar-gold/{bid}/undo-deliver").status_code == 200
    assert client.get(f"/bar-gold/get/{bid}").json()["pickup_status"] == "pending"


def test_sell_back_before_pickup_closes_bill_and_returns_stock(client):
    _open(client, {"2 บาท": 0})
    b2 = sid(client, "2 บาท")
    bid = client.post("/bar-gold/create", json={**bill("buy", [{"size_id": b2, "qty": 2}], 100000),
                                                "pending_pickup": True}).json()["id"]
    assert qty(client, "2 บาท") == -2
    r = client.post("/bar-gold/create", json={**bill("sell", [{"size_id": b2, "qty": 2}], 98000),
                                              "sold_back_from_id": bid})
    assert r.status_code == 200, r.text
    back_id = r.json()["id"]
    assert qty(client, "2 บาท") == 0                             # ทองไม่เคยออกจากร้าน ยอดสุทธิ 0
    orig = client.get(f"/bar-gold/get/{bid}").json()
    assert orig["pickup_status"] == "sold_back" and orig["sold_back_bill_id"] == back_id
    # ขายคืนซ้ำไม่ได้
    r = client.post("/bar-gold/create", json={**bill("sell", [{"size_id": b2, "qty": 2}]), "sold_back_from_id": bid})
    assert r.status_code == 400
    # ลบบิลขายคืน → บิลเดิมกลับมาค้างส่ง
    assert client.delete(f"/bar-gold/delete/{back_id}").status_code == 200
    assert client.get(f"/bar-gold/get/{bid}").json()["pickup_status"] == "pending"
    assert qty(client, "2 บาท") == -2


def test_pending_bill_edit_keeps_oversell_and_blocks_mode_change(client):
    _open(client, {"1 บาท": 0})
    b1 = sid(client, "1 บาท")
    bid = client.post("/bar-gold/create", json={**bill("buy", [{"size_id": b1, "qty": 1}]),
                                                "pending_pickup": True}).json()["id"]
    r = client.put(f"/bar-gold/update/{bid}", json={"lines": [{"size_id": b1, "qty": 3}]})
    assert r.status_code == 200, r.text
    assert qty(client, "1 บาท") == -3
    assert client.put(f"/bar-gold/update/{bid}", json={"mode": "sell"}).status_code == 400
