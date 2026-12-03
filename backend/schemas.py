from pydantic import BaseModel, ConfigDict, Field, model_validator
from sqlalchemy import DateTime
from datetime import datetime, timezone
from typing import List, Literal, Optional

class PawnCreate(BaseModel):
    date: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))
    firstname: str
    lastname: str
    idcard: str
    address: str
    phone: str
    weight: float
    amount: float
    remark: str

# 🪙 1 บรรทัดในบิลทองแท่ง
class BarLineIn(BaseModel):
    size_id: Optional[int] = None   # None = "อื่นๆ" (น้ำหนักไม่มาตรฐาน — ไม่นับสต๊อก)
    qty: int = Field(1, gt=0, le=1000)
    weight_gram: Optional[float] = Field(None, gt=0, le=10000)  # ใช้กับ "อื่นๆ": กรัมต่อแท่ง

    @model_validator(mode="after")
    def _other_needs_weight(self):
        if self.size_id is None and not self.weight_gram:
            raise ValueError("รายการ 'อื่นๆ' ต้องระบุน้ำหนัก (กรัม)")
        return self


class BarGoldCreate(BaseModel):
    date: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))
    firstname: str
    lastname: Optional[str] = ""
    idcard: Optional[str] = ""
    address: Optional[str] = ""
    phone: Optional[str] = ""
    amount: float
    remark: Optional[str] = ""
    mode: Literal["buy", "sell"]
    # ⚖️ น้ำหนักรวมคำนวณจาก lines ให้อัตโนมัติ (weightBaht / weightGram ที่ส่งมาจะถูกแทนที่)
    lines: List[BarLineIn] = Field(min_length=1)
    # 📦 ขายออกแบบลูกค้าจ่ายก่อน รับทองทีหลัง → บันทึกได้แม้สต๊อกไม่พอ
    pending_pickup: bool = False
    # 🔁 บิลซื้อเข้านี้คือลูกค้าขายคืนทองที่ยังไม่ได้รับ (id ของบิลรอรับทอง)
    sold_back_from_id: Optional[int] = None


class BarGoldUpdate(BaseModel):
    date: Optional[datetime] = None
    firstname: Optional[str] = None
    lastname: Optional[str] = None
    idcard: Optional[str] = None
    address: Optional[str] = None
    phone: Optional[str] = None
    amount: Optional[float] = None
    remark: Optional[str] = None
    mode: Optional[Literal["buy", "sell"]] = None
    lines: Optional[List[BarLineIn]] = None   # ไม่ส่ง = ไม่เปลี่ยนรายการแท่ง


class BarStockCountLine(BaseModel):
    size_id: int
    qty: int = Field(ge=0, le=100000)   # จำนวนแท่งที่นับได้จริง


class BarStockCount(BaseModel):
    counts: List[BarStockCountLine] = Field(min_length=1)
    note: Optional[str] = None

class OrnamentGoldCreate(BaseModel):
    date: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))
    firstname: str
    lastname: Optional[str] = ""
    idcard: Optional[str] = ""
    address: Optional[str] = ""
    phone: Optional[str] = ""
    weight: float
    amount: float
    remark: Optional[str] = ""
    mode: Literal["buy", "sell"]

class AmlIn(BaseModel):
    """ข้อมูลแบบ ปปง. ที่ส่งมาพร้อมการบันทึกรายการ (เฉพาะยอดตั้งแต่ 2 ล้าน)"""
    status: Literal["report", "exempt_transfer", "exempt_other"]
    reason: str = ""
    data: dict = Field(default_factory=dict)

class AmlStrIn(BaseModel):
    """แบบ ปปง.1-05-10 ธุรกรรมที่มีเหตุอันควรสงสัย"""
    entity: Literal["bar_gold", "ornament_gold"]
    entity_id: int
    data: dict = Field(default_factory=dict)

class BarGoldCreateWithAml(BarGoldCreate):
    aml: Optional[AmlIn] = None

class OrnamentGoldCreateWithAml(OrnamentGoldCreate):
    aml: Optional[AmlIn] = None

# 📌 แก้ไข: ลบ id ออกจาก AllGoldTransactionsCreate
class AllGoldTransactionsCreate(BaseModel):
    date: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))  # เรียก utcnow() ใหม่ทุกครั้งที่สร้าง record
    redeem: float = 0.0
    interest: float = 0.0
    pawn: float = 0.0
    buyIn: float = 0.0
    exchange: float = 0.0
    sellOut: float = 0.0
    expenses: float = 0.0
    diamondBuyIn: float = 0.0
    diamondSellOut: float = 0.0
    platedGold: float = 0.0
    # 💵 ลิ้นชักเงินสด (บาท)
    buyInAmount: float = 0.0
    sellOutAmount: float = 0.0
    exchangeAmount: float = 0.0
    transferIn: float = 0.0
    transferOut: float = 0.0
    openingCash: Optional[float] = None   # เว้นว่างได้ถ้ายังไม่ได้ใส่
    countedCash: Optional[float] = None   # เว้นว่างได้ถ้ายังไม่ได้นับ

# 📌 เพิ่ม: AllGoldTransactionsResponse สำหรับข้อมูลที่ส่งกลับมาจาก API
class AllGoldTransactionsResponse(AllGoldTransactionsCreate):
    id: int # id จะถูกสร้างโดย DB และส่งกลับมาใน Response
    total_buy_in_exchange: float = 0.0  # ✅ เพิ่ม total_buy_in_exchange ใน Response schema
    model_config = ConfigDict(from_attributes=True) # สำหรับ Pydantic v2.0+


# 🌐 รายการพอร์ตทองบนเว็บ
class PortTxIn(BaseModel):
    """
    port 965   = บาททองคำ 96.5% บนเว็บ  (weight หน่วยบาท)
    port 9999  = ทอง 99.99% บนเว็บ      (weight หน่วยกรัม)
    port 9999h = ทอง 99.99% ในมือ (แท่งจริงที่ร้าน, กรัม) — ใช้ได้แค่ปรับยอด
                 ยอดในมือ = ปรับยอด + เบิกจากพอร์ต 99.99 − ที่เอาไปแลกร้านส่ง

    type:
      buy      ซื้อบนเว็บ          weight > 0  (+ พอร์ต)
      sell     ขายบนเว็บ          weight > 0  (− พอร์ต)
      withdraw เบิกแท่ง           965: lines (ขนาด × จำนวน) → − พอร์ต, + ตู้
                                 9999: weight กรัม → − พอร์ตเว็บ, + 99.99% ในมือ
      melt     หลอมรูปพรรณเติมพอร์ต weight = กรัม 99.99 ที่เว็บเติมให้, ornament_gram = รูปพรรณที่ส่งหลอม
      adjust   ปรับยอดให้ตรงเว็บ    weight มีเครื่องหมาย (+ เพิ่ม / − ลด)
    """
    date: Optional[datetime] = None
    port: Literal["965", "9999", "9999h"]
    type: Literal["buy", "sell", "withdraw", "melt", "adjust"]
    weight: Optional[float] = None
    price_per_unit: Optional[float] = Field(None, ge=0)
    amount: Optional[float] = Field(None, ge=0)
    ornament_gram: Optional[float] = Field(None, gt=0)
    ref_no: Optional[str] = ""
    note: Optional[str] = ""
    lines: Optional[List[BarLineIn]] = None

    @model_validator(mode="after")
    def _check(self):
        if self.port == "9999h" and self.type != "adjust":
            raise ValueError("99.99% ในมือ ใช้ได้แค่ปรับยอด (เพิ่มเข้าโดยการเบิกจากพอร์ต 99.99%)")
        if self.type == "withdraw":
            if self.port == "965" and not self.lines:
                raise ValueError("เบิกแท่ง ต้องเลือกขนาดแท่งและจำนวน")
            if self.port == "9999" and (not self.weight or self.weight <= 0):
                raise ValueError("ใส่น้ำหนัก 99.99% ที่เบิก (กรัม)")
        elif self.type == "melt":
            if self.port != "9999":
                raise ValueError("หลอมรูปพรรณ เติมได้เฉพาะพอร์ต 99.99%")
            if not self.weight or self.weight <= 0:
                raise ValueError("ใส่น้ำหนัก 99.99% ที่เว็บเติมให้ (กรัม)")
        elif self.type == "adjust":
            if not self.weight:
                raise ValueError("ปรับยอด ต้องใส่น้ำหนัก (+ เพิ่ม / − ลด)")
        else:
            if not self.weight or self.weight <= 0:
                raise ValueError("น้ำหนักต้องมากกว่า 0")
        return self
