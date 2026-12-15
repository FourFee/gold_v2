from datetime import datetime, timezone

from fastapi import APIRouter, HTTPException
import httpx

router = APIRouter(prefix="/gold-price", tags=["gold-price"])

_EXTERNAL = "https://api.chnwt.dev/thai-gold-api/latest"
_last: dict = {"data": None, "fetched_at": None}  # เก็บไว้เฉพาะสำหรับ fallback ถ้า external ล่ม


@router.get("/live")
async def get_live_gold_price():
    try:
        async with httpx.AsyncClient(timeout=5) as client:
            r = await client.get(_EXTERNAL)
            r.raise_for_status()
            data = r.json()["response"]
        _last["data"] = data
        _last["fetched_at"] = datetime.now(timezone.utc).isoformat()
        return {**data, "stale": False, "fetched_at": _last["fetched_at"]}
    except Exception:
        if _last["data"]:
            # ⚠️ ดึงราคาใหม่ไม่ได้ → ส่งราคาล่าสุดที่เคยดึงได้ พร้อมบอกว่าเป็นราคาเก่า
            return {**_last["data"], "stale": True, "fetched_at": _last["fetched_at"]}
        raise HTTPException(status_code=503, detail="ไม่สามารถดึงราคาทองได้")
