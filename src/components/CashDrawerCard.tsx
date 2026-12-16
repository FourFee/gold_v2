// path: src/components/CashDrawerCard.tsx
// 💵 การ์ดลิ้นชักเงินสด: เงินเข้า − เงินออก แยกเงินสด/โอน และยอดขาด/เกิน

import { useEffect, useState } from "react";
import {
  Box, Paper, Typography, Grid, Chip, Divider, Table, TableBody,
  TableCell, TableRow, Skeleton,
} from "@mui/material";
import { useTheme } from "@mui/material/styles";
import dayjs, { Dayjs } from "dayjs";
import { API_BASE } from "../config";
import { makeG } from "../utils/dashboardTokens";

const MONO = '"JetBrains Mono", ui-monospace, monospace';

type Period = "day" | "week" | "month" | "all";

interface CashSide { [key: string]: number }
interface CashSummary {
  in: CashSide;
  out: CashSide;
  transfer_in: number;
  transfer_out: number;
  opening_cash: number | null;
  counted_cash: number | null;
  total_in: number;
  total_out: number;
  cash_in: number;
  cash_out: number;
  net_cash: number;
  expected_cash: number | null;
  difference: number | null;
  days_counted?: number;
}

const IN_LABELS: Record<string, string> = {
  redeem: "ไถ่",
  interest: "ดอก",
  ornament_sell: "ขายทองรูปพรรณ",
  exchange: "เปลี่ยนทอง",
  diamond_sell: "ขายเพชร",
  bar_sell: "ขายทองแท่ง",
};
const OUT_LABELS: Record<string, string> = {
  pawn: "จำนำ",
  ornament_buy: "ซื้อทองรูปพรรณ",
  diamond_buy: "ซื้อเพชร",
  expenses: "ค่าใช้จ่าย",
  bar_buy: "ซื้อทองแท่ง",
};

/** ช่วงวันที่ให้ตรงกับที่ Dashboard ใช้ (สัปดาห์ = startOf('week') + 6 วัน) */
function rangeFor(period: Period, selectedDate: Dayjs, month: number, year: number) {
  if (period === "day") {
    const s = selectedDate.format("YYYY-MM-DD");
    return { start: s, end: s };
  }
  if (period === "week") {
    const ws = selectedDate.startOf("week");
    return { start: ws.format("YYYY-MM-DD"), end: ws.add(6, "day").format("YYYY-MM-DD") };
  }
  const y = year > 2500 ? year - 543 : year;
  const m = dayjs().year(y).month(month - 1);
  return { start: m.startOf("month").format("YYYY-MM-DD"), end: m.endOf("month").format("YYYY-MM-DD") };
}

const fmt = (n: number | null | undefined) =>
  n == null ? "-" : n.toLocaleString("th-TH", { minimumFractionDigits: 0, maximumFractionDigits: 2 });

interface Props {
  period: Period;
  selectedDate: Dayjs;
  selectedMonth: number;
  selectedYear: number;
}

export default function CashDrawerCard({ period, selectedDate, selectedMonth, selectedYear }: Props) {
  const G = makeG(useTheme());
  const [data, setData] = useState<CashSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (period === "all") return;
    const { start, end } = rangeFor(period, selectedDate, selectedMonth, selectedYear);
    setLoading(true);
    setError(null);
    fetch(`${API_BASE}/dashboard/cash-drawer?start_date=${start}&end_date=${end}`)
      .then(async (res) => {
        if (!res.ok) throw new Error((await res.json().catch(() => null))?.detail || "โหลดข้อมูลไม่สำเร็จ");
        return res.json();
      })
      .then((json) => setData(json.summary))
      .catch((e) => setError((e as Error).message))
      .finally(() => setLoading(false));
  }, [period, selectedDate, selectedMonth, selectedYear]);

  const paperSx = {
    p: { xs: 2, sm: 3 }, borderRadius: '14px', bgcolor: G.paper, border: `1px solid ${G.border}`,
    boxShadow: "0 1px 0 rgba(27,23,19,.04),0 8px 24px -14px rgba(27,23,19,.14)",
  };

  if (period === "all") {
    return (
      <Paper elevation={0} sx={paperSx}>
        <Typography sx={{ color: G.textMuted, fontSize: 13 }}>เลือกช่วง วัน / สัปดาห์ / เดือน เพื่อดูลิ้นชักเงินสด</Typography>
      </Paper>
    );
  }
  if (loading) return <Skeleton variant="rounded" height={260} sx={{ borderRadius: '14px' }} />;
  if (error || !data) {
    return <Paper elevation={0} sx={paperSx}><Typography sx={{ color: G.danger }}>❌ {error || "ไม่มีข้อมูลลิ้นชัก"}</Typography></Paper>;
  }

  const isSingleDay = period === "day";
  const diff = data.difference;
  const diffColor = diff == null ? G.textMuted : Math.abs(diff) < 0.01 ? G.success : diff < 0 ? G.danger : G.warning;
  const diffLabel = diff == null ? "ยังไม่ได้นับเงิน" : Math.abs(diff) < 0.01 ? "ตรง" : diff < 0 ? `ขาด ${fmt(-diff)} ฿` : `เกิน ${fmt(diff)} ฿`;

  const cellSx = { border: 0, py: 0.5, color: G.textSub, fontSize: 13 };
  const sideTable = (title: string, side: CashSide, labels: Record<string, string>, total: number, color: string) => (
    <Box sx={{ p: 2, borderRadius: '10px', height: "100%", border: `1px solid ${G.border}`, bgcolor: G.bg }}>
      <Typography sx={{ color, mb: 1, fontWeight: 700, fontSize: 14 }}>{title}</Typography>
      <Table size="small">
        <TableBody>
          {Object.keys(labels).map((k) => (
            <TableRow key={k}>
              <TableCell sx={{ ...cellSx, pl: 0 }}>{labels[k]}</TableCell>
              <TableCell align="right" sx={{ ...cellSx, pr: 0, fontFamily: MONO }}>{fmt(side[k])}</TableCell>
            </TableRow>
          ))}
          <TableRow>
            <TableCell sx={{ pl: 0, fontWeight: 700, color: G.text, borderColor: G.border }}>รวม</TableCell>
            <TableCell align="right" sx={{ pr: 0, fontWeight: 700, color, fontFamily: MONO, borderColor: G.border }}>{fmt(total)} ฿</TableCell>
          </TableRow>
        </TableBody>
      </Table>
    </Box>
  );

  const stat = (label: string, value: string, color = G.text) => (
    <>
      <Typography sx={{ color: G.textMuted, fontSize: 12 }}>{label}</Typography>
      <Typography sx={{ fontFamily: MONO, fontSize: 22, fontWeight: 600, color }}>{value}</Typography>
    </>
  );

  return (
    <Paper elevation={0} sx={paperSx}>
      <Grid container spacing={2}>
        <Grid item xs={12} md={6}>{sideTable("➕ เงินเข้า", data.in, IN_LABELS, data.total_in, G.success)}</Grid>
        <Grid item xs={12} md={6}>{sideTable("➖ เงินออก", data.out, OUT_LABELS, data.total_out, G.danger)}</Grid>
      </Grid>

      <Divider sx={{ my: 2, borderColor: G.border }} />

      <Table size="small">
        <TableBody>
          <TableRow>
            <TableCell sx={{ ...cellSx, pl: 0 }}>รับโอน / QR (ไม่เข้าลิ้นชัก)</TableCell>
            <TableCell align="right" sx={{ ...cellSx, fontFamily: MONO }}>− {fmt(data.transfer_in)}</TableCell>
            <TableCell sx={{ ...cellSx, pl: 4 }}>จ่ายโอน (ไม่ออกจากลิ้นชัก)</TableCell>
            <TableCell align="right" sx={{ ...cellSx, pr: 0, fontFamily: MONO }}>− {fmt(data.transfer_out)}</TableCell>
          </TableRow>
          <TableRow>
            <TableCell sx={{ ...cellSx, pl: 0, fontWeight: 600, color: G.text }}>เงินสดเข้า</TableCell>
            <TableCell align="right" sx={{ ...cellSx, fontWeight: 600, color: G.text, fontFamily: MONO }}>{fmt(data.cash_in)}</TableCell>
            <TableCell sx={{ ...cellSx, pl: 4, fontWeight: 600, color: G.text }}>เงินสดออก</TableCell>
            <TableCell align="right" sx={{ ...cellSx, pr: 0, fontWeight: 600, color: G.text, fontFamily: MONO }}>{fmt(data.cash_out)}</TableCell>
          </TableRow>
        </TableBody>
      </Table>

      <Grid container spacing={2} mt={1}>
        <Grid item xs={12} sm={isSingleDay ? 3 : 6}>
          {stat("เงินสดสุทธิ (เข้า − ออก)", `${fmt(data.net_cash)} ฿`, data.net_cash >= 0 ? G.success : G.danger)}
        </Grid>
        {isSingleDay && (
          <>
            <Grid item xs={12} sm={3}>{stat("เงินตั้งต้น", fmt(data.opening_cash))}</Grid>
            <Grid item xs={12} sm={3}>{stat("ควรมีในลิ้นชัก", fmt(data.expected_cash))}</Grid>
            <Grid item xs={12} sm={3}>{stat("นับได้จริง", fmt(data.counted_cash))}</Grid>
          </>
        )}
        <Grid item xs={12} sm={isSingleDay ? 12 : 6}>
          <Typography sx={{ color: G.textMuted, fontSize: 12 }}>
            {isSingleDay ? "ขาด / เกิน" : `ขาด / เกิน รวม (นับเงินแล้ว ${data.days_counted ?? 0} วัน)`}
          </Typography>
          <Chip label={diffLabel} sx={{ mt: 0.5, fontWeight: 700, fontSize: "1rem", color: "#fff", bgcolor: diffColor }} />
        </Grid>
      </Grid>

      {isSingleDay && data.opening_cash == null && (
        <Typography sx={{ color: G.textMuted, fontSize: 12, mt: 2 }}>
          * ใส่ "เงินตั้งต้น" และ "นับเงินจริงตอนปิดร้าน" ในหน้าธุรกรรมทองทั้งหมด เพื่อดูยอดขาด/เกิน
        </Typography>
      )}
    </Paper>
  );
}
