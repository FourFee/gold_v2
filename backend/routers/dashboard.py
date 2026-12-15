# path: gold/backend/routers/dashboard.py

from fastapi import APIRouter, Depends, Query, HTTPException
from sqlalchemy.orm import Session
from sqlalchemy import func, and_
from database import get_db
from models import BarGold, AllGoldTransaction, PortTx, WholesalerPickup
from bar_stock_service import stock_summary
from datetime import datetime, timedelta, timezone
from collections import defaultdict
from typing import Optional
from routers.periods import start_of_week, now_bkk, bkk_to_utc, utc_to_bkk

router = APIRouter()

def get_period_label(date: datetime, period: str):
    if period == "day":
        return date.strftime("%d/%m")
    elif period == "week":
        ws = start_of_week(date)
        we = ws + timedelta(days=6)
        return f"{ws.strftime('%d/%m')} - {we.strftime('%d/%m')}"
    else: # month
        return date.strftime("%b %Y")

def get_sortable_period_key(date: datetime, period: str):
    if period == "day":
        return date.replace(hour=0, minute=0, second=0, microsecond=0)
    elif period == "week":
        return start_of_week(date).replace(hour=0, minute=0, second=0, microsecond=0)
    else: # month
        return date.replace(day=1, hour=0, minute=0, second=0, microsecond=0)

def _parse_date(value: str, fmt: str = "%Y-%m-%d") -> datetime:
    """อ่านวันที่จาก query — ผิดรูปแบบตอบ 400 พร้อมข้อความ แทน error 500"""
    try:
        return datetime.strptime(value, fmt)
    except (ValueError, TypeError):
        raise HTTPException(400, f"รูปแบบวันที่ไม่ถูกต้อง: {value!r} (ต้องเป็น YYYY-MM-DD)")


# 🌐 บิลทองแท่งเก่าที่ร้านลงชื่อตัวเองแทนการซื้อ/ขายกับเว็บ (ก่อนมีหน้าพอร์ตเว็บ)
#    ชื่อ "จินดา" + นามสกุลว่าง/จินดา/จา/-/. หรือชื่อเว็บ Cs, Classic
#    ซื้อเข้า = ซื้อจากเว็บ · ขายออก = ขายคืนเว็บ — แยกแค่ตอนสรุป ไม่แก้ข้อมูลและไม่กระทบสต๊อกตู้
WEB_FIRSTNAME = "จินดา"
WEB_LASTNAMES = {"", "-", ".", "จินดา", "จา", "cs", "classic"}


def is_web_bill(b) -> bool:
    return (b.firstname or "").strip() == WEB_FIRSTNAME and \
        (b.lastname or "").strip().lower() in WEB_LASTNAMES


@router.get("/dashboard/summary")
def get_summary(
    period: str = Query("month"), 
    # สำหรับวัน
    specific_date: Optional[str] = Query(None),
    # สำหรับสัปดาห์
    week_start: Optional[str] = Query(None),
    week_end: Optional[str] = Query(None),
    # สำหรับเดือน
    month: Optional[int] = Query(None),
    year: Optional[int] = Query(None),
    # พารามิเตอร์ใหม่จาก frontend
    date_str: Optional[str] = Query(None),
    start_date: Optional[str] = Query(None),
    end_date: Optional[str] = Query(None),
    db: Session = Depends(get_db)
):
    # 🔴 ปัญหา: ถ้าไม่มีพารามิเตอร์ที่ตรงกับเงื่อนไขใดๆ จะเกิด error
    # 🔴 ต้องเพิ่มเงื่อนไข default
    
    # ถ้า period=all ไม่กรองวันที่ ดึงข้อมูลทั้งหมด
    # period=all → ใช้ช่วงกว้างสุด แล้วคำนวณด้วยโค้ดชุดเดียวกับช่วงอื่น (ได้ต้นทุน/กำไรครบทุกช่อง)
    all_range = period == "all"
    if all_range:
        start_date_obj = datetime(2000, 1, 1)
        end_date_obj = datetime(2100, 1, 1)

    # จัดลำดับความสำคัญของพารามิเตอร์
    # 1. ถ้ามี start_date และ end_date จาก frontend (priority สูงสุด)
    if all_range:
        pass
    elif start_date and end_date:
        start_date_obj = _parse_date(start_date, '%Y-%m-%d')
        end_date_obj = _parse_date(end_date, '%Y-%m-%d').replace(hour=23, minute=59, second=59)
    
    # 2. ถ้ามีพารามิเตอร์เฉพาะเจาะจงตาม period
    elif period == "day" and (specific_date or date_str):
        date_to_use = specific_date if specific_date else date_str
        start_date_obj = _parse_date(date_to_use, '%Y-%m-%d')
        end_date_obj = start_date_obj.replace(hour=23, minute=59, second=59)
    
    elif period == "week" and week_start and week_end:
        start_date_obj = _parse_date(week_start, '%Y-%m-%d')
        end_date_obj = _parse_date(week_end, '%Y-%m-%d').replace(hour=23, minute=59, second=59)
    
    elif period == "month" and month and year:
        start_date_obj = datetime(year, month, 1)
        if month == 12:
            end_date_obj = datetime(year + 1, 1, 1) - timedelta(seconds=1)
        else:
            end_date_obj = datetime(year, month + 1, 1) - timedelta(seconds=1)
    
    # 3. ถ้ามีแค่ date_str อย่างเดียว (จาก frontend)
    elif date_str:
        selected_date = _parse_date(date_str, '%Y-%m-%d')
        
        if period == "day":
            start_date_obj = selected_date.replace(hour=0, minute=0, second=0, microsecond=0)
            end_date_obj = selected_date.replace(hour=23, minute=59, second=59, microsecond=999999)
        elif period == "week":
            # สัปดาห์ร้าน อาทิตย์–เสาร์
            start_date_obj = start_of_week(selected_date)
            start_date_obj = start_date_obj.replace(hour=0, minute=0, second=0, microsecond=0)
            end_date_obj = start_date_obj + timedelta(days=6, hours=23, minutes=59, seconds=59, microseconds=999999)
        else:  # month
            start_date_obj = selected_date.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
            next_month = start_date_obj.replace(month=start_date_obj.month+1, day=1) if start_date_obj.month < 12 else start_date_obj.replace(year=start_date_obj.year+1, month=1, day=1)
            end_date_obj = next_month - timedelta(microseconds=1)
    
    # 4. ถ้าไม่มีพารามิเตอร์ใดๆเลย (default)
    else:
        today = now_bkk()   # วันนี้ตามเวลาไทย (server เป็น UTC)
        if period == "day":
            start_date_obj = today.replace(hour=0, minute=0, second=0, microsecond=0)
            end_date_obj = today.replace(hour=23, minute=59, second=59, microsecond=999999)
        elif period == "week":
            start_date_obj = start_of_week(today)
            start_date_obj = start_date_obj.replace(hour=0, minute=0, second=0, microsecond=0)
            end_date_obj = start_date_obj + timedelta(days=6, hours=23, minutes=59, seconds=59, microseconds=999999)
        else:  # month
            start_date_obj = today.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
            next_month = start_date_obj.replace(month=start_date_obj.month+1, day=1) if start_date_obj.month < 12 else start_date_obj.replace(year=start_date_obj.year+1, month=1, day=1)
            end_date_obj = next_month - timedelta(microseconds=1)

    # ✅ ตอนนี้ได้ start_date_obj และ end_date_obj แล้ว (เป็นเวลาไทย)
    # 🕖 DB เก็บ UTC → แปลงช่วงเวลาไทยเป็น UTC ก่อนกรอง (รายการ 00:00–07:00 ไม่ตกไปวันก่อน)
    if not all_range:
        start_date_obj = bkk_to_utc(start_date_obj)
        end_date_obj = bkk_to_utc(end_date_obj)
    
    # ดึงข้อมูลในช่วงวันที่ที่กำหนด
    all_transactions_period = db.query(AllGoldTransaction).filter(
        AllGoldTransaction.date >= start_date_obj,
        AllGoldTransaction.date <= end_date_obj
    ).all()
    
    bar_transactions_period = db.query(BarGold).filter(
        BarGold.date >= start_date_obj,
        BarGold.date <= end_date_obj
    ).all()

    # ✅ แก้ไข: เพิ่มการคำนวณ diamondBuyIn และ diamondSellOut
    sell_out_total = sum(t.sellOut or 0.0 for t in all_transactions_period)
    exchange_total = sum(t.exchange or 0.0 for t in all_transactions_period)
    buy_in_total = sum(t.buyIn or 0.0 for t in all_transactions_period)
    expenses_total = sum(t.expenses or 0.0 for t in all_transactions_period)
    diamond_buy_in_total = sum(t.diamondBuyIn or 0.0 for t in all_transactions_period)
    diamond_sell_out_total = sum(t.diamondSellOut or 0.0 for t in all_transactions_period)
    
    # 📌 คำนวณยอดทองแท่งเป็นน้ำหนัก (รวมราคาด้วย)
    # ลูกค้าจริงเท่านั้น — บิลชื่อร้าน (is_web_bill) ไปนับเป็นซื้อจากเว็บ / ขายคืนเว็บแทน
    bar_buy_transactions = [t for t in bar_transactions_period if t.mode == "sell" and not is_web_bill(t)]
    bar_sell_transactions = [t for t in bar_transactions_period if t.mode == "buy" and not is_web_bill(t)]
    web_bill_buys = [t for t in bar_transactions_period if t.mode == "sell" and is_web_bill(t)]
    web_bill_sells = [t for t in bar_transactions_period if t.mode == "buy" and is_web_bill(t)]
    
    bar_buy_total_weight = sum(t.weightBaht or 0.0 for t in bar_buy_transactions) * 15.244
    bar_sell_total_weight = sum(t.weightBaht or 0.0 for t in bar_sell_transactions) * 15.244
    
    # ✅ แก้ไข: ใช้ฟิลด์ amount แทน (จำนวนเงินบาท)
    bar_buy_amount = sum(t.amount or 0.0 for t in bar_buy_transactions)  # ทองแท่งซื้อเข้า
    bar_sell_amount = sum(t.amount or 0.0 for t in bar_sell_transactions)  # ทองแท่งขายออก
    
    # ✅ แก้ไข: คำนวณราคาเฉลี่ยต่อบาทน้ำหนัก
    total_bar_buy_baht = sum(t.weightBaht or 0.0 for t in bar_buy_transactions)
    total_bar_sell_baht = sum(t.weightBaht or 0.0 for t in bar_sell_transactions)
    
    avg_bar_buy_price_per_baht = bar_buy_amount / total_bar_buy_baht if total_bar_buy_baht > 0 else 0.0
    avg_bar_sell_price_per_baht = bar_sell_amount / total_bar_sell_baht if total_bar_sell_baht > 0 else 0.0
    
    # ✅ แก้ไข: คำนวณราคาเฉลี่ยต่อกรัม
    avg_bar_buy_price_per_gram = bar_buy_amount / bar_buy_total_weight if bar_buy_total_weight > 0 else 0.0
    avg_bar_sell_price_per_gram = bar_sell_amount / bar_sell_total_weight if bar_sell_total_weight > 0 else 0.0

    # 🪙 ต้นทุนทองแท่ง = ทองที่ร้านได้มาในช่วงนี้ทั้ง 2 ทาง (ซื้อบนเว็บ 96.5% + รับซื้อจากลูกค้า)
    #    ต้นทุนเฉลี่ยต่อบาท = เงินที่จ่ายรวม ÷ น้ำหนักรวม
    #    ช่วงนี้ไม่มีการซื้อเลย → ใช้ต้นทุนเฉลี่ยของทองที่ยังอยู่ในพอร์ตเว็บแทน
    web_buys = db.query(PortTx).filter(
        PortTx.port == "965", PortTx.type == "buy",
        PortTx.date >= start_date_obj, PortTx.date <= end_date_obj,
    ).all()
    web_buy_baht = sum(abs(t.weight or 0.0) for t in web_buys if (t.amount or 0) > 0)
    web_buy_amount = sum(t.amount or 0.0 for t in web_buys if (t.amount or 0) > 0)
    web_buy_baht += sum(t.weightBaht or 0.0 for t in web_bill_buys if (t.amount or 0) > 0)
    web_buy_amount += sum(t.amount or 0.0 for t in web_bill_buys if (t.amount or 0) > 0)
    avg_web_buy_price_per_baht = web_buy_amount / web_buy_baht if web_buy_baht > 0 else 0.0
    cost_baht = web_buy_baht + total_bar_buy_baht
    if cost_baht > 0:
        bar_cost_per_baht = (web_buy_amount + bar_buy_amount) / cost_baht
        bar_cost_source = "period"
    else:
        from routers.web_port import _avg_cost
        bar_cost_per_baht = _avg_cost(db, "965") or 0.0
        bar_cost_source = "port" if bar_cost_per_baht else "none"
    bar_real_profit = (avg_bar_sell_price_per_baht - bar_cost_per_baht) * total_bar_sell_baht \
        if (total_bar_sell_baht > 0 and bar_cost_per_baht > 0) else 0.0

    # 🌐 ขายคืนเว็บ: พอร์ต 965 (บาท) + พอร์ต 9999 (กรัม, มาจากหลอมรูปพรรณ) — แปลง 9999 เป็นบาท 96.5% ตามเนื้อทอง
    web_sells = db.query(PortTx).filter(
        PortTx.type == "sell", PortTx.port.in_(["965", "9999"]),
        PortTx.date >= start_date_obj, PortTx.date <= end_date_obj,
    ).all()
    ws965 = [t for t in web_sells if t.port == "965"]
    ws9999 = [t for t in web_sells if t.port == "9999"]
    web_sell_965_baht = sum(abs(t.weight or 0.0) for t in ws965)
    web_sell_965_amount = sum(t.amount or 0.0 for t in ws965)
    web_sell_965_baht += sum(t.weightBaht or 0.0 for t in web_bill_sells)
    web_sell_965_amount += sum(t.amount or 0.0 for t in web_bill_sells)
    web_sell_9999_gram = sum(abs(t.weight or 0.0) for t in ws9999)
    web_sell_9999_amount = sum(t.amount or 0.0 for t in ws9999)
    web_sell_baht = web_sell_965_baht + web_sell_9999_gram * (0.9999 / 0.965) / 15.244
    web_sell_amount = web_sell_965_amount + web_sell_9999_amount
    avg_web_sell_price_per_baht = web_sell_amount / web_sell_baht if web_sell_baht > 0 else 0.0
    # กำไรขายคืนเว็บ นับเฉพาะพอร์ต 965 (ทองแท่ง) — 99.99% มาจากหลอมรูปพรรณ ต้นทุนอยู่ฝั่งรูปพรรณ
    web_sell_profit = (web_sell_965_amount - bar_cost_per_baht * web_sell_965_baht) \
        if (web_sell_965_baht > 0 and bar_cost_per_baht > 0) else 0.0

    # 💍 ราคาเฉลี่ยทองรูปพรรณ: นับจาก "ธุรกรรมทองทั้งหมด" (สรุปยอดรายวัน) เท่านั้น
    #    ไม่ใช้ตารางหน้าทองรูปพรรณ เพราะหน้านั้นลงลูกค้าไม่ครบทุกคน
    #    ใช้เฉพาะวันที่กรอกทั้งกรัมและยอดเงิน — วันที่มีอย่างใดอย่างหนึ่งจะทำให้ราคาเฉลี่ยเพี้ยน
    orn_buy_rows  = [t for t in all_transactions_period if (t.buyIn or 0) > 0 and (t.buyInAmount or 0) > 0]
    orn_sell_rows = [t for t in all_transactions_period if (t.sellOut or 0) > 0 and (t.sellOutAmount or 0) > 0]
    orn_buy_weight  = sum(t.buyIn for t in orn_buy_rows)
    orn_sell_weight = sum(t.sellOut for t in orn_sell_rows)
    orn_buy_amount  = sum(t.buyInAmount for t in orn_buy_rows)
    orn_sell_amount = sum(t.sellOutAmount for t in orn_sell_rows)
    BAHT_TO_GRAM_ORN = 15.2   # ✅ ร้านใช้ 15.2 ก./บาท สำหรับรูปพรรณ (ตั้งใจ ไม่ใช่ 15.16) — ยืนยันโดยเจ้าของ 2026-12-15
    avg_orn_buy_price_per_baht  = (orn_buy_amount  / (orn_buy_weight  / BAHT_TO_GRAM_ORN)) if orn_buy_weight  > 0 else 0.0
    avg_orn_sell_price_per_baht = (orn_sell_amount / (orn_sell_weight / BAHT_TO_GRAM_ORN)) if orn_sell_weight > 0 else 0.0

    plated_gold_total = sum(t.platedGold or 0.0 for t in all_transactions_period)

    # 💍 กำไรทองรูปพรรณ = (ราคาขายเฉลี่ย − ต้นทุนเฉลี่ย) × น้ำหนักที่ขาย + ค่าเปลี่ยนทอง (exchangeAmount)
    #    ช่วงนี้ไม่มีรับซื้อที่กรอกครบ → ใช้ต้นทุนเฉลี่ย 90 วันล่าสุดแทน
    orn_cost_per_baht = avg_orn_buy_price_per_baht
    orn_cost_source = "period" if orn_cost_per_baht > 0 else "none"
    if orn_cost_per_baht <= 0:
        recent = db.query(AllGoldTransaction).filter(
            AllGoldTransaction.date >= end_date_obj - timedelta(days=90),
            AllGoldTransaction.date <= end_date_obj,
            AllGoldTransaction.buyIn > 0, AllGoldTransaction.buyInAmount > 0,
        ).all()
        rw = sum(t.buyIn for t in recent)
        if rw > 0:
            orn_cost_per_baht = sum(t.buyInAmount for t in recent) / (rw / BAHT_TO_GRAM_ORN)
            orn_cost_source = "recent90"
    orn_sell_baht = orn_sell_weight / BAHT_TO_GRAM_ORN
    orn_trade_profit = (avg_orn_sell_price_per_baht - orn_cost_per_baht) * orn_sell_baht \
        if (orn_sell_baht > 0 and orn_cost_per_baht > 0) else 0.0
    exchange_income = sum(t.exchangeAmount or 0.0 for t in all_transactions_period)
    orn_profit = orn_trade_profit + exchange_income
    # วันที่กรอกกรัมแต่ไม่กรอกเงิน (หรือกลับกัน) — ไม่ถูกนับในกำไร ให้หน้าเว็บเตือน
    orn_incomplete_days = sum(1 for t in all_transactions_period
                              if ((t.buyIn or 0) > 0) != ((t.buyInAmount or 0) > 0)
                              or ((t.sellOut or 0) > 0) != ((t.sellOutAmount or 0) > 0))

    # 💰 กำไรสุทธิ (เงินบาทล้วน ไม่ปนกรัม)
    #    = กำไรทองแท่ง (ขายลูกค้า + ขายคืนเว็บ 96.5%) + กำไรรูปพรรณ + ดอกเบี้ยจำนำ + เพชร (ขาย−ซื้อ) − ค่าใช้จ่าย
    #    ⚠️ เงินต้นจำนำ/ไถ่ ไม่ใช่กำไร จึงไม่นับ
    diamond_net = diamond_sell_out_total - diamond_buy_in_total
    interest_sum = sum(t.interest or 0.0 for t in all_transactions_period)
    net_profit = bar_real_profit + web_sell_profit + orn_profit + interest_sum + diamond_net - expenses_total

    gold_out = exchange_total + sell_out_total 

    redeem_total = sum(t.redeem or 0.0 for t in all_transactions_period)
    interest_total = sum(t.interest or 0.0 for t in all_transactions_period)
    pawn_total = sum(t.pawn or 0.0 for t in all_transactions_period)
    total_pawn_flow = redeem_total - pawn_total

    return {
        "sellOut": sell_out_total,
        "exchange": exchange_total,
        "buyIn": buy_in_total,
        "bar_buy": bar_buy_total_weight,
        "bar_sell": bar_sell_total_weight,
        "plated_gold": plated_gold_total,
        "redeem": redeem_total,
        "interest": interest_total,
        "pawn": pawn_total,
        "total_pawn_flow": total_pawn_flow,
        "expenses": expenses_total,
        "gold_out": gold_out,
        "diamondBuyIn": diamond_buy_in_total,
        "diamondSellOut": diamond_sell_out_total,
        
        # ✅ เพิ่ม: ข้อมูลราคาทองแท่ง
        "bar_buy_amount": bar_buy_amount,  # จำนวนเงินทองแท่งซื้อเข้า (บาท)
        "bar_sell_amount": bar_sell_amount,  # จำนวนเงินทองแท่งขายออก (บาท)
        "avg_bar_buy_price_per_baht": avg_bar_buy_price_per_baht,  # ราคาเฉลี่ยต่อบาทน้ำหนัก (ซื้อเข้า)
        "avg_bar_sell_price_per_baht": avg_bar_sell_price_per_baht,  # ราคาเฉลี่ยต่อบาทน้ำหนัก (ขายออก)
        "avg_bar_buy_price_per_gram": avg_bar_buy_price_per_gram,  # ราคาเฉลี่ยต่อกรัม (ซื้อเข้า)
        "avg_bar_sell_price_per_gram": avg_bar_sell_price_per_gram,  # ราคาเฉลี่ยต่อกรัม (ขายออก)
        "bar_profit": bar_sell_amount - bar_buy_amount,
        # 🪙 ต้นทุนทองแท่ง (เว็บ + รับซื้อลูกค้า) และกำไรจริง
        "web_buy_baht": web_buy_baht,
        "web_buy_amount": web_buy_amount,
        "avg_web_buy_price_per_baht": avg_web_buy_price_per_baht,
        "bar_cost_per_baht": bar_cost_per_baht,
        "bar_cost_source": bar_cost_source,      # period = จากการซื้อในช่วงนี้, port = ต้นทุนพอร์ตเว็บ, none = ไม่มีข้อมูล
        "bar_real_profit": bar_real_profit,
        "web_sell_baht": web_sell_baht,
        "web_sell_amount": web_sell_amount,
        "avg_web_sell_price_per_baht": avg_web_sell_price_per_baht,
        "web_sell_965_baht": web_sell_965_baht,
        "web_sell_9999_gram": web_sell_9999_gram,
        "web_sell_profit": web_sell_profit,
        "avg_orn_buy_price_per_baht":  avg_orn_buy_price_per_baht,
        "avg_orn_sell_price_per_baht": avg_orn_sell_price_per_baht,
        "orn_buy_amount": sum(t.buyInAmount or 0.0 for t in all_transactions_period),
        "orn_sell_amount": sum(t.sellOutAmount or 0.0 for t in all_transactions_period),
        "orn_cost_per_baht": orn_cost_per_baht,
        "orn_cost_source": orn_cost_source,
        "orn_sell_baht": orn_sell_baht,
        "orn_trade_profit": orn_trade_profit,
        "exchange_income": exchange_income,
        "orn_profit": orn_profit,
        "orn_incomplete_days": orn_incomplete_days,
        "diamond_net": diamond_net,
        "net_profit": net_profit,
        # 💍 รูปพรรณที่ไม่ได้ผ่านหน้าธุรกรรม (กรัม)
        "orn_from_wholesaler_gram": sum(p.weight_gram or 0.0 for p in db.query(WholesalerPickup).filter(
            WholesalerPickup.pickup_date >= start_date_obj, WholesalerPickup.pickup_date <= end_date_obj).all()),
        "orn_melt_gram": sum(t.ornament_gram or 0.0 for t in db.query(PortTx).filter(
            PortTx.type == "melt", PortTx.date >= start_date_obj, PortTx.date <= end_date_obj).all()),
    }


@router.get("/dashboard/all-transactions-graph")
def get_all_transactions_graph_data(
    period: str = Query("month"), 
    date_str: Optional[str] = Query(None),
    start_date: Optional[str] = Query(None),
    end_date: Optional[str] = Query(None),
    db: Session = Depends(get_db)
):
    # period=all — ดึงทุกข้อมูล group by month ไม่กรองวันที่
    if period == "all":
        transactions  = db.query(AllGoldTransaction).order_by(AllGoldTransaction.date).all()
        bar_transactions = db.query(BarGold).order_by(BarGold.date).all()
        agg = defaultdict(lambda: {"redeem":0.0,"interest":0.0,"pawn":0.0,"buyIn":0.0,
            "exchange":0.0,"sellOut":0.0,"expenses":0.0,"diamondBuyIn":0.0,
            "diamondSellOut":0.0,"platedGold":0.0,"bar_buy":0.0,"bar_sell":0.0,
            "bar_buy_amount":0.0,"bar_sell_amount":0.0,
            "gold_out":0.0,"total_pawn_flow":0.0})
        for t in transactions:
            k = utc_to_bkk(t.date).replace(day=1, hour=0, minute=0, second=0, microsecond=0)
            agg[k]["redeem"]       += t.redeem or 0.0
            agg[k]["interest"]     += t.interest or 0.0
            agg[k]["pawn"]         += t.pawn or 0.0
            agg[k]["buyIn"]        += t.buyIn or 0.0
            agg[k]["exchange"]     += t.exchange or 0.0
            agg[k]["sellOut"]      += t.sellOut or 0.0
            agg[k]["expenses"]     += t.expenses or 0.0
            agg[k]["diamondBuyIn"] += t.diamondBuyIn or 0.0
            agg[k]["diamondSellOut"]+= t.diamondSellOut or 0.0
            agg[k]["platedGold"]   += t.platedGold or 0.0
            agg[k]["gold_out"]     += (t.sellOut or 0.0) + (t.exchange or 0.0)
        for b in bar_transactions:
            if is_web_bill(b):
                continue   # 🌐 บิลซื้อ/ขายกับเว็บ ไม่ใช่ลูกค้า — ไม่นับ เหมือนการ์ดสรุป
            k = utc_to_bkk(b.date).replace(day=1, hour=0, minute=0, second=0, microsecond=0)
            if b.mode == "sell":
                agg[k]["bar_buy"]        += (b.weightBaht or 0.0) * 15.244
                agg[k]["bar_buy_amount"] += b.amount or 0.0
            elif b.mode == "buy":
                agg[k]["bar_sell"]        += (b.weightBaht or 0.0) * 15.244
                agg[k]["bar_sell_amount"] += b.amount or 0.0
        for k in agg:
            agg[k]["total_pawn_flow"] = agg[k]["redeem"] - agg[k]["pawn"]
        result = []
        for k in sorted(agg.keys()):
            result.append({"label": k.strftime("%b %Y"), "date": k.isoformat(), **agg[k]})
        return result

    # ✅ แก้ไข: จัดการกับพารามิเตอร์ต่างๆ

    # 1. ถ้ามี start_date และ end_date จาก frontend
    if start_date and end_date:
        start_date_for_query = _parse_date(start_date, '%Y-%m-%d')
        end_date_for_query = _parse_date(end_date, '%Y-%m-%d')
        selected_date = end_date_for_query
    # 2. ถ้ามีแค่ date_str
    elif date_str:
        selected_date = _parse_date(date_str, '%Y-%m-%d')
    # 3. Default
    else:
        selected_date = now_bkk().replace(hour=0, minute=0, second=0, microsecond=0)
    
    # ถ้าไม่มี start_date, end_date ต้องคำนวณตาม period
    if not (start_date and end_date):
        if period == "day":
            # 30 วันย้อนหลัง
            num_periods = 30
            start_date_for_query = selected_date - timedelta(days=num_periods - 1)
        elif period == "week":
            # 3 เดือนย้อนหลัง (ประมาณ 12 สัปดาห์)
            num_periods = 12
            start_of_selected_week = start_of_week(selected_date)
            start_date_for_query = start_of_selected_week - timedelta(weeks=num_periods - 1)
        else:  # month
            # 12 เดือนย้อนหลัง
            num_periods = 12
            start_of_selected_month = selected_date.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
            target_year = start_of_selected_month.year
            target_month = start_of_selected_month.month - (num_periods - 1)
            while target_month <= 0:
                target_month += 12
                target_year -= 1
            start_date_for_query = datetime(target_year, target_month, 1)
        
        end_date_for_query = selected_date
    

    # ดึงข้อมูลในช่วงวันที่ที่กำหนด — ช่วงเป็นวันไทย ตั้งแต่ 00:00 วันแรก ถึงก่อน 00:00 ของวันถัดจากวันสุดท้าย
    #   (เดิมใช้ <= วันสุดท้าย 00:00 ทำให้กราฟไม่มีข้อมูลของวันสุดท้าย)
    q_start = bkk_to_utc(start_date_for_query)
    q_end = bkk_to_utc(end_date_for_query.replace(hour=0, minute=0, second=0, microsecond=0) + timedelta(days=1))
    transactions = db.query(AllGoldTransaction).filter(
        AllGoldTransaction.date >= q_start,
        AllGoldTransaction.date < q_end
    ).order_by(AllGoldTransaction.date).all()
    
    bar_transactions = db.query(BarGold).filter(
        BarGold.date >= q_start,
        BarGold.date < q_end
    ).order_by(BarGold.date).all()
    
    # ใช้ defaultdict สำหรับรวมข้อมูล
    raw_aggregated_data = defaultdict(lambda: {
        "gold_out": 0.0,
        "redeem": 0.0,
        "interest": 0.0,
        "pawn": 0.0,
        "buyIn": 0.0,
        "exchange": 0.0,
        "sellOut": 0.0,
        "expenses": 0.0,
        "diamondBuyIn": 0.0,
        "diamondSellOut": 0.0,
        "platedGold": 0.0,
        "bar_buy": 0.0,
        "bar_sell": 0.0,
        "bar_buy_amount": 0.0,
        "bar_sell_amount": 0.0,
        "total_pawn_flow": 0.0,
    })

    # รวมข้อมูลจาก AllGoldTransaction
    for t in transactions:
        key = get_sortable_period_key(utc_to_bkk(t.date), period)
        
        raw_aggregated_data[key]["gold_out"] += (t.sellOut or 0.0) + (t.exchange or 0.0)
        raw_aggregated_data[key]["redeem"] += (t.redeem or 0.0)
        raw_aggregated_data[key]["interest"] += (t.interest or 0.0)
        raw_aggregated_data[key]["pawn"] += (t.pawn or 0.0)
        raw_aggregated_data[key]["buyIn"] += (t.buyIn or 0.0)
        raw_aggregated_data[key]["exchange"] += (t.exchange or 0.0)
        raw_aggregated_data[key]["sellOut"] += (t.sellOut or 0.0)
        raw_aggregated_data[key]["expenses"] += (t.expenses or 0.0)
        raw_aggregated_data[key]["diamondBuyIn"] += (t.diamondBuyIn or 0.0)
        raw_aggregated_data[key]["diamondSellOut"] += (t.diamondSellOut or 0.0)
        raw_aggregated_data[key]["platedGold"] += (t.platedGold or 0.0)

    # รวมข้อมูลจาก BarGold
    for b in bar_transactions:
        if is_web_bill(b):
            continue   # 🌐 บิลซื้อ/ขายกับเว็บ ไม่ใช่ลูกค้า — ไม่นับ เหมือนการ์ดสรุป
        key = get_sortable_period_key(utc_to_bkk(b.date), period)
        if b.mode == "sell":  # ซื้อเข้า (ลูกค้าขายให้ร้าน)
            raw_aggregated_data[key]["bar_buy"] += (b.weightBaht or 0.0) * 15.244
            raw_aggregated_data[key]["bar_buy_amount"] += (b.amount or 0.0)
        elif b.mode == "buy":  # ขายออก (ร้านขายให้ลูกค้า)
            raw_aggregated_data[key]["bar_sell"] += (b.weightBaht or 0.0) * 15.244
            raw_aggregated_data[key]["bar_sell_amount"] += (b.amount or 0.0)

    # คำนวณ total_pawn_flow
    for key in raw_aggregated_data:
        data = raw_aggregated_data[key]
        data["total_pawn_flow"] = (data["redeem"] or 0.0) - (data["pawn"] or 0.0)

    # ถ้าไม่ได้ระบุ start_date และ end_date ให้สร้าง expected_period_keys ตาม num_periods
    if not (start_date and end_date):
        # สร้างวันที่ที่คาดหวัง
        expected_period_keys = []
        current_period_iter = start_date_for_query
        
        for _ in range(num_periods):
            key = get_sortable_period_key(current_period_iter, period)
            expected_period_keys.append(key)
            
            if period == "day":
                current_period_iter += timedelta(days=1)
            elif period == "week":
                current_period_iter += timedelta(weeks=1)
            else: # month
                if current_period_iter.month == 12:
                    current_period_iter = current_period_iter.replace(year=current_period_iter.year + 1, month=1, day=1)
                else:
                    current_period_iter = current_period_iter.replace(month=current_period_iter.month + 1, day=1)
    else:
        # ถ้าระบุ start_date และ end_date ให้สร้างช่วงวันที่ตาม period
        expected_period_keys = []
        current_period_iter = start_date_for_query
        
        while current_period_iter <= end_date_for_query:
            key = get_sortable_period_key(current_period_iter, period)
            # ตรวจสอบว่า key นี้ยังไม่มีใน expected_period_keys (ป้องกันซ้ำ)
            if key not in [k for k in expected_period_keys]:
                expected_period_keys.append(key)
            
            if period == "day":
                current_period_iter += timedelta(days=1)
            elif period == "week":
                current_period_iter += timedelta(weeks=1)
            else: # month
                if current_period_iter.month == 12:
                    current_period_iter = current_period_iter.replace(year=current_period_iter.year + 1, month=1, day=1)
                else:
                    current_period_iter = current_period_iter.replace(month=current_period_iter.month + 1, day=1)

    # สร้างข้อมูลสุดท้าย
    final_all_transactions_graph_data = []
    for expected_key in expected_period_keys:
        label = get_period_label(expected_key, period)
        data_point = raw_aggregated_data.get(expected_key, {
            "gold_out": 0.0,
            "redeem": 0.0,
            "interest": 0.0,
            "pawn": 0.0,
            "buyIn": 0.0,
            "exchange": 0.0,
            "sellOut": 0.0,
            "expenses": 0.0,
            "diamondBuyIn": 0.0,
            "diamondSellOut": 0.0,
            "platedGold": 0.0,
            "bar_buy": 0.0,
            "bar_sell": 0.0,
            "bar_buy_amount": 0.0,
            "bar_sell_amount": 0.0,
            "total_pawn_flow": 0.0,
        })
        final_all_transactions_graph_data.append({
            "label": label,
            "date": expected_key.strftime('%Y-%m-%d'),
            **data_point
        })

    return final_all_transactions_graph_data

@router.get("/dashboard/bar-gold-stock")
def get_bar_gold_stock(db: Session = Depends(get_db)):
    """สต๊อกทองแท่งคงเหลือ แยกตามขนาด (จาก bar_stock_move)

    ✅ เลิกใช้สูตรเดิมที่นับเฉพาะบิล >= 5 บาท และซ่อนยอด < 4 บาท
    ✅ แท่ง "อื่นๆ" (น้ำหนักไม่มาตรฐาน) ไม่นับรวม
    ยังส่ง remaining_baht / remaining_grams ให้หน้าเดิมใช้ได้ + by_size สำหรับตารางแยกขนาด
    """
    s = stock_summary(db)
    return {
        "remaining_baht": s["total_baht"],
        "remaining_grams": s["total_gram"],
        "has_opening": s["has_opening"],
        "last_count_date": s["last_count_date"],
        "by_size": s["sizes"],
        "pending_pickup": s["pending_pickup"],
    }


# ======================================================================
# 💵 ลิ้นชักเงินสด: เงินเข้า − เงินออก แยกเงินสด/เงินโอน และขาด/เกิน
# ======================================================================
# เงินเข้า (บาท) : ไถ่, ดอก, ขายทองรูปพรรณ, เงินเปลี่ยนทอง, ขายเพชร, ขายทองแท่ง (จากตารางทองแท่ง)
# เงินออก (บาท) : จำนำ, ซื้อทองรูปพรรณ, ซื้อเพชร, ค่าใช้จ่าย, ซื้อทองแท่ง (จากตารางทองแท่ง)
# เงินสดเข้า = เงินเข้ารวม − รับโอน    |  เงินสดออก = เงินออกรวม − จ่ายโอน
# ควรมีในลิ้นชัก = เงินตั้งต้น + เงินสดเข้า − เงินสดออก
# ขาด/เกิน = เงินที่นับได้จริง − ควรมีในลิ้นชัก   (ติดลบ = ขาด, บวก = เกิน)
# ✅ แบ่งวันตามเวลาไทย (DB เก็บ UTC) — รายการ 00:00–07:00 ไม่ตกไปวันก่อน

BKK_TZ = timezone(timedelta(hours=7))
BAR_SHOP_BUYS_IN = "sell"    # ลูกค้าขายให้ร้าน
BAR_SHOP_SELLS_OUT = "buy"   # ร้านขายให้ลูกค้า

CASH_IN_FIELDS = {          # ชื่อที่ส่งออก : ฟิลด์ใน AllGoldTransaction
    "redeem": "redeem",                 # ไถ่
    "interest": "interest",             # ดอก
    "ornament_sell": "sellOutAmount",   # ขายทองรูปพรรณ
    "exchange": "exchangeAmount",       # เงินเปลี่ยนทอง
    "diamond_sell": "diamondSellOut",   # ขายเพชร
}
CASH_OUT_FIELDS = {
    "pawn": "pawn",                     # จำนำ
    "ornament_buy": "buyInAmount",      # ซื้อทองรูปพรรณ
    "diamond_buy": "diamondBuyIn",      # ซื้อเพชร
    "expenses": "expenses",             # ค่าใช้จ่าย
}


def _parse_day(value: str, field_name: str):
    try:
        return _parse_date(value, '%Y-%m-%d').date()
    except (ValueError, TypeError):
        raise HTTPException(status_code=400, detail=f"{field_name} ต้องเป็นรูปแบบ YYYY-MM-DD")


def _bkk_day(dt: datetime):
    """วันที่ตามเวลาไทยของค่าที่เก็บใน DB (naive = UTC)"""
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(BKK_TZ).date()


def _empty_day():
    return {
        "in": {k: 0.0 for k in list(CASH_IN_FIELDS) + ["bar_sell"]},
        "out": {k: 0.0 for k in list(CASH_OUT_FIELDS) + ["bar_buy"]},
        "transfer_in": 0.0,
        "transfer_out": 0.0,
        "opening_cash": None,
        "counted_cash": None,
    }


def _finish(d: dict) -> dict:
    total_in = sum(d["in"].values())
    total_out = sum(d["out"].values())
    cash_in = total_in - d["transfer_in"]
    cash_out = total_out - d["transfer_out"]
    net_cash = cash_in - cash_out
    expected = d["opening_cash"] + net_cash if d["opening_cash"] is not None else None
    diff = d["counted_cash"] - expected if (d["counted_cash"] is not None and expected is not None) else None
    return {
        **d,
        "total_in": total_in,
        "total_out": total_out,
        "cash_in": cash_in,
        "cash_out": cash_out,
        "net_cash": net_cash,
        "expected_cash": expected,
        "difference": diff,
    }


@router.get("/dashboard/cash-drawer")
def get_cash_drawer(
    start_date: Optional[str] = Query(None, description="YYYY-MM-DD ตามเวลาไทย (ไม่ใส่ = วันนี้)"),
    end_date: Optional[str] = Query(None, description="YYYY-MM-DD ตามเวลาไทย (ไม่ใส่ = เท่ากับ start_date)"),
    db: Session = Depends(get_db),
):
    start_day = _parse_day(start_date, "start_date") if start_date else datetime.now(BKK_TZ).date()
    end_day = _parse_day(end_date, "end_date") if end_date else start_day
    if end_day < start_day:
        raise HTTPException(status_code=400, detail="end_date ต้องไม่น้อยกว่า start_date")

    # ช่วงเวลาไทย 00:00 ของวันแรก ถึงก่อน 00:00 ของวันถัดจากวันสุดท้าย → แปลงเป็น UTC naive สำหรับเทียบกับ DB
    start_utc = datetime(start_day.year, start_day.month, start_day.day, tzinfo=BKK_TZ).astimezone(timezone.utc).replace(tzinfo=None)
    end_next = end_day + timedelta(days=1)
    end_utc = datetime(end_next.year, end_next.month, end_next.day, tzinfo=BKK_TZ).astimezone(timezone.utc).replace(tzinfo=None)

    days = defaultdict(_empty_day)

    rows = db.query(AllGoldTransaction).filter(
        AllGoldTransaction.date >= start_utc, AllGoldTransaction.date < end_utc
    ).order_by(AllGoldTransaction.date, AllGoldTransaction.id).all()
    for t in rows:
        d = days[_bkk_day(t.date)]
        for key, field in CASH_IN_FIELDS.items():
            d["in"][key] += getattr(t, field) or 0.0
        for key, field in CASH_OUT_FIELDS.items():
            d["out"][key] += getattr(t, field) or 0.0
        d["transfer_in"] += t.transferIn or 0.0
        d["transfer_out"] += t.transferOut or 0.0
        # ถ้าวันเดียวมีหลายรายการ: ใช้เงินตั้งต้นรายการแรกที่กรอก และยอดนับรายการสุดท้ายที่กรอก
        if t.openingCash is not None and d["opening_cash"] is None:
            d["opening_cash"] = t.openingCash
        if t.countedCash is not None:
            d["counted_cash"] = t.countedCash

    bars = db.query(BarGold).filter(BarGold.date >= start_utc, BarGold.date < end_utc).all()
    for b in bars:
        d = days[_bkk_day(b.date)]
        if b.mode == BAR_SHOP_SELLS_OUT:
            d["in"]["bar_sell"] += b.amount or 0.0
        elif b.mode == BAR_SHOP_BUYS_IN:
            d["out"]["bar_buy"] += b.amount or 0.0

    day_list = [{"date": k.strftime('%Y-%m-%d'), **_finish(v)} for k, v in sorted(days.items())]

    # รวมทั้งช่วง (เงินตั้งต้น/นับจริง ใช้ได้เฉพาะรายวัน จึงรวมเฉพาะยอดขาด/เกิน)
    total = _empty_day()
    for d in day_list:
        for k in total["in"]:
            total["in"][k] += d["in"][k]
        for k in total["out"]:
            total["out"][k] += d["out"][k]
        total["transfer_in"] += d["transfer_in"]
        total["transfer_out"] += d["transfer_out"]
    summary = _finish(total)
    if start_day == end_day:
        # ช่วงวันเดียว: แสดงเงินตั้งต้น/นับจริง/ขาดเกินของวันนั้นตรง ๆ
        summary = {k: v for k, v in day_list[0].items() if k != "date"} if day_list else summary
    else:
        diffs = [d["difference"] for d in day_list if d["difference"] is not None]
        summary["difference"] = sum(diffs) if diffs else None
        summary["days_counted"] = len(diffs)

    return {
        "start_date": start_day.strftime('%Y-%m-%d'),
        "end_date": end_day.strftime('%Y-%m-%d'),
        "summary": summary,
        "days": day_list,
    }
