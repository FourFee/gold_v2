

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
