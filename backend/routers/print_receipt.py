from fastapi import APIRouter
from pydantic import BaseModel
from typing import List, Optional
import socket
import os

router = APIRouter(prefix="/print", tags=["print"])

PRINTER_IP   = os.environ.get("PRINTER_IP",   "192.168.1.100")
PRINTER_PORT = int(os.environ.get("PRINTER_PORT", "9100"))
SHOP_NAME    = os.environ.get("SHOP_NAME",    "ห้างทองจินดา")
SHOP_PHONE   = os.environ.get("SHOP_PHONE",   "038-222299")

TYPE_LABEL = {
    "pawn":     "ใบรับจำนำ",
    "bar":      "ใบซื้อขายทองแท่ง",
    "ornament": "ใบซื้อขายทองรูปพรรณ",
    "redeem":   "ใบไถ่จำนำ",
    "bar_stub": "ใบต้นขั้วรับทอง",
}

# ใบต้นขั้วรับทอง: คำอธิบายท้ายใบแต่ละฉบับ
STUB_NOTES = {
    "ฉบับร้าน":   "ลูกค้าเขียนวันที่/ชื่อ และเซ็นรับเมื่อมารับทอง",
    "ฉบับลูกค้า": "นำใบนี้มาแสดงเพื่อรับทอง (ร้านเก็บคืน)",
}

# ESC/POS constants
INIT        = b"\x1b\x40"
LF          = b"\x0a"
CENTER      = b"\x1b\x61\x01"
LEFT        = b"\x1b\x61\x00"
BOLD_ON     = b"\x1b\x45\x01"
BOLD_OFF    = b"\x1b\x45\x00"
SIZE_2X     = b"\x1d\x21\x11"   # double width + height
SIZE_NORM   = b"\x1d\x21\x00"
CUT         = b"\x1d\x56\x41\x10"
TH_CODEPAGE = b"\x1b\x74\x15"   # TIS-620 (code page 21)

SEP = b"------------------------------------------------" + LF


def th(text: str) -> bytes:
    return text.encode("tis-620", errors="replace")


def fmt_money(n: float) -> str:
    return f"{n:,.2f}"


class PrintData(BaseModel):
    type: str
    shopName:  Optional[str]   = None  # ถ้าไม่ส่งมา จะใช้ค่าจาก SHOP_NAME ใน .env
    firstname: Optional[str]   = ""
    lastname:  Optional[str]   = ""
    idcard:    Optional[str]   = ""
    phone:     Optional[str]   = ""
    address:   Optional[str]   = ""
    weight:    Optional[float] = None
    amount:    Optional[float] = None
    goldType:  Optional[str]   = None
    purity:    Optional[str]   = None
    interest:  Optional[float] = None
    dueDate:   Optional[str]   = None
    remark:    Optional[str]   = ""
    receiptNo: Optional[str]   = None
    date:      Optional[str]   = None          # ISO — ไม่ส่ง = เวลาตอนพิมพ์
    items:     Optional[List[str]] = None      # เช่น ["5 บาท x 2"]
    copies:    Optional[List[str]] = None      # พิมพ์หลายฉบับ เช่น ["ฉบับร้าน", "ฉบับลูกค้า"]


def _date_text(iso: Optional[str]) -> str:
    from datetime import datetime, timedelta, timezone
    if not iso:
        return datetime.now().strftime("%d/%m/%Y %H:%M")
    try:
        d = datetime.fromisoformat(iso.replace("Z", "+00:00"))
        if d.tzinfo is not None:
            d = d.astimezone(timezone(timedelta(hours=7)))   # เวลาไทย
        return d.strftime("%d/%m/%Y %H:%M")
    except ValueError:
        return iso


def build_escpos(data: PrintData, copy_label: Optional[str] = None) -> bytes:
    shop      = data.shopName or SHOP_NAME
    fullname  = f"{data.firstname or ''} {data.lastname or ''}".strip() or "-"
    type_lbl  = TYPE_LABEL.get(data.type, "ใบเสร็จ")

    buf = INIT + TH_CODEPAGE

    # ── ชื่อร้าน ──────────────────────────────
    buf += CENTER + BOLD_ON + SIZE_2X
    buf += th(shop) + LF
    buf += SIZE_NORM + BOLD_OFF
    buf += th(f"โทร {SHOP_PHONE}") + LF

    buf += SEP

    # ── ประเภทใบเสร็จ + วันที่ ─────────────────
    stub = data.type == "bar_stub"
    buf += CENTER + BOLD_ON
    buf += th(type_lbl) + LF
    if copy_label:
        buf += th(f"({copy_label})") + LF
    buf += BOLD_OFF

    buf += th(f"{'วันที่จ่ายเงิน' if stub else 'วันที่'}: {_date_text(data.date)}") + LF
    if data.receiptNo:
        buf += th(f"เลขที่บิล: {data.receiptNo}") + LF

    buf += SEP

    # ── ข้อมูลลูกค้า ───────────────────────────
    buf += LEFT
    buf += th(f"ชื่อ: {fullname}") + LF
    if data.idcard:
        buf += th(f"เลขบัตร: {data.idcard}") + LF
    if data.phone:
        buf += th(f"โทร: {data.phone}") + LF

    buf += SEP

    # ── รายการ ────────────────────────────────
    if data.goldType:
        buf += th(f"ประเภท: {data.goldType}") + LF
    for it in data.items or []:
        buf += th(f"  - {it}") + LF
    if data.purity:
        buf += th(f"ความบริสุทธิ์: {data.purity}") + LF
    if data.weight is not None:
        buf += th(f"น้ำหนัก: {fmt_money(data.weight)} บาท") + LF
    if data.amount is not None:
        buf += BOLD_ON
        buf += th(f"ยอดรวม: {fmt_money(data.amount)} บาท") + LF
        buf += BOLD_OFF
    if data.interest is not None:
        buf += th(f"ดอกเบี้ย/เดือน: {fmt_money(data.interest)} บาท") + LF
    if data.dueDate:
        buf += th(f"วันครบกำหนด: {data.dueDate}") + LF
    if data.remark:
        buf += th(f"หมายเหตุ: {data.remark}") + LF

    buf += SEP

    if stub:
        # ── ใบต้นขั้ว: ยังไม่ได้รับทอง + ช่องเขียนมือตอนมารับ ──
        buf += CENTER + BOLD_ON + th("*** ยังไม่ได้รับทอง ***") + LF + BOLD_OFF + LEFT
        buf += SEP
        buf += th("กรอกเมื่อมารับทอง") + LF + LF
        buf += th("วันที่รับทอง ......................") + LF + LF
        buf += th("ชื่อผู้รับ ........................") + LF + LF
        buf += th("ลายเซ็นผู้รับ .....................") + LF + LF
        buf += th("ลายเซ็นพนักงาน ...................") + LF
        if copy_label in STUB_NOTES:
            buf += SEP + CENTER + th(STUB_NOTES[copy_label]) + LF
    else:
        # ── ลายเซ็น ───────────────────────────────
        buf += LF
        buf += th("ลายเซ็นพนักงาน ............") + LF
        buf += LF
        buf += th("ลายเซ็นลูกค้า  ............") + LF

    buf += SEP

    # ── Footer ────────────────────────────────
    buf += CENTER
    buf += th("ขอบคุณที่ใช้บริการ") + LF
    buf += th(shop) + LF  # ใช้ shop ที่อ่านจาก env หรือที่ส่งมาจาก request

    buf += LF + LF + LF
    buf += CUT

    return buf


@router.get("/check")
def check_printer():
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            s.settimeout(2)
            s.connect((PRINTER_IP, PRINTER_PORT))
        return {"online": True}
    except Exception:
        return {"online": False}


@router.post("/receipt")
def print_receipt(data: PrintData):
    try:
        raw = b"".join(build_escpos(data, lbl) for lbl in (data.copies or [None]))
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            s.settimeout(5)
            s.connect((PRINTER_IP, PRINTER_PORT))
            s.sendall(raw)
        return {"ok": True}
    except Exception as e:
        return {"ok": False, "error": str(e)}
