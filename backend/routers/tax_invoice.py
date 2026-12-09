# path: gold/backend/routers/tax_invoice.py
"""🧾 ใบกำกับภาษีเต็มรูป (ร้านออกใบเสร็จให้แยกอยู่แล้ว ใบนี้จึงเป็น "ใบกำกับภาษี" อย่างเดียว)

ขั้นตอน: บิลขายออกที่บันทึกแล้ว (1 บิล หรือหลายบิลรวมเป็นใบเดียว) → เลือกลูกค้า → กรอกราคารับซื้อคืนฐานภาษี/บาท → ออกเลข → พิมพ์

VAT ทองรูปพรรณ (ราคาขายรวม VAT แล้ว):
    ราคารับซื้อคืน = น้ำหนัก(กรัม) / 15.16 × ราคารับซื้อคืนฐานภาษีต่อบาท
    VAT            = (ราคาขายรวมค่ากำเหน็จ − ราคารับซื้อคืน) × 7/107
ทองคำแท่ง: ตัวทองยกเว้น VAT / ค่าแรงที่รวมในยอดบิล: VAT = ค่าแรง × 7/107

เลขที่: ปี พ.ศ./ลำดับ รันต่อเนื่องทั้งปี ห้ามซ้ำ ห้ามลบ — ออกผิดให้ "ยกเลิก" แล้วออกใบใหม่
"""
import html
import json
import logging
import re
import time
import xml.etree.ElementTree as ET
from datetime import datetime, timedelta, timezone
from decimal import Decimal, ROUND_HALF_UP
from typing import List, Optional

import httpx
from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import HTMLResponse
from pydantic import BaseModel, Field
from sqlalchemy import func, or_
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from database import get_db
from models import BarGold, OrnamentGold, TaxCustomer, TaxInvoice, TaxInvoiceBill

router = APIRouter()

# ----------------------------------------------------------------------
# ⚙️ ตั้งค่า
# ----------------------------------------------------------------------
SHOP = {
    "name": "บริษัท ห้างทองจินดา พัทยา จำกัด",
    "address": "เลขที่ 52/1 หมู่ที่ 4 ตำบลนาเกลือ อำเภอบางละมุง จังหวัดชลบุรี",
    "phone": "038-222299",
    "tax_id": "0205560004853",
    "branch": "00000",
}

# เลขสุดท้ายที่ออกไปแล้วในชีต (Google Sheets) — ใบแรกในแอปจะต่อจากเลขนี้
# เช่น {2569: 3} → ใบแรกในแอปคือ 2569/4  (แก้ให้ตรงกับเลขสุดท้ายในชีตก่อนใช้งานจริง)
LAST_SEQ_BEFORE_APP = {2569: 3}

GRAM_PER_BAHT = Decimal("15.16")   # ทองรูปพรรณ 96.5%: 1 บาท = 15.16 กรัม
VAT_RATE = Decimal("7")
TH = timezone(timedelta(hours=7))

# บิลที่ออกใบกำกับได้: เฉพาะ "ร้านขายออก" (mode = "buy" ทั้งสองตาราง)
ENTITIES = {
    "ornament_gold": {"model": OrnamentGold, "sell_mode": "buy", "label": "ทองรูปพรรณ 96.5%", "exempt": False},
    "bar_gold":      {"model": BarGold,      "sell_mode": "buy", "label": "ทองคำแท่ง 96.5%",  "exempt": True},
}


# ----------------------------------------------------------------------
# 🧮 ตัวช่วย
# ----------------------------------------------------------------------
def r2(x) -> Decimal:
    """ปัดเศษ 2 ตำแหน่งแบบปัดครึ่งขึ้น (เหมือน ROUND ใน Google Sheets)"""
    return Decimal(str(x)).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)


def valid_tax_id(tax_id: str) -> bool:
    """ตรวจเลขประจำตัวผู้เสียภาษี 13 หลัก (หลักสุดท้ายคือ check digit แบบ mod 11)"""
    if not re.fullmatch(r"\d{13}", tax_id or ""):
        return False
    s = sum(int(d) * (13 - i) for i, d in enumerate(tax_id[:12]))
    return (11 - s % 11) % 10 == int(tax_id[12])


def fmt_tax_id(t: str) -> str:
    return f"{t[0]}-{t[1:5]}-{t[5:10]}-{t[10:12]}-{t[12]}" if t and len(t) == 13 else (t or "")


def branch_text(b: str) -> str:
    return "สำนักงานใหญ่" if (b or "00000") == "00000" else f"สาขาที่ {b}"


_NUM = ["ศูนย์", "หนึ่ง", "สอง", "สาม", "สี่", "ห้า", "หก", "เจ็ด", "แปด", "เก้า"]
_POS = ["", "สิบ", "ร้อย", "พัน", "หมื่น", "แสน"]


def _read_int(n: int) -> str:
    if n == 0:
        return ""
    if n >= 1_000_000:
        return _read_int(n // 1_000_000) + "ล้าน" + _read_int(n % 1_000_000)
    digits = str(n)
    L = len(digits)
    out = ""
    for i, ch in enumerate(digits):
        d, p = int(ch), L - i - 1
        if d == 0:
            continue
        if p == 1 and d == 1:
            out += "สิบ"
        elif p == 1 and d == 2:
            out += "ยี่สิบ"
        elif p == 0 and d == 1 and L > 1:
            out += "เอ็ด"
        else:
            out += _NUM[d] + _POS[p]
    return out


def bahttext(amount) -> str:
    """แปลงจำนวนเงินเป็นคำอ่านภาษาไทย เช่น 46000 → สี่หมื่นหกพันบาทถ้วน"""
    a = r2(amount)
    baht = int(a)
    satang = int((a - baht) * 100)
    if baht == 0 and satang == 0:
        return "ศูนย์บาทถ้วน"
    text = (_read_int(baht) + "บาท") if baht else ""
    return text + (_read_int(satang) + "สตางค์" if satang else "ถ้วน")


def calc_vat(total, weight_gram, buyback_per_baht, exempt: bool, labor_fee=0) -> dict:
    """exempt=True (ทองแท่ง): ตัวทองยกเว้น VAT — ค่าแรงที่รวมอยู่ในยอดบิลคิด VAT เต็มจำนวน × 7/107
    exempt=False (รูปพรรณ): VAT = (ยอดขาย − ราคารับซื้อคืน) × 7/107"""
    total = r2(total)
    zero = Decimal("0.00")
    if exempt:
        labor = r2(labor_fee or 0)
        vat = r2(labor * VAT_RATE / (100 + VAT_RATE))
        return {"total_amount": total, "gold_amount": total - labor, "labor_fee": labor,
                "labor_ex_vat": labor - vat, "buyback_value": zero, "margin": zero,
                "vat_amount": vat, "margin_ex_vat": zero}
    buyback = r2(Decimal(str(weight_gram)) / GRAM_PER_BAHT * Decimal(str(buyback_per_baht)))
    margin = max(total - buyback, Decimal("0"))
    vat = r2(margin * VAT_RATE / (100 + VAT_RATE))
    return {"total_amount": total, "gold_amount": total, "labor_fee": zero, "labor_ex_vat": zero,
            "buyback_value": buyback, "margin": margin, "vat_amount": vat, "margin_ex_vat": margin - vat}


def build_lines(items: list, c: dict) -> list:
    """บรรทัดในใบกำกับ: รายการทอง (แยกชิ้นได้ เช่น แหวน สร้อย ต่างหู) + ค่าแรง (ถ้ามี)"""
    lines = []
    for n, it in enumerate(items, 1):
        amt, w = r2(it["amount"]), Decimal(str(it["weight_gram"]))
        lines.append({"no": n, "description": it["description"], "weight_gram": float(w),
                      "unit_price_per_gram": float(r2(amt / w)), "qty": 1, "amount": float(amt)})
    if c["labor_fee"] > 0:
        lines.append({"no": len(lines) + 1, "description": "ค่าแรง", "weight_gram": None,
                      "unit_price_per_gram": None, "qty": 1, "amount": float(c["labor_fee"])})
    return lines


def thai_date(dt: datetime) -> datetime:
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(TH)


_TH_MONTHS = ["", "มกราคม", "กุมภาพันธ์", "มีนาคม", "เมษายน", "พฤษภาคม", "มิถุนายน",
              "กรกฎาคม", "สิงหาคม", "กันยายน", "ตุลาคม", "พฤศจิกายน", "ธันวาคม"]


def thai_date_text(dt: datetime) -> str:
    d = thai_date(dt)
    return f"{d.day} {_TH_MONTHS[d.month]} {d.year + 543}"


def active_invoice(db: Session, entity: str, entity_id: int) -> Optional[TaxInvoice]:
    """ใบกำกับ (ที่ยังไม่ยกเลิก) ที่บิลนี้อยู่ — 1 ใบรวมได้หลายบิล"""
    return (db.query(TaxInvoice)
            .join(TaxInvoiceBill, TaxInvoiceBill.tax_invoice_id == TaxInvoice.id)
            .filter(TaxInvoiceBill.entity == entity, TaxInvoiceBill.entity_id == entity_id,
                    TaxInvoice.status == "issued").first())


def assert_not_invoiced(db: Session, entity: str, entity_id: int):
    """เรียกในหน้าแก้ไข/ลบบิล — บิลที่ออกใบกำกับแล้วห้ามแก้ยอด ต้องยกเลิกใบกำกับก่อน"""
    inv = active_invoice(db, entity, entity_id)
    if inv:
        raise HTTPException(409, f"บิลนี้ออกใบกำกับภาษีเลขที่ {inv.number} แล้ว — ยกเลิกใบกำกับก่อนจึงจะแก้ไขหรือลบได้")


def _load_bill(db: Session, entity: str, entity_id: int):
    cfg = ENTITIES.get(entity)
    if not cfg:
        raise HTTPException(400, "entity ต้องเป็น ornament_gold หรือ bar_gold")
    bill = db.query(cfg["model"]).filter(cfg["model"].id == entity_id).first()
    if not bill:
        raise HTTPException(404, "ไม่พบบิล")
    if bill.mode != cfg["sell_mode"]:
        raise HTTPException(400, "ออกใบกำกับภาษีได้เฉพาะบิลที่ร้านขายออกเท่านั้น")
    return cfg, bill


def _bill_weight_gram(entity: str, bill) -> float:
    if entity == "bar_gold":
        return float(bill.weightGram or 0)
    return float(bill.weight or 0)   # ทองรูปพรรณ: ช่อง weight เป็นกรัม


# ----------------------------------------------------------------------
# 📦 Schemas
# ----------------------------------------------------------------------
class LineIn(BaseModel):
    description: str = Field(..., min_length=1)
    weight_gram: float = Field(..., gt=0)
    amount: float = Field(..., gt=0)


class CustomerIn(BaseModel):
    name: str = Field(..., min_length=1)
    tax_id: str
    branch: str = "00000"
    address: str = Field(..., min_length=1)
    phone: str = ""
    note: str = ""


class BillIn(BaseModel):
    entity_id: int
    labor_fee: Optional[float] = None                # ทองแท่ง: ค่าแรงที่รวมอยู่ในยอดบิล (คิด VAT เต็มจำนวน)
    lines: Optional[List[LineIn]] = None             # แยกรายการ (แหวน/สร้อย/ต่างหู) — รวมแล้วต้องเท่ากับบิล


class InvoiceCalcIn(BaseModel):
    entity: str                                      # ornament_gold | bar_gold (ทุกบิลในใบต้องเป็นประเภทเดียวกัน)
    bills: List[BillIn] = Field(..., min_length=1)   # 1 บิล หรือหลายบิลรวมเป็นใบกำกับเดียว
    buyback_price_per_baht: Optional[float] = None   # ทองรูปพรรณ: ราคาสมาคมรับซื้อทองรูปพรรณ/บาท วันที่ขาย


class InvoiceCreateIn(InvoiceCalcIn):
    customer_id: int
    date: Optional[datetime] = None                  # ไม่ส่ง = เวลาปัจจุบัน


class VoidIn(BaseModel):
    reason: str = Field(..., min_length=1)


def customer_dict(c: TaxCustomer) -> dict:
    return {"id": c.id, "name": c.name, "tax_id": c.tax_id, "branch": c.branch,
            "address": c.address, "phone": c.phone, "note": c.note}


def invoice_dict(inv: TaxInvoice, with_data: bool = False) -> dict:
    d = {
        "id": inv.id, "number": inv.number, "year_be": inv.year_be, "seq": inv.seq,
        "date": inv.date, "status": inv.status, "void_reason": inv.void_reason, "voided_at": inv.voided_at,
        "entity": inv.entity, "entity_id": inv.entity_id, "customer_id": inv.customer_id,
        "customer_name": (buyer := json.loads(inv.data or "{}").get("buyer", {})).get("name", ""),
        "customer_tax_id": buyer.get("tax_id", ""),
        "customer_branch": buyer.get("branch", ""),
        "weight_gram": inv.weight_gram, "total_amount": inv.total_amount,
        "buyback_price_per_baht": inv.buyback_price_per_baht, "buyback_value": inv.buyback_value,
        "vat_amount": inv.vat_amount, "vat_exempt": inv.vat_exempt, "labor_fee": inv.labor_fee or 0.0,
        "bill_ids": [b.entity_id for b in inv.bills],
    }
    if with_data:
        d["data"] = json.loads(inv.data or "{}")
    return d


# ----------------------------------------------------------------------
# 👥 ลูกค้า
# ----------------------------------------------------------------------
def _check_customer(data: CustomerIn):
    data.tax_id = re.sub(r"\D", "", data.tax_id)
    data.branch = re.sub(r"\D", "", data.branch or "").zfill(5) or "00000"
    if not valid_tax_id(data.tax_id):
        raise HTTPException(400, "เลขประจำตัวผู้เสียภาษีไม่ถูกต้อง (ต้องเป็นตัวเลข 13 หลัก และหลักสุดท้ายต้องตรง)")
    if len(data.branch) != 5:
        raise HTTPException(400, "รหัสสาขาต้องเป็นตัวเลข 5 หลัก (สำนักงานใหญ่ = 00000)")


# ----------------------------------------------------------------------
# 🏛️ ดึงชื่อ/ที่อยู่จากกรมสรรพากร (VAT Service — ผู้จดทะเบียน VAT, user/pass = anonymous)
#    https://www.rd.go.th/42535.html
# ----------------------------------------------------------------------
log = logging.getLogger("tax_invoice")
RD_URL = "https://rdws.rd.go.th/serviceRD3/vatserviceRD3.asmx"
RD_NS = "https://rdws.rd.go.th/serviceRD3/vatserviceRD3"
_rd_cache: dict = {}            # tax_id → (เวลา, ผลลัพธ์) — ไม่ยิงซ้ำภายใน 1 ชม.
_RD_TTL = 3600


def _rd_envelope(tax_id: str) -> str:
    return (
        '<?xml version="1.0" encoding="utf-8"?>'
        '<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/">'
        f'<soap:Body><Service xmlns="{RD_NS}">'
        "<username>anonymous</username><password>anonymous</password>"
        f"<TIN>{tax_id}</TIN><ProvinceCode>0</ProvinceCode><BranchNumber>0</BranchNumber><AmphurCode>0</AmphurCode>"
        "</Service></soap:Body></soap:Envelope>"
    )


def _clean(v) -> str:
    v = (v or "").strip()
    return "" if v in ("-", "0", "null", "None") else v


def _pre(prefix: str, v: str) -> str:
    """ใส่คำนำหน้า (ตำบล/อำเภอ/...) ถ้าค่ายังไม่มี"""
    v = _clean(v)
    if not v:
        return ""
    return v if v.startswith(prefix.strip()) else f"{prefix}{v}"


def _rd_address(r: dict) -> str:
    bkk = "กรุงเทพ" in r.get("province", "")
    parts = [
        _pre("อาคาร", r.get("buildingname", "")),
        _pre("ห้อง ", r.get("roomnumber", "")),
        _pre("ชั้น ", r.get("floornumber", "")),
        _pre("หมู่บ้าน", r.get("villagename", "")),
        _pre("เลขที่ ", r.get("housenumber", "")),
        _pre("หมู่ที่ ", r.get("moonumber", "")),
        _pre("ซอย", r.get("soiname", "")),
        _pre("ถนน", r.get("streetname", "")),
        _pre("แขวง" if bkk else "ตำบล", r.get("thambol", "")),
        _pre("เขต" if bkk else "อำเภอ", r.get("amphur", "")),
        _clean(r.get("province", "")) if bkk else _pre("จังหวัด", r.get("province", "")),
        _clean(r.get("postcode", "")),
    ]
    return " ".join(p for p in parts if p)


# ชื่อคอลัมน์ที่กรมสรรพากรส่งมา (ตัด v นำหน้า + ตัวพิมพ์เล็ก) → ชื่อที่ใช้ในโค้ด
_RD_KEYS = {
    "nid": "nid", "branchnumber": "branchnumber", "branchtitlename": "branchtitle", "branchtitle": "branchtitle",
    "branchname": "branchname", "titlename": "titlename", "name": "name", "surname": "surname",
    "buildingname": "buildingname", "roomnumber": "roomnumber", "floornumber": "floornumber",
    "villagename": "villagename", "housenumber": "housenumber", "moonumber": "moonumber",
    "soiname": "soiname", "streetname": "streetname", "thambol": "thambol", "thumbolname": "thambol",
    "thambolname": "thambol", "amphur": "amphur", "amphurname": "amphur", "province": "province",
    "provincename": "province", "postcode": "postcode", "msgerr": "msgerr", "businessfirstdate": "firstdate",
}


def parse_rd_response(xml_text: str) -> list:
    """แปลงผล SOAP ของ VAT Service → [{name, tax_id, branch, address}] (1 แถวต่อ 1 สาขา)"""
    root = ET.fromstring(xml_text)
    result = next((el for el in root.iter() if el.tag.split("}")[-1] == "ServiceResult"), None)
    if result is None:
        return []
    cols = {}
    for child in result:
        tag = child.tag.split("}")[-1].lower()             # เช่น vNID, vtitleName, vmsgerr
        key = _RD_KEYS.get(tag[1:] if tag.startswith("v") and tag[1:] in _RD_KEYS else tag)
        if key:
            vals = [(x.text or "") for x in child if x.tag.split("}")[-1] == "anyType"]
            cols[key] = vals or [child.text or ""]
    if any(_clean(m) for m in cols.get("msgerr", [])):
        return []
    n = max((len(v) for v in cols.values()), default=0)
    out = []
    for i in range(n):
        r = {k: (v[i] if i < len(v) else "") for k, v in cols.items()}
        nid = re.sub(r"\D", "", r.get("nid", ""))
        if len(nid) != 13:
            continue
        title = _clean(r.get("titlename", ""))
        name = " ".join(x for x in (_clean(r.get("name", "")), _clean(r.get("surname", ""))) if x)
        if title and not name.startswith(title):
            name = f"{title} {name}".strip()
        branch_no = re.sub(r"\D", "", r.get("branchnumber", "")) or "0"
        out.append({
            "name": name or _clean(r.get("branchname", "")),
            "branch_name": " ".join(x for x in (_clean(r.get("branchtitle", "")), _clean(r.get("branchname", ""))) if x),
            "tax_id": nid,
            "branch": branch_no.zfill(5)[-5:],
            "address": _rd_address(r),
        })
    return out


async def rd_lookup(tax_id: str) -> list:
    hit = _rd_cache.get(tax_id)
    if hit and time.time() - hit[0] < _RD_TTL:
        return hit[1]
    headers = {"Content-Type": "text/xml; charset=utf-8", "SOAPAction": f'"{RD_NS}/Service"'}
    async with httpx.AsyncClient(timeout=12) as client:
        r = await client.post(RD_URL, content=_rd_envelope(tax_id).encode("utf-8"), headers=headers)
    r.raise_for_status()
    rows = parse_rd_response(r.text)
    _rd_cache[tax_id] = (time.time(), rows)
    return rows


@router.get("/tax-customers/rd-lookup")
async def rd_lookup_endpoint(tax_id: str):
    """เลขผู้เสียภาษี 13 หลัก → ชื่อ + ที่อยู่ ของทุกสาขา (เฉพาะผู้จดทะเบียน VAT)"""
    tid = re.sub(r"\D", "", tax_id)
    if not valid_tax_id(tid):
        raise HTTPException(400, "เลขประจำตัวผู้เสียภาษีไม่ถูกต้อง")
    try:
        rows = await rd_lookup(tid)
    except Exception as e:
        log.warning("RD lookup failed for %s: %r", tid, e)
        raise HTTPException(502, "เชื่อมต่อกรมสรรพากรไม่ได้ตอนนี้ — กรอกเองไปก่อนได้")
    if not rows:
        raise HTTPException(404, "ไม่พบในรายชื่อผู้จด VAT ของกรมสรรพากร (บุคคลธรรมดา/ผู้ไม่จด VAT ต้องกรอกเอง)")
    return {"results": rows}


@router.get("/tax-customers")
def search_customers(q: str = "", db: Session = Depends(get_db)):
    query = db.query(TaxCustomer).filter(TaxCustomer.active == True)  # noqa: E712
    q = q.strip()
    if q:
        digits = re.sub(r"\D", "", q)
        conds = [TaxCustomer.name.ilike(f"%{q}%")]
        if digits:
            conds.append(TaxCustomer.tax_id.like(f"%{digits}%"))
        query = query.filter(or_(*conds))
    return [customer_dict(c) for c in query.order_by(TaxCustomer.name).limit(50).all()]


@router.post("/tax-customers")
def create_customer(data: CustomerIn, db: Session = Depends(get_db)):
    _check_customer(data)
    dup = db.query(TaxCustomer).filter(TaxCustomer.tax_id == data.tax_id,
                                       TaxCustomer.branch == data.branch,
                                       TaxCustomer.active == True).first()  # noqa: E712
    if dup:
        raise HTTPException(409, f"มีลูกค้าเลขผู้เสียภาษีนี้ ({branch_text(data.branch)}) แล้ว: {dup.name}")
    c = TaxCustomer(**data.model_dump())
    db.add(c)
    db.commit()
    db.refresh(c)
    return customer_dict(c)


@router.put("/tax-customers/{cid}")
def update_customer(cid: int, data: CustomerIn, db: Session = Depends(get_db)):
    """แก้ข้อมูลลูกค้า — ใบกำกับที่ออกไปแล้วไม่เปลี่ยน (ใช้ข้อมูล ณ วันที่ออก)"""
    _check_customer(data)
    c = db.query(TaxCustomer).filter(TaxCustomer.id == cid).first()
    if not c:
        raise HTTPException(404, "ไม่พบลูกค้า")
    for k, v in data.model_dump().items():
        setattr(c, k, v)
    db.commit()
    return customer_dict(c)


# ----------------------------------------------------------------------
# 🧾 ใบกำกับภาษี
# ----------------------------------------------------------------------
def _calc(db: Session, data: InvoiceCalcIn):
    """รวมทุกบิลเป็นใบเดียว: ยอด/น้ำหนัก/ค่าแรง รวมกันแล้วคิด VAT ครั้งเดียว"""
    cfg = ENTITIES.get(data.entity)
    if not cfg:
        raise HTTPException(400, "entity ต้องเป็น ornament_gold หรือ bar_gold")
    if len(data.bills) > 20:
        raise HTTPException(400, "รวมได้สูงสุด 20 บิลต่อใบกำกับ")
    ids = [b.entity_id for b in data.bills]
    if len(set(ids)) != len(ids):
        raise HTTPException(400, "เลือกบิลซ้ำ")
    if not cfg["exempt"] and not (data.buyback_price_per_baht and data.buyback_price_per_baht > 0):
        raise HTTPException(400, "กรุณากรอกราคารับซื้อคืนฐานภาษี (บาทละ)")

    loaded, items = [], []
    total = labor_total = Decimal("0")
    weight = Decimal("0")
    for bi in data.bills:
        _, bill = _load_bill(db, data.entity, bi.entity_id)
        tag = f"บิล #{bill.id}: " if len(data.bills) > 1 else ""
        if not (bill.amount and bill.amount > 0):
            raise HTTPException(400, f"{tag}ยอดเงินในบิลต้องมากกว่า 0")
        amount = r2(bill.amount)
        labor = r2(bi.labor_fee or 0)
        if labor and not cfg["exempt"]:
            raise HTTPException(400, "ทองรูปพรรณ: ค่าแรงรวมอยู่ในส่วนต่างราคาแล้ว ไม่ต้องแยก")
        if labor < 0 or labor >= amount:
            raise HTTPException(400, f"{tag}ค่าแรงต้องไม่ติดลบ และน้อยกว่ายอดเงินในบิล")
        gold_total = amount - labor
        bill_w = Decimal(str(_bill_weight_gram(data.entity, bill)))
        if bi.lines:
            its = [{"description": ln.description.strip(), "weight_gram": ln.weight_gram, "amount": ln.amount}
                   for ln in bi.lines]
            sum_w = sum(Decimal(str(i["weight_gram"])) for i in its)
            sum_a = sum(r2(i["amount"]) for i in its)
            if bill_w > 0 and abs(sum_w - bill_w) > Decimal("0.005"):
                raise HTTPException(400, f"{tag}น้ำหนักรวมทุกรายการ {sum_w:,.2f} ก. ไม่เท่ากับบิล {bill_w:,.2f} ก.")
            if sum_a != gold_total:
                what = "ยอดบิลหักค่าแรง" if labor else "ยอดบิล"
                raise HTTPException(400, f"{tag}ยอดรวมทุกรายการ {sum_a:,.2f} ไม่เท่ากับ{what} {gold_total:,.2f}")
        else:
            if not bill_w > 0:
                raise HTTPException(400, f"{tag}บิลไม่มีน้ำหนัก — กรอกน้ำหนักในรายการ")
            sum_w = bill_w
            its = [{"description": cfg["label"], "weight_gram": float(bill_w), "amount": float(gold_total)}]
        items += its
        weight += sum_w
        total += amount
        labor_total += labor
        loaded.append({"entity": data.entity, "id": bill.id, "amount": float(amount), "labor_fee": float(labor)})
    if len(items) > 20:
        raise HTTPException(400, "รวมทุกบิลแล้วได้เกิน 20 รายการ")
    c = calc_vat(total, weight, data.buyback_price_per_baht or 0, cfg["exempt"], labor_total)
    return cfg, loaded, float(weight), c, items


def _bills_already_invoiced(db: Session, entity: str, bills: list) -> list:
    out = []
    for b in bills:
        inv = active_invoice(db, entity, b["id"])
        if inv:
            out.append(f"บิล #{b['id']} (ใบเลขที่ {inv.number})")
    return out


def _ref_text(bills: list) -> str:
    return ", ".join(f"#{b['id']}" for b in bills)


@router.post("/tax-invoice/preview")
def preview_invoice(data: InvoiceCalcIn, db: Session = Depends(get_db)):
    """คำนวณให้ดูก่อนกดยืนยัน — ยังไม่ออกเลข ไม่บันทึก"""
    cfg, bills, weight, c, items = _calc(db, data)
    return {
        "description": items[0]["description"], "weight_gram": weight, "vat_exempt": cfg["exempt"],
        **{k: float(v) for k, v in c.items()},
        "lines": build_lines(items, c),
        "amount_text": bahttext(c["total_amount"]),
        "already_invoiced": _bills_already_invoiced(db, data.entity, bills),
        "next_number": "{}/{}".format(*_next_seq(db, thai_date(datetime.now(timezone.utc)).year + 543)),
    }


def _next_seq(db: Session, year_be: int):
    last = db.query(func.max(TaxInvoice.seq)).filter(TaxInvoice.year_be == year_be).scalar() or 0
    return year_be, max(last, LAST_SEQ_BEFORE_APP.get(year_be, 0)) + 1


@router.post("/tax-invoice/create")
def create_invoice(data: InvoiceCreateIn, db: Session = Depends(get_db)):
    cfg, bills, weight, c, items = _calc(db, data)
    dup = _bills_already_invoiced(db, data.entity, bills)
    if dup:
        raise HTTPException(409, "ออกใบกำกับภาษีไปแล้ว: " + ", ".join(dup))
    cust = db.query(TaxCustomer).filter(TaxCustomer.id == data.customer_id).first()
    if not cust:
        raise HTTPException(404, "ไม่พบลูกค้า")

    date = data.date or datetime.now(timezone.utc)
    if date.tzinfo is None:
        date = date.replace(tzinfo=TH)       # วันที่ที่ส่งมาแบบไม่มีโซน ถือเป็นเวลาไทย
    date = date.astimezone(timezone.utc)
    year_be = thai_date(date).year + 543

    snapshot = {
        "seller": SHOP,
        "buyer": customer_dict(cust),
        "date_text": thai_date_text(date),
        "lines": build_lines(items, c),
        "vat_exempt": cfg["exempt"],
        "buyback_price_per_baht": data.buyback_price_per_baht,
        **{k: float(v) for k, v in c.items()},
        "amount_text": bahttext(c["total_amount"]),
        "bills": bills,
        "ref_text": _ref_text(bills),
    }

    for _ in range(3):   # กันกรณีกดพร้อมกัน 2 เครื่องแล้วได้เลขเดียวกัน
        _, seq = _next_seq(db, year_be)
        inv = TaxInvoice(
            year_be=year_be, seq=seq, date=date, customer_id=cust.id,
            entity=data.entity, entity_id=bills[0]["id"], status="issued",
            weight_gram=weight, total_amount=float(c["total_amount"]),
            buyback_price_per_baht=None if cfg["exempt"] else data.buyback_price_per_baht,
            buyback_value=float(c["buyback_value"]), vat_amount=float(c["vat_amount"]),
            vat_exempt=cfg["exempt"] and c["labor_fee"] == 0, labor_fee=float(c["labor_fee"]),
            data=json.dumps({**snapshot, "number": f"{year_be}/{seq}"}, ensure_ascii=False, default=str),
        )
        db.add(inv)
        try:
            db.flush()
        except IntegrityError:
            db.rollback()
            continue
        for b in bills:
            db.add(TaxInvoiceBill(tax_invoice_id=inv.id, entity=b["entity"], entity_id=b["id"],
                                  amount=b["amount"], labor_fee=b["labor_fee"]))
        db.commit()
        db.refresh(inv)
        return invoice_dict(inv)
    raise HTTPException(500, "ออกเลขใบกำกับไม่สำเร็จ ลองใหม่อีกครั้ง")


@router.get("/tax-invoice/list")
def list_invoices(year_be: Optional[int] = None, month: Optional[int] = None,
                  q: str = "", db: Session = Depends(get_db)):
    query = db.query(TaxInvoice)
    if year_be:
        query = query.filter(TaxInvoice.year_be == year_be)
    rows = [invoice_dict(i) for i in query.order_by(TaxInvoice.year_be.desc(), TaxInvoice.seq.desc()).all()]
    if month:
        rows = [r for r in rows if thai_date(r["date"]).month == month]
    if q.strip():
        s = q.strip()
        rows = [r for r in rows if s in r["number"] or s in r["customer_name"]]
    return rows


@router.get("/tax-invoice/by-entity")
def invoices_by_entity(entity: str, db: Session = Depends(get_db)):
    """สำหรับหน้ารายการบิล: {bill id: {id, number}} ของบิลที่อยู่ในใบกำกับแล้ว (ไม่รวมใบที่ยกเลิก)"""
    rows = (db.query(TaxInvoiceBill.entity_id, TaxInvoice)
            .join(TaxInvoice, TaxInvoice.id == TaxInvoiceBill.tax_invoice_id)
            .filter(TaxInvoiceBill.entity == entity, TaxInvoice.status == "issued").all())
    return {str(bid): {"id": inv.id, "number": inv.number} for bid, inv in rows}


@router.get("/tax-invoice/report")
def monthly_report(year_be: int, month: int, db: Session = Depends(get_db)):
    """รายงานภาษีขายรายเดือน (เรียงตามเลขที่) — ใบที่ยกเลิกแสดงไว้แต่ไม่นับยอด"""
    rows = [r for r in list_invoices(year_be=year_be, month=month, db=db)]
    rows.sort(key=lambda r: r["seq"])
    issued = [r for r in rows if r["status"] == "issued"]
    total = sum(Decimal(str(r["total_amount"])) for r in issued)
    vat = sum(Decimal(str(r["vat_amount"])) for r in issued)
    exempt = sum(Decimal(str(r["total_amount"])) - Decimal(str(r["labor_fee"]))
                 for r in issued if r["entity"] == "bar_gold")
    return {"year_be": year_be, "month": month, "rows": rows,
            "count_issued": len(issued), "count_void": len(rows) - len(issued),
            "total_amount": float(total), "vat_amount": float(vat), "exempt_amount": float(exempt)}


@router.get("/tax-invoice/{inv_id}")
def get_invoice(inv_id: int, db: Session = Depends(get_db)):
    inv = db.query(TaxInvoice).filter(TaxInvoice.id == inv_id).first()
    if not inv:
        raise HTTPException(404, "ไม่พบใบกำกับภาษี")
    return invoice_dict(inv, with_data=True)


@router.post("/tax-invoice/{inv_id}/void")
def void_invoice(inv_id: int, data: VoidIn, db: Session = Depends(get_db)):
    inv = db.query(TaxInvoice).filter(TaxInvoice.id == inv_id).first()
    if not inv:
        raise HTTPException(404, "ไม่พบใบกำกับภาษี")
    if inv.status == "void":
        raise HTTPException(400, "ใบนี้ถูกยกเลิกไปแล้ว")
    inv.status = "void"
    inv.void_reason = data.reason.strip()
    inv.voided_at = datetime.now(timezone.utc)
    db.commit()
    return invoice_dict(inv)


# ----------------------------------------------------------------------
# 🖨️ หน้าพิมพ์ (A4) — เปิดในเบราว์เซอร์แล้วกด พิมพ์ / บันทึกเป็น PDF
# ----------------------------------------------------------------------
def _money(x) -> str:
    return f"{float(x):,.2f}"


def _page(d: dict, copy_label: str, void: bool, void_reason: str) -> str:
    e = html.escape
    s, b = d["seller"], d["buyer"]
    line_rows = ""
    for ln in d["lines"]:
        w = "" if ln["weight_gram"] is None else f"{ln['weight_gram']:,.2f}"
        up = "" if ln["unit_price_per_gram"] is None else _money(ln["unit_price_per_gram"])
        line_rows += (f"<tr><td class=c>{ln['no']}</td><td>{e(ln['description'])}</td>"
                      f"<td class=r>{w}</td><td class=r>{up}</td>"
                      f"<td class=c>{ln['qty']}</td><td class=r>{_money(ln['amount'])}</td></tr>")
    for n in range(len(d["lines"]) + 1, 5):
        line_rows += f"<tr><td class=c>{n}</td><td></td><td></td><td></td><td></td><td></td></tr>"

    if d["vat_exempt"] and d.get("labor_fee", 0) > 0:
        tax_rows = (
            f"<tr><td colspan=2>ราคาขายรวม (รวมภาษีมูลค่าเพิ่มแล้ว)</td><td class=r>{_money(d['total_amount'])}</td></tr>"
            f"<tr><td colspan=2>ทองคำแท่ง (ได้รับยกเว้นภาษีมูลค่าเพิ่ม)</td><td class=r>{_money(d['gold_amount'])}</td></tr>"
            f"<tr><td colspan=2>ค่าแรง มูลค่าก่อนภาษีมูลค่าเพิ่ม</td><td class=r>{_money(d['labor_ex_vat'])}</td></tr>"
            f"<tr><td colspan=2>ภาษีมูลค่าเพิ่ม 7% ของค่าแรง (รวมอยู่ในราคาขายแล้ว)</td><td class=r>{_money(d['vat_amount'])}</td></tr>")
    elif d["vat_exempt"]:
        tax_rows = (f"<tr><td colspan=2>ราคาขายรวม</td><td class=r>{_money(d['total_amount'])}</td></tr>"
                    f"<tr><td colspan=2>ภาษีมูลค่าเพิ่ม (ทองคำแท่ง ได้รับยกเว้นภาษีมูลค่าเพิ่ม)</td><td class=r>0.00</td></tr>")
    else:
        tax_rows = (
            f"<tr><td colspan=2>ราคาขายรวม (รวมภาษีมูลค่าเพิ่มแล้ว)</td><td class=r>{_money(d['total_amount'])}</td></tr>"
            f"<tr><td colspan=2>หัก ราคารับซื้อคืนฐานภาษี (บาทละ {_money(d['buyback_price_per_baht'])})</td>"
            f"<td class=r>{_money(d['buyback_value'])}</td></tr>"
            f"<tr><td colspan=2>มูลค่าส่วนต่างก่อนภาษีมูลค่าเพิ่ม</td><td class=r>{_money(d['margin_ex_vat'])}</td></tr>"
            f"<tr><td colspan=2>ภาษีมูลค่าเพิ่ม 7% (รวมอยู่ในราคาขายแล้ว)</td><td class=r>{_money(d['vat_amount'])}</td></tr>")

    ref = d.get("ref_text") or (f"#{d['bill']['id']}" if d.get("bill") else "")
    ref_row = f"<tr><td colspan=2><b>อ้างอิงบิลขาย</b> {e(ref)}</td></tr>" if ref else ""
    stamp = (f"<div class=void>ยกเลิก<small>{e(void_reason)}</small></div>" if void else "")
    return f"""
<section class=page>{stamp}
  <div class=copy>{copy_label}</div>
  <div class=head>
    <div class=shop>{e(s['name'])}</div>
    <div>{e(s['address'])}</div>
    <div>โทรศัพท์ {e(s['phone'])} &nbsp; เลขประจำตัวผู้เสียภาษี {fmt_tax_id(s['tax_id'])} ({branch_text(s['branch'])})</div>
  </div>
  <h1>ใบกำกับภาษี</h1>
  <table class=info>
    <tr><td><b>ลูกค้า</b> {e(b['name'])}</td><td class=w30><b>เลขที่</b> {e(d['number'])}</td></tr>
    <tr><td><b>ที่อยู่</b> {e(b['address'])}</td><td><b>วันที่</b> {e(d['date_text'])}</td></tr>
    <tr><td><b>เลขประจำตัวผู้เสียภาษี</b> {fmt_tax_id(b['tax_id'])}</td><td>{branch_text(b['branch'])}</td></tr>
    {ref_row}
  </table>
  <table class=lines>
    <thead><tr><th class=w8>ลำดับ</th><th>รายการ</th><th class=w14>น้ำหนัก (กรัม)</th>
      <th class=w16>ราคาต่อกรัม</th><th class=w8>จำนวน</th><th class=w16>จำนวนเงิน</th></tr></thead>
    <tbody>{line_rows}</tbody>
  </table>
  <table class=sum>
    <tr><td rowspan={tax_rows.count('<tr>') + 1} class=words>({e(d['amount_text'])})</td></tr>
    {tax_rows}
  </table>
  <table class=sign>
    <tr><td>{e(s['name'])}<br><br><br>.............................................<br>ผู้ออกใบกำกับภาษี</td>
        <td>ได้รับสินค้าตามรายการข้างต้นนี้ไว้ถูกต้อง<br>และอยู่ในสภาพเรียบร้อยทุกประการ<br><br>
            .............................................<br>ผู้รับสินค้า</td></tr>
  </table>
</section>"""


@router.get("/tax-invoice/{inv_id}/print", response_class=HTMLResponse)
def print_invoice(inv_id: int, copies: str = Query("both", description="both | original | copy"),
                  db: Session = Depends(get_db)):
    inv = db.query(TaxInvoice).filter(TaxInvoice.id == inv_id).first()
    if not inv:
        raise HTTPException(404, "ไม่พบใบกำกับภาษี")
    d = json.loads(inv.data)
    void = inv.status == "void"
    pages = []
    if copies in ("both", "original"):
        pages.append(_page(d, "ต้นฉบับ", void, inv.void_reason))
    if copies in ("both", "copy"):
        pages.append(_page(d, "สำเนา", void, inv.void_reason))
    return f"""<!DOCTYPE html><html lang=th><head><meta charset=utf-8>
<title>ใบกำกับภาษี {html.escape(inv.number)}</title>
<link href="https://fonts.googleapis.com/css2?family=Sarabun:wght@400;700&display=swap" rel=stylesheet>
<style>
  @page {{ size: A4; margin: 12mm; }}
  * {{ box-sizing: border-box; }}
  body {{ font-family: 'Sarabun', 'TH Sarabun New', Tahoma, sans-serif; font-size: 12pt; color: #000; margin: 0; }}
  .page {{ position: relative; page-break-after: always; padding: 4mm; }}
  .page:last-child {{ page-break-after: auto; }}
  .copy {{ position: absolute; right: 4mm; top: 2mm; border: 1px solid #000; padding: 1px 10px; font-weight: 700; }}
  .head {{ text-align: center; line-height: 1.5; }}
  .shop {{ font-size: 17pt; font-weight: 700; }}
  h1 {{ text-align: center; font-size: 15pt; margin: 8px 0; }}
  table {{ width: 100%; border-collapse: collapse; }}
  td, th {{ padding: 4px 6px; vertical-align: top; }}
  .info td {{ border: none; padding: 2px 0; }}
  .lines {{ margin-top: 8px; }}
  .lines th, .lines td {{ border: 1px solid #000; height: 26px; }}
  .sum td {{ border: 1px solid #000; }}
  .sum .words {{ width: 45%; text-align: center; vertical-align: middle; background: #fffbe6; }}
  .sign {{ margin-top: 18px; text-align: center; }}
  .sign td {{ width: 50%; border: 1px solid #000; padding: 10px; line-height: 1.6; }}
  .c {{ text-align: center; }} .r {{ text-align: right; white-space: nowrap; }}
  .w8 {{ width: 8%; }} .w14 {{ width: 14%; }} .w16 {{ width: 16%; }} .w30 {{ width: 30%; }}
  .void {{ position: absolute; top: 40%; left: 0; right: 0; text-align: center; transform: rotate(-20deg);
          font-size: 80pt; font-weight: 700; color: rgba(200,0,0,.25); pointer-events: none; }}
  .void small {{ display: block; font-size: 16pt; }}
  @media screen {{ body {{ background: #eee; }} .page {{ background: #fff; width: 210mm; margin: 10px auto;
                   min-height: 140mm; box-shadow: 0 1px 4px rgba(0,0,0,.2); }} }}
</style></head>
<body onload="setTimeout(() => window.print(), 400)">{''.join(pages)}</body></html>"""
