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

function CardSkeleton() {
  const theme = useTheme();
  const G = makeG(theme);
  return (
    <Card sx={{ borderRadius: 3, border: `1px solid ${G.border}`, boxShadow: 'none', bgcolor: G.paper }}>
      <CardContent sx={{ p: 2.5 }}>
        <Skeleton width="45%" height={14} sx={{ mb: 1.5 }} />
        <Skeleton width="70%" height={44} sx={{ mb: 0.75 }} />
        <Skeleton width="55%" height={12} />
      </CardContent>
    </Card>
  );
}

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
      } catch {
        notify("โหลดข้อมูล Dashboard ไม่สำเร็จ", "error");
      } finally {
        setIsLoading(false);
      }
    }
    load();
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
    borderRadius: 3,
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
                  slotProps={{ paper: { sx: { mt: 0.5, borderRadius: 3, border: `1px solid ${G.border}`, boxShadow: '0 8px 32px rgba(0,0,0,.12)' } } }}>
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
        <Grid container spacing={2} sx={{ mb: 2.5 }}>
          {/* Profit card */}
          <Grid item xs={12} md={7}>
            {isLoading ? <Skeleton variant="rectangular" height={180} sx={{ borderRadius: 3 }} /> : (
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
                    </>);
                  })()}
                </CardContent>
              </Card>
            )}
          </Grid>

          {/* Avg price card */}
          <Grid item xs={12} md={5}>
            {isLoading ? <Skeleton variant="rectangular" height={180} sx={{ borderRadius: 3 }} /> : (
              <Card sx={{ ...cardSx, height: '100%' }}>
                <CardContent sx={{ p: 2.5 }}>
                  <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', mb: 1.75 }}>
                    <Typography sx={{ fontSize: 11, fontWeight: 700, color: G.textMuted,
                      textTransform: 'uppercase', letterSpacing: '.1em' }}>
                      ราคาเฉลี่ย
                    </Typography>
                    <Typography sx={{ color: G.textMuted, fontSize: 12, fontFamily: MONO }}>
                      {periodLabel}
                    </Typography>
                  </Box>
                  <Grid container>
                    {[
                      { label: 'แท่ง · รับซื้อ',    value: summary?.avg_bar_buy_price_per_baht  || 0 },
                      { label: 'แท่ง · ขายออก',     value: summary?.avg_bar_sell_price_per_baht || 0 },
                      { label: 'รูปพรรณ · รับซื้อ', value: summary?.avg_orn_buy_price_per_baht  || 0 },
                      { label: 'รูปพรรณ · ขายออก',  value: summary?.avg_orn_sell_price_per_baht || 0 },
                    ].map((p, i) => (
                      <Grid item xs={6} key={p.label}>
                        <Box sx={{
                          p: 1.5,
                          borderRight: i % 2 === 0 ? `1px solid ${G.border}` : 0,
                          borderTop:   i >= 2      ? `1px solid ${G.border}` : 0,
                        }}>
                          <Typography sx={{ fontSize: 10.5, color: G.textMuted, textTransform: 'uppercase', letterSpacing: '.1em', mb: 0.5 }}>{p.label}</Typography>
                          <Typography sx={{ fontSize: 17, fontWeight: 600, fontFamily: MONO, color: G.text }}>
                            {p.value > 0 ? `฿${fmt(p.value)}` : '—'}
                          </Typography>
                          <Typography sx={{ fontSize: 11, color: G.textMuted, mt: 0.25 }}>เฉลี่ย/บาท</Typography>
                        </Box>
                      </Grid>
                    ))}
                  </Grid>
                </CardContent>
              </Card>
            )}
          </Grid>
        </Grid>

        {/* ── Overall KPI (4 cards): กำไรสุทธิ · กำไรรูปพรรณ · ทองของร้าน · ดอกเบี้ยจำนำ ── */}
        <Grid container spacing={2} sx={{ mb: 2.5 }}>
          {isLoading ? Array(4).fill(0).map((_, i) => (
            <Grid item xs={12} sm={6} md={3} key={i}><CardSkeleton /></Grid>
          )) : (() => {
            const labelSx = { color: G.textMuted, fontSize: 11, textTransform: 'uppercase', letterSpacing: '.12em', fontWeight: 600 } as const;
            const bigSx = (color: string) => ({
              fontFamily: MONO, fontSize: 'clamp(24px, 2.6vw, 32px)', fontWeight: 600, color,
              letterSpacing: '-.015em', lineHeight: 1.05, fontVariantNumeric: 'tabular-nums', mt: 1.25, mb: 0.75,
            });
            const line = (label: string, v: number, unit = '฿') => (
              <Box key={label} sx={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, color: G.textMuted, lineHeight: 1.7 }}>
                <span>{label}</span>
                <Box component="span" sx={{ fontFamily: MONO, color: v < 0 ? G.danger : G.textSub }}>
                  {unit === '฿' ? `${v < 0 ? '−' : ''}฿${fmt(Math.abs(v))}` : `${fmtD(v)} ${unit}`}
                </Box>
              </Box>
            );
            const barP  = (summary?.bar_real_profit || 0) + (summary?.web_sell_profit || 0);
            const ornP  = summary?.orn_profit || 0;
            const net   = summary?.net_profit || 0;
            const hold  = holdings;
            const fine9999 = (hold?.port_9999.balance_gram || 0) + (hold?.hand_9999?.balance_gram || 0);
            return <>
            {/* 💰 กำไรสุทธิ */}
            <Grid item xs={12} sm={6} md={3}>
              <Card sx={{ ...cardSx, height: '100%' }}>
                <CardContent sx={{ p: { xs: 2.25, sm: 2.5 } }}>
                  <Typography sx={labelSx}>กำไรสุทธิ{periodText}</Typography>
                  <Typography sx={bigSx(net >= 0 ? G.success : G.danger)}>฿&thinsp;{fmt(net)}</Typography>
                  {line('ทองแท่ง', barP)}
                  {line('ทองรูปพรรณ', ornP)}
                  {line('ดอกเบี้ยจำนำ', summary?.interest || 0)}
                  {!!summary?.diamond_net && line('เพชร (ขาย−ซื้อ)', summary.diamond_net)}
                  {line('ค่าใช้จ่าย', -(summary?.expenses || 0))}
                </CardContent>
              </Card>
            </Grid>

            {/* 💍 กำไรรูปพรรณ */}
            <Grid item xs={12} sm={6} md={3}>
              <Card sx={{ ...cardSx, height: '100%' }}>
                <CardContent sx={{ p: { xs: 2.25, sm: 2.5 } }}>
                  <Typography sx={labelSx}>กำไรทองรูปพรรณ</Typography>
                  <Typography sx={bigSx(ornP >= 0 ? G.success : G.danger)}>฿&thinsp;{fmt(ornP)}</Typography>
                  {line('ขายออก', summary?.orn_sell_baht || 0, 'บาท')}
                  {line('ขายเฉลี่ย/บาท', summary?.avg_orn_sell_price_per_baht || 0)}
                  {line(summary?.orn_cost_source === 'recent90' ? 'ต้นทุน/บาท (90 วัน)' : 'ต้นทุน/บาท', summary?.orn_cost_per_baht || 0)}
                  {line('ส่วนต่างขาย', summary?.orn_trade_profit || 0)}
                  {line('ค่าเปลี่ยนทอง', summary?.exchange_income || 0)}
                  {!!summary?.orn_incomplete_days && (
                    <Typography onClick={() => navigate('/all-transactions-list')}
                      sx={{ fontSize: 11.5, color: G.warning, mt: 0.75, cursor: 'pointer', fontWeight: 600 }}>
                      ⚠ {summary.orn_incomplete_days} วันกรอกกรัม/เงินไม่ครบ — ไม่ถูกนับ →
                    </Typography>
                  )}
                </CardContent>
              </Card>
            </Grid>

            {/* 🪙 ทองของร้านทั้งหมด */}
            <Grid item xs={12} sm={6} md={3}>
              <Card sx={{ ...cardSx, height: '100%' }}>
                <CardContent sx={{ p: { xs: 2.25, sm: 2.5 } }}>
                  <Typography sx={labelSx}>ทองของร้านทั้งหมด</Typography>
                  <Typography sx={bigSx(G.brass)}>
                    {fmtD(hold?.net_all_baht ?? stockBaht)}&thinsp;<Box component="span" sx={{ fontSize: 13, color: G.textMuted, fontWeight: 500 }}>บาท</Box>
                  </Typography>
                  {hold ? <>
                    {line('แท่งในตู้ (หักค้างส่ง)', hold.cabinet_baht, 'บาท')}
                    {line('พอร์ตเว็บ 96.5%', hold.port_965.balance_baht, 'บาท')}
                    {line('ฝากร้านส่ง', hold.wholesaler_deposit?.balance_965_baht || 0, 'บาท')}
                    {line('99.99% (พอร์ต + ในมือ)', fine9999, 'ก.')}
                  </> : (
                    <Typography sx={{ color: G.textMuted, fontSize: 12 }}>≈ {fmtD(barGoldStock?.remaining_grams || 0)} ก</Typography>
                  )}
                  <Typography onClick={() => navigate('/web-port')}
                    sx={{ color: G.accent, fontSize: 11.5, mt: 0.75, cursor: 'pointer' }}>
                    เทียบเนื้อทอง 96.5% · ดูพอร์ต →
                  </Typography>
                  {!!barGoldStock?.pending_pickup?.bills && (
                    <Typography onClick={() => navigate('/bar-pending')}
                      sx={{ color: G.warning, fontSize: 11.5, mt: 0.5, cursor: 'pointer', fontWeight: 600, '&:hover': { color: G.accent } }}>
                      📦 ค้างส่งลูกค้า {barGoldStock.pending_pickup.bills} บิล · {fmtD(barGoldStock.pending_pickup.total_baht)} บาท →
                    </Typography>
                  )}
                </CardContent>
              </Card>
            </Grid>

            {/* ดอกเบี้ยจำนำ */}
            <Grid item xs={12} sm={6} md={3}>
              <Card sx={{ ...cardSx, height: '100%' }}>
                <CardContent sx={{ p: { xs: 2.25, sm: 2.5 } }}>
                  <Typography sx={labelSx}>ดอกเบี้ยจำนำ</Typography>
                  <Typography sx={bigSx(G.success)}>฿&thinsp;{fmt(summary?.interest || 0)}</Typography>
                  {line('ไถ่', summary?.redeem || 0)}
                  {line('จำนำ', summary?.pawn || 0)}
                  {line('เงินต้นสุทธิ (ไถ่−จำนำ)', (summary?.redeem || 0) - (summary?.pawn || 0))}
                </CardContent>
              </Card>
            </Grid>
            </>;
          })()}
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
