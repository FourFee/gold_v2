from fastapi import FastAPI
from pydantic import BaseModel
from datetime import datetime

app = FastAPI()

class IDCard(BaseModel):
    citizen_id: str
    name_th: str
    address: str

@app.post("/api/idcard")
def receive_idcard(data: IDCard):
    # 🔒 ไม่พิมพ์ชื่อ/ที่อยู่/เลขบัตรเต็มลง log (PDPA)
    print(f"[{datetime.now()}] ได้รับข้อมูลบัตร: ****{data.citizen_id[-4:]}")
    return {"status": "ok"}
