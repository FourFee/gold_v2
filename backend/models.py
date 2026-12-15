from sqlalchemy import Column, Integer, String, Float, Enum, ForeignKey, Boolean, UniqueConstraint
from sqlalchemy.ext.declarative import declarative_base
from sqlalchemy.orm import relationship
from sqlalchemy import DateTime
from datetime import datetime, timezone


Base = declarative_base()

class Pawn(Base):
    __tablename__ = "pawn"
    id = Column(Integer, primary_key=True, index=True)
    date = Column(DateTime, default=lambda: datetime.now(timezone.utc))
    firstname = Column(String)
    lastname = Column(String)
    idcard = Column(String)
    address = Column(String)
    phone = Column(String)
    weight = Column(Float)
    amount = Column(Float)
    remark = Column(String)

class BarGold(Base):
    __tablename__ = "bar_gold"
    id = Column(Integer, primary_key=True, index=True)
    date = Column(DateTime, default=lambda: datetime.now(timezone.utc))
    firstname = Column(String)
    lastname = Column(String)
    idcard = Column(String)
    address = Column(String)
    phone = Column(String)
    # ⚖️ น้ำหนักรวมของบิล — คำนวณจากรายการแท่ง (bar_stock_move) ให้อัตโนมัติ
    weightBaht = Column(Float)
    weightGram = Column(Float)
    amount = Column(Float)
    remark = Column(String)
    mode = Column(String(50), nullable=False)  # "sell" = ร้านซื้อเข้า, "buy" = ร้านขายออก, "exchange_to_ornament" = แลกเป็นรูปพรรณ
    # 📦 ลูกค้าจ่ายก่อน รับทองทีหลัง (เฉพาะบิลขายออก) — สต๊อกถูกตัดตั้งแต่วันจ่ายเงิน
    #   None = บิลปกติ, "pending" = รอรับทอง, "delivered" = ส่งทองแล้ว, "sold_back" = ลูกค้าขายคืนก่อนรับ
    pickup_status = Column(String(20), nullable=True, index=True)
    pickup_closed_at = Column(DateTime, nullable=True)        # เวลาที่กดส่งทอง / ขายคืน
    sold_back_bill_id = Column(Integer, nullable=True)        # บิลซื้อเข้าที่ใช้ปิดรายการ (กรณีขายคืน)
    @property
    def customerName(self):
        # รวมชื่อและนามสกุล โดยตัดช่องว่างออกถ้าไม่มีชื่อหรือนามสกุล
        full_name = f"{self.firstname or ''} {self.lastname or ''}".strip()
        return full_name

# ======================================================================
# 🪙 สต๊อกทองแท่งแยกตามขนาด
# ======================================================================
class BarSize(Base):
    """ขนาดทองแท่งมาตรฐานที่ร้านนับสต๊อก (0.3g, 0.6g, 1g, ครึ่งสลึง ... 10 บาท)"""
    __tablename__ = "bar_size"
    id = Column(Integer, primary_key=True, index=True)
    code = Column(String(20), unique=True, nullable=False)   # เช่น "b1", "s2", "g0_3"
    label = Column(String, nullable=False)                   # เช่น "1 บาท"
    weight_gram = Column(Float, nullable=False)              # น้ำหนักต่อแท่ง (กรัม)
    weight_baht = Column(Float, nullable=False)              # น้ำหนักต่อแท่ง (บาท)
    sort_order = Column(Integer, default=0)
    active = Column(Boolean, default=True)
    # False = แท่งเล็ก ยอดประมาณ → นับสต๊อกแต่ขายเกินได้ (แค่เตือน)
    enforce_stock = Column(Boolean, default=True, nullable=False)
    # 🚨 ระดับเตือนสต๊อกต่ำ: qty < min_qty (และ min_qty > 0) = ต้องสั่งเพิ่ม, target_qty = ยอดที่ควรเติมถึง
    min_qty = Column(Integer, default=0, nullable=False)
    target_qty = Column(Integer, default=0, nullable=False)


class BarStockMove(Base):
    """สมุดเคลื่อนไหวสต๊อก: 1 แถว = แท่งขนาดเดียวกัน เข้า (+) หรือ ออก (−)

    - size_id = NULL  → "อื่นๆ" (น้ำหนักไม่มาตรฐาน) บันทึกไว้ในบิลแต่ ไม่นับสต๊อก
    - ผูกกับบิลทองแท่ง (bar_gold_id) หรือการหยิบทองจากร้านส่ง (wholesaler_pickup_id)
    - ไม่ผูกกับอะไรเลย → รายการนับสต๊อก (opening / adjust)
    สต๊อกแต่ละขนาด = SUM(qty) ของ size นั้น
    """
    __tablename__ = "bar_stock_move"
    id = Column(Integer, primary_key=True, index=True)
    date = Column(DateTime, default=lambda: datetime.now(timezone.utc), index=True)
    bar_gold_id = Column(Integer, ForeignKey("bar_gold.id"), nullable=True, index=True)
    wholesaler_pickup_id = Column(Integer, ForeignKey("wholesaler_pickups.id"), nullable=True, index=True)  # แท่งที่เอาไปแลกกับร้านส่ง
    port_tx_id = Column(Integer, ForeignKey("port_tx.id"), nullable=True, index=True)  # 🌐 แท่งที่เบิกจากพอร์ตเว็บ
    size_id = Column(Integer, ForeignKey("bar_size.id"), nullable=True, index=True)
    qty = Column(Integer, nullable=False)            # + เข้า / − ออก (จำนวนแท่ง)
    weight_gram = Column(Float, nullable=False)      # น้ำหนักรวมของแถวนี้ (ค่าบวกเสมอ)
    source = Column(String(20), nullable=False)      # buy_in | sell_out | exchange | wholesaler | opening | adjust
    note = Column(String)


class OrnamentGold(Base):
    __tablename__ = "ornament_gold"
    id = Column(Integer, primary_key=True, index=True)
    date = Column(DateTime, default=lambda: datetime.now(timezone.utc))
    firstname = Column(String)
    lastname = Column(String)
    idcard = Column(String)
    address = Column(String)
    phone = Column(String)
    weight = Column(Float)
    amount = Column(Float)
    remark = Column(String)
    mode = Column(String)

class AllGoldTransaction(Base):
    __tablename__ = "all_gold_transactions"
    id = Column(Integer, primary_key=True, index=True)
    date = Column(DateTime, default=lambda: datetime.now(timezone.utc))
    redeem = Column(Float, default=0.0)
    interest = Column(Float, default=0.0)
    pawn = Column(Float, default=0.0)
    buyIn = Column(Float, default=0.0)
    exchange = Column(Float, default=0.0)
    sellOut = Column(Float, default=0.0)
    expenses = Column(Float, default=0.0)  # ✅ เพิ่มช่อง ค่าใช้จ่าย
    total_buy_in_exchange = Column(Float, default=0.0)
    diamondBuyIn = Column(Float, default=0.0)   # ✅ เปลี่ยนจาก diamond_buy_in เป็น diamondBuyIn
    diamondSellOut = Column(Float, default=0.0) # ✅ เปลี่ยนจาก diamond_sell_out เป็น diamondSellOut
    platedGold = Column(Float, default=0.0)     # ✅ เปลี่ยนจาก plated_gold เป็น platedGold

    # 💵 ลิ้นชักเงินสด — หน่วยเป็นบาททั้งหมด
    buyInAmount = Column(Float, default=0.0)     # เงินที่จ่ายซื้อทองรูปพรรณเข้า (รวมทั้งวัน)
    sellOutAmount = Column(Float, default=0.0)   # เงินที่ได้จากขายทองรูปพรรณออก (รวมทั้งวัน)
    exchangeAmount = Column(Float, default=0.0)  # เงินส่วนต่าง/ค่ากำเหน็จจากการเปลี่ยนทอง
    transferIn = Column(Float, default=0.0)      # เงินเข้าที่เป็นเงินโอน/QR (ไม่ได้เข้าลิ้นชัก)
    transferOut = Column(Float, default=0.0)     # เงินออกที่จ่ายด้วยการโอน (ไม่ได้ออกจากลิ้นชัก)
    openingCash = Column(Float, nullable=True)   # เงินสดตั้งต้นในลิ้นชักตอนเปิดร้าน
    countedCash = Column(Float, nullable=True)   # เงินสดที่นับได้จริงตอนปิดร้าน


class Wholesaler(Base):
    __tablename__ = "wholesalers"
    id = Column(Integer, primary_key=True, index=True)
    name = Column(String, nullable=False, index=True)
    phone = Column(String, default="")
    address = Column(String, default="")
    note = Column(String, default="")
    active = Column(Boolean, default=True)
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))

    pickups = relationship("WholesalerPickup", back_populates="wholesaler")


class WholesalerPickup(Base):
    __tablename__ = "wholesaler_pickups"
    id = Column(Integer, primary_key=True, index=True)
    wholesaler_id = Column(Integer, ForeignKey("wholesalers.id"), nullable=False, index=True)
    pickup_date = Column(DateTime, default=lambda: datetime.now(timezone.utc), index=True)
    weight_baht = Column(Float, nullable=False)
    weight_gram = Column(Float, default=0.0)
    bar_used_baht = Column(Float, default=0.0)
    making_fee = Column(Float, default=0.0)
    # 🟡 ทองแท่ง 99.99% (กรัม) ที่เอาไปแลก — ตัดจากกระเป๋า "99.99% ในมือ"
    fine_gram_used = Column(Float, default=0.0)
    remark = Column(String, default="")
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))

    wholesaler = relationship("Wholesaler", back_populates="pickups")


class AmlReport(Base):
    """แบบรายงาน ปปง.1-05-2 (ธุรกรรมเงินสดตั้งแต่ 2 ล้าน) ของรายการทองแท่ง/ทองรูปพรรณ

    status: report = ส่งรายงาน (มีเลขลำดับ), exempt_transfer = โอน/เช็ค, exempt_other = ไม่ต้องส่ง (เช่น ร้านซื้อเอง)
    seq รันใหม่ทุกเดือน (ปี พ.ศ. + เดือน ของวันที่ทำธุรกรรม ตามเวลาไทย) ใช้ร่วมกันทั้งทองแท่งและทองรูปพรรณ
    """
    __tablename__ = "aml_reports"
    __table_args__ = (UniqueConstraint("year_be", "month", "seq", name="uq_aml_seq"),)
    id = Column(Integer, primary_key=True, index=True)
    entity = Column(String, nullable=False, index=True)      # bar_gold / ornament_gold
    entity_id = Column(Integer, nullable=False, index=True)
    status = Column(String, nullable=False)
    reason = Column(String, default="")
    year_be = Column(Integer, nullable=True)
    month = Column(Integer, nullable=True)
    seq = Column(Integer, nullable=True)
    data = Column(String, default="{}")                      # JSON snapshot ข้อมูลที่ใช้พิมพ์ฟอร์ม
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))


class AmlStrReport(Base):
    """แบบรายงาน ปปง.1-05-10 (ธุรกรรมที่มีเหตุอันควรสงสัย) — ไม่จำกัดยอดเงิน

    seq รันใหม่ทุกเดือน (ปี/เดือนของวันที่ทำธุรกรรม ตามเวลาไทย) แยกจากเลขของแบบ 1-05-2
    """
    __tablename__ = "aml_str_reports"
    __table_args__ = (UniqueConstraint("year_be", "month", "seq", name="uq_aml_str_seq"),)
    id = Column(Integer, primary_key=True, index=True)
    entity = Column(String, nullable=False, index=True)      # bar_gold / ornament_gold
    entity_id = Column(Integer, nullable=False, index=True)
    year_be = Column(Integer, nullable=False)
    month = Column(Integer, nullable=False)
    seq = Column(Integer, nullable=False)
    data = Column(String, default="{}")                      # JSON snapshot ข้อมูลที่ใช้พิมพ์ฟอร์ม
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))


class AuditLog(Base):
    __tablename__ = "audit_log"
    id = Column(Integer, primary_key=True, index=True)
    timestamp = Column(DateTime, default=lambda: datetime.now(timezone.utc), index=True)
    user = Column(String, default="system")
    action = Column(String, nullable=False)        # CREATE / UPDATE / DELETE
    entity = Column(String, nullable=False, index=True)
    entity_id = Column(Integer, index=True, nullable=True)
    changes = Column(String, default="")           # JSON string: {"before": {...}, "after": {...}}


# ======================================================================
# 🌐 พอร์ตทองบนเว็บ (96.5% นับเป็นบาท / 99.99% นับเป็นกรัม)
# ======================================================================
class PortTx(Base):
    """1 แถว = 1 รายการเคลื่อนไหวของพอร์ตบนเว็บ

    port: "965"  → หน่วยบาททองคำ 96.5%
          "9999" → หน่วยกรัม 99.99%
    type: buy (ซื้อบนเว็บ) | sell (ขายบนเว็บ) | withdraw (เบิกแท่งเข้าตู้)
          | melt (หลอมรูปพรรณ → เติมพอร์ต 99.99) | adjust (ปรับยอดให้ตรงเว็บ)
    weight: มีเครื่องหมาย (+ เข้าพอร์ต / − ออกจากพอร์ต) ในหน่วยของพอร์ตนั้น
    ยอดพอร์ต = SUM(weight) ของพอร์ตนั้น
    """
    __tablename__ = "port_tx"
    id = Column(Integer, primary_key=True, index=True)
    date = Column(DateTime, default=lambda: datetime.now(timezone.utc), index=True)
    port = Column(String(10), nullable=False, index=True)
    type = Column(String(20), nullable=False, index=True)
    weight = Column(Float, nullable=False)
    price_per_unit = Column(Float, nullable=True)   # ราคาต่อบาท (965) หรือต่อกรัม (9999)
    amount = Column(Float, nullable=True)           # ยอดเงินรวม (ซื้อ/ขาย)
    ornament_gram = Column(Float, nullable=True)    # หลอม: น้ำหนักรูปพรรณที่ส่งหลอม (กรัม)
    ref_no = Column(String, default="")             # เลขอ้างอิงบนเว็บ
    note = Column(String, default="")
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))



# ======================================================================
# 🧾 ใบกำกับภาษีเต็มรูป (ลูกค้านิติบุคคล / ลูกค้าที่ขอใบกำกับ)
# ======================================================================
class TaxCustomer(Base):
    """ลูกค้าที่ขอใบกำกับภาษี — กรอกครั้งเดียว ครั้งต่อไปค้นจากชื่อหรือเลขผู้เสียภาษี"""
    __tablename__ = "tax_customers"
    id = Column(Integer, primary_key=True, index=True)
    name = Column(String, nullable=False, index=True)        # ชื่อบริษัท / ชื่อบุคคล
    tax_id = Column(String(13), nullable=False, index=True)  # เลขประจำตัวผู้เสียภาษี 13 หลัก
    branch = Column(String(5), nullable=False, default="00000")  # 00000 = สำนักงานใหญ่
    address = Column(String, nullable=False, default="")
    phone = Column(String, default="")
    note = Column(String, default="")
    active = Column(Boolean, default=True)
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))


class TaxInvoice(Base):
    """1 แถว = ใบกำกับภาษี 1 ใบ รวมได้ 1 บิลหรือหลายบิล (ประเภทเดียวกัน) — บิลทั้งหมดอยู่ใน tax_invoice_bills

    เลขที่ = ปี พ.ศ. / seq (เช่น 2569/4) รันต่อเนื่องทั้งปี ห้ามซ้ำ ห้ามลบ
    ออกผิด → status = "void" (เก็บใบเดิมไว้) แล้วออกใบใหม่
    data = JSON snapshot ข้อมูลทั้งหมดตอนออก (ผู้ขาย ผู้ซื้อ รายการ ยอด) — พิมพ์ซ้ำใช้ข้อมูลนี้เสมอ
    """
    __tablename__ = "tax_invoices"
    __table_args__ = (UniqueConstraint("year_be", "seq", name="uq_tax_invoice_seq"),)
    id = Column(Integer, primary_key=True, index=True)
    year_be = Column(Integer, nullable=False, index=True)
    seq = Column(Integer, nullable=False)
    date = Column(DateTime, nullable=False, index=True)      # วันที่ออกใบกำกับ (UTC)
    customer_id = Column(Integer, ForeignKey("tax_customers.id"), nullable=False, index=True)
    entity = Column(String(20), nullable=False, index=True)  # ornament_gold / bar_gold
    entity_id = Column(Integer, nullable=False, index=True)  # บิลแรกของใบ (ดูครบใน bills)
    status = Column(String(10), nullable=False, default="issued", index=True)  # issued | void
    void_reason = Column(String, default="")
    voided_at = Column(DateTime, nullable=True)
    weight_gram = Column(Float, nullable=False, default=0.0)
    total_amount = Column(Float, nullable=False)             # ราคาขายรวม (รวม VAT แล้ว)
    buyback_price_per_baht = Column(Float, nullable=True)    # ราคารับซื้อคืนฐานภาษี ต่อ 1 บาททอง
    buyback_value = Column(Float, nullable=False, default=0.0)  # ราคารับซื้อคืนตามน้ำหนัก
    vat_amount = Column(Float, nullable=False, default=0.0)
    vat_exempt = Column(Boolean, nullable=False, default=False)  # ทองแท่งไม่มีค่าแรง = ยกเว้น VAT ทั้งใบ
    labor_fee = Column(Float, nullable=False, default=0.0)       # ทองแท่ง: ค่าแรงที่รวมในยอด (คิด VAT × 7/107)
    data = Column(String, default="{}")
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))

    customer = relationship("TaxCustomer")
    bills = relationship("TaxInvoiceBill", order_by="TaxInvoiceBill.id")

    @property
    def number(self):
        return f"{self.year_be}/{self.seq}"


class TaxInvoiceBill(Base):
    """บิลที่อยู่ในใบกำกับ (ลูกค้าได้ใบเสร็จแยกบิลละใบ แต่ขอใบกำกับรวม 1 ใบ)"""
    __tablename__ = "tax_invoice_bills"
    __table_args__ = (UniqueConstraint("tax_invoice_id", "entity", "entity_id", name="uq_tax_invoice_bill"),)
    id = Column(Integer, primary_key=True, index=True)
    tax_invoice_id = Column(Integer, ForeignKey("tax_invoices.id"), nullable=False, index=True)
    entity = Column(String(20), nullable=False, index=True)  # ornament_gold / bar_gold
    entity_id = Column(Integer, nullable=False, index=True)
    amount = Column(Float, nullable=False)                    # ยอดบิล ณ วันที่ออกใบ
    labor_fee = Column(Float, nullable=False, default=0.0)
