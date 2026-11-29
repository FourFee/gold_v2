# path: gold/backend/routers/bar_gold_exchange.py

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session
from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlalchemy import desc
from database import get_db
from models import BarGold
from datetime import datetime, timezone
from typing import List, Optional
from bar_stock_service import apply_lines, remove_bill_moves, items_for_bills

# 1. กำหนด APIRouter โดยไม่มี Prefix
router = APIRouter(
    tags=["Bar Gold Exchange"]
)

# --- Schemas ---

class ExchangeLine(BaseModel):
    size_id: int                       # แลกได้เฉพาะแท่งขนาดมาตรฐานจากสต๊อก (ไม่รับ "อื่นๆ")
    qty: int = Field(gt=0, le=1000)

    @property
    def weight_gram(self):  # ให้ใช้กับ apply_lines ได้
        return None


# Pydantic Schema สำหรับการรับข้อมูลใหม่ (POST)
class BarGoldExchangeCreate(BaseModel):
    customerName: str
    lines: List[ExchangeLine] = Field(min_length=1)

    @field_validator('customerName', mode='before')
    def split_name(cls, value):
        if not value or ' ' not in value.strip():
            raise ValueError("customerName must contain both first name and last name separated by a space.")
        return value

# Pydantic Schema สำหรับการอัปเดต (PUT/PATCH)
class BarGoldExchangeUpdate(BaseModel):
    date: Optional[datetime] = None
    customerName: Optional[str] = None
    lines: Optional[List[ExchangeLine]] = None

class ExchangeItem(BaseModel):
    size_id: Optional[int] = None
    label: str
    qty: int
    weight_gram: float

# Pydantic Schema สำหรับการส่งข้อมูลประวัติกลับ (GET/Response)
class BarGoldExchangeResponse(BaseModel):
    id: int
    date: datetime
    firstname: str
    lastname: str
    weightBaht: float
    weightGram: float
    mode: str
    items: List[ExchangeItem] = []

    model_config = ConfigDict(from_attributes=True)


def _with_items(db: Session, bills: List[BarGold]) -> List[dict]:
    items = items_for_bills(db, [b.id for b in bills])
    out = []
    for b in bills:
        out.append({
            "id": b.id, "date": b.date, "firstname": b.firstname or "", "lastname": b.lastname or "",
            "weightBaht": b.weightBaht or 0.0, "weightGram": b.weightGram or 0.0, "mode": b.mode,
            "items": items.get(b.id, []),
        })
    return out

# -------------------------------------------------------------------
# A. Endpoint สำหรับบันทึกธุรกรรมใหม่ (POST /bar-gold-exchange)
# -------------------------------------------------------------------
@router.post("/bar-gold-exchange", response_model=BarGoldExchangeResponse)
def create_bar_gold_exchange(data: BarGoldExchangeCreate, db: Session = Depends(get_db)):
    """บันทึกธุรกรรมทองแท่งแลกเป็นทองรูปพรรณ (ตัดสต๊อกตามขนาดแท่ง)"""
    name_parts = data.customerName.split()

    new_exchange = BarGold(
        date=datetime.now(timezone.utc),
        firstname=name_parts[0],
        lastname=" ".join(name_parts[1:]),
        remark="แลกเปลี่ยนเป็นทองรูปพรรณ",
        mode="exchange_to_ornament"
    )
    db.add(new_exchange)
    db.flush()
    apply_lines(db, new_exchange, data.lines, allow_other=False)
    db.commit()
    db.refresh(new_exchange)
    return _with_items(db, [new_exchange])[0]


# -------------------------------------------------------------------
# B. Endpoint สำหรับดึงประวัติ (GET /bar-gold-exchange-history)
# -------------------------------------------------------------------
@router.get("/bar-gold-exchange-history", response_model=List[BarGoldExchangeResponse])
def get_exchange_history(db: Session = Depends(get_db)):
    """ดึงรายการธุรกรรมทองแท่งที่มี mode เป็น 'exchange_to_ornament' เท่านั้น"""
    history = db.query(BarGold).filter(
        BarGold.mode == "exchange_to_ornament"
    ).order_by(desc(BarGold.date)).all()
    return _with_items(db, history)


# -------------------------------------------------------------------
# C. Endpoint สำหรับอัปเดตรายการ (PUT /bar-gold-exchange/update/{item_id})
# -------------------------------------------------------------------
@router.put("/bar-gold-exchange/update/{item_id}", response_model=BarGoldExchangeResponse)
def update_exchange_item(
    item_id: int,
    data: BarGoldExchangeUpdate,
    db: Session = Depends(get_db)
):
    """อัปเดตข้อมูลรายการแลกเปลี่ยนทองแท่งตาม ID"""
    db_item = db.query(BarGold).filter(
        BarGold.id == item_id, BarGold.mode == "exchange_to_ornament"
    ).first()
    if db_item is None:
        raise HTTPException(status_code=404, detail=f"Item with ID {item_id} not found")

    if data.customerName:
        name_parts = data.customerName.split()
        db_item.firstname = name_parts[0]
        db_item.lastname = " ".join(name_parts[1:])
    if data.date is not None:
        db_item.date = data.date

    if data.lines is not None:
        apply_lines(db, db_item, data.lines, allow_other=False)
    elif data.date is not None:
        # ย้ายวันที่ของรายการแท่งตามบิล
        old = items_for_bills(db, [db_item.id]).get(db_item.id, [])
        if old:
            apply_lines(db, db_item, [ExchangeLine(size_id=i["size_id"], qty=i["qty"]) for i in old],
                        allow_other=False)

    db.commit()
    db.refresh(db_item)
    return _with_items(db, [db_item])[0]


# -------------------------------------------------------------------
# D. Endpoint สำหรับลบรายการ (DELETE /bar-gold-exchange/delete/{item_id})
# -------------------------------------------------------------------
@router.delete("/bar-gold-exchange/delete/{item_id}")
def delete_exchange_item(item_id: int, db: Session = Depends(get_db)):
    """ลบรายการแลกเปลี่ยนทองแท่งตาม ID (คืนแท่งเข้าสต๊อก)"""
    db_item = db.query(BarGold).filter(
        BarGold.id == item_id, BarGold.mode == "exchange_to_ornament"
    ).first()
    if db_item is None:
        raise HTTPException(status_code=404, detail=f"Item with ID {item_id} not found")
    remove_bill_moves(db, db_item)
    db.delete(db_item)
    db.commit()
    return {"message": f"Bar Gold Exchange record with ID {item_id} deleted successfully"}
