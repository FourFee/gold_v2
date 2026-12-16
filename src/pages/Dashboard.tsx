import React, { useEffect, useState, useMemo } from "react";
import {
  Box, Grid, Typography, Card, CardContent,
  Skeleton,
  IconButton, alpha,
  Snackbar, Alert, Popover
} from "@mui/material";
import { useTheme } from "@mui/material/styles";
import dayjs, { Dayjs } from 'dayjs';
import { LocalizationProvider } from '@mui/x-date-pickers/LocalizationProvider';
import { AdapterDayjs } from '@mui/x-date-pickers/AdapterDayjs';
import { DateCalendar } from '@mui/x-date-pickers/DateCalendar';
import 'dayjs/locale/th';
import localizedFormat from 'dayjs/plugin/localizedFormat';
import customParseFormat from 'dayjs/plugin/customParseFormat';
import weekOfYear from 'dayjs/plugin/weekOfYear';

import ChevronLeftIcon   from '@mui/icons-material/ChevronLeft';
import ChevronRightIcon  from '@mui/icons-material/ChevronRight';

import ArrowForwardIcon  from '@mui/icons-material/ArrowForward';
import { useNavigate }   from 'react-router-dom';

import { API_BASE, GOLD_BAHT_TO_GRAM_BAR } from "../config";

import { useNotify } from "../hooks/useNotify";
import { makeG } from "../utils/dashboardTokens";
import { fmt, fmtD } from "../utils/numberFormat";
import { SummaryData, CalcResult, ChartEntry } from "../types";
import TransactionChart from "../components/dashboard/TransactionChart";
import CashDrawerCard from "../components/CashDrawerCard";
import DetailCards from "../components/dashboard/DetailCards";

dayjs.extend(localizedFormat);
dayjs.extend(customParseFormat);
dayjs.extend(weekOfYear);
dayjs.locale('th');

type Period    = "day" | "week" | "month" | "all";
type ChartView = "area" | "line" | "bar";

interface GraphData {
  [key: string]: string | number;
  label: string; date: string;
  redeem: number; interest: number; pawn: number;
  buyIn: number; exchange: number; sellOut: number;
  expenses: number; diamondBuyIn: number; diamondSellOut: number;
  platedGold: number;
  bar_buy: number; bar_sell: number; total_pawn_flow: number;
  bar_buy_amount: number; bar_sell_amount: number;
}

interface Holdings {
  port_965: { balance_baht: number };
  port_9999: { balance_gram: number };
  hand_9999?: { balance_gram: number; bars_1kg: number };
  cabinet_baht: number;
  pending_bills: number;
  pending_baht: number;
  net_965_baht: number;
  net_all_baht?: number;
  wholesaler_deposit?: { balance_965_gram: number; balance_965_baht: number; shops: number };
}

const API = `${API_BASE}/dashboard`;
const MONTHS = ['มกราคม','กุมภาพันธ์','มีนาคม','เมษายน','พฤษภาคม','มิถุนายน',
                'กรกฎาคม','สิงหาคม','กันยายน','ตุลาคม','พฤศจิกายน','ธันวาคม'];

const MONO = '"JetBrains Mono", ui-monospace, monospace';
const SERIF = '"Fraunces", serif';

export default function Dashboard() {
  const theme = useTheme();
  const G = makeG(theme);
  const { notify, snackbar, handleClose } = useNotify();
  const [period, setPeriod]               = useState<Period>("month");
  const [selectedDate, setSelectedDate]   = useState<Dayjs>(dayjs());
  const [selectedMonth, setSelectedMonth] = useState<number>(dayjs().month() + 1);
  const [selectedYear, setSelectedYear]   = useState<number>(dayjs().year());
  const [isLoading, setIsLoading]         = useState(true);
  const [pickerAnchor, setPickerAnchor]   = useState<HTMLElement | null>(null);
  const [summary, setSummary]             = useState<SummaryData | null>(null);
  const [graphData, setGraphData]         = useState<GraphData[]>([]);
  const [barGoldStock, setBarGoldStock]   = useState<{ remaining_baht: number; remaining_grams: number; has_opening?: boolean; by_size?: { size_id: number; label: string; qty: number }[]; pending_pickup?: { bills: number; pieces: number; total_baht: number } } | null>(null);
  const [chartView, setChartView]         = useState<ChartView>("area");
  const [holdings, setHoldings]           = useState<Holdings | null>(null);
  const [deposits, setDeposits]           = useState<{ wholesaler_id: number; wholesaler_name: string; balance_965_gram: number }[]>([]);
  const [drawerDiff, setDrawerDiff]       = useState<number | null>(null);

  const periodLabel = useMemo(() => {
    if (period === "all")  return "ทั้งหมด";
    if (period === "day") return `${selectedDate.format('D MMMM')} ${selectedDate.year() + 543}`;
    if (period === "week") {
      const weekStart = selectedDate.startOf('week');
      const weekEnd   = weekStart.add(6, 'day');
      return `${weekStart.format('D MMM')} – ${weekEnd.format('D MMM')} ${weekEnd.year() + 543}`;
    }
    return `${MONTHS[selectedMonth - 1]} ${selectedYear + 543}`;
  }, [period, selectedDate, selectedMonth, selectedYear]);

  const navDate = (dir: -1 | 1) => {
    if (period === "day")  { setSelectedDate(d => d.add(dir, 'day')); return; }
    if (period === "week") { setSelectedDate(d => d.add(dir * 7, 'day')); return; }
    let m = selectedMonth + dir, y = selectedYear;
    if (m > 12) { m = 1;  y += 1; }
    if (m < 1)  { m = 12; y -= 1; }
    setSelectedMonth(m); setSelectedYear(y);
  };

  useEffect(() => {
    async function load() {
      setIsLoading(true);
      try {
        const sp = new URLSearchParams({ period });
        const gp = new URLSearchParams({ period });
        if (period === "all") {
          gp.append('group_by', 'month');
        } else if (period === "day") {
          const d = selectedDate.format('YYYY-MM-DD');
          sp.append('date_str', d); gp.append('date_str', d);
        } else if (period === "week") {
          const weekStart = selectedDate.startOf('week');
          const weekEnd   = weekStart.add(6, 'day');
          sp.append('start_date', weekStart.format('YYYY-MM-DD')); sp.append('end_date', weekEnd.format('YYYY-MM-DD'));
          gp.append('start_date', weekStart.subtract(4, 'week').format('YYYY-MM-DD')); gp.append('end_date', weekEnd.format('YYYY-MM-DD'));
        } else {
          const cy = selectedYear > 2500 ? selectedYear - 543 : selectedYear;
          const mStart = dayjs().year(cy).month(selectedMonth - 1).startOf('month').format('YYYY-MM-DD');
          const mEnd   = dayjs().year(cy).month(selectedMonth - 1).endOf('month').format('YYYY-MM-DD');
          sp.append('start_date', mStart); sp.append('end_date', mEnd);
          let gm = selectedMonth - 6, gy = cy;
          while (gm <= 0) { gm += 12; gy -= 1; }
          gp.append('start_date', dayjs().year(gy).month(gm - 1).startOf('month').format('YYYY-MM-DD'));
          gp.append('end_date', mEnd); gp.append('group_by', 'month');
        }
        const [sr, gr, br, hr] = await Promise.all([
          fetch(`${API}/summary?${sp}`),
          fetch(`${API}/all-transactions-graph?${gp}`),
          fetch(`${API}/bar-gold-stock`),
          fetch(`${API_BASE}/web-port/summary?period=all`),
        ]);
        if (!sr.ok || !gr.ok || !br.ok) throw new Error();
        setSummary(await sr.json());
        setGraphData(await gr.json());
        setBarGoldStock(await br.json());
        setHoldings(hr.ok ? await hr.json() : null);
        // 🔔 ข้อมูลแถบแจ้งเตือน — โหลดไม่ได้ก็ไม่เป็นไร
        fetch(`${API_BASE}/wholesaler-pickup/balances`).then(r => r.ok ? r.json() : []).then(setDeposits).catch(() => {});
        fetch(`${API}/cash-drawer`).then(r => r.ok ? r.json() : null)
          .then(d => setDrawerDiff(d?.summary?.difference ?? null)).catch(() => {});
      } catch {
        notify("โหลดข้อมูล Dashboard ไม่สำเร็จ", "error");
      } finally {
        setIsLoading(false);
      }
    }
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [period, selectedDate, selectedMonth, selectedYear]);

  const calc = useMemo<CalcResult | null>(() => {
    if (!summary) return null;
    // 💰 เงินบาทล้วน — เดิมเอา "กรัม" รูปพรรณ (buyIn/sellOut) มาบวกลบกับเงิน ทำให้ยอดผิด
    const rev    = (summary.interest||0)+(summary.orn_sell_amount||0)+(summary.exchange_income||0)
                 + (summary.bar_sell_amount||0)+(summary.web_sell_amount||0)+(summary.diamondSellOut||0);
    const cost   = rev - (summary.net_profit||0);
    const profit = summary.net_profit||0;
    const margin = rev > 0 ? (profit / rev) * 100 : 0;
    const pawnProfit = (summary.redeem||0)-(summary.pawn||0)+(summary.interest||0);
    return { rev, cost, profit, margin, pawnProfit };
  }, [summary]);

  const chartData = useMemo<ChartEntry[]>(() => graphData.map(d => ({
    ...d,
    // ไม่รวม buyIn/sellOut (เป็นกรัม) เข้ากับเงินบาท
    total_revenue: (d.redeem||0)+(d.interest||0)+(d.bar_sell_amount||0)+(d.diamondSellOut||0),
    total_cost:    (d.pawn||0)+(d.bar_buy_amount||0)+(d.expenses||0)+(d.diamondBuyIn||0),
    net_profit:    ((d.redeem||0)+(d.interest||0)+(d.bar_sell_amount||0)+(d.diamondSellOut||0))
                 - ((d.pawn||0)+(d.bar_buy_amount||0)+(d.expenses||0)+(d.diamondBuyIn||0)),
    bar_buy_baht:  (d.bar_buy||0) / GOLD_BAHT_TO_GRAM_BAR,
    bar_sell_baht: (d.bar_sell||0) / GOLD_BAHT_TO_GRAM_BAR,
  })), [graphData]);

  const navigate = useNavigate();
  const hour       = dayjs().hour();
  const greeting   = hour < 12 ? 'สวัสดีตอนเช้า' : hour < 17 ? 'สวัสดีตอนบ่าย' : 'สวัสดีตอนเย็น';
  const periodText = period === 'all' ? 'ทั้งหมด' : period === 'month' ? 'เดือนนี้' : period === 'week' ? 'สัปดาห์นี้' : 'วันนี้';

  const stockBaht  = barGoldStock ? barGoldStock.remaining_grams / GOLD_BAHT_TO_GRAM_BAR : 0;

  const cardSx = {
    borderRadius: '14px',
    border: `1px solid ${G.border}`,
    boxShadow: '0 1px 0 rgba(27,23,19,.04),0 8px 24px -14px rgba(27,23,19,.14)',
    bgcolor: G.paper,
    transition: 'border-color .2s, transform .2s, box-shadow .2s',
    '&:hover': {
      borderColor: alpha(G.accent, 0.4),
      transform: 'translateY(-2px)',
      boxShadow: `0 1px 0 rgba(27,23,19,.04), 0 12px 28px -14px ${alpha(G.accent, 0.25)}`,
    },
  };

  const SectionDivider = ({ label, en }: { label: string; en: string }) => (
    <Box sx={{ display: 'flex', alignItems: 'center', gap: 2, my: 4 }}>
      <Box sx={{ flex: 1, height: '1px', bgcolor: G.border }} />
      <Box sx={{ color: G.accent, fontSize: 11, lineHeight: 1 }}>❖</Box>
      <Box sx={{ textAlign: 'center' }}>
        <Typography sx={{ fontFamily: SERIF, fontSize: 14, fontWeight: 500, color: G.text, lineHeight: 1.1 }}>
          {label}
        </Typography>
        <Typography sx={{ fontFamily: MONO, fontSize: 9.5, color: G.textMuted, letterSpacing: '.2em', mt: 0.25 }}>
          {en}
        </Typography>
      </Box>
      <Box sx={{ color: G.accent, fontSize: 11, lineHeight: 1 }}>❖</Box>
      <Box sx={{ flex: 1, height: '1px', bgcolor: G.border }} />
    </Box>
  );

  return (
    <LocalizationProvider dateAdapter={AdapterDayjs}>
      <Box sx={{
        bgcolor: G.bg,
        backgroundImage: `radial-gradient(ellipse 90% 50% at 50% -10%, ${alpha(G.accent, 0.06)}, transparent 70%)`,
        minHeight: '100vh',
        p: { xs: 2, sm: 3, md: 4 },
        maxWidth: 1560, mx: 'auto',
        fontVariantNumeric: 'tabular-nums',
      }}>

        {/* ── Editorial Section header ── */}
        <Box sx={{ display: 'flex', alignItems: 'flex-end', justifyContent: 'space-between', flexWrap: 'wrap', gap: 2, mb: 4 }}>
          <Box>
            <Typography sx={{
              fontFamily: SERIF, fontWeight: 500,
              fontSize: { xs: 28, md: 36 }, lineHeight: 1.05,
              color: G.text, letterSpacing: '-.02em',
            }}>
              ภาพรวมธุรกิจ
            </Typography>
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.25, mt: 1, mb: 0.75 }}>
              <Box sx={{ width: 36, height: '1px', bgcolor: G.accent }} />
              <Box sx={{ color: G.accent, fontSize: 10, lineHeight: 1 }}>◆</Box>
              <Box sx={{ flex: 1, height: '1px', bgcolor: G.border, maxWidth: 120 }} />
            </Box>
            <Typography sx={{
              color: G.textMuted, fontSize: 11, fontFamily: MONO,
              textTransform: 'uppercase', letterSpacing: '.18em',
            }}>
              {periodLabel}{period !== 'all' && ` · ${period === 'week' ? 'WEEKLY' : period === 'month' ? 'MONTHLY' : 'DAILY'} REPORT`}
            </Typography>
          </Box>
          <Box sx={{ display: 'flex', gap: 1.5, flexWrap: 'wrap', alignItems: 'center' }}>
            <Box sx={{ display: 'inline-flex', p: '3px', bgcolor: G.surface, border: `1px solid ${G.border}`, borderRadius: '10px' }}>
              {([['day','วัน'],['week','สัปดาห์'],['month','เดือน'],['all','ทั้งหมด']] as [Period,string][]).map(([p, label]) => (
                <Box key={p} component="button" onClick={() => setPeriod(p)}
                  sx={{ border: period === p ? `1px solid ${G.border}` : '1px solid transparent',
                    borderRadius: '8px', px: 1.5, py: 0.75, cursor: 'pointer',
                    bgcolor: period === p ? G.paper : 'transparent',
                    color: period === p ? G.text : G.textMuted,
                    fontWeight: 500, fontSize: 13, fontFamily: 'inherit',
                    transition: 'all .15s' }}>
                  {label}
                </Box>
              ))}
            </Box>
            {period !== 'all' && (
              <Box sx={{ display: 'flex', alignItems: 'center', bgcolor: G.paper, border: `1px solid ${G.border}`, borderRadius: '10px', p: '4px' }}>
                <IconButton size="small" onClick={() => navDate(-1)} sx={{ color: G.textSub, width: 28, height: 28, borderRadius: '7px', '&:hover': { bgcolor: G.bg } }}>
                  <ChevronLeftIcon fontSize="small" />
                </IconButton>
                <Box component="button" onClick={(e: React.MouseEvent<HTMLElement>) => setPickerAnchor(e.currentTarget)}
                  sx={{ color: G.text, fontWeight: 600, px: 1, minWidth: { xs: 100, sm: 152 }, textAlign: 'center', fontSize: { xs: 12, sm: 13 },
                    border: 'none', bgcolor: 'transparent', cursor: 'pointer', fontFamily: 'inherit',
                    borderRadius: '6px', py: '2px', '&:hover': { bgcolor: G.bg } }}>
                  {periodLabel}
                </Box>
                <Popover open={Boolean(pickerAnchor)} anchorEl={pickerAnchor}
                  onClose={() => setPickerAnchor(null)}
                  anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
                  transformOrigin={{ vertical: 'top', horizontal: 'center' }}
                  slotProps={{ paper: { sx: { mt: 0.5, borderRadius: '14px', border: `1px solid ${G.border}`, boxShadow: '0 8px 32px rgba(0,0,0,.12)' } } }}>
                  <DateCalendar
                    views={period === 'month' ? ['year', 'month'] : ['year', 'month', 'day']}
                    openTo={period === 'month' ? 'month' : 'day'}
                    value={period === 'month'
                      ? dayjs().year(selectedYear > 2500 ? selectedYear - 543 : selectedYear).month(selectedMonth - 1)
                      : selectedDate}
                    onChange={(v) => {
                      if (!v) return;
                      if (period === 'month') { setSelectedMonth(v.month() + 1); setSelectedYear(v.year()); setPickerAnchor(null); }
                      else { setSelectedDate(v); setPickerAnchor(null); }
                    }}
                    sx={{ '& .MuiPickersDay-root.Mui-selected': { bgcolor: G.accent }, '& .MuiPickersDay-root:hover': { bgcolor: alpha(G.accent, 0.12) } }}
                  />
                </Popover>
                <IconButton size="small" onClick={() => navDate(1)} sx={{ color: G.textSub, width: 28, height: 28, borderRadius: '7px', '&:hover': { bgcolor: G.bg } }}>
                  <ChevronRightIcon fontSize="small" />
                </IconButton>
              </Box>
            )}
          </Box>
        </Box>

        {/* ── Hero row (profit + live price) ── */}
        {/* ── 🔔 ต้องตามวันนี้ — ขึ้นเฉพาะตอนมีเรื่อง ── */}
        {(() => {
          const items: { text: string; color: string; bg: string; path: string }[] = [];
          const pp = barGoldStock?.pending_pickup;
          if (pp?.bills) items.push({ text: `📦 ค้างส่งลูกค้า ${pp.bills} บิล · ${fmtD(pp.total_baht)} บาท`, color: G.warning, bg: G.warningBg, path: '/bar-pending' });
          deposits.filter(d => Math.abs(d.balance_965_gram) >= 0.5).forEach(d =>
            items.push({ text: d.balance_965_gram > 0 ? `🏦 ฝาก${d.wholesaler_name} ${fmt(d.balance_965_gram)} ก.` : `🏦 หยิบเกินที่${d.wholesaler_name} ${fmt(-d.balance_965_gram)} ก.`,
              color: d.balance_965_gram > 0 ? G.accent : G.danger, bg: alpha(d.balance_965_gram > 0 ? G.accent : G.danger, 0.1), path: '/wholesaler-pickup-list' }));
          if (drawerDiff != null && Math.abs(drawerDiff) >= 1)
            items.push({ text: `💵 ลิ้นชักวันนี้${drawerDiff < 0 ? 'ขาด' : 'เกิน'} ฿${fmt(Math.abs(drawerDiff))}`, color: G.danger, bg: G.dangerBg, path: '/all-transactions-list' });
          (barGoldStock?.by_size || []).filter(r => r.qty < 0).forEach(r =>
            items.push({ text: `⚠ ตู้ติดลบ ${r.label} ${r.qty} แท่ง`, color: G.danger, bg: G.dangerBg, path: '/bar-stock' }));
          if (barGoldStock?.has_opening === false)
            items.push({ text: '⚠ ยังไม่ได้นับยอดยกมาตู้', color: G.warning, bg: G.warningBg, path: '/bar-stock' });
          if (!items.length) return null;
          return (
            <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, mb: 2 }}>
              {items.map(it => (
                <Box key={it.text} onClick={() => navigate(it.path)} sx={{
                  px: 1.5, py: 0.75, borderRadius: '10px', fontSize: 12.5, fontWeight: 600, cursor: 'pointer',
                  color: it.color, bgcolor: it.bg, '&:hover': { opacity: 0.85 },
                }}>{it.text}</Box>
              ))}
            </Box>
          );
        })()}

        <Grid container spacing={2} sx={{ mb: 2.5 }}>
          {/* Profit card */}
          <Grid item xs={12}>
            {isLoading ? <Skeleton variant="rectangular" height={180} sx={{ borderRadius: '14px' }} /> : (
              <Card sx={{ ...cardSx, height: '100%' }}>
                <CardContent sx={{ p: { xs: 3, md: 3.5 } }}>
                  <Typography sx={{ color: G.textMuted, fontSize: 13, mb: 1 }}>
                    {greeting} · วัน{dayjs().format('dddd')}ที่ {dayjs().format('D')} {dayjs().format('MMMM')} {dayjs().year() + 543}
                  </Typography>
                  {(() => {
                    const sellBaht   = (summary?.bar_sell || 0) / GOLD_BAHT_TO_GRAM_BAR;
                    const avgSell    = summary?.avg_bar_sell_price_per_baht || 0;
                    // ต้นทุน/บาท = (ซื้อบนเว็บ + รับซื้อลูกค้า) ÷ น้ำหนัก — ไม่มีการซื้อในช่วงนี้ใช้ต้นทุนพอร์ตเว็บ
                    const avgBuy     = summary?.bar_cost_per_baht || summary?.avg_bar_buy_price_per_baht || 0;
                    const custProfit = avgSell > 0 && avgBuy > 0 ? (avgSell - avgBuy) * sellBaht : 0;
                    const webProfit  = summary?.web_sell_profit || 0;
                    const barProfit  = custProfit + webProfit;
                    const barMargin  = avgSell > 0 && avgBuy > 0 ? ((avgSell - avgBuy) / avgSell * 100) : 0;
                    const costNote   = summary?.bar_cost_source === 'port' ? ' (ต้นทุนพอร์ตเว็บ)' : '';
                    const profitPos  = barProfit >= 0;
                    return (<>
                  <Typography component="h1"
                    sx={{ fontFamily: SERIF, fontWeight: 500, fontSize: 'clamp(20px,2.4vw,30px)', lineHeight: 1.2, mb: 1.5, color: G.text }}>
                    กำไรจากทองแท่ง{periodText}{' '}
                    <Box component="span" sx={{
                      color: profitPos ? G.success : G.danger,
                      fontWeight: 600, fontFamily: MONO,
                      fontSize: 'clamp(20px, 2.4vw, 30px)',
                      letterSpacing: '-.015em',
                      fontVariantNumeric: 'tabular-nums',
                    }}>
                      ฿&thinsp;{fmt(barProfit)}
                    </Box>
                  </Typography>
                  <Box sx={{ display: 'flex', gap: 2, flexWrap: 'wrap', fontSize: 12.5, color: G.textMuted, mb: 2 }}>
                    {[
                      { label: `ต้นทุน ฿${avgBuy > 0 ? fmt(avgBuy) : '-'}/บาท${costNote}` },
                      { label: `สเปรด ฿${avgBuy > 0 ? fmt(avgSell - avgBuy) : '-'}/บาท` },
                      { label: `ขายออก ${fmtD(sellBaht)} บาทน้ำหนัก` },
                      ...(webProfit !== 0 ? [{ label: `ขายลูกค้า ฿${fmt(custProfit)} + ขายคืนเว็บ ฿${fmt(webProfit)}` }] : []),
                      { label: `มาร์จิน ${barMargin.toFixed(2)}%` },
                    ].map(x => (
                      <Box key={x.label} sx={{ display: 'flex', alignItems: 'center', gap: 0.75 }}>
                        <Box sx={{ width: 6, height: 6, borderRadius: '50%', bgcolor: G.accent }} />
                        <span>{x.label}</span>
                      </Box>
                    ))}
                  </Box>

                  {/* น้ำหนักบาท + ค่าเฉลี่ย */}
                  <Box sx={{ display: 'grid', gridTemplateColumns: { xs: 'repeat(2, 1fr)', sm: 'repeat(4, 1fr)' }, gap: 1.5,
                    pt: 2, borderTop: `1px solid ${G.border}` }}>
                    {(() => {
                      const buyBaht  = (summary?.bar_buy  || 0) / GOLD_BAHT_TO_GRAM_BAR;
                      const sellBaht = (summary?.bar_sell || 0) / GOLD_BAHT_TO_GRAM_BAR;
                      return [
                        { label: 'ซื้อจากเว็บ',     val: summary?.web_buy_baht || 0, color: G.accent, avgPrice: summary?.avg_web_buy_price_per_baht || 0 },
                        { label: 'รับซื้อจากลูกค้า', val: buyBaht,  color: G.success, avgPrice: summary?.avg_bar_buy_price_per_baht  || 0 },
                        { label: 'ขายให้ลูกค้า',     val: sellBaht, color: G.danger,  avgPrice: summary?.avg_bar_sell_price_per_baht || 0 },
                        { label: 'ขายคืนเว็บ',      val: summary?.web_sell_baht || 0, color: G.warning, avgPrice: summary?.avg_web_sell_price_per_baht || 0 },
                      ].map(x => (
                        <Box key={x.label} sx={{ display: 'flex', alignItems: 'center', gap: 1.25 }}>
                          <Box sx={{ width: 8, height: 8, borderRadius: '2px', bgcolor: x.color, flexShrink: 0 }} />
                          <Box>
                            <Typography sx={{ fontSize: 11, color: G.textMuted, lineHeight: 1.2 }}>{x.label}</Typography>
                            <Typography sx={{ fontFamily: MONO, fontSize: 16, fontWeight: 600, color: G.text, lineHeight: 1.2 }}>
                              {fmtD(x.val)} <Box component="span" sx={{ fontSize: 11, color: G.textMuted, fontWeight: 500 }}>บาท</Box>
                            </Typography>
                            <Typography sx={{ fontFamily: MONO, fontSize: 11, color: x.color, mt: 0.25 }}>
                              {x.avgPrice > 0 ? <>฿{fmt(x.avgPrice)}<Box component="span" sx={{ color: G.textMuted, fontWeight: 400 }}>/บาท</Box></> : '—'}
                            </Typography>
                          </Box>
                        </Box>
                      ));
                    })()}
                  </Box>

                  {/* ยอดรวมซื้อเข้า / ขายออก (เว็บ + ลูกค้า) */}
                  <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: '1fr 1fr' }, gap: 1.5, mt: 2 }}>
                    {(() => {
                      const custBuy  = (summary?.bar_buy  || 0) / GOLD_BAHT_TO_GRAM_BAR;
                      const custSell = (summary?.bar_sell || 0) / GOLD_BAHT_TO_GRAM_BAR;
                      const webBuy   = summary?.web_buy_baht  || 0;
                      const webSell  = summary?.web_sell_baht || 0;
                      // ราคาเฉลี่ยถ่วงน้ำหนักตามจำนวนบาททอง
                      const wavg = (a: number, pa: number, b: number, pb: number) => {
                        const wa = pa > 0 ? a : 0, wb = pb > 0 ? b : 0;
                        return wa + wb > 0 ? (wa * pa + wb * pb) / (wa + wb) : 0;
                      };
                      return [
                        { label: 'ซื้อเข้ารวม', sub: 'ซื้อจากเว็บ + รับซื้อจากลูกค้า', val: webBuy + custBuy, color: G.success,
                          avgPrice: wavg(webBuy, summary?.avg_web_buy_price_per_baht || 0, custBuy, summary?.avg_bar_buy_price_per_baht || 0) },
                        { label: 'ขายออกรวม', sub: 'ขายให้ลูกค้า + ขายคืนเว็บ', val: custSell + webSell, color: G.danger,
                          avgPrice: wavg(custSell, summary?.avg_bar_sell_price_per_baht || 0, webSell, summary?.avg_web_sell_price_per_baht || 0) },
                      ].map(x => (
                        <Box key={x.label} sx={{
                          p: 1.75, borderRadius: '12px', bgcolor: alpha(x.color, 0.06),
                          border: `1px solid ${alpha(x.color, 0.3)}`, borderLeft: `4px solid ${x.color}`,
                          display: 'flex', alignItems: 'flex-end', justifyContent: 'space-between', gap: 1.5,
                        }}>
                          <Box sx={{ minWidth: 0 }}>
                            <Typography sx={{ fontSize: 13, fontWeight: 600, color: x.color, lineHeight: 1.3 }}>{x.label}</Typography>
                            <Typography sx={{ fontSize: 11, color: G.textMuted, lineHeight: 1.3 }}>{x.sub}</Typography>
                            <Typography sx={{ fontFamily: MONO, fontSize: 20, fontWeight: 600, color: G.text, lineHeight: 1.3, mt: 0.5 }}>
                              {fmtD(x.val)} <Box component="span" sx={{ fontSize: 12, color: G.textMuted, fontWeight: 500 }}>บาท</Box>
                            </Typography>
                          </Box>
                          <Box sx={{ textAlign: 'right', flexShrink: 0 }}>
                            <Typography sx={{ fontSize: 11, color: G.textMuted }}>เฉลี่ย</Typography>
                            <Typography sx={{ fontFamily: MONO, fontSize: 13, fontWeight: 600, color: x.color }}>
                              {x.avgPrice > 0 ? <>฿{fmt(x.avgPrice)}<Box component="span" sx={{ color: G.textMuted, fontWeight: 400 }}>/บาท</Box></> : '—'}
                            </Typography>
                          </Box>
                        </Box>
                      ));
                    })()}
                  </Box>
                    </>);
                  })()}
                </CardContent>
              </Card>
            )}
          </Grid>

        </Grid>

        {/* ── 🪙 ทองของร้านอยู่ที่ไหน (กดไปหน้านั้น) ── */}
        <Typography sx={{ fontSize: 12, color: G.textMuted, fontWeight: 600, mb: 1 }}>ทองของร้านอยู่ที่ไหน</Typography>
        <Grid container spacing={1.5} sx={{ mb: 2.5 }}>
          {(() => {
            const h = holdings;
            const fine = (h?.port_9999.balance_gram || 0) + (h?.hand_9999?.balance_gram || 0);
            const tiles = [
              { label: 'แท่งในตู้',      val: h ? fmtD(h.cabinet_baht) : fmtD(stockBaht), unit: 'บาท', sub: 'หักค้างส่งแล้ว', path: '/bar-stock', warn: (h?.cabinet_baht || 0) < 0 },
              { label: 'พอร์ตเว็บ 96.5%', val: fmtD(h?.port_965.balance_baht || 0), unit: 'บาท', sub: 'ยังไม่เบิก', path: '/web-port', warn: false },
              { label: '99.99%',          val: fmt(fine), unit: 'ก.', sub: `ในมือ ${fmt(h?.hand_9999?.balance_gram || 0)} ก.`, path: '/web-port', warn: false },
              { label: 'ฝากร้านส่ง',      val: fmtD(h?.wholesaler_deposit?.balance_965_baht || 0), unit: 'บาท', sub: `${h?.wholesaler_deposit?.shops || 0} ร้าน`, path: '/wholesaler-pickup-list', warn: false },
              { label: 'รวมทั้งหมด',      val: fmtD(h?.net_all_baht ?? stockBaht), unit: 'บาท', sub: 'เทียบเนื้อทอง 96.5%', path: '/web-port', warn: false, total: true },
            ];
            return tiles.map(t => (
              <Grid item xs={6} sm={4} md key={t.label}>
                <Box onClick={() => navigate(t.path)} sx={{
                  p: 1.75, height: '100%', borderRadius: '12px', cursor: 'pointer', bgcolor: G.paper,
                  border: `1px solid ${t.total ? alpha(G.brass, 0.5) : G.border}`,
                  transition: 'border-color .15s', '&:hover': { borderColor: G.accent },
                }}>
                  <Typography sx={{ fontSize: 12, color: G.textMuted }}>{t.label}</Typography>
                  <Typography sx={{ fontFamily: MONO, fontSize: 20, fontWeight: 600, lineHeight: 1.3,
                    color: t.warn ? G.danger : t.total ? G.brass : G.text }}>
                    {isLoading ? '…' : t.val} <Box component="span" sx={{ fontSize: 12, color: G.textMuted, fontWeight: 500 }}>{t.unit}</Box>
                  </Typography>
                  <Typography sx={{ fontSize: 11, color: G.textFaint }}>{t.sub}</Typography>
                </Box>
              </Grid>
            ));
          })()}
        </Grid>

        {/* ── 💍 รูปพรรณเข้า-ออก (กรัม — ร้านจดแค่น้ำหนัก ไม่คิดกำไร) ── */}
        <Typography sx={{ fontSize: 12, color: G.textMuted, fontWeight: 600, mb: 1 }}>รูปพรรณเข้า-ออก{periodText} (กรัม)</Typography>
        <Grid container spacing={1.5} sx={{ mb: 2.5 }}>
          {[
            { label: 'ซื้อเข้า',         val: summary?.buyIn || 0,                    color: G.success, path: '/all-transactions-list' },
            { label: 'ขายออก',          val: summary?.sellOut || 0,                  color: G.danger,  path: '/all-transactions-list' },
            { label: 'หยิบจากร้านส่ง',   val: summary?.orn_from_wholesaler_gram || 0, color: G.accent,  path: '/wholesaler-pickup-list' },
            { label: 'ส่งหลอมเข้าเว็บ',   val: summary?.orn_melt_gram || 0,            color: G.brass,   path: '/web-port' },
          ].map(t => (
            <Grid item xs={6} md={3} key={t.label}>
              <Box onClick={() => navigate(t.path)} sx={{
                p: 1.75, borderRadius: '12px', cursor: 'pointer', bgcolor: G.paper, border: `1px solid ${G.border}`,
                transition: 'border-color .15s', '&:hover': { borderColor: G.accent },
              }}>
                <Typography sx={{ fontSize: 12, color: G.textMuted, display: 'flex', alignItems: 'center', gap: 0.75 }}>
                  <Box component="span" sx={{ width: 8, height: 8, borderRadius: '2px', bgcolor: t.color }} />{t.label}
                </Typography>
                <Typography sx={{ fontFamily: MONO, fontSize: 20, fontWeight: 600, color: G.text, lineHeight: 1.3 }}>
                  {isLoading ? '…' : fmt(t.val)} <Box component="span" sx={{ fontSize: 12, color: G.textMuted, fontWeight: 500 }}>ก.</Box>
                </Typography>
              </Box>
            </Grid>
          ))}
        </Grid>

        <SectionDivider label="ลิ้นชักเงินสด" en="CASH · DRAWER" />

        {/* ── 💵 ลิ้นชักเงินสด ── */}
        <Box sx={{ mb: 3 }}>
          <CashDrawerCard period={period} selectedDate={selectedDate} selectedMonth={selectedMonth} selectedYear={selectedYear} />
        </Box>

        <SectionDivider label="สรุปธุรกรรม" en="DETAIL · BREAKDOWN" />

        {/* ── Detail groups ── */}
        <DetailCards summary={summary} calc={calc} isLoading={isLoading} />

        <SectionDivider label="แนวโน้ม" en="TREND · CHART" />

        {/* ── Transaction chart ── */}
        <TransactionChart
          chartData={chartData}
          chartView={chartView}
          setChartView={setChartView}
          period={period}
          isLoading={isLoading}
        />

        <SectionDivider label="รายการ" en="LISTS · NAVIGATE" />

        {/* ── Quick links ── */}
        <Box sx={{ mt: 1 }}>
          <Typography sx={{ fontSize: 11, fontWeight: 700, color: G.textFaint, textTransform: 'uppercase', letterSpacing: '.1em', mb: 1.5, fontFamily: MONO }}>
            ดูรายการทั้งหมด
          </Typography>
          <Grid container spacing={1.5}>
            {[
              { label: 'รายการจำนำ',          sub: 'Pawn list',         path: '/pawn-list',              color: G.warning },
              { label: 'รายการทองแท่ง',        sub: 'Bar gold list',     path: '/bar-list',               color: G.accent  },
              { label: 'รายการทองรูปพรรณ',    sub: 'Ornament list',     path: '/ornament-list',          color: G.brass   },
              { label: 'ธุรกรรมทองทั้งหมด',   sub: 'All transactions',  path: '/all-transactions-list',  color: G.success },
              { label: 'พอร์ตทองบนเว็บ',      sub: 'Web port',          path: '/web-port',               color: G.accent  },
              { label: 'ร้านส่ง',             sub: 'Wholesaler',        path: '/wholesaler-pickup-list', color: G.brass   },
              { label: 'สต๊อกทองแท่ง',        sub: 'Bar stock',         path: '/bar-stock',              color: G.success },
              { label: 'ค้างส่งลูกค้า',        sub: 'Pending pickup',    path: '/bar-pending',            color: G.warning },
            ].map(item => (
              <Grid item xs={6} md={3} key={item.path}>
                <Box onClick={() => navigate(item.path)} sx={{
                  p: 2, borderRadius: '12px', cursor: 'pointer',
                  border: `1px solid ${G.border}`, bgcolor: G.paper,
                  display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                  transition: 'all .15s',
                  '&:hover': { borderColor: item.color, bgcolor: alpha(item.color, 0.04),
                    '& .arrow': { transform: 'translateX(3px)' } },
                }}>
                  <Box>
                    <Box sx={{ width: 6, height: 6, borderRadius: '2px', bgcolor: item.color, mb: 1 }} />
                    <Typography sx={{ fontSize: 13, fontWeight: 600, color: G.text, lineHeight: 1.3 }}>{item.label}</Typography>
                    <Typography sx={{ fontSize: 11, color: G.textMuted, fontFamily: MONO, mt: 0.25 }}>{item.sub}</Typography>
                  </Box>
                  <ArrowForwardIcon className="arrow" sx={{ fontSize: 16, color: G.textMuted, transition: 'transform .15s' }} />
                </Box>
              </Grid>
            ))}
          </Grid>
        </Box>

      </Box>
      <Snackbar open={snackbar.open} autoHideDuration={3000} onClose={handleClose}
        anchorOrigin={{ vertical: "bottom", horizontal: "center" }}>
        <Alert severity={snackbar.severity} onClose={handleClose}>{snackbar.message}</Alert>
      </Snackbar>
    </LocalizationProvider>
  );
}
