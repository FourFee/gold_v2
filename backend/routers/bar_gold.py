#path: gold/backend/routers/bar_gold.py
from fastapi import APIRouter, Depends, Query, HTTPException
from sqlalchemy.orm import Session
from sqlalchemy import desc, asc
from database import get_db
from routers.tax_invoice import assert_not_invoiced  # 🧾 บิลที่ออกใบกำกับแล้วห้ามแก้/ลบ
from models import BarGold, AmlReport
from schemas import BarGoldCreateWithAml, BarGoldUpdate, BarLineIn
from routers.aml import create_aml_record, row_with_aml
from datetime import datetime, timedelta, timezone
from bar_stock_service import apply_lines, remove_bill_moves, items_for_bills
from routers.periods import start_of_week

BKK_TZ = timezone(timedelta(hours=7))

# 🛡️ ธุรกรรมตั้งแต่ 2 ล้านบาท ต้องมีการตัดสินใจเรื่องแบบ ปปง. (รายงาน / ยกเว้น) เสมอ
AML_THRESHOLD = 2_000_000

# 🔒 ข้อมูลส่วนบุคคลที่ไม่ส่งในหน้ารายการ (ดูเต็มได้ที่ /bar-gold/get/{id})
LIST_HIDDEN_FIELDS = ("idcard", "address")

router = APIRouter()


def assert_no_aml(db: Session, entity: str, bill_id: int) -> None:
    """บิลที่มีแบบ ปปง. (1-05-2 หรือ 1-05-10) แล้วห้ามลบ — เอกสารต้องเก็บตามกฎหมาย"""
    from models import AmlReport, AmlStrReport
    for model, name in ((AmlReport, "แบบ ปปง.1-05-2"), (AmlStrReport, "รายงานธุรกรรมน่าสงสัย 1-05-10")):
        if db.query(model.id).filter(model.entity == entity, model.entity_id == bill_id).first():
            raise HTTPException(status_code=409,
                                detail=f"บิลนี้มี{name}แล้ว ลบไม่ได้ — ถ้าบันทึกผิดให้แก้ไขบิลแทน")


def _row(obj: BarGold, items: list, full: bool = True) -> dict:
    out = {c.name: getattr(obj, c.name) for c in obj.__table__.columns}
    out["items"] = items   # [] = บิลเก่าก่อนแยกขนาด
    if not full:
        idcard = out.get("idcard") or ""
        out["idcard_last4"] = idcard[-4:] if len(idcard) >= 4 else ""
        for f in LIST_HIDDEN_FIELDS:
            out.pop(f, None)
    return out


def _has_aml(db: Session, bill_id: int) -> bool:
    return db.query(AmlReport.id).filter(
        AmlReport.entity == "bar_gold", AmlReport.entity_id == bill_id).first() is not None


# ✅ Create (ถ้ายอดตั้งแต่ 2 ล้าน ต้องส่ง aml มาด้วย — ออกเลข ปปง. ใน transaction เดียวกัน)
@router.post("/bar-gold/create")
def create_bar_gold(data: BarGoldCreateWithAml, db: Session = Depends(get_db)):
    if not data.amount or data.amount <= 0:
        raise HTTPException(status_code=422, detail="จำนวนเงินต้องมากกว่า 0")
    if data.amount >= AML_THRESHOLD and data.aml is None:
        raise HTTPException(status_code=422,
                            detail="ยอดตั้งแต่ 2,000,000 บาท ต้องกรอกแบบ ปปง. (รายงาน หรือเหตุผลที่ยกเว้น)")
    if data.pending_pickup and data.mode != "buy":
        raise HTTPException(status_code=400, detail="'รอรับทอง' ใช้ได้เฉพาะบิลขายออก")
    origin = None
    if data.sold_back_from_id is not None:
        if data.mode != "sell":
            raise HTTPException(status_code=400, detail="บิลขายคืนต้องเป็นบิลซื้อเข้า")
        origin = db.query(BarGold).filter(BarGold.id == data.sold_back_from_id).first()
        if origin is None or origin.pickup_status != "pending":
            raise HTTPException(status_code=400, detail="บิลรอรับทองนี้ปิดไปแล้ว หรือไม่พบบิล")

    obj = BarGold(**data.model_dump(exclude={"aml", "lines", "pending_pickup", "sold_back_from_id"}))
    if data.pending_pickup:
        obj.pickup_status = "pending"
    db.add(obj)
    db.flush()
    # 🪙 ตัด/เพิ่มสต๊อกตามขนาด + คำนวณน้ำหนักรวม (รอรับทอง = ขายเกินสต๊อกได้)
    apply_lines(db, obj, data.lines, allow_oversell=data.pending_pickup)
    if origin is not None:
        origin.pickup_status = "sold_back"
        origin.pickup_closed_at = datetime.now(timezone.utc)
        origin.sold_back_bill_id = obj.id
    rec = create_aml_record(db, "bar_gold", obj.id, obj.date, data.aml) if data.aml else None
    db.commit()
    db.refresh(obj)
    out = row_with_aml(obj, rec)
    out["items"] = items_for_bills(db, [obj.id]).get(obj.id, [])
    return out

# ✅ Read All — หน้ารายการไม่ส่งเลขบัตร/ที่อยู่ (ส่งแค่เลขบัตร 4 ตัวท้ายไว้ค้นหา)
@router.get("/bar-gold/list")
def get_bar_gold_transactions(
    period: str = Query("all", description="Filter by period: day, week, month, all"),
    sort_order: str = Query("desc", description="Sort order: asc or desc"),
    db: Session = Depends(get_db)
):
    query = db.query(BarGold)
    # คำนวณ "วันนี้" ตามเวลา Bangkok (UTC+7) แล้วแปลงกลับเป็น UTC naive สำหรับเทียบกับ DB
    now_bkk = datetime.now(BKK_TZ)

    if period == "day":
        start_bkk = now_bkk.replace(hour=0, minute=0, second=0, microsecond=0)
        start_date = start_bkk.astimezone(timezone.utc).replace(tzinfo=None)
        query = query.filter(BarGold.date >= start_date)
    elif period == "week":
        start_bkk = start_of_week(now_bkk).replace(hour=0, minute=0, second=0, microsecond=0)   # สัปดาห์ร้าน อาทิตย์–เสาร์
        start_date = start_bkk.astimezone(timezone.utc).replace(tzinfo=None)
        query = query.filter(BarGold.date >= start_date)
    elif period == "month":
        start_bkk = now_bkk.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
        start_date = start_bkk.astimezone(timezone.utc).replace(tzinfo=None)
        query = query.filter(BarGold.date >= start_date)
    elif period == "all":
        pass  # ไม่กรอง ดึงทั้งหมด
    else:
        raise HTTPException(status_code=400, detail="Invalid period. Must be 'day', 'week', 'month', or 'all'.")

    if sort_order == "desc":
        query = query.order_by(desc(BarGold.date))
    elif sort_order == "asc":
        query = query.order_by(asc(BarGold.date))
    else:
        raise HTTPException(status_code=400, detail="Invalid sort_order. Must be 'asc' or 'desc'.")

    transactions = query.all()
    items = items_for_bills(db, [t.id for t in transactions])
    return [_row(t, items.get(t.id, []), full=False) for t in transactions]

# ✅ Update
@router.put("/bar-gold/update/{id}")
def update_bar_gold(id: int, data: BarGoldUpdate, db: Session = Depends(get_db)):
    bar_gold = db.query(BarGold).filter(BarGold.id == id).first()
    if bar_gold is None:
        raise HTTPException(status_code=404, detail="Not found")
    if bar_gold.mode not in ("buy", "sell"):
        raise HTTPException(status_code=400, detail="รายการแลกเปลี่ยน ให้แก้ที่หน้าประวัติการแลกเปลี่ยน")
    assert_not_invoiced(db, "bar_gold", id)

    changes = data.model_dump(exclude_unset=True, exclude={"lines"})
    changes = {k: v for k, v in changes.items() if v is not None}
    # 🕖 วันที่ที่ส่งมาพร้อม timezone (Z / +07:00) → UTC naive แบบที่ DB เก็บ
    #    (เดิมเทียบ aware กับ naive → date_changed เป็น True ทุกครั้ง และ +07:00 ถูกบันทึกเป็นเวลาผิด)
    if "date" in changes and changes["date"].tzinfo is not None:
        changes["date"] = changes["date"].astimezone(timezone.utc).replace(tzinfo=None)

    if "amount" in changes:
        new_amount = changes["amount"]
        if new_amount <= 0:
            raise HTTPException(status_code=422, detail="จำนวนเงินต้องมากกว่า 0")
        old_amount = bar_gold.amount or 0
        # แก้ยอดจนข้ามเกณฑ์ 2 ล้าน แต่บิลนี้ยังไม่มีแบบ ปปง. → ไม่ให้แก้ (ต้องบันทึกผ่านหน้าซื้อขายที่มี flow ปปง.)
        if new_amount >= AML_THRESHOLD > old_amount and not _has_aml(db, bar_gold.id):
            raise HTTPException(
                status_code=422,
                detail="แก้ยอดเป็นตั้งแต่ 2,000,000 บาทไม่ได้ เพราะบิลนี้ยังไม่มีแบบ ปปง. "
                       "— ให้ลบบิลนี้แล้วบันทึกใหม่ที่หน้าซื้อขายทองแท่ง")

    mode_changed = "mode" in changes and changes["mode"] != bar_gold.mode
    if mode_changed and bar_gold.pickup_status:
        raise HTTPException(status_code=400, detail="บิลรอรับทอง/ส่งทองแล้ว เปลี่ยนซื้อ↔ขายไม่ได้")
    oversell = bar_gold.pickup_status == "pending"
    date_changed = "date" in changes and changes["date"] != bar_gold.date
    for key, value in changes.items():
        setattr(bar_gold, key, value)

    if data.lines is not None:
        apply_lines(db, bar_gold, data.lines, allow_oversell=oversell)
    elif mode_changed or date_changed:
        # เปลี่ยนซื้อ↔ขาย หรือเปลี่ยนวันที่ → สร้างรายการแท่งเดิมใหม่ให้ทิศทาง/วันที่ตรงกับบิล
        old = items_for_bills(db, [bar_gold.id]).get(bar_gold.id, [])
        if old:
            apply_lines(db, bar_gold, [
                BarLineIn(size_id=i["size_id"], qty=i["qty"],
                          weight_gram=None if i["in_stock"] else i["weight_gram_each"])
                for i in old
            ], allow_oversell=oversell)
    db.commit()
    return {"status": "updated"}

# ✅ Delete
@router.delete("/bar-gold/delete/{id}")
def delete_bar_gold(id: int, db: Session = Depends(get_db)):
    bar_gold = db.query(BarGold).filter(BarGold.id == id).first()
    if bar_gold is None:
        raise HTTPException(status_code=404, detail="Not found")
    assert_not_invoiced(db, "bar_gold", id)
    assert_no_aml(db, "bar_gold", id)
    origins = db.query(BarGold).filter(BarGold.sold_back_bill_id == bar_gold.id).all()
    # คืน/ตัดสต๊อกของบิลนี้ออก (ลบบิลขายคืน → ยอดกลับไปติดลบเป็นทองค้างลูกค้าได้)
    remove_bill_moves(db, bar_gold, allow_oversell=bool(origins))
    # ลบบิลขายคืน → บิลรอรับทองเดิมกลับมาค้างส่งอีกครั้ง
    for origin in origins:
        origin.pickup_status = "pending"
        origin.pickup_closed_at = None
        origin.sold_back_bill_id = None
    db.delete(bar_gold)
    db.commit()
    return {"status": "deleted"}


# ======================================================================
# 📦 รอรับทอง: ลูกค้าจ่ายเงินแล้ว ยังไม่ได้รับทอง
# ======================================================================
@router.get("/bar-gold/get/{id}")
def get_bar_gold(id: int, db: Session = Depends(get_db)):
    """ข้อมูลเต็มของบิลเดียว (รวมเลขบัตร/ที่อยู่) — ใช้ตอนแก้ไข พิมพ์ และรายงาน ปปง."""
    obj = db.query(BarGold).filter(BarGold.id == id).first()
    if obj is None:
        raise HTTPException(status_code=404, detail="Not found")
    return _row(obj, items_for_bills(db, [obj.id]).get(obj.id, []))


@router.get("/bar-gold/pending-pickups")
def list_pending_pickups(
    status: str = Query("pending", description="pending = ค้างส่ง, closed = ส่งแล้ว/ขายคืน, all"),
    db: Session = Depends(get_db),
):
    q = db.query(BarGold)
    if status == "pending":
        q = q.filter(BarGold.pickup_status == "pending").order_by(asc(BarGold.date))
    elif status == "closed":
        q = q.filter(BarGold.pickup_status.in_(["delivered", "sold_back"])) \
             .order_by(desc(BarGold.pickup_closed_at))
    elif status == "all":
        q = q.filter(BarGold.pickup_status.isnot(None)).order_by(desc(BarGold.date))
    else:
        raise HTTPException(status_code=400, detail="status ต้องเป็น pending, closed หรือ all")
    bills = q.all()
    items = items_for_bills(db, [b.id for b in bills])
    return [_row(b, items.get(b.id, []), full=False) for b in bills]   # 🔒 ไม่ส่งเลขบัตร/ที่อยู่ — พิมพ์ใช้ /bar-gold/get/{id}


@router.post("/bar-gold/{id}/deliver")
def deliver_bar_gold(id: int, db: Session = Depends(get_db)):
    """ลูกค้ามารับทองแล้ว (สต๊อกตัดไปตั้งแต่วันจ่ายเงิน จึงไม่ตัดซ้ำ)"""
    obj = db.query(BarGold).filter(BarGold.id == id).first()
    if obj is None:
        raise HTTPException(status_code=404, detail="Not found")
    if obj.pickup_status != "pending":
        raise HTTPException(status_code=400, detail="บิลนี้ไม่ได้อยู่ในสถานะรอรับทอง")
    obj.pickup_status = "delivered"
    obj.pickup_closed_at = datetime.now(timezone.utc)
    db.commit()
    db.refresh(obj)
    return _row(obj, items_for_bills(db, [obj.id]).get(obj.id, []))


@router.post("/bar-gold/{id}/undo-deliver")
def undo_deliver_bar_gold(id: int, db: Session = Depends(get_db)):
    """กดส่งทองผิดบิล → กลับไปรอรับทอง"""
    obj = db.query(BarGold).filter(BarGold.id == id).first()
    if obj is None:
        raise HTTPException(status_code=404, detail="Not found")
    if obj.pickup_status != "delivered":
        raise HTTPException(status_code=400, detail="ยกเลิกได้เฉพาะบิลที่กดส่งทองแล้ว")
    obj.pickup_status = "pending"
    obj.pickup_closed_at = None
    db.commit()
    return {"status": "pending"}
