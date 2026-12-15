#path: gold/backend/routers/bar_gold.py
from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.orm import Session
from database import get_db
from routers.tax_invoice import assert_not_invoiced  # 🧾 บิลที่ออกใบกำกับแล้วห้ามแก้/ลบ
from models import OrnamentGold
from schemas import OrnamentGoldCreate, OrnamentGoldCreateWithAml
from routers.aml import create_aml_record, row_with_aml
from routers.bar_gold import assert_no_aml
from sqlalchemy import desc, asc

router = APIRouter()

# ✅ สร้างข้อมูลทองรูปพรรณ (ถ้ายอดตั้งแต่ 2 ล้าน frontend จะส่ง aml มาด้วย)
@router.post("/ornament-gold/create")
def create_ornament_gold(data: OrnamentGoldCreateWithAml, db: Session = Depends(get_db)):
    obj = OrnamentGold(**data.model_dump(exclude={"aml"}))
    db.add(obj)
    db.flush()
    rec = create_aml_record(db, "ornament_gold", obj.id, obj.date, data.aml) if data.aml else None
    db.commit()
    db.refresh(obj)
    return row_with_aml(obj, rec)

# ✅ อ่านข้อมูลทั้งหมด
@router.get("/ornament-gold/list")
def get_ornament_gold_transactions(
    # ... (อาจมี period หรือพารามิเตอร์อื่นๆ ที่มีอยู่แล้ว)
    sort_order: str = Query("desc", description="Sort order: asc or desc"), # <--- เพิ่มบรรทัดนี้
    db: Session = Depends(get_db)
):
    query = db.query(OrnamentGold) # <--- ตรวจสอบให้แน่ใจว่าเป็น Model ของทองรูปพรรณ (OrnamentGold)

    # ... (โค้ดการกรองอื่นๆ ถ้ามี)

    # ✅ เพิ่มส่วนการเรียงลำดับตามวันที่ (date)
    if sort_order == "desc":
        query = query.order_by(desc(OrnamentGold.date)) # <--- เรียงลำดับจากล่าสุด
    elif sort_order == "asc":
        query = query.order_by(asc(OrnamentGold.date)) # <--- เรียงลำดับจากเก่าสุด
    else:
        # ไม่จำเป็นต้องยกเว้นข้อผิดพลาดถ้าคุณมั่นใจว่าจะส่งแค่ 'desc'
        # แต่ถ้าอยากให้แข็งแรง ก็สามารถเพิ่มได้
        raise HTTPException(status_code=400, detail="Invalid sort_order. Must be 'asc' or 'desc'.")

    transactions = query.all()
    return transactions

# ✅ อัปเดตข้อมูล
@router.put("/ornament-gold/update/{id}")
def update_ornament_gold(id: int, data: OrnamentGoldCreate, db: Session = Depends(get_db)):
    obj = db.query(OrnamentGold).filter(OrnamentGold.id == id).first()
    if obj is None:
        raise HTTPException(status_code=404, detail="ไม่พบข้อมูล")
    assert_not_invoiced(db, "ornament_gold", id)
    for key, value in data.model_dump().items():
        setattr(obj, key, value)
    db.commit()
    return {"status": "updated"}

# ✅ ลบข้อมูล
@router.delete("/ornament-gold/delete/{id}")
def delete_ornament_gold(id: int, db: Session = Depends(get_db)):
    obj = db.query(OrnamentGold).filter(OrnamentGold.id == id).first()
    if obj is None:
        raise HTTPException(status_code=404, detail="ไม่พบข้อมูล")
    assert_not_invoiced(db, "ornament_gold", id)
    assert_no_aml(db, "ornament_gold", id)
    db.delete(obj)
    db.commit()
    return {"status": "deleted"}
