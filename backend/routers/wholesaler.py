# path: gold/backend/routers/wholesaler.py
"""
ร้านส่ง (Wholesaler) — master data + การหยิบทอง (Pickup)

เก็บข้อมูลร้านส่งและบันทึกแต่ละครั้งที่นำทองไปแลก แลกตามเนื้อทอง จ่ายเฉพาะค่ากำเหน็จ

  จ่ายไป : แท่ง 96.5% จากตู้ (bar_lines) และ/หรือ ทองแท่ง 99.99% ในมือ (fine_gram_used, กรัม)
  ได้กลับ: ทองรูปพรรณ (weight_baht / weight_gram) และ/หรือ แท่ง 96.5% เข้าตู้ (received_lines)

  ฝากก่อน หยิบทีหลังได้: 1 รายการมีแค่ฝาก หรือแค่หยิบ ก็ได้
  ทองฝากคงเหลือที่ร้านส่ง = เนื้อทองที่จ่ายไปรวม − ที่หยิบกลับรวม (กรัม 96.5%)
"""
from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.orm import Session, joinedload
from sqlalchemy import desc, asc, func
from pydantic import BaseModel, ConfigDict, Field
from datetime import datetime, timedelta, timezone
from typing import List, Optional, Literal

from database import get_db
from models import Wholesaler, WholesalerPickup
from schemas import BarLineIn
from bar_stock_service import (apply_pickup_lines, apply_pickup_received_lines,
                               remove_pickup_moves, items_for_pickups, suggest_refill)
from routers.web_port import hand_9999_balance
from routers.periods import start_of_week

# เทียบเนื้อทอง: 99.99% 1 กรัม = 0.9999 / 0.965 กรัมของทอง 96.5%
FINE_TO_965 = 0.9999 / 0.965

BKK_TZ = timezone(timedelta(hours=7))

router = APIRouter(tags=["Wholesaler"])


# ───────────────── Schemas ─────────────────

class WholesalerCreate(BaseModel):
    name: str
    phone: Optional[str] = ""
    address: Optional[str] = ""
    note: Optional[str] = ""
    active: bool = True


class WholesalerResponse(BaseModel):
    id: int
    name: str
    phone: str = ""
    address: str = ""
    note: str = ""
    active: bool = True
    model_config = ConfigDict(from_attributes=True)


class WholesalerPickupCreate(BaseModel):
    wholesaler_id: int
    pickup_date: Optional[datetime] = None
    weight_baht: float = Field(0.0, ge=0)        # ทองรูปพรรณที่ได้กลับ (บาท)
    weight_gram: float = 0.0
    bar_used_baht: float = 0.0
    making_fee: float = Field(0.0, ge=0)          # ค่ากำเหน็จ ห้ามติดลบ
    remark: Optional[str] = ""
    # 🪙 แท่งจากตู้ที่เอาไปแลก (ขนาด × จำนวน) → ตัดสต๊อก และคำนวณ bar_used_baht ให้อัตโนมัติ
    #    ไม่ส่ง = แบบเดิม (กรอก bar_used_baht เอง ไม่ตัดสต๊อก)
    bar_lines: Optional[List[BarLineIn]] = None
    # 🟡 จ่ายด้วยทองแท่ง 99.99% ในมือ (กรัม) — แท่งละ 1,000 ก.
    fine_gram_used: float = Field(0.0, ge=0)
    # 🔁 แท่ง 96.5% ที่ร้านส่งให้กลับมา → เข้าตู้
    received_lines: Optional[List[BarLineIn]] = None


class WholesalerPickupUpdate(BaseModel):
    wholesaler_id: Optional[int] = None
    pickup_date: Optional[datetime] = None
    weight_baht: Optional[float] = None
    weight_gram: Optional[float] = None
    bar_used_baht: Optional[float] = None
    making_fee: Optional[float] = Field(None, ge=0)
    remark: Optional[str] = None
    bar_lines: Optional[List[BarLineIn]] = None   # ส่งมา = เปลี่ยนแท่งที่ใช้แลก
    fine_gram_used: Optional[float] = Field(None, ge=0)
    received_lines: Optional[List[BarLineIn]] = None   # ส่งมา = เปลี่ยนแท่งที่ได้กลับ


class BarItemOut(BaseModel):
    size_id: Optional[int] = None
    label: str
    qty: int
    weight_gram: float
    weight_gram_each: float
    in_stock: bool
    source: Optional[str] = None


class WholesalerPickupResponse(BaseModel):
    id: int
    wholesaler_id: int
    wholesaler_name: str
    pickup_date: datetime
    weight_baht: float
    weight_gram: float
    bar_used_baht: float
    making_fee: float
    remark: str = ""
    bar_items: List[BarItemOut] = []   # [] = รายการเก่าก่อนแยกขนาด (ไม่ได้ตัดสต๊อก)
    fine_gram_used: float = 0.0
    received_items: List[BarItemOut] = []
    # ⚖️ เทียบเนื้อทองเป็นกรัม 96.5%: จ่ายไป vs ได้กลับ
    given_965_gram: float = 0.0
    received_965_gram: float = 0.0
    diff_965_gram: float = 0.0
    model_config = ConfigDict(from_attributes=True)


class WholesalerSummaryItem(BaseModel):
    wholesaler_id: int
    wholesaler_name: str
    count: int
    weight_baht_sum: float
    bar_used_baht_sum: float
    making_fee_sum: float
    fine_gram_used_sum: float = 0.0
    last_pickup_date: Optional[datetime] = None


# ───────────────── Helpers ─────────────────

def _period_start(period: str) -> Optional[datetime]:
    """คืน UTC naive datetime เป็นจุดเริ่มต้นของช่วง โดยอิงเวลา Bangkok"""
    now_bkk = datetime.now(BKK_TZ)
    if period == "day":
        start_bkk = now_bkk.replace(hour=0, minute=0, second=0, microsecond=0)
    elif period == "week":
        start_bkk = start_of_week(now_bkk).replace(   # สัปดาห์ร้าน อาทิตย์–เสาร์
            hour=0, minute=0, second=0, microsecond=0
        )
    elif period == "month":
        start_bkk = now_bkk.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    elif period == "all":
        return None
    else:
        raise HTTPException(status_code=400, detail="period ต้องเป็น day/week/month/all")
    return start_bkk.astimezone(timezone.utc).replace(tzinfo=None)


def _to_response(p: WholesalerPickup, items: Optional[list] = None) -> dict:
    items = items or []
    given = [i for i in items if i.get("source") != "wholesaler_in"]
    received = [i for i in items if i.get("source") == "wholesaler_in"]
    fine = p.fine_gram_used or 0.0
    given_965 = sum(i["weight_gram"] for i in given) + fine * FINE_TO_965
    if not given and (p.bar_used_baht or 0) > 0:          # รายการเก่าก่อนแยกขนาด
        given_965 += (p.bar_used_baht or 0) * 15.244
    received_965 = (p.weight_gram or 0.0) + sum(i["weight_gram"] for i in received)
    return {
        "bar_items": given,
        "received_items": received,
        "fine_gram_used": fine,
        "given_965_gram": round(given_965, 3),
        "received_965_gram": round(received_965, 3),
        "diff_965_gram": round(received_965 - given_965, 3),
        "id": p.id,
        "wholesaler_id": p.wholesaler_id,
        "wholesaler_name": p.wholesaler.name if p.wholesaler else "",
        "pickup_date": p.pickup_date,
        "weight_baht": p.weight_baht,
        "weight_gram": p.weight_gram or 0.0,
        "bar_used_baht": p.bar_used_baht or 0.0,
        "making_fee": p.making_fee or 0.0,
        "remark": p.remark or "",
    }


# ───────────────── Wholesaler CRUD ─────────────────

@router.post("/wholesalers/create", response_model=WholesalerResponse)
def create_wholesaler(data: WholesalerCreate, db: Session = Depends(get_db)):
    if not data.name.strip():
        raise HTTPException(status_code=400, detail="ต้องระบุชื่อร้าน")
    obj = Wholesaler(**data.model_dump())
    db.add(obj)
    db.commit()
    db.refresh(obj)
    return obj


@router.get("/wholesalers/list", response_model=List[WholesalerResponse])
def list_wholesalers(
    active_only: bool = Query(True),
    db: Session = Depends(get_db),
):
    q = db.query(Wholesaler)
    if active_only:
        q = q.filter(Wholesaler.active == True)  # noqa: E712
    return q.order_by(asc(Wholesaler.name)).all()


@router.put("/wholesalers/update/{id}", response_model=WholesalerResponse)
def update_wholesaler(id: int, data: WholesalerCreate, db: Session = Depends(get_db)):
    obj = db.query(Wholesaler).filter(Wholesaler.id == id).first()
    if obj is None:
        raise HTTPException(status_code=404, detail="ไม่พบร้านส่ง")
    for k, v in data.model_dump().items():
        setattr(obj, k, v)
    db.commit()
    db.refresh(obj)
    return obj


@router.delete("/wholesalers/delete/{id}")
def delete_wholesaler(id: int, db: Session = Depends(get_db)):
    obj = db.query(Wholesaler).filter(Wholesaler.id == id).first()
    if obj is None:
        raise HTTPException(status_code=404, detail="ไม่พบร้านส่ง")
    has_pickups = db.query(WholesalerPickup).filter(
        WholesalerPickup.wholesaler_id == id
    ).first() is not None
    if has_pickups:
        # ไม่ลบจริง — ปิดการใช้งานแทน เพื่อไม่ให้ข้อมูลประวัติเสีย
        obj.active = False
        db.commit()
        return {"status": "deactivated", "reason": "มีประวัติการหยิบทองอยู่"}
    db.delete(obj)
    db.commit()
    return {"status": "deleted"}


def _check_hand(db: Session, fine_gram: float, pickup_id: Optional[int]) -> None:
    """จ่ายด้วย 99.99% → ต้องมีในมือพอ (ลงยอดยกมาในหน้าพอร์ตก่อน)"""
    if not fine_gram or fine_gram <= 0:
        return
    have = hand_9999_balance(db, exclude_pickup_id=pickup_id)
    if fine_gram > have + 1e-6:
        raise HTTPException(status_code=400, detail=(
            f"ทอง 99.99% ในมือไม่พอ: มี {have:,.2f} ก. ต้องใช้ {fine_gram:,.2f} ก. "
            "(ลงยอดยกมาที่หน้าพอร์ต → ปรับยอด → 99.99% ในมือ หรือเบิกจากพอร์ต 99.99% ก่อน)"))


# ───────────────── Pickup CRUD ─────────────────

@router.post("/wholesaler-pickup/create", response_model=WholesalerPickupResponse)
def create_pickup(data: WholesalerPickupCreate, db: Session = Depends(get_db)):
    ws = db.query(Wholesaler).filter(Wholesaler.id == data.wholesaler_id).first()
    if ws is None:
        raise HTTPException(status_code=404, detail="ไม่พบร้านส่ง")
    gives = bool(data.bar_lines) or data.fine_gram_used > 0 or data.bar_used_baht > 0
    receives = data.weight_baht > 0 or bool(data.received_lines)
    if not gives and not receives:
        raise HTTPException(status_code=400, detail="ต้องมีทองที่ฝาก/จ่ายไป หรือทองที่หยิบกลับ อย่างน้อย 1 อย่าง")
    _check_hand(db, data.fine_gram_used, None)
    payload = data.model_dump(exclude={"bar_lines", "received_lines"})
    if payload.get("pickup_date") is None:
        payload["pickup_date"] = datetime.now(timezone.utc)
    obj = WholesalerPickup(**payload)
    db.add(obj)
    db.flush()
    if data.bar_lines is not None:
        apply_pickup_lines(db, obj, data.bar_lines)   # ตัดสต๊อกตามขนาด
    if data.received_lines:
        apply_pickup_received_lines(db, obj, data.received_lines)   # แท่งที่ได้กลับ → เข้าตู้
    db.commit()
    db.refresh(obj)
    return _to_response(obj, items_for_pickups(db, [obj.id]).get(obj.id))


@router.get("/wholesaler-pickup/list", response_model=List[WholesalerPickupResponse])
def list_pickups(
    period: Literal["day", "week", "month", "all"] = Query("month"),
    wholesaler_id: Optional[int] = Query(None),
    sort_order: Literal["asc", "desc"] = Query("desc"),
    db: Session = Depends(get_db),
):
    q = db.query(WholesalerPickup).options(joinedload(WholesalerPickup.wholesaler))
    start = _period_start(period)
    if start is not None:
        q = q.filter(WholesalerPickup.pickup_date >= start)
    if wholesaler_id is not None:
        q = q.filter(WholesalerPickup.wholesaler_id == wholesaler_id)
    order = desc if sort_order == "desc" else asc
    rows = q.order_by(order(WholesalerPickup.pickup_date)).all()
    items = items_for_pickups(db, [r.id for r in rows])
    return [_to_response(r, items.get(r.id)) for r in rows]


@router.put("/wholesaler-pickup/update/{id}", response_model=WholesalerPickupResponse)
def update_pickup(id: int, data: WholesalerPickupUpdate, db: Session = Depends(get_db)):
    obj = db.query(WholesalerPickup).filter(WholesalerPickup.id == id).first()
    if obj is None:
        raise HTTPException(status_code=404, detail="ไม่พบรายการ")
    update = data.model_dump(exclude_unset=True, exclude={"bar_lines", "received_lines"})
    if update.get("fine_gram_used") is not None:
        _check_hand(db, update["fine_gram_used"], obj.id)
    old_items = [i for i in items_for_pickups(db, [obj.id]).get(obj.id, []) if i.get("source") != "wholesaler_in"]
    if old_items or data.bar_lines is not None:
        update.pop("bar_used_baht", None)   # คำนวณจากแท่งเท่านั้น
    for k, v in update.items():
        setattr(obj, k, v)
    if data.bar_lines is not None:
        apply_pickup_lines(db, obj, data.bar_lines)
    elif old_items and "pickup_date" in update:
        # ย้ายวันที่ของรายการแท่งตามวันที่หยิบ
        apply_pickup_lines(db, obj, [BarLineIn(size_id=i["size_id"], qty=i["qty"]) for i in old_items])
    if data.received_lines is not None:
        apply_pickup_received_lines(db, obj, data.received_lines)
    db.commit()
    db.refresh(obj)
    return _to_response(obj, items_for_pickups(db, [obj.id]).get(obj.id))


@router.delete("/wholesaler-pickup/delete/{id}")
def delete_pickup(id: int, db: Session = Depends(get_db)):
    obj = db.query(WholesalerPickup).filter(WholesalerPickup.id == id).first()
    if obj is None:
        raise HTTPException(status_code=404, detail="ไม่พบรายการ")
    remove_pickup_moves(db, obj)   # คืนแท่งเข้าสต๊อก
    db.delete(obj)
    db.commit()
    return {"status": "deleted"}


# ───────────────── ทองฝากคงเหลือที่ร้านส่ง ─────────────────

@router.get("/wholesaler-pickup/balances")
def deposit_balances(db: Session = Depends(get_db)):
    """ทองฝากคงเหลือแต่ละร้าน (ทั้งหมด ไม่กรองช่วงเวลา) เป็นกรัม 96.5%

    + = ร้านส่งยังติดทองร้านเรา (หยิบได้อีก) / − = หยิบเกินที่ฝาก
    """
    rows = db.query(WholesalerPickup).options(joinedload(WholesalerPickup.wholesaler)).all()
    items = items_for_pickups(db, [r.id for r in rows])
    out: dict = {}
    for r in rows:
        resp = _to_response(r, items.get(r.id))
        b = out.setdefault(r.wholesaler_id, {
            "wholesaler_id": r.wholesaler_id,
            "wholesaler_name": r.wholesaler.name if r.wholesaler else "",
            "given_965_gram": 0.0, "received_965_gram": 0.0, "making_fee_sum": 0.0,
        })
        b["given_965_gram"] += resp["given_965_gram"]
        b["received_965_gram"] += resp["received_965_gram"]
        b["making_fee_sum"] += r.making_fee or 0.0
    for b in out.values():
        b["balance_965_gram"] = round(b["given_965_gram"] - b["received_965_gram"], 3)
        b["balance_965_baht"] = round(b["balance_965_gram"] / 15.2, 4)   # เทียบบาทรูปพรรณ
        b["given_965_gram"] = round(b["given_965_gram"], 3)
        b["received_965_gram"] = round(b["received_965_gram"], 3)
    return sorted(out.values(), key=lambda x: -x["balance_965_gram"])


# ───────────────── ⚡ แนะนำแท่งที่ควรรับคืนให้สต๊อกครบเป้าหมาย ─────────────────

@router.get("/wholesaler-pickup/suggest-refill")
def suggest_refill_for(wholesaler_id: int = Query(...), db: Session = Depends(get_db)):
    """คำนวณแท่ง 96.5% ที่ควรรับคืนจากร้านส่งนี้ ให้แต่ละขนาดครบยอดเป้าหมาย (target_qty)

    ไม่เกินทองฝากคงเหลือของร้าน — ไม่บันทึกอะไร แค่แนะนำให้หน้าฟอร์มกรอก
    """
    if db.query(Wholesaler).filter(Wholesaler.id == wholesaler_id).first() is None:
        raise HTTPException(status_code=404, detail="ไม่พบร้านส่ง")
    bal = next((b["balance_965_gram"] for b in deposit_balances(db)
                if b["wholesaler_id"] == wholesaler_id), 0.0)
    return suggest_refill(db, bal)


# ───────────────── Deposit aging (ทองฝากค้างนาน) ─────────────────

class DepositAgingItem(BaseModel):
    wholesaler_id: int
    wholesaler_name: str
    balance_965_gram: float
    oldest_unmatched_date: datetime
    days_outstanding: int
    bucket: Literal["fresh", "watch", "overdue"]


@router.get("/wholesaler-pickup/deposit-aging", response_model=List[DepositAgingItem])
def deposit_aging(db: Session = Depends(get_db)):
    """ทองฝากค้างนานแต่ละร้าน — ใช้วิธี FIFO จับคู่ฝาก/หยิบตามลำดับเวลา

    - bucket: <30 วัน = fresh, 30–59 = watch, >=60 = overdue
    - ร้านที่ balance <= 0 (ไม่ค้าง) จะไม่รวมในผลลัพธ์
    """
    rows = (db.query(WholesalerPickup)
              .options(joinedload(WholesalerPickup.wholesaler))
              .order_by(asc(WholesalerPickup.pickup_date))
              .all())
    items = items_for_pickups(db, [r.id for r in rows])

    # จัดกลุ่ม pickup ตามร้าน (เรียงเก่า→ใหม่อยู่แล้ว)
    by_ws: dict = {}
    for r in rows:
        by_ws.setdefault(r.wholesaler_id, []).append(r)

    now_utc = datetime.now(timezone.utc).replace(tzinfo=None)   # เทียบกับวันที่แบบ naive ที่เก็บไว้
    out: List[dict] = []
    for ws_id, pickups in by_ws.items():
        deposits: List[tuple] = []   # (date, deposit_965)
        total_withdraw = 0.0
        total_deposit = 0.0
        ws_name = pickups[0].wholesaler.name if pickups[0].wholesaler else ""
        for p in pickups:
            its = items.get(p.id, [])
            given = [i for i in its if i.get("source") != "wholesaler_in"]
            received = [i for i in its if i.get("source") == "wholesaler_in"]
            fine = p.fine_gram_used or 0.0
            dep = sum(i["weight_gram"] for i in given) + fine * FINE_TO_965
            if not given and (p.bar_used_baht or 0) > 0:        # รายการเก่าก่อนแยกขนาด
                dep += (p.bar_used_baht or 0) * 15.244
            wd = (p.weight_gram or 0.0) + sum(i["weight_gram"] for i in received)
            total_deposit += dep
            total_withdraw += wd
            if dep > 0:
                deposits.append((p.pickup_date, dep))

        balance = total_deposit - total_withdraw
        if balance <= 0:
            continue   # ไม่ติดค้าง → ไม่ต้องแสดง

        # FIFO: หักฝากเก่าสุดก่อน จนกว่า withdrawal จะหมด
        remaining = total_withdraw
        oldest_unmatched: Optional[datetime] = None
        for d_date, d_amt in deposits:
            if d_amt <= remaining:
                remaining -= d_amt
            else:
                oldest_unmatched = d_date
                break

        if oldest_unmatched is None:
            continue   # ไม่น่าเกิดถ้า balance > 0 แต่กันเหนียวไว้

        days = (now_utc - oldest_unmatched).days
        if days < 30:
            bucket = "fresh"
        elif days < 60:
            bucket = "watch"
        else:
            bucket = "overdue"

        out.append({
            "wholesaler_id": ws_id,
            "wholesaler_name": ws_name,
            "balance_965_gram": round(balance, 3),
            "oldest_unmatched_date": oldest_unmatched,
            "days_outstanding": days,
            "bucket": bucket,
        })

    out.sort(key=lambda x: -x["days_outstanding"])
    return out


# ───────────────── Summary ─────────────────

@router.get("/wholesaler-pickup/summary", response_model=List[WholesalerSummaryItem])
def summary_by_wholesaler(
    period: Literal["day", "week", "month", "all"] = Query("month"),
    db: Session = Depends(get_db),
):
    """สรุปต่อร้าน สำหรับแสดงตาราง pivot รายร้านในหน้ารายการ"""
    q = (
        db.query(
            WholesalerPickup.wholesaler_id,
            Wholesaler.name,
            func.count(WholesalerPickup.id).label("count"),
            func.coalesce(func.sum(WholesalerPickup.weight_baht), 0.0).label("weight_baht_sum"),
            func.coalesce(func.sum(WholesalerPickup.bar_used_baht), 0.0).label("bar_used_baht_sum"),
            func.coalesce(func.sum(WholesalerPickup.making_fee), 0.0).label("making_fee_sum"),
            func.coalesce(func.sum(WholesalerPickup.fine_gram_used), 0.0).label("fine_gram_used_sum"),
            func.max(WholesalerPickup.pickup_date).label("last_pickup_date"),
        )
        .join(Wholesaler, Wholesaler.id == WholesalerPickup.wholesaler_id)
    )
    start = _period_start(period)
    if start is not None:
        q = q.filter(WholesalerPickup.pickup_date >= start)
    rows = (
        q.group_by(WholesalerPickup.wholesaler_id, Wholesaler.name)
        .order_by(desc("weight_baht_sum"))
        .all()
    )
    return [
        WholesalerSummaryItem(
            wholesaler_id=r.wholesaler_id,
            wholesaler_name=r.name,
            count=r.count,
            weight_baht_sum=float(r.weight_baht_sum or 0),
            bar_used_baht_sum=float(r.bar_used_baht_sum or 0),
            making_fee_sum=float(r.making_fee_sum or 0),
            fine_gram_used_sum=float(r.fine_gram_used_sum or 0),
            last_pickup_date=r.last_pickup_date,
        )
        for r in rows
    ]
