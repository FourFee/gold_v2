# path: gold/backend/tests/test_round3.py
# เทสต์รอบ 3 (2026-12-15): PII ใน audit/ค้างส่ง, ห้ามลบบิลที่มี ปปง., ค่ากำเหน็จ, วันที่ timezone, ราคาทองเก่า
# รัน:  cd backend && python -m pytest tests -q

import asyncio
import json

from test_bar_stock import client, sid, bill, _ws  # noqa: F401  (client = fixture)


def _audit(client, action, entity="bar_gold"):
    from models import AuditLog
    s = client.Session()
    rows = [json.loads(a.changes) for a in s.query(AuditLog).filter(
        AuditLog.action == action, AuditLog.entity == entity).order_by(AuditLog.id).all()]
    s.close()
    return rows


# ── #11 audit ไม่เก็บ PII เต็ม ────────────────────────────────────────────────
def test_audit_masks_customer_pii(client):
    body = {**bill("sell", [{"size_id": sid(client, "1 บาท"), "qty": 1}]),
            "idcard": "1100700123456", "address": "99 นาเกลือ", "phone": "0812345678"}
    j = client.post("/bar-gold/create", json=body).json()
    after = _audit(client, "CREATE")[-1]["after"]
    assert after["idcard"] == "*********3456" and after["phone"] == "******5678"
    assert after["address"] == "[มีที่อยู่]" and after["firstname"] == "สมชาย"
    client.put(f"/bar-gold/update/{j['id']}", json={"idcard": "3100500987654"})
    ch = _audit(client, "UPDATE")[-1]["idcard"]
    assert ch == {"before": "*********3456", "after": "*********7654"}
    raw = json.dumps(_audit(client, "CREATE") + _audit(client, "UPDATE"), ensure_ascii=False)
    assert "1100700123456" not in raw and "นาเกลือ" not in raw and "0812345678" not in raw


# ── #10 หน้าค้างส่งไม่ได้เลขบัตร/ที่อยู่ ───────────────────────────────────────────
def test_pending_pickups_hide_idcard(client):
    body = {**bill("buy", [{"size_id": sid(client, "1 บาท"), "qty": 1}], 40000),
            "pending_pickup": True, "idcard": "1100700123456", "address": "99 นาเกลือ", "phone": "0812345678"}
    j = client.post("/bar-gold/create", json=body).json()
    row = client.get("/bar-gold/pending-pickups").json()[0]
    assert "idcard" not in row and "address" not in row and row["phone"] == "0812345678"
    assert client.get(f"/bar-gold/get/{j['id']}").json()["idcard"] == "1100700123456"


# ── #5 ห้ามลบบิลที่มีแบบ ปปง. ────────────────────────────────────────────────────
def test_cannot_delete_bill_with_aml(client):
    body = bill("sell", [{"size_id": sid(client, "10 บาท"), "qty": 1}], amount=2_500_000)
    body["aml"] = {"status": "exempt_transfer", "reason": "โอน", "data": {}}
    j = client.post("/bar-gold/create", json=body).json()
    r = client.delete(f"/bar-gold/delete/{j['id']}")
    assert r.status_code == 409 and "ปปง" in r.json()["detail"]
    assert client.get(f"/bar-gold/get/{j['id']}").status_code == 200


def test_cannot_delete_bill_with_str_report(client):
    from models import AmlStrReport
    j = client.post("/bar-gold/create", json=bill("sell", [{"size_id": sid(client, "1 บาท"), "qty": 1}])).json()
    s = client.Session()
    s.add(AmlStrReport(entity="bar_gold", entity_id=j["id"], year_be=2569, month=11, seq=1, data="{}"))
    s.commit(); s.close()
    assert client.delete(f"/bar-gold/delete/{j['id']}").status_code == 409


def test_can_delete_normal_bill(client):
    j = client.post("/bar-gold/create", json=bill("sell", [{"size_id": sid(client, "1 บาท"), "qty": 1}])).json()
    assert client.delete(f"/bar-gold/delete/{j['id']}").status_code == 200


# ── #12 ค่ากำเหน็จห้ามติดลบ ─────────────────────────────────────────────────────
def test_negative_making_fee_rejected(client):
    ws = _ws(client)
    r = client.post("/wholesaler-pickup/create", json={"wholesaler_id": ws, "weight_baht": 1, "making_fee": -500})
    assert r.status_code == 422
    r = client.post("/wholesaler-pickup/create", json={"wholesaler_id": ws, "weight_baht": 1, "making_fee": 0})
    assert r.status_code == 200, r.text


# ── #18 วันที่ +07:00 ต้องเก็บเป็น UTC ────────────────────────────────────────────
def test_update_date_with_bkk_offset_saved_as_utc(client):
    j = client.post("/bar-gold/create", json=bill("sell", [{"size_id": sid(client, "1 บาท"), "qty": 1}])).json()
    client.put(f"/bar-gold/update/{j['id']}", json={"date": "2026-11-26T10:00:00+07:00"})
    got = client.get(f"/bar-gold/get/{j['id']}").json()["date"]
    assert got.startswith("2026-11-26T03:00:00")


def test_edit_name_only_does_not_rebuild_stock_moves(client):
    """ส่งวันที่เดิม (Z) มาพร้อมการแก้ชื่อ → ไม่ถือว่าเปลี่ยนวันที่ ไม่ลบ/สร้างรายการแท่งใหม่"""
    from models import BarStockMove
    j = client.post("/bar-gold/create", json=bill("sell", [{"size_id": sid(client, "1 บาท"), "qty": 1}])).json()
    s = client.Session(); before = [m.id for m in s.query(BarStockMove).filter(BarStockMove.bar_gold_id == j["id"])]; s.close()
    client.put(f"/bar-gold/update/{j['id']}", json={"date": "2026-11-25T03:00:00Z", "firstname": "สมชาย ใหม่"})
    s = client.Session(); after = [m.id for m in s.query(BarStockMove).filter(BarStockMove.bar_gold_id == j["id"])]; s.close()
    assert before == after


# ── #16 ราคาทองสำรองต้องบอกว่าเก่า ────────────────────────────────────────────
def test_gold_price_fallback_is_marked_stale(monkeypatch):
    from routers import gold_price

    class Boom:
        def __init__(self, *a, **k): pass
        async def __aenter__(self): return self
        async def __aexit__(self, *a): return False
        async def get(self, *a, **k): raise RuntimeError("down")

    gold_price._last.update(data={"price": {"gold_bar": {"buy": "60,000", "sell": "60,100"}}},
                            fetched_at="2026-12-15T01:00:00+00:00")
    monkeypatch.setattr(gold_price.httpx, "AsyncClient", Boom)
    out = asyncio.run(gold_price.get_live_gold_price())
    assert out["stale"] is True and out["fetched_at"] == "2026-12-15T01:00:00+00:00"
    assert out["price"]["gold_bar"]["buy"] == "60,000"


# ── #18 กันขายแท่งสุดท้ายพร้อมกัน 2 เครื่อง ───────────────────────────────────────
def test_concurrent_sell_of_last_bar_only_one_wins(tmp_path):
    """2 thread ขายแท่ง 10 บาทแท่งสุดท้ายพร้อมกัน → ผ่านได้แค่ 1 บิล สต๊อกไม่ติดลบ

    หมายเหตุ: ตอนสร้างบิล INSERT บิลเกิดก่อนเช็กสต๊อก SQLite จึงให้เขียนทีละเครื่องอยู่แล้ว
    เทสต์นี้กันไม่ให้พฤติกรรมนี้หายไปในอนาคต; lock_stock_writes มีผลจริงกับ count_stock/หยิบร้านส่ง
    ที่อ่านยอดก่อนเขียน"""
    import threading
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from sqlalchemy import create_engine
    from sqlalchemy.orm import sessionmaker
    import database
    import bar_stock_service
    from models import Base
    from routers import bar_gold, bar_stock

    engine = create_engine(f"sqlite:///{tmp_path}/race.db", connect_args={"check_same_thread": False, "timeout": 15})
    Session = sessionmaker(bind=engine)
    Base.metadata.create_all(bind=engine)
    s = Session(); bar_stock_service.seed_sizes(s); s.close()

    def _get_db():
        db = Session()
        try:
            yield db
        finally:
            db.close()
    app = FastAPI()
    for r in (bar_gold, bar_stock):
        app.include_router(r.router)
    app.dependency_overrides[database.get_db] = _get_db
    c = TestClient(app)
    sizes = c.get("/bar-stock/sizes").json()
    b10 = next(x["id"] for x in sizes if x["label"] == "10 บาท")
    c.post("/bar-stock/count", json={"counts": [{"size_id": x["id"], "qty": 1 if x["id"] == b10 else 0} for x in sizes]})

    # ช้าลงระหว่าง "เช็กสต๊อก" กับ "เขียน" ให้ 2 thread ซ้อนกันแน่ๆ
    orig = bar_stock_service.stock_by_size
    def slow(*a, **k):
        out = orig(*a, **k)
        import time; time.sleep(0.3)
        return out
    bar_stock_service.stock_by_size = slow
    codes = []
    def sell():
        r = c.post("/bar-gold/create", json={**bill("buy", [{"size_id": b10, "qty": 1}], 600000)})
        codes.append(r.status_code)
    try:
        ts = [threading.Thread(target=sell) for _ in range(2)]
        [t.start() for t in ts]; [t.join() for t in ts]
    finally:
        bar_stock_service.stock_by_size = orig
    assert sorted(codes) == [200, 400], codes
    qty = next(x["qty"] for x in c.get("/bar-stock").json()["sizes"] if x["size_id"] == b10)
    assert qty == 0
