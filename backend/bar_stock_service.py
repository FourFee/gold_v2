# path: gold/backend/bar_stock_service.py
# 🪙 ที่เดียวสำหรับ "ขนาดทองแท่ง" และ "การตัด/เพิ่มสต๊อก" — ทุก router ทองแท่งเรียกใช้ไฟล์นี้

from collections import defaultdict
from typing import Dict, Iterable, List, Optional

from fastapi import HTTPException
from sqlalchemy import func, or_, text
from sqlalchemy.orm import Session

from models import BarGold, BarSize, BarStockMove, PortTx, WholesalerPickup

# ทองแท่ง 96.5%: 1 บาท = 15.244 กรัม
BAR_BAHT_TO_GRAM = 15.244

# ขนาดมาตรฐานที่ร้านนับสต๊อก (code, ชื่อ, กรัมต่อแท่ง, บาทต่อแท่ง)
# ใส่ได้อย่างใดอย่างหนึ่ง อีกค่าคำนวณให้
DEFAULT_SIZES = [
    ("g0_3", "0.3 กรัม", 0.3, None),
    ("g0_6", "0.6 กรัม", 0.6, None),
    ("g1", "1 กรัม", 1.0, None),
    ("s0_5", "ครึ่งสลึง", None, 0.125),
    ("s1", "1 สลึง", None, 0.25),
    ("s2", "2 สลึง", None, 0.5),
    ("b1", "1 บาท", None, 1.0),
    ("b2", "2 บาท", None, 2.0),
    ("b5", "5 บาท", None, 5.0),
    ("b10", "10 บาท", None, 10.0),
]

# mode ของบิลทองแท่ง → ทิศทางสต๊อก
#   "sell" = ลูกค้าขายให้ร้าน  → ร้านซื้อเข้า → สต๊อก +
#   "buy"  = ร้านขายให้ลูกค้า → ร้านขายออก → สต๊อก −
#   "exchange_to_ornament"     → แลกเป็นรูปพรรณ → สต๊อก −
SIGN_BY_MODE = {"sell": 1, "buy": -1, "exchange_to_ornament": -1}
SOURCE_BY_MODE = {"sell": "buy_in", "buy": "sell_out", "exchange_to_ornament": "exchange"}

SOURCE_LABELS = {
    "buy_in": "ซื้อเข้า",
    "sell_out": "ขายออก",
    "exchange": "แลกเป็นรูปพรรณ",
    "wholesaler": "แลกกับร้านส่ง",
    "web_withdraw": "เบิกจากพอร์ตเว็บ",
    "wholesaler_in": "รับแท่งจากร้านส่ง",
    "opening": "ยอดยกมา (นับครั้งแรก)",
    "adjust": "ปรับยอดจากการนับ",
    "recast": "แปลงขนาดแท่ง",
}


# แท่งเล็ก (0.3g ถึง 2 สลึง) ยอดเป็นแค่ประมาณ → ไม่บล็อกขายเกินสต๊อก แค่เตือน
SOFT_STOCK_CODES = ("g0_3", "g0_6", "g1", "s0_5", "s1", "s2")


def seed_sizes(db: Session) -> None:
    """ใส่ขนาดมาตรฐานที่ยังไม่มีในตาราง (รันซ้ำได้ ไม่สร้างซ้ำ)"""
    # 🛠️ migration: เพิ่มคอลัมน์ระดับเตือนสต๊อกต่ำถ้ายังไม่มี
    cols = {r[1] for r in db.execute(text("PRAGMA table_info(bar_size)")).fetchall()}
    for col in ("min_qty", "target_qty"):
        if col not in cols:
            db.execute(text(f"ALTER TABLE bar_size ADD COLUMN {col} INTEGER NOT NULL DEFAULT 0"))
            db.commit()
    existing = {s.code for s in db.query(BarSize.code).all()}
    added = False
    for order, (code, label, gram, baht) in enumerate(DEFAULT_SIZES, start=1):
        if code in existing:
            continue
        weight_gram = gram if gram is not None else round(baht * BAR_BAHT_TO_GRAM, 4)
        weight_baht = baht if baht is not None else round(gram / BAR_BAHT_TO_GRAM, 6)
        db.add(BarSize(code=code, label=label, weight_gram=weight_gram,
                       weight_baht=weight_baht, sort_order=order * 10, active=True,
                       enforce_stock=code not in SOFT_STOCK_CODES))
        added = True
    if added:
        db.commit()


# เจ้าของรายการเคลื่อนไหว: บิลทองแท่ง หรือ การหยิบทองจากร้านส่ง
OWNER_COLS = {"bar_gold": BarStockMove.bar_gold_id, "pickup": BarStockMove.wholesaler_pickup_id,
              "port": BarStockMove.port_tx_id}


def stock_by_size(db: Session, exclude_bar_gold_id: Optional[int] = None,
                  exclude: Optional[tuple] = None) -> Dict[int, int]:
    """จำนวนแท่งคงเหลือแต่ละขนาด {size_id: qty} (ไม่รวม 'อื่นๆ')

    exclude=("bar_gold"|"pickup", id) → ไม่นับรายการของเจ้าของนั้น (ใช้ตอนแก้/ลบ)
    """
    if exclude_bar_gold_id is not None:
        exclude = ("bar_gold", exclude_bar_gold_id)
    q = db.query(BarStockMove.size_id, func.coalesce(func.sum(BarStockMove.qty), 0)) \
          .filter(BarStockMove.size_id.isnot(None))
    if exclude is not None and exclude[1] is not None:
        col = OWNER_COLS[exclude[0]]
        q = q.filter(or_(col.is_(None), col != exclude[1]))
    return {sid: int(qty) for sid, qty in q.group_by(BarStockMove.size_id).all()}


def has_opening(db: Session) -> bool:
    """นับสต๊อกครั้งแรก (ยอดยกมา) แล้วหรือยัง — ก่อนนับจะไม่บล็อกการขายเกินสต๊อก"""
    return db.query(BarStockMove.id).filter(BarStockMove.source == "opening").first() is not None


def _sizes(db: Session) -> Dict[int, BarSize]:
    return {s.id: s for s in db.query(BarSize).all()}


def lock_stock_writes(db: Session) -> None:
    """จองสิทธิ์เขียนฐานข้อมูล (SQLite RESERVED lock) ก่อนอ่านยอดสต๊อกเพื่อตัดสินใจ

    กัน 2 เครื่องขายแท่งสุดท้ายพร้อมกันแล้วผ่านการเช็กทั้งคู่:
    เครื่องที่ 2 จะรอจนเครื่องแรก commit แล้วค่อยอ่านยอดล่าสุด
    (เขียนค่าเดิมทับ 1 แถว ไม่เปลี่ยนข้อมูล และไม่ผ่าน ORM จึงไม่ลง audit)
    """
    if db.get_bind().dialect.name == "sqlite":
        db.execute(text("UPDATE bar_size SET sort_order = sort_order "
                        "WHERE id = (SELECT MIN(id) FROM bar_size)"))


def _check_not_negative(db: Session, sizes: Dict[int, BarSize],
                        new_delta: Dict[int, int], bill_id: Optional[int],
                        owner: str = "bar_gold", allow_oversell: bool = False) -> None:
    """ห้ามทำให้สต๊อกขนาดไหนติดลบ (เฉพาะหลังนับยอดยกมาแล้ว)

    allow_oversell=True → ข้ามทั้งหมด (บิลลูกค้าจ่ายก่อน รอรับทอง: ยอดติดลบ = ทองที่ค้างลูกค้า)
    """
    lock_stock_writes(db)   # 🔒 กันขายพร้อมกัน 2 เครื่อง — ล็อกก่อนอ่านยอด
    if allow_oversell or not has_opening(db):
        return
    before = stock_by_size(db)
    base = stock_by_size(db, exclude=(owner, bill_id)) if bill_id else before
    problems = []
    for sid in set(before) | set(new_delta):
        if sid not in sizes or not sizes[sid].enforce_stock:
            continue   # แท่งเล็ก: ขายเกินได้ (หน้าเว็บเตือนเอง)
        after = base.get(sid, 0) + new_delta.get(sid, 0)
        # บล็อกเฉพาะกรณีที่การกระทำนี้ทำให้ติดลบ/ติดลบมากขึ้น
        if after < 0 and after < before.get(sid, 0):
            have = base.get(sid, 0)
            need = -new_delta.get(sid, 0)
            problems.append(f"{sizes[sid].label} มี {have} แท่ง" + (f" ต้องการ {need} แท่ง" if need > 0 else ""))
    if problems:
        raise HTTPException(status_code=400, detail="สต๊อกไม่พอ: " + ", ".join(problems))


def _delete_moves(db: Session, owner_id: int, owner: str = "bar_gold", source: Optional[str] = None) -> None:
    q = db.query(BarStockMove).filter(OWNER_COLS[owner] == owner_id)
    if source is not None:
        q = q.filter(BarStockMove.source == source)
    for m in q.all():
        db.delete(m)
    db.flush()


def apply_lines(db: Session, bill: BarGold, lines: Iterable, allow_other: bool = True,
                allow_oversell: bool = False) -> None:
    """บันทึกรายการแท่งของบิล (แทนของเดิมทั้งหมด) และคำนวณ weightBaht / weightGram ของบิลใหม่

    lines: รายการที่มี size_id (None = อื่นๆ), qty, weight_gram (กรัมต่อแท่ง ใช้กับ อื่นๆ)
    ต้องเรียกหลัง db.flush() เพื่อให้ bill.id มีค่าแล้ว — ฟังก์ชันนี้ไม่ commit
    """
    lines = list(lines)
    if not lines:
        raise HTTPException(status_code=400, detail="ต้องมีรายการทองแท่งอย่างน้อย 1 รายการ")
    if bill.mode not in SIGN_BY_MODE:
        raise HTTPException(status_code=400, detail=f"mode ไม่ถูกต้อง: {bill.mode}")

    sizes = _sizes(db)
    sign = SIGN_BY_MODE[bill.mode]
    source = SOURCE_BY_MODE[bill.mode]

    new_delta: Dict[int, int] = defaultdict(int)
    for ln in lines:
        if ln.size_id is None:
            if not allow_other:
                raise HTTPException(status_code=400, detail="รายการนี้ต้องเลือกขนาดแท่งมาตรฐาน (ไม่รับ 'อื่นๆ')")
            continue
        size = sizes.get(ln.size_id)
        if size is None:
            raise HTTPException(status_code=400, detail=f"ไม่พบขนาดแท่ง id={ln.size_id}")
        new_delta[ln.size_id] += sign * ln.qty

    _check_not_negative(db, sizes, new_delta, bill.id, allow_oversell=allow_oversell)

    # ลบรายการเดิมของบิลนี้ แล้วสร้างใหม่ (ลบทีละแถวเพื่อให้ audit log บันทึกได้)
    _delete_moves(db, bill.id)

    total_gram = 0.0
    for ln in lines:
        if ln.size_id is None:
            gram = float(ln.weight_gram) * ln.qty
            db.add(BarStockMove(date=bill.date, bar_gold_id=bill.id, size_id=None,
                                qty=sign * ln.qty, weight_gram=round(gram, 4),
                                source=source, note="อื่นๆ (ไม่นับสต๊อก)"))
        else:
            gram = sizes[ln.size_id].weight_gram * ln.qty
            db.add(BarStockMove(date=bill.date, bar_gold_id=bill.id, size_id=ln.size_id,
                                qty=sign * ln.qty, weight_gram=round(gram, 4), source=source))
        total_gram += gram

    bill.weightGram = round(total_gram, 3)
    bill.weightBaht = round(total_gram / BAR_BAHT_TO_GRAM, 4)


def remove_bill_moves(db: Session, bill: BarGold, allow_oversell: bool = False) -> None:
    """ลบรายการแท่งของบิล (ใช้ตอนลบบิล) — เช็กก่อนว่าไม่ทำให้สต๊อกติดลบ"""
    _check_not_negative(db, _sizes(db), {}, bill.id, allow_oversell=allow_oversell)
    _delete_moves(db, bill.id)


# ── หยิบทองจากร้านส่ง: เอาแท่งจากตู้ไปแลกทองรูปพรรณ (ตัดสต๊อก) ──────────────
def apply_pickup_lines(db: Session, pickup: WholesalerPickup, lines: Iterable) -> None:
    """บันทึกแท่งที่เอาไปแลกกับร้านส่ง (แทนของเดิม) + คำนวณ bar_used_baht ใหม่

    รับเฉพาะขนาดมาตรฐาน (ไม่รับ "อื่นๆ") — ต้องเรียกหลัง db.flush() ให้ pickup.id มีค่า
    """
    lines = list(lines)
    sizes = _sizes(db)
    new_delta: Dict[int, int] = defaultdict(int)
    for ln in lines:
        if ln.size_id is None:
            raise HTTPException(status_code=400, detail="แท่งที่เอาไปแลกต้องเป็นขนาดมาตรฐาน (ไม่รับ 'อื่นๆ')")
        if ln.size_id not in sizes:
            raise HTTPException(status_code=400, detail=f"ไม่พบขนาดแท่ง id={ln.size_id}")
        new_delta[ln.size_id] -= ln.qty

    _check_not_negative(db, sizes, new_delta, pickup.id, owner="pickup")
    _delete_moves(db, pickup.id, owner="pickup", source="wholesaler")   # เฉพาะแท่งที่จ่ายออก

    total_gram = 0.0
    for ln in lines:
        gram = sizes[ln.size_id].weight_gram * ln.qty
        db.add(BarStockMove(date=pickup.pickup_date, wholesaler_pickup_id=pickup.id, size_id=ln.size_id,
                            qty=-ln.qty, weight_gram=round(gram, 4), source="wholesaler"))
        total_gram += gram
    pickup.bar_used_baht = round(total_gram / BAR_BAHT_TO_GRAM, 4)


def _received_by_size(db: Session, pickup_id: int) -> Dict[int, int]:
    out: Dict[int, int] = defaultdict(int)
    for m in db.query(BarStockMove).filter(BarStockMove.wholesaler_pickup_id == pickup_id,
                                           BarStockMove.source == "wholesaler_in").all():
        if m.size_id is not None:
            out[m.size_id] += m.qty
    return out


def _check_can_take_back(db: Session, sizes: Dict[int, BarSize], take_back: Dict[int, int]) -> None:
    """ลด/ลบแท่งที่เคยรับเข้าตู้ → ต้องยังมีแท่งเหลือในตู้ให้เอาออก"""
    if not has_opening(db):
        return
    stock = stock_by_size(db)
    problems = [f"{sizes[sid].label} ในตู้เหลือ {stock.get(sid, 0)} แท่ง (ต้องเอาออก {n})"
                for sid, n in take_back.items()
                if n > 0 and sid in sizes and sizes[sid].enforce_stock and stock.get(sid, 0) - n < 0]
    if problems:
        raise HTTPException(status_code=400, detail="แท่งที่รับมาถูกขาย/ใช้ไปแล้ว: " + ", ".join(problems))


def apply_pickup_received_lines(db: Session, pickup: WholesalerPickup, lines: Iterable) -> float:
    """แท่ง 96.5% ที่ร้านส่งให้กลับมา → เข้าตู้ตามขนาด (แทนของเดิม) คืนน้ำหนักรวม (กรัม)"""
    lines = list(lines)
    sizes = _sizes(db)
    new: Dict[int, int] = defaultdict(int)
    for ln in lines:
        if ln.size_id is None or ln.size_id not in sizes:
            raise HTTPException(status_code=400, detail="แท่งที่รับกลับต้องเป็นขนาดมาตรฐาน")
        new[ln.size_id] += ln.qty
    old = _received_by_size(db, pickup.id)
    _check_can_take_back(db, sizes, {sid: old[sid] - new.get(sid, 0) for sid in old})
    _delete_moves(db, pickup.id, owner="pickup", source="wholesaler_in")
    total_gram = 0.0
    for sid, qty in new.items():
        gram = sizes[sid].weight_gram * qty
        db.add(BarStockMove(date=pickup.pickup_date, wholesaler_pickup_id=pickup.id, size_id=sid,
                            qty=qty, weight_gram=round(gram, 4), source="wholesaler_in"))
        total_gram += gram
    return round(total_gram, 4)


def remove_pickup_moves(db: Session, pickup: WholesalerPickup) -> None:
    """ลบรายการหยิบ → คืนแท่งที่จ่ายเข้าตู้ และเอาแท่งที่รับมาออกจากตู้"""
    _check_can_take_back(db, _sizes(db), dict(_received_by_size(db, pickup.id)))
    _delete_moves(db, pickup.id, owner="pickup")


def items_for_pickups(db: Session, pickup_ids: List[int]) -> Dict[int, list]:
    return items_for_bills(db, pickup_ids, owner="pickup")


def items_for_bills(db: Session, bill_ids: List[int], owner: str = "bar_gold") -> Dict[int, list]:
    """รายการแท่งของหลายบิล {owner_id: [item, ...]} สำหรับแสดงผล"""
    if not bill_ids:
        return {}
    sizes = _sizes(db)
    col = OWNER_COLS[owner]
    out: Dict[int, list] = defaultdict(list)
    moves = db.query(BarStockMove).filter(col.in_(bill_ids)) \
              .order_by(BarStockMove.id).all()
    for m in moves:
        size = sizes.get(m.size_id) if m.size_id else None
        qty = abs(m.qty)
        out[getattr(m, col.key)].append({
            "size_id": m.size_id,
            "label": size.label if size else "อื่นๆ",
            "qty": qty,
            "weight_gram": m.weight_gram,
            # อื่นๆ: กรัมต่อแท่ง (ให้หน้าแก้ไขเติมกลับได้)
            "weight_gram_each": round(m.weight_gram / qty, 4) if qty else m.weight_gram,
            "in_stock": m.size_id is not None,
            "source": m.source,
        })
    return out


def pending_pickup_summary(db: Session) -> dict:
    """ทองที่ลูกค้าจ่ายเงินแล้วแต่ยังไม่ได้รับ (บิล pending)"""
    bills = db.query(BarGold.id).filter(BarGold.pickup_status == "pending").all()
    ids = [b.id for b in bills]
    pieces, gram = 0, 0.0
    if ids:
        for m in db.query(BarStockMove).filter(BarStockMove.bar_gold_id.in_(ids)).all():
            pieces += abs(m.qty)
            gram += m.weight_gram
    return {"bills": len(ids), "pieces": pieces, "total_gram": round(gram, 3),
            "total_baht": round(gram / BAR_BAHT_TO_GRAM, 4)}


def stock_summary(db: Session) -> dict:
    """ยอดคงเหลือทุกขนาด + รวม (ใช้ทั้งหน้า สต๊อก และ Dashboard)"""
    stock = stock_by_size(db)
    rows, total_gram, low_count = [], 0.0, 0
    for s in db.query(BarSize).order_by(BarSize.sort_order, BarSize.id).all():
        qty = stock.get(s.id, 0)
        if not s.active and qty == 0:
            continue
        gram = s.weight_gram * qty
        total_gram += gram
        min_qty = int(s.min_qty or 0)
        target_qty = int(s.target_qty or 0)
        is_low = min_qty > 0 and qty < min_qty   # 🚨 ตั้ง min_qty แล้ว และยอดต่ำกว่า
        if is_low:
            low_count += 1
        rows.append({
            "size_id": s.id, "code": s.code, "label": s.label,
            "weight_gram": s.weight_gram, "weight_baht": s.weight_baht,
            "qty": qty, "enforce_stock": bool(s.enforce_stock),
            "min_qty": min_qty, "target_qty": target_qty, "is_low": is_low,
            "total_gram": round(gram, 3),
            "total_baht": round(gram / BAR_BAHT_TO_GRAM, 4),
        })
    last_count = db.query(func.max(BarStockMove.date)) \
                   .filter(BarStockMove.source.in_(["opening", "adjust"])).scalar()
    return {
        "has_opening": has_opening(db),
        "pending_pickup": pending_pickup_summary(db),
        "last_count_date": last_count.isoformat() if last_count else None,
        "sizes": rows,
        "low_count": low_count,
        "total_gram": round(total_gram, 3),
        "total_baht": round(total_gram / BAR_BAHT_TO_GRAM, 4),
    }


# ── 🌐 เบิกแท่งจากพอร์ตเว็บ 96.5% เข้าตู้ ─────────────────────────────────
def apply_withdraw_lines(db: Session, tx: PortTx, lines: Iterable) -> float:
    """บันทึกแท่งที่เบิกจากเว็บเข้าตู้ (แทนของเดิม) คืนน้ำหนักรวมเป็นบาท

    รับเฉพาะขนาดมาตรฐาน — ต้องเรียกหลัง db.flush() ให้ tx.id มีค่า (ไม่ commit)
    """
    lines = list(lines)
    if not lines:
        raise HTTPException(status_code=400, detail="ต้องเลือกแท่งที่เบิกอย่างน้อย 1 แท่ง")
    sizes = _sizes(db)
    new_delta: Dict[int, int] = defaultdict(int)
    for ln in lines:
        if ln.size_id is None:
            raise HTTPException(status_code=400, detail="แท่งที่เบิกต้องเป็นขนาดมาตรฐาน (ไม่รับ 'อื่นๆ')")
        if ln.size_id not in sizes:
            raise HTTPException(status_code=400, detail=f"ไม่พบขนาดแท่ง id={ln.size_id}")
        new_delta[ln.size_id] += ln.qty
    # แก้รายการเบิกให้จำนวนน้อยลง = เอาแท่งออกจากตู้ → ต้องไม่ทำให้ติดลบ
    _check_not_negative(db, sizes, new_delta, tx.id, owner="port")
    _delete_moves(db, tx.id, owner="port")

    total_gram = 0.0
    for ln in lines:
        gram = sizes[ln.size_id].weight_gram * ln.qty
        db.add(BarStockMove(date=tx.date, port_tx_id=tx.id, size_id=ln.size_id,
                            qty=ln.qty, weight_gram=round(gram, 4), source="web_withdraw"))
        total_gram += gram
    return round(total_gram / BAR_BAHT_TO_GRAM, 4)


def remove_port_moves(db: Session, tx: PortTx) -> None:
    """ลบรายการเบิก → เอาแท่งออกจากตู้ (เช็กไม่ให้ติดลบ)"""
    _check_not_negative(db, _sizes(db), {}, tx.id, owner="port")
    _delete_moves(db, tx.id, owner="port")


def items_for_port(db: Session, tx_ids: List[int]) -> Dict[int, list]:
    return items_for_bills(db, tx_ids, owner="port")


# ── 🔄 แปลงขนาดแท่ง (เช่น หลอม 10 บาท → 1 บาท × 10) ─────────────────────
def apply_recast(db: Session, from_size_id: int, from_qty: int, to_size_id: int, to_qty: int,
                 when, note: Optional[str] = None) -> dict:
    """ตัดแท่งขนาดต้นทาง + เพิ่มแท่งขนาดปลายทาง (2 แถว source="recast" วันเวลาเดียวกัน)

    ไม่ commit — ผู้เรียกต้อง commit เอง
    """
    sizes = _sizes(db)
    if from_size_id not in sizes or to_size_id not in sizes:
        raise HTTPException(status_code=400, detail="ไม่พบขนาดแท่ง")
    if from_size_id == to_size_id:
        raise HTTPException(status_code=400, detail="ขนาดต้นทางและปลายทางต้องต่างกัน")
    _check_not_negative(db, sizes, {from_size_id: -from_qty}, None)
    f, t = sizes[from_size_id], sizes[to_size_id]
    from_gram = round(f.weight_gram * from_qty, 4)
    to_gram = round(t.weight_gram * to_qty, 4)
    label = f"{f.label} × {from_qty} → {t.label} × {to_qty}"
    full_note = f"{label}" + (f" · {note}" if note else "")
    db.add(BarStockMove(date=when, size_id=from_size_id, qty=-from_qty,
                        weight_gram=from_gram, source="recast", note=full_note))
    db.add(BarStockMove(date=when, size_id=to_size_id, qty=to_qty,
                        weight_gram=to_gram, source="recast", note=full_note))
    return {"label": label, "from_gram": from_gram, "to_gram": to_gram,
            "diff_gram": round(to_gram - from_gram, 4)}


def remove_recast(db: Session, move_id: int) -> None:
    """ยกเลิกการแปลงแท่ง (ลบทั้งคู่) — ต้องไม่ทำให้ขนาดปลายทางติดลบ"""
    m = db.query(BarStockMove).filter(BarStockMove.id == move_id).first()
    if m is None or m.source != "recast":
        raise HTTPException(status_code=404, detail="ไม่พบรายการแปลงแท่ง")
    pair = db.query(BarStockMove).filter(BarStockMove.source == "recast",
                                         BarStockMove.date == m.date,
                                         BarStockMove.note == m.note).all()
    delta: Dict[int, int] = defaultdict(int)
    for p in pair:
        delta[p.size_id] -= p.qty
    _check_not_negative(db, _sizes(db), dict(delta), None)
    for p in pair:
        db.delete(p)
    db.flush()


# ── 📈 ยอดสต๊อกย้อนหลัง ณ เวลาใด ๆ ───────────────────────────────────────
def stock_at(db: Session, until) -> dict:
    """ยอดคงเหลือแต่ละขนาด ณ เวลา until (รวมรายการที่ date < until) — naive UTC"""
    rows = (db.query(BarStockMove.size_id, func.coalesce(func.sum(BarStockMove.qty), 0))
              .filter(BarStockMove.size_id.isnot(None), BarStockMove.date < until)
              .group_by(BarStockMove.size_id).all())
    qty_by = {sid: int(q) for sid, q in rows}
    out, total_gram = [], 0.0
    for s in db.query(BarSize).order_by(BarSize.sort_order, BarSize.id).all():
        qty = qty_by.get(s.id, 0)
        if not s.active and qty == 0:
            continue
        gram = s.weight_gram * qty
        total_gram += gram
        out.append({"size_id": s.id, "label": s.label, "weight_gram": s.weight_gram,
                    "qty": qty, "total_gram": round(gram, 3),
                    "total_baht": round(gram / BAR_BAHT_TO_GRAM, 4)})
    return {"sizes": out, "total_gram": round(total_gram, 3),
            "total_baht": round(total_gram / BAR_BAHT_TO_GRAM, 4)}


# ── 📊 ประวัติการนับสต๊อก ─────────────────────────────────────────────────
def count_history(db: Session, limit: int = 50) -> dict:
    """การนับแต่ละครั้ง (จัดกลุ่มตามเวลาที่บันทึก) + สรุปส่วนต่างสะสมรายขนาด

    การนับที่ตรงทุกขนาดจะไม่ทิ้งแถวไว้ จึงไม่ปรากฏในประวัติ
    """
    sizes = _sizes(db)
    moves = (db.query(BarStockMove)
               .filter(BarStockMove.source.in_(["opening", "adjust"]))
               .order_by(BarStockMove.date.desc(), BarStockMove.id).all())
    sessions: Dict[str, dict] = {}
    per_size: Dict[int, dict] = {}
    for m in moves:
        key = m.date.isoformat() if m.date else ""
        s = sessions.get(key)
        if s is None:
            if len(sessions) >= limit:
                continue
            s = sessions[key] = {"date": m.date, "source": m.source, "note": m.note or "",
                                 "rows": [], "short_pieces": 0, "over_pieces": 0,
                                 "net_gram": 0.0}
        size = sizes.get(m.size_id)
        label = size.label if size else "อื่นๆ"
        signed_gram = (m.weight_gram if m.qty >= 0 else -m.weight_gram)
        s["rows"].append({"size_id": m.size_id, "label": label, "diff": m.qty,
                          "diff_gram": round(signed_gram, 4)})
        if m.source == "adjust":
            if m.qty < 0:
                s["short_pieces"] += -m.qty
            else:
                s["over_pieces"] += m.qty
            s["net_gram"] += signed_gram
            ps = per_size.setdefault(m.size_id, {"size_id": m.size_id, "label": label,
                                                 "weight_gram": size.weight_gram if size else 0,
                                                 "short_times": 0, "short_pieces": 0,
                                                 "over_pieces": 0, "net_pieces": 0,
                                                 "net_gram": 0.0})
            if m.qty < 0:
                ps["short_times"] += 1
                ps["short_pieces"] += -m.qty
            else:
                ps["over_pieces"] += m.qty
            ps["net_pieces"] += m.qty
            ps["net_gram"] += signed_gram
    for s in sessions.values():
        s["net_gram"] = round(s["net_gram"], 4)
        s["rows"].sort(key=lambda r: -(sizes[r["size_id"]].weight_gram if r["size_id"] in sizes else 0))
    by_size = sorted(per_size.values(), key=lambda r: -r["weight_gram"])
    for r in by_size:
        r["net_gram"] = round(r["net_gram"], 4)
    adjust_sessions = [s for s in sessions.values() if s["source"] == "adjust"]
    return {
        "sessions": list(sessions.values()),
        "by_size": by_size,
        "total_short_pieces": sum(s["short_pieces"] for s in adjust_sessions),
        "total_over_pieces": sum(s["over_pieces"] for s in adjust_sessions),
        "total_net_gram": round(sum(s["net_gram"] for s in adjust_sessions), 4),
    }


# ── ⚡ แนะนำแท่งที่ควรรับคืนจากร้านส่ง ให้สต๊อกครบเป้าหมาย ─────────────────
def suggest_refill(db: Session, balance_965_gram: float) -> dict:
    """ขนาดที่ต่ำกว่า target_qty → จำนวนที่ขาด แล้วตัดให้พอดีกับทองฝากคงเหลือ

    เติมขนาดที่ขาดมากสุด (สัดส่วนที่ขาดต่อเป้าหมาย) ก่อน — แท่งใหญ่ก่อนเมื่อเท่ากัน
    """
    summary = stock_summary(db)
    needs = []
    for r in summary["sizes"]:
        target = r["target_qty"]
        need = target - r["qty"]
        if target > 0 and need > 0:
            needs.append((need / target, r["weight_gram"], r, need))
    needs.sort(key=lambda x: (-x[0], -x[1]))
    remaining = max(0.0, balance_965_gram)
    lines, need_gram, use_gram = [], 0.0, 0.0
    for _, w, r, need in needs:
        take = min(need, int((remaining + 1e-6) // w)) if w > 0 else 0
        need_gram += need * w
        remaining -= take * w
        use_gram += take * w
        lines.append({"size_id": r["size_id"], "label": r["label"], "weight_gram": w,
                      "qty_now": r["qty"], "target_qty": r["target_qty"],
                      "need": need, "suggest": take, "short": need - take})
    lines.sort(key=lambda x: -x["weight_gram"])
    return {
        "balance_965_gram": round(balance_965_gram, 3),
        "need_gram": round(need_gram, 3),
        "suggest_gram": round(use_gram, 3),
        "remaining_gram": round(max(0.0, balance_965_gram) - use_gram, 3),
        "short_gram": round(need_gram - use_gram, 3),
        "lines": lines,
    }
