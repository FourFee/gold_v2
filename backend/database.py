from sqlalchemy import bindparam, create_engine, inspect, text
from sqlalchemy.orm import sessionmaker
import os

DATABASE_URL = os.environ.get("DATABASE_URL", "sqlite:///./gold_data.db")

engine = create_engine(DATABASE_URL, connect_args={"check_same_thread": False})
SessionLocal = sessionmaker(bind=engine)

# ✅ คอลัมน์ที่เพิ่มทีหลัง: create_all() ไม่เพิ่มคอลัมน์ให้ตารางที่มีอยู่แล้ว
#    จึงต้องเพิ่มเองตอนเปิดเซิร์ฟเวอร์ (รันซ้ำได้ ถ้ามีแล้วจะข้าม)
_ADDED_COLUMNS = {
    "all_gold_transactions": {
        "buyInAmount": "FLOAT DEFAULT 0",
        "sellOutAmount": "FLOAT DEFAULT 0",
        "exchangeAmount": "FLOAT DEFAULT 0",
        "transferIn": "FLOAT DEFAULT 0",
        "transferOut": "FLOAT DEFAULT 0",
        "openingCash": "FLOAT",
        "countedCash": "FLOAT",
    },
    "bar_gold": {
        "pickup_status": "VARCHAR(20)",
        "pickup_closed_at": "DATETIME",
        "sold_back_bill_id": "INTEGER",
    },
    "bar_size": {
        "enforce_stock": "BOOLEAN NOT NULL DEFAULT 1",
    },
    # 🟡 ร้านส่ง: จ่ายด้วยทอง 99.99%
    "wholesaler_pickups": {
        "fine_gram_used": "FLOAT DEFAULT 0",
    },
    # 🌐 แท่งที่เบิกจากพอร์ตเว็บ
    "bar_stock_move": {
        "port_tx_id": "INTEGER",
    },
    # 🧾 ใบกำกับภาษี: ค่าแรงทองแท่ง (คิด VAT แยก)
    "tax_invoices": {
        "labor_fee": "FLOAT NOT NULL DEFAULT 0",
    },
}


def _add_missing_columns():
    inspector = inspect(engine)
    with engine.begin() as conn:
        for table, columns in _ADDED_COLUMNS.items():
            if not inspector.has_table(table):
                continue
            existing = {c["name"] for c in inspector.get_columns(table)}
            for name, ddl in columns.items():
                if name not in existing:
                    conn.execute(text(f'ALTER TABLE {table} ADD COLUMN "{name}" {ddl}'))
                    print(f"✅ เพิ่มคอลัมน์ {table}.{name}")
                    if (table, name) == ("bar_size", "enforce_stock"):
                        from bar_stock_service import SOFT_STOCK_CODES
                        conn.execute(
                            text("UPDATE bar_size SET enforce_stock = 0 WHERE code IN :codes")
                            .bindparams(bindparam("codes", expanding=True)),
                            {"codes": list(SOFT_STOCK_CODES)})


def create_db():
    from models import Base
    from bar_stock_service import seed_sizes
    # ✅ ตารางใหม่ bar_size / bar_stock_move ถูกสร้างที่นี่ (ตารางเดิมไม่ถูกแตะ)
    Base.metadata.create_all(bind=engine)
    _add_missing_columns()   # 💵 คอลัมน์ลิ้นชักเงินสด
    # ✅ ใส่ขนาดทองแท่งมาตรฐาน (ถ้ายังไม่มี)
    db = SessionLocal()
    try:
        seed_sizes(db)
    finally:
        db.close()

def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()