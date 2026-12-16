# path: gold/backend/routers/bar_stock.py
# 📦 สต๊อกทองแท่งแยกตามขนาด: ดูยอดคงเหลือ, นับสต๊อก/ปรับยอด, ดูความเคลื่อนไหว

from datetime import date as date_cls, datetime, timedelta, timezone
from typing import Dict, Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy import desc, func
from sqlalchemy.orm import Session

from database import get_db
from models import BarGold, BarSize, BarStockMove, WholesalerPickup
from schemas import BarStockCount
from bar_stock_service import (SOURCE_LABELS, apply_recast, count_history, has_opening,
                               lock_stock_writes, remove_recast, stock_at, stock_by_size,
                               stock_summary)

BKK_TZ = timezone(timedelta(hours=7))

router = APIRouter(tags=["Bar Stock"])


def reserved_by_size(db: Session) -> Dict[int, int]:
    """แท่งที่ลูกค้าจ่ายเงินแล้วแต่ยังไม่มารับ {size_id: จำนวนแท่ง}

    บิลรอรับทองตัดสต๊อกไปตั้งแต่วันจ่ายเงิน แต่แท่งจริงยังวางอยู่ในตู้
    → ตอนนับสต๊อก ต้องบวกส่วนนี้กลับก่อนเทียบกับจำนวนที่นับได้
    """
    rows = (
        db.query(BarStockMove.size_id, func.coalesce(func.sum(BarStockMove.qty), 0))
        .join(BarGold, BarGold.id == BarStockMove.bar_gold_id)
        .filter(BarGold.pickup_status == "pending", BarStockMove.size_id.isnot(None))
        .group_by(BarStockMove.size_id)
        .all()
    )
    # บิลขายออก qty เป็นลบ → จำนวนที่จองไว้ = -qty
    return {sid: -int(qty) for sid, qty in rows if qty}


def summary_with_reserved(db: Session) -> dict:
    """stock_summary + จำนวนที่จองไว้ และจำนวนที่ควรมีในตู้ ของแต่ละขนาด"""
    out = stock_summary(db)
    reserved = reserved_by_size(db)
    for row in out["sizes"]:
        r = reserved.get(row["size_id"], 0)
        row["reserved"] = r
        row["on_shelf"] = row["qty"] + r
    return out


@router.get("/bar-stock/sizes")
def list_sizes(db: Session = Depends(get_db)):
    """ขนาดแท่งที่ใช้งาน (เรียงจากเล็กไปใหญ่) สำหรับหน้าฟอร์ม"""
    sizes = db.query(BarSize).filter(BarSize.active).order_by(BarSize.sort_order, BarSize.id).all()
    return [{"id": s.id, "code": s.code, "label": s.label,
             "weight_gram": s.weight_gram, "weight_baht": s.weight_baht,
             "enforce_stock": bool(s.enforce_stock),
             "min_qty": int(s.min_qty or 0), "target_qty": int(s.target_qty or 0)} for s in sizes]


class SizeLevelsIn(BaseModel):
    min_qty: int = Field(..., ge=0)
    target_qty: int = Field(..., ge=0)


@router.put("/bar-stock/sizes/{id}/levels")
def update_size_levels(id: int, data: SizeLevelsIn, db: Session = Depends(get_db)):
    """ตั้งระดับเตือนสต๊อกต่ำ (min_qty) และยอดเป้าหมายที่ควรเติม (target_qty) ของแต่ละขนาด"""
    if data.target_qty < data.min_qty:
        raise HTTPException(status_code=400, detail="target_qty ต้องมากกว่าหรือเท่ากับ min_qty")
    size = db.query(BarSize).filter(BarSize.id == id).first()
    if size is None:
        raise HTTPException(status_code=404, detail="ไม่พบขนาดแท่ง")
    size.min_qty = data.min_qty
    size.target_qty = data.target_qty
    db.commit()
    db.refresh(size)
    return {
        "id": size.id, "code": size.code, "label": size.label,
        "weight_gram": size.weight_gram, "weight_baht": size.weight_baht,
        "enforce_stock": bool(size.enforce_stock),
        "min_qty": int(size.min_qty or 0), "target_qty": int(size.target_qty or 0),
    }


@router.get("/bar-stock")
def get_stock(db: Session = Depends(get_db)):
    """ยอดคงเหลือแต่ละขนาด (ไม่รวมแท่ง 'อื่นๆ') + จำนวนที่จองไว้ให้ลูกค้ารอรับ"""
    return summary_with_reserved(db)


@router.post("/bar-stock/count")
def count_stock(data: BarStockCount, db: Session = Depends(get_db)):
    """บันทึกผลการนับแท่งจริงในตู้

    qty ที่ส่งมา = จำนวนแท่งที่วางอยู่ในตู้จริง "รวม" แท่งที่จองไว้ให้ลูกค้ารอรับ
    ระบบเทียบกับ (ยอดคงเหลือ + ที่จองไว้) จึงไม่ปรับยอดผิดเพราะแท่งค้างส่ง

    - ครั้งแรก = ยอดยกมา (opening) ทุกขนาดที่ส่งมา
    - ครั้งต่อไป = ปรับยอด (adjust) เฉพาะขนาดที่นับได้ไม่ตรงกับระบบ
    ส่งมาเฉพาะขนาดที่นับก็ได้ ขนาดที่ไม่ส่งจะไม่ถูกแตะ
    """
    lock_stock_writes(db)   # 🔒 นับพร้อมกับมีการขาย → อ่านยอดหลังอีกฝั่ง commit แล้ว
    sizes = {s.id: s for s in db.query(BarSize).all()}
    first = not has_opening(db)
    source = "opening" if first else "adjust"
    stock = stock_by_size(db)
    reserved = reserved_by_size(db)
    now = datetime.now(timezone.utc)

    changes = []
    seen = set()
    for c in data.counts:
        if c.size_id not in sizes:
            raise HTTPException(status_code=400, detail=f"ไม่พบขนาดแท่ง id={c.size_id}")
        if c.size_id in seen:
            raise HTTPException(status_code=400, detail=f"ส่งขนาด {sizes[c.size_id].label} ซ้ำ")
        seen.add(c.size_id)
        held = reserved.get(c.size_id, 0)
        expected_on_shelf = stock.get(c.size_id, 0) + held
        diff = c.qty - expected_on_shelf
        if diff == 0 and not first:
            continue
        db.add(BarStockMove(
            date=now, bar_gold_id=None, size_id=c.size_id, qty=diff,
            weight_gram=round(abs(diff) * sizes[c.size_id].weight_gram, 4),
            source=source, note=data.note,
        ))
        if diff != 0:
            ch = {"label": sizes[c.size_id].label, "system": expected_on_shelf,
                  "counted": c.qty, "diff": diff}
            if held:
                ch["reserved"] = held   # มีแท่งจองให้ลูกค้ารอรับ (รวมอยู่ใน system แล้ว)
            changes.append(ch)
    db.commit()
    return {"source": source, "changes": changes, "stock": summary_with_reserved(db)}


@router.get("/bar-stock/moves")
def list_moves(
    size_id: Optional[int] = Query(None, description="กรองตามขนาดแท่ง"),
    include_other: bool = Query(False, description="รวมรายการ 'อื่นๆ' ที่ไม่นับสต๊อก"),
    limit: int = Query(100, ge=1, le=1000),
    db: Session = Depends(get_db),
):
    """ความเคลื่อนไหวสต๊อกล่าสุด (ใหม่ → เก่า)"""
    q = db.query(BarStockMove)
    if size_id is not None:
        q = q.filter(BarStockMove.size_id == size_id)
    elif not include_other:
        q = q.filter(BarStockMove.size_id.isnot(None))
    moves = q.order_by(desc(BarStockMove.date), desc(BarStockMove.id)).limit(limit).all()

    sizes = {s.id: s.label for s in db.query(BarSize).all()}
    bill_ids = {m.bar_gold_id for m in moves if m.bar_gold_id}
    bills = {b.id: b for b in db.query(BarGold).filter(BarGold.id.in_(bill_ids)).all()} if bill_ids else {}
    pickup_ids = {m.wholesaler_pickup_id for m in moves if m.wholesaler_pickup_id}
    pickups = {p.id: p for p in db.query(WholesalerPickup).filter(WholesalerPickup.id.in_(pickup_ids)).all()} if pickup_ids else {}

    out = []
    for m in moves:
        bill = bills.get(m.bar_gold_id)
        pickup = pickups.get(m.wholesaler_pickup_id)
        customer = bill.customerName if bill else (
            f"ร้านส่ง: {pickup.wholesaler.name}" if pickup and pickup.wholesaler else None)
        out.append({
            "id": m.id,
            "date": m.date,
            "size_id": m.size_id,
            "label": sizes.get(m.size_id, "อื่นๆ"),
            "qty": m.qty,
            "weight_gram": m.weight_gram,
            "source": m.source,
            "source_label": SOURCE_LABELS.get(m.source, m.source),
            "bar_gold_id": m.bar_gold_id,
            "wholesaler_pickup_id": m.wholesaler_pickup_id,
            "customer": customer,
            "note": m.note,
        })
    return out


# ───────────────── 📊 ประวัติการนับสต๊อก ─────────────────

@router.get("/bar-stock/count-history")
def get_count_history(limit: int = Query(50, ge=1, le=500), db: Session = Depends(get_db)):
    """การนับแต่ละครั้ง (เฉพาะครั้งที่มีส่วนต่าง) + สรุปขาด/เกินสะสมรายขนาด"""
    return count_history(db, limit)


# ───────────────── 📈 สต๊อกย้อนหลัง ─────────────────

@router.get("/bar-stock/snapshot")
def get_snapshot(date: date_cls = Query(..., description="YYYY-MM-DD (เวลาไทย) — ยอด ณ สิ้นวัน"),
                 db: Session = Depends(get_db)):
    """ยอดคงเหลือแต่ละขนาด ณ สิ้นวันที่เลือก (คำนวณจากความเคลื่อนไหวทั้งหมด)"""
    end_bkk = datetime(date.year, date.month, date.day, tzinfo=BKK_TZ) + timedelta(days=1)
    until = end_bkk.astimezone(timezone.utc).replace(tzinfo=None)
    out = stock_at(db, until)
    out["date"] = date.isoformat()
    return out


# ───────────────── 🔄 แปลงขนาดแท่ง ─────────────────

class RecastIn(BaseModel):
    from_size_id: int
    from_qty: int = Field(..., gt=0, le=1000)
    to_size_id: int
    to_qty: int = Field(..., gt=0, le=10000)
    note: Optional[str] = None


@router.post("/bar-stock/recast")
def create_recast(data: RecastIn, db: Session = Depends(get_db)):
    """บันทึกการแปลงแท่ง เช่น หลอม 10 บาท × 1 → 1 บาท × 10 (ตัดต้นทาง เพิ่มปลายทาง)"""
    info = apply_recast(db, data.from_size_id, data.from_qty, data.to_size_id, data.to_qty,
                        datetime.now(timezone.utc), (data.note or "").strip() or None)
    db.commit()
    return {**info, "stock": summary_with_reserved(db)}


@router.get("/bar-stock/recast")
def list_recasts(limit: int = Query(50, ge=1, le=500), db: Session = Depends(get_db)):
    """ประวัติการแปลงแท่ง (ใหม่ → เก่า) — 1 รายการ = คู่ ตัดออก/เพิ่มเข้า"""
    sizes = {s.id: s.label for s in db.query(BarSize).all()}
    moves = (db.query(BarStockMove).filter(BarStockMove.source == "recast")
               .order_by(desc(BarStockMove.date), BarStockMove.id).all())
    groups: dict = {}
    for m in moves:
        key = (m.date.isoformat() if m.date else "", m.note or "")
        g = groups.get(key)
        if g is None:
            if len(groups) >= limit:
                continue
            g = groups[key] = {"id": m.id, "date": m.date, "note": m.note or "",
                               "from": None, "to": None}
        side = {"size_id": m.size_id, "label": sizes.get(m.size_id, "อื่นๆ"),
                "qty": abs(m.qty), "weight_gram": m.weight_gram}
        if m.qty < 0:
            g["from"] = side
        else:
            g["to"] = side
    return list(groups.values())


@router.delete("/bar-stock/recast/{move_id}")
def delete_recast(move_id: int, db: Session = Depends(get_db)):
    """ยกเลิกการแปลงแท่ง (คืนยอดทั้ง 2 ขนาด)"""
    remove_recast(db, move_id)
    db.commit()
    return {"status": "deleted", "stock": summary_with_reserved(db)}
