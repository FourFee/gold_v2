# path: gold/backend/routers/web_port.py
"""
🌐 พอร์ตทองบนเว็บ (ร้านซื้อทองบนเว็บ แล้วเบิกเป็นแท่งเข้าตู้)

มี 2 พอร์ตแยกกัน:
  965  = บาททองคำ 96.5%  → นับเป็น "บาท"   (ซื้อ / ขาย / เบิกแท่งเข้าตู้ / ปรับยอด)
  9999 = ทอง 99.99%      → นับเป็น "กรัม"  (หลอมรูปพรรณเติมพอร์ต / ขาย / ปรับยอด)

ยอดพอร์ต = SUM(weight) — weight มีเครื่องหมาย: + เข้าพอร์ต / − ออกจากพอร์ต
"""
from datetime import datetime, timedelta, timezone
from typing import Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import asc, desc, func
from sqlalchemy.orm import Session

from database import get_db
from models import PortTx, WholesalerPickup
from schemas import PortTxIn
from routers.periods import start_of_week
from bar_stock_service import (apply_withdraw_lines, items_for_port,
                               remove_port_moves, stock_summary)

BKK_TZ = timezone(timedelta(hours=7))
ORNAMENT_PURITY = 0.965          # ทองรูปพรรณ 96.5% (ใช้คำนวณ % ได้เนื้อทองคืนจากการหลอม)

PORT_LABELS = {"965": "96.5% (บาท)", "9999": "99.99% (กรัม)", "9999h": "99.99% ในมือ (กรัม)"}
PORT_UNITS = {"965": "บาท", "9999": "กรัม", "9999h": "กรัม"}
FINE_BAR_GRAM = 1000.0
FINE_TO_965 = 0.9999 / 0.965   # 1 ก. 99.99% = 1.0362 ก. 96.5% ตามเนื้อทอง
TYPE_LABELS = {
    "buy": "ซื้อบนเว็บ",
    "sell": "ขายบนเว็บ",
    "withdraw": "เบิกแท่งเข้าตู้",
    "melt": "หลอมรูปพรรณเติมพอร์ต",
    "adjust": "ปรับยอด",
}
SIGN = {"buy": 1, "melt": 1, "sell": -1, "withdraw": -1}   # adjust ใช้เครื่องหมายที่ส่งมา

router = APIRouter(tags=["Web Port"])


def _period_start(period: str) -> Optional[datetime]:
    now_bkk = datetime.now(BKK_TZ)
    if period == "day":
        start = now_bkk.replace(hour=0, minute=0, second=0, microsecond=0)
    elif period == "week":
        start = start_of_week(now_bkk).replace(hour=0, minute=0, second=0, microsecond=0)   # สัปดาห์ร้าน อาทิตย์–เสาร์
    elif period == "month":
        start = now_bkk.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    elif period == "all":
        return None
    else:
        raise HTTPException(status_code=400, detail="period ต้องเป็น day/week/month/all")
    return start.astimezone(timezone.utc).replace(tzinfo=None)


def _row(t: PortTx, items: Optional[list] = None) -> dict:
    out = {
        "id": t.id, "date": t.date, "port": t.port, "port_label": PORT_LABELS.get(t.port, t.port),
        "unit": PORT_UNITS.get(t.port, ""), "type": t.type, "type_label": TYPE_LABELS.get(t.type, t.type),
        "weight": t.weight, "price_per_unit": t.price_per_unit, "amount": t.amount,
        "ornament_gram": t.ornament_gram, "ref_no": t.ref_no or "", "note": t.note or "",
        "items": items or [],
    }
    if t.type == "melt" and t.ornament_gram:
        # % ที่ได้คืน เทียบน้ำหนักรูปพรรณ และเทียบเนื้อทองตามทฤษฎี (96.5%)
        out["yield_pct"] = round(t.weight / t.ornament_gram * 100, 2)
        out["yield_vs_fine_pct"] = round(t.weight / (t.ornament_gram * ORNAMENT_PURITY) * 100, 2)
    return out


def _apply(db: Session, tx: PortTx, data: PortTxIn) -> None:
    """เติมค่าลง tx ตามประเภท (ต้อง flush ก่อนถ้าเป็นเบิกแท่ง เพื่อให้มี tx.id)"""
    tx.date = data.date or tx.date or datetime.now(timezone.utc)
    tx.port = data.port
    tx.type = data.type
    tx.price_per_unit = data.price_per_unit
    tx.ornament_gram = data.ornament_gram if data.type == "melt" else None
    tx.ref_no = data.ref_no or ""
    tx.note = data.note or ""
    if data.type == "withdraw" and data.port == "9999":
        _remove_lines_if_any(db, tx)
        tx.weight = -abs(float(data.weight))      # − พอร์ตเว็บ 99.99 → + ในมือ (นับใน hand_9999_balance)
    elif data.type == "withdraw":
        if tx.id is None:
            tx.weight = 0.0
            db.add(tx)
            db.flush()
        baht = apply_withdraw_lines(db, tx, data.lines)   # + ตู้ ตามขนาด
        tx.weight = -baht
    elif data.type == "adjust":
        _remove_lines_if_any(db, tx)
        tx.weight = float(data.weight)
    else:
        tx.weight = SIGN[data.type] * abs(float(data.weight))
    # ยอดเงิน + ราคาต่อหน่วย: กรอกยอดเงินรวม → ราคาต่อหน่วย = ยอดเงิน ÷ น้ำหนัก (คำนวณให้)
    #   (ถ้าส่งมาแค่ราคาต่อหน่วย ก็คำนวณยอดเงินให้แทน)
    w = abs(tx.weight or 0.0)
    if data.amount is not None:
        tx.amount = data.amount
        tx.price_per_unit = round(data.amount / w, 2) if w > 0 else data.price_per_unit
    elif data.price_per_unit is not None and data.type in ("buy", "sell"):
        tx.amount = round(w * data.price_per_unit, 2)
    else:
        tx.amount = None


def _remove_lines_if_any(db: Session, tx: PortTx) -> None:
    """แก้รายการเบิกแท่ง 96.5% เป็นประเภทอื่น → เอาแท่งที่เคยเพิ่มเข้าตู้ออก"""
    if tx.id is not None and tx.type == "withdraw" and tx.port == "965":
        remove_port_moves(db, tx)


def hand_9999_balance(db: Session, exclude_pickup_id: Optional[int] = None) -> float:
    """ทอง 99.99% ในมือ (กรัม) = ปรับยอด + เบิกจากพอร์ต 99.99 − ที่เอาไปแลกร้านส่ง"""
    adj = db.query(func.coalesce(func.sum(PortTx.weight), 0.0)).filter(PortTx.port == "9999h").scalar() or 0.0
    wd = db.query(func.coalesce(func.sum(PortTx.weight), 0.0)) \
           .filter(PortTx.port == "9999", PortTx.type == "withdraw").scalar() or 0.0
    q = db.query(func.coalesce(func.sum(WholesalerPickup.fine_gram_used), 0.0))
    if exclude_pickup_id is not None:
        q = q.filter(WholesalerPickup.id != exclude_pickup_id)
    used = q.scalar() or 0.0
    return round(adj - wd - used, 3)


@router.post("/web-port/create")
def create_tx(data: PortTxIn, db: Session = Depends(get_db)):
    tx = PortTx()
    _apply(db, tx, data)
    if tx.id is None:
        db.add(tx)
    db.commit()
    db.refresh(tx)
    return _row(tx, items_for_port(db, [tx.id]).get(tx.id))


@router.get("/web-port/list")
def list_tx(
    port: Optional[Literal["965", "9999"]] = Query(None),
    period: Literal["day", "week", "month", "all"] = Query("month"),
    type: Optional[str] = Query(None),
    limit: int = Query(500, ge=1, le=5000),
    db: Session = Depends(get_db),
):
    q = db.query(PortTx)
    if port:
        q = q.filter(PortTx.port == port)
    if type:
        q = q.filter(PortTx.type == type)
    start = _period_start(period)
    if start is not None:
        q = q.filter(PortTx.date >= start)
    rows = q.order_by(desc(PortTx.date), desc(PortTx.id)).limit(limit).all()
    items = items_for_port(db, [r.id for r in rows if r.type == "withdraw"])
    return [_row(r, items.get(r.id)) for r in rows]


@router.put("/web-port/update/{id}")
def update_tx(id: int, data: PortTxIn, db: Session = Depends(get_db)):
    tx = db.query(PortTx).filter(PortTx.id == id).first()
    if tx is None:
        raise HTTPException(status_code=404, detail="ไม่พบรายการ")
    if tx.type == "withdraw" and tx.port == "965" and not (data.type == "withdraw" and data.port == "965"):
        remove_port_moves(db, tx)   # เคยเบิกแท่ง 96.5% → เอาแท่งออกจากตู้ก่อน
    _apply(db, tx, data)
    db.commit()
    db.refresh(tx)
    return _row(tx, items_for_port(db, [tx.id]).get(tx.id))


@router.delete("/web-port/delete/{id}")
def delete_tx(id: int, db: Session = Depends(get_db)):
    tx = db.query(PortTx).filter(PortTx.id == id).first()
    if tx is None:
        raise HTTPException(status_code=404, detail="ไม่พบรายการ")
    if tx.type == "withdraw" and tx.port == "965":
        remove_port_moves(db, tx)   # เอาแท่งที่เบิกออกจากตู้
    if tx.type == "withdraw" and tx.port == "9999" or tx.port == "9999h":
        # ลบรายการที่ทำให้ 99.99% ในมือลดลง → ห้ามติดลบ (เคยเอาไปแลกร้านส่งแล้ว)
        after = hand_9999_balance(db) - (abs(tx.weight) if tx.type == "withdraw" else tx.weight)
        if after < -1e-6:
            raise HTTPException(status_code=400, detail=f"ลบไม่ได้: 99.99% ในมือจะติดลบ ({after:,.2f} ก.) เพราะทองนี้ถูกเอาไปแลกร้านส่งแล้ว")
    db.delete(tx)
    db.commit()
    return {"status": "deleted"}


def _avg_cost(db: Session, port: str) -> Optional[float]:
    """ต้นทุนเฉลี่ยต่อหน่วยของทองที่ซื้อมา (moving average) — นับเฉพาะทองที่รู้ราคา

    ซื้อที่มียอดเงิน → เพิ่มทั้งน้ำหนักและต้นทุน
    รายการออก (ขาย/เบิก/ปรับลด) → ลดน้ำหนักและต้นทุนตามราคาเฉลี่ย ณ ตอนนั้น
    รายการเข้าที่ไม่มีราคา (ยอดยกมา/หลอม) → ไม่นำมาคิดราคาเฉลี่ย
    """
    qty, cost = 0.0, 0.0
    for t in db.query(PortTx).filter(PortTx.port == port).order_by(asc(PortTx.date), asc(PortTx.id)).all():
        w = t.weight or 0.0
        if t.type == "buy" and t.amount:
            qty += w
            cost += t.amount
        elif w < 0 and qty > 0:
            out = min(-w, qty)
            cost -= cost / qty * out
            qty -= out
        if qty <= 1e-9:
            qty, cost = 0.0, 0.0
    return round(cost / qty, 2) if qty > 1e-9 else None


@router.get("/web-port/summary")
def summary(period: Literal["day", "week", "month", "all"] = Query("month"),
            db: Session = Depends(get_db)):
    """ยอดคงเหลือทั้ง 2 พอร์ต + ตู้ + ค้างส่ง และสรุปรายการในช่วงที่เลือก"""
    balances = dict(db.query(PortTx.port, func.coalesce(func.sum(PortTx.weight), 0.0))
                      .group_by(PortTx.port).all())

    start = _period_start(period)
    q = db.query(PortTx.port, PortTx.type,
                 func.coalesce(func.sum(PortTx.weight), 0.0),
                 func.coalesce(func.sum(PortTx.amount), 0.0),
                 func.count(PortTx.id))
    if start is not None:
        q = q.filter(PortTx.date >= start)
    period_rows = [
        {"port": p, "type": t, "type_label": TYPE_LABELS.get(t, t),
         "weight": round(w, 4), "amount": round(a, 2), "count": c}
        for p, t, w, a, c in q.group_by(PortTx.port, PortTx.type).all()
    ]

    cabinet = stock_summary(db)
    # 🏦 ทองที่ฝากไว้ที่ร้านส่ง (ยังเป็นของร้าน) — import ในฟังก์ชันกัน import วน
    from routers.wholesaler import deposit_balances
    deps = deposit_balances(db)
    deposit_gram = round(sum(d["balance_965_gram"] for d in deps), 3)
    deposit_shops = sum(1 for d in deps if abs(d["balance_965_gram"]) >= 0.5)
    pending = cabinet.get("pending_pickup") or {}
    port_965 = round(balances.get("965", 0.0), 4)
    h = hand_9999_balance(db)
    return {
        "port_965": {"balance_baht": port_965, "avg_cost_per_baht": _avg_cost(db, "965")},
        "port_9999": {"balance_gram": round(balances.get("9999", 0.0), 3),
                      "avg_cost_per_gram": _avg_cost(db, "9999")},
        "hand_9999": {"balance_gram": h,
                      "bars_1kg": round(h / FINE_BAR_GRAM, 3)},
        # ⚠️ ระบบค้างส่ง: บิลค้างรับตัดตู้ไปแล้วตั้งแต่ตอนขาย → ยอดตู้ = แท่งในตู้ − ที่ค้างส่ง (ติดลบได้)
        "cabinet_baht": cabinet["total_baht"],
        "pending_bills": pending.get("bills", 0),
        "pending_baht": pending.get("total_baht", 0.0),
        # ทองแท่ง 96.5% ที่เป็นของร้านจริง = พอร์ต + ตู้ (ตู้หักค้างส่งไว้แล้ว)
        "wholesaler_deposit": {"balance_965_gram": deposit_gram,
                               "balance_965_baht": round(deposit_gram / 15.244, 4),
                               "shops": deposit_shops},
        # ทอง 96.5% ของร้านสุทธิ = พอร์ต 96.5% + ตู้ (หักค้างส่งแล้ว) + ฝากไว้ที่ร้านส่ง
        "net_965_baht": round(port_965 + cabinet["total_baht"] + deposit_gram / 15.244, 4),
        # ทองทั้งหมดของร้าน (เทียบบาท 96.5% ตามเนื้อทอง) = สุทธิ 96.5% + พอร์ต 99.99% + 99.99% ในมือ
        "fine_9999_gram": round(balances.get("9999", 0.0) + h, 3),
        "net_all_baht": round(port_965 + cabinet["total_baht"] + deposit_gram / 15.244
                              + (balances.get("9999", 0.0) + h) * FINE_TO_965 / 15.244, 4),
        "period": period,
        "period_totals": period_rows,
    }
