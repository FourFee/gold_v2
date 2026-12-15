# path: gold/backend/tests/test_bar_fix.py
# เทสต์ชุดแก้ F1 / L1 / AML / PII (2026-12-15)
# รัน:  cd backend && python -m pytest tests -q

from test_bar_stock import client, sid, qty, bill, _open  # noqa: F401  (client = fixture)


# ── AML: ยอดตั้งแต่ 2 ล้านต้องมีแบบ ปปง. ───────────────────────────────────────
def test_create_over_2m_without_aml_is_rejected(client):
    b10 = sid(client, "10 บาท")
    r = client.post("/bar-gold/create", json=bill("sell", [{"size_id": b10, "qty": 1}], amount=2_000_000))
    assert r.status_code == 422 and "ปปง" in r.json()["detail"]
    assert qty(client, "10 บาท") == 0                      # ไม่บันทึก ไม่กระทบสต๊อก


def test_create_under_2m_without_aml_ok(client):
    b10 = sid(client, "10 บาท")
    r = client.post("/bar-gold/create", json=bill("sell", [{"size_id": b10, "qty": 1}], amount=1_999_999))
    assert r.status_code == 200, r.text


def test_create_zero_or_negative_amount_rejected(client):
    b1 = sid(client, "1 บาท")
    for amt in (0, -500):
        r = client.post("/bar-gold/create", json=bill("sell", [{"size_id": b1, "qty": 1}], amount=amt))
        assert r.status_code == 422


def test_update_crossing_2m_without_aml_rejected(client):
    b10 = sid(client, "10 บาท")
    j = client.post("/bar-gold/create", json=bill("sell", [{"size_id": b10, "qty": 1}], amount=50_000)).json()
    r = client.put(f"/bar-gold/update/{j['id']}", json={"amount": 2_500_000})
    assert r.status_code == 422 and "ปปง" in r.json()["detail"]
    got = client.get(f"/bar-gold/get/{j['id']}").json()
    assert got["amount"] == 50_000                          # ยอดเดิมไม่ถูกเปลี่ยน


def test_update_bill_that_has_aml_can_change_amount(client):
    b10 = sid(client, "10 บาท")
    body = bill("sell", [{"size_id": b10, "qty": 1}], amount=2_500_000)
    body["aml"] = {"status": "exempt_transfer", "reason": "โอน", "data": {}}
    j = client.post("/bar-gold/create", json=body).json()
    r = client.put(f"/bar-gold/update/{j['id']}", json={"amount": 2_600_000})
    assert r.status_code == 200, r.text


def test_update_zero_amount_rejected_and_other_fields_ok(client):
    b1 = sid(client, "1 บาท")
    j = client.post("/bar-gold/create", json=bill("sell", [{"size_id": b1, "qty": 1}])).json()
    assert client.put(f"/bar-gold/update/{j['id']}", json={"amount": 0}).status_code == 422
    r = client.put(f"/bar-gold/update/{j['id']}", json={"remark": "แก้หมายเหตุ", "amount": 1000})
    assert r.status_code == 200, r.text


# ── PII: หน้ารายการไม่ส่งเลขบัตร/ที่อยู่ ─────────────────────────────────────────
def test_list_hides_idcard_and_address_but_get_has_full(client):
    b1 = sid(client, "1 บาท")
    body = {**bill("sell", [{"size_id": b1, "qty": 1}]),
            "idcard": "1100700123456", "address": "99 นาเกลือ", "phone": "0812345678"}
    j = client.post("/bar-gold/create", json=body).json()
    row = next(r for r in client.get("/bar-gold/list").json() if r["id"] == j["id"])
    assert "idcard" not in row and "address" not in row
    assert row["idcard_last4"] == "3456" and row["phone"] == "0812345678"
    full = client.get(f"/bar-gold/get/{j['id']}").json()
    assert full["idcard"] == "1100700123456" and full["address"] == "99 นาเกลือ"


def test_edit_without_idcard_field_keeps_idcard(client):
    """ส่ง PUT โดยไม่มี idcard/address (เช่นแก้แค่หมายเหตุ) → ข้อมูลเดิมต้องไม่หาย"""
    b1 = sid(client, "1 บาท")
    body = {**bill("sell", [{"size_id": b1, "qty": 1}]), "idcard": "1100700123456", "address": "99 นาเกลือ"}
    j = client.post("/bar-gold/create", json=body).json()
    client.put(f"/bar-gold/update/{j['id']}", json={"remark": "x"})
    full = client.get(f"/bar-gold/get/{j['id']}").json()
    assert full["idcard"] == "1100700123456" and full["address"] == "99 นาเกลือ"


# ── L1: นับสต๊อกต้องไม่ลบยอดแท่งที่จองให้ลูกค้ารอรับ ─────────────────────────────
def test_stock_shows_reserved_for_pending_pickup(client):
    _open(client, {"1 บาท": 3})
    b1 = sid(client, "1 บาท")
    client.post("/bar-gold/create", json={**bill("buy", [{"size_id": b1, "qty": 1}], 40000), "pending_pickup": True})
    row = next(s for s in client.get("/bar-stock").json()["sizes"] if s["label"] == "1 บาท")
    assert row["qty"] == 2 and row["reserved"] == 1 and row["on_shelf"] == 3


def test_count_with_reserved_bar_on_shelf_makes_no_adjust(client):
    """ลูกค้าจ่ายแล้ว 1 แท่ง แท่งยังอยู่ในตู้ → นับได้ 3 = ตรง ไม่ต้องปรับยอด"""
    _open(client, {"1 บาท": 3})
    b1 = sid(client, "1 บาท")
    client.post("/bar-gold/create", json={**bill("buy", [{"size_id": b1, "qty": 1}], 40000), "pending_pickup": True})
    r = client.post("/bar-stock/count", json={"counts": [{"size_id": b1, "qty": 3}]}).json()
    assert r["changes"] == []
    assert qty(client, "1 บาท") == 2                        # ยังขายได้ 2 (อีก 1 จองไว้)


def test_count_detects_real_missing_bar_with_reserved(client):
    """นับได้ 2 แต่ควรมี 3 (รวมที่จอง) → ขาด 1 แท่งจริง"""
    _open(client, {"1 บาท": 3})
    b1 = sid(client, "1 บาท")
    client.post("/bar-gold/create", json={**bill("buy", [{"size_id": b1, "qty": 1}], 40000), "pending_pickup": True})
    r = client.post("/bar-stock/count", json={"counts": [{"size_id": b1, "qty": 2}]}).json()
    assert r["changes"] == [{"label": "1 บาท", "system": 3, "reserved": 1, "counted": 2, "diff": -1}]
    assert qty(client, "1 บาท") == 1


def test_delivered_bill_is_no_longer_reserved(client):
    _open(client, {"1 บาท": 3})
    b1 = sid(client, "1 บาท")
    j = client.post("/bar-gold/create", json={**bill("buy", [{"size_id": b1, "qty": 1}], 40000),
                                              "pending_pickup": True}).json()
    client.post(f"/bar-gold/{j['id']}/deliver")
    row = next(s for s in client.get("/bar-stock").json()["sizes"] if s["label"] == "1 บาท")
    assert row["reserved"] == 0 and row["on_shelf"] == 2
