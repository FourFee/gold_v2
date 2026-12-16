// path: src/pages/WebPortPage.tsx
// 🌐 พอร์ตทองบนเว็บ: ซื้อ / เบิกแท่งเข้าตู้ / หลอมรูปพรรณเติมพอร์ต / ขาย / ปรับยอด
//    ยอดคงเหลือ 2 พอร์ต (96.5% บาท, 99.99% กรัม) + ตู้ + ค้างส่งลูกค้า

import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  Alert, Box, Button, Chip, CircularProgress, Grid, IconButton, MenuItem, Paper, Snackbar,
  Stack, Tab, Table, TableBody, TableCell, TableHead, TableRow, Tabs, TextField, ToggleButton,
  ToggleButtonGroup, Tooltip, Typography,
} from "@mui/material";
import { useTheme } from "@mui/material/styles";
import DeleteOutlineIcon from "@mui/icons-material/DeleteOutline";
import ChevronRightIcon from "@mui/icons-material/ChevronRight";
import dayjs from "dayjs";
import utc from "dayjs/plugin/utc";
import { API_BASE } from "../config";
import { makeG } from "../utils/dashboardTokens";
import BarLinesEditor, {
  emptySelection, selectionTotals, toApiLines, useBarSizes, BarItem, BarSelection,
} from "../components/BarLinesEditor";
import { PageTitle } from "../components/ui/PageHeader";
import MobileCardTable from "../components/ui/MobileCardTable";

dayjs.extend(utc);

const MONO = '"JetBrains Mono", ui-monospace, monospace';

type TxType = "buy" | "withdraw" | "melt" | "sell" | "adjust";
type Port = "965" | "9999" | "9999h";
type Period = "day" | "week" | "month" | "all";

interface PortRow {
  id: number;
  date: string;
  port: Port;
  unit: string;
  type: TxType;
  type_label: string;
  weight: number;
  price_per_unit: number | null;
  amount: number | null;
  ornament_gram: number | null;
  ref_no: string;
  note: string;
  items: BarItem[];
  yield_pct?: number;
  yield_vs_fine_pct?: number;
}

interface Summary {
  port_965: { balance_baht: number; avg_cost_per_baht: number | null };
  port_9999: { balance_gram: number; avg_cost_per_gram: number | null };
  hand_9999?: { balance_gram: number; bars_1kg: number };
  cabinet_baht: number;
  pending_bills: number;
  pending_baht: number;
  net_965_baht: number;
  net_all_baht?: number;
  fine_9999_gram?: number;
  wholesaler_deposit?: { balance_965_gram: number; balance_965_baht: number; shops: number };
}

const TYPE_OPTIONS: { value: TxType; label: string; hint: string }[] = [
  { value: "buy", label: "ซื้อบนเว็บ", hint: "ทองเข้าพอร์ต (ยังไม่เข้าตู้)" },
  { value: "withdraw", label: "เบิกแท่ง", hint: "96.5%: ตัดพอร์ตแล้วเพิ่มแท่งเข้าตู้ตามขนาด · 99.99%: ตัดพอร์ตแล้วมาอยู่ในมือ (แท่งละ 1 กิโล)" },
  { value: "melt", label: "หลอมเติมพอร์ต", hint: "ส่งรูปพรรณหลอมเป็น 99.99% แล้วเติมเข้าพอร์ต" },
  { value: "sell", label: "ขายบนเว็บ", hint: "ขายทองในพอร์ตออก" },
  { value: "adjust", label: "ปรับยอด", hint: "ลงยอดยกมา หรือปรับให้ตรงกับยอดจริง (ใส่ − เพื่อลด) · เลือก \"99.99% ในมือ\" สำหรับแท่งจริงที่ร้าน" },
];

const fmt = (n: number | null | undefined, d = 2) =>
  n == null ? "-" : n.toLocaleString("th-TH", { minimumFractionDigits: 0, maximumFractionDigits: d });

const unitOf = (p: Port) => (p === "965" ? "บาท" : "กรัม");
const portShort = (p: Port) => (p === "965" ? "96.5%" : p === "9999" ? "99.99% เว็บ" : "99.99% ในมือ");
const FINE_BAR_GRAM = 1000;   // แท่ง 99.99% แท่งละ 1 กิโล

// แท่งเล็กที่เว็บไม่มีให้เบิก → ไม่แสดงในแท็บเบิกแท่ง (ยังขาย/นับสต๊อกได้ตามปกติในหน้าอื่น)
const NOT_WITHDRAWABLE = ["g0_3", "g0_6", "g1", "s0_5"];   // 0.3 ก., 0.6 ก., 1 ก., ครึ่งสลึง

export default function WebPortPage() {
  const G = makeG(useTheme());
  const navigate = useNavigate();
  const paperSx = {
    borderRadius: '14px', bgcolor: G.paper, border: `1px solid ${G.border}`,
    boxShadow: "0 1px 0 rgba(27,23,19,.04),0 8px 24px -14px rgba(27,23,19,.14)",
  };
  const fieldSx = { "& .MuiOutlinedInput-root": { borderRadius: "10px", bgcolor: G.surface } };

  const { sizes, stock, reload: reloadStock } = useBarSizes();
  const [summary, setSummary] = useState<Summary | null>(null);
  const [rows, setRows] = useState<PortRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [period, setPeriod] = useState<Period>("month");
  const [toast, setToast] = useState<{ msg: string; sev: "success" | "error" } | null>(null);

  // ฟอร์ม
  const [type, setType] = useState<TxType>("buy");
  const [port, setPort] = useState<Port>("965");
  const [date, setDate] = useState("");
  const [weight, setWeight] = useState("");
  const [amount, setAmount] = useState("");
  const [ornamentGram, setOrnamentGram] = useState("");
  const [refNo, setRefNo] = useState("");
  const [note, setNote] = useState("");
  const [sel, setSel] = useState<BarSelection>(emptySelection());
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [sRes, lRes] = await Promise.all([
        fetch(`${API_BASE}/web-port/summary?period=${period}`),
        fetch(`${API_BASE}/web-port/list?period=${period}`),
      ]);
      if (!sRes.ok || !lRes.ok) throw new Error("โหลดข้อมูลพอร์ตไม่สำเร็จ");
      setSummary(await sRes.json());
      setRows(await lRes.json());
    } catch (e) {
      setToast({ msg: (e as Error).message, sev: "error" });
    } finally {
      setLoading(false);
    }
  }, [period]);

  useEffect(() => { load(); }, [load]);

  const reloadAll = () => { load(); reloadStock(); };

  const changeType = (t: TxType) => {
    setType(t);
    if (t === "withdraw" && port === "9999h") setPort("965");   // เบิกจากพอร์ตเว็บเท่านั้น
    if (t === "melt") setPort("9999");      // หลอมเติมได้เฉพาะพอร์ต 99.99%
    if (t !== "adjust" && port === "9999h") setPort("965");      // ในมือใช้ได้แค่ปรับยอด
  };

  const withdrawSizes = useMemo(() => sizes.filter((s) => !NOT_WITHDRAWABLE.includes(s.code)), [sizes]);
  const totals = useMemo(() => selectionTotals(sel, sizes), [sel, sizes]);
  const w = parseFloat(weight);
  const amt = parseFloat(amount);
  // ราคาต่อหน่วย = ยอดเงินรวม ÷ น้ำหนัก (คำนวณให้ ไม่ต้องกรอก)
  const unitPrice = (type === "buy" || type === "sell") && w > 0 && amt > 0 ? amt / w : null;
  const og = parseFloat(ornamentGram);

  const resetForm = () => {
    setWeight(""); setAmount(""); setOrnamentGram("");
    setRefNo(""); setNote(""); setSel(emptySelection()); setDate("");
  };

  const withdrawBars = type === "withdraw" && port === "965";   // เบิก 96.5% = เลือกขนาดแท่ง
  const validate = (): string | null => {
    if (withdrawBars) return toApiLines(sel).length ? null : "เลือกขนาดแท่งที่เบิกอย่างน้อย 1 แท่ง";
    if (type === "adjust") return weight && w !== 0 ? null : "ใส่น้ำหนักที่ต้องการปรับ (+ เพิ่ม / − ลด)";
    if (!(w > 0)) return `ใส่น้ำหนัก (${unitOf(port)}) มากกว่า 0`;
    if (type === "melt" && !(og > 0)) return "ใส่น้ำหนักรูปพรรณที่ส่งหลอม (กรัม)";
    return null;
  };

  const save = async () => {
    const err = validate();
    if (err) { setToast({ msg: err, sev: "error" }); return; }
    setSaving(true);
    try {
      const body = {
        port, type,
        date: date ? dayjs(date).toISOString() : undefined,
        weight: withdrawBars ? undefined : w,
        amount: amt > 0 ? amt : undefined,
        ornament_gram: type === "melt" ? og : undefined,
        ref_no: refNo, note,
        lines: withdrawBars ? toApiLines(sel) : undefined,
      };
      const res = await fetch(`${API_BASE}/web-port/create`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      });
      if (!res.ok) {
        const j = await res.json().catch(() => null);
        const d = j?.detail;
        throw new Error(typeof d === "string" ? d
          : Array.isArray(d) ? d.map((x: { msg: string }) => x.msg.replace(/^Value error, /, "")).join(", ")
          : "บันทึกไม่สำเร็จ");
      }
      setToast({ msg: "✅ บันทึกเรียบร้อย", sev: "success" });
      resetForm();
      reloadAll();
    } catch (e) {
      setToast({ msg: (e as Error).message, sev: "error" });
    } finally {
      setSaving(false);
    }
  };

  const remove = async (r: PortRow) => {
    if (!window.confirm(`ลบรายการ "${r.type_label}" ${fmt(Math.abs(r.weight), 4)} ${r.unit}?`)) return;
    const res = await fetch(`${API_BASE}/web-port/delete/${r.id}`, { method: "DELETE" });
    if (!res.ok) {
      const j = await res.json().catch(() => null);
      setToast({ msg: typeof j?.detail === "string" ? j.detail : "ลบไม่สำเร็จ", sev: "error" });
      return;
    }
    setToast({ msg: "ลบรายการแล้ว", sev: "success" });
    reloadAll();
  };

  const port965Low = summary != null && withdrawBars && totals.baht > summary.port_965.balance_baht + 1e-6;

  // ── การ์ดสรุปยอด (สไตล์เดียวกับหน้าอื่น) ──
  const StatCard = ({ label, value, unit, sub, color, onClick }: {
    label: string; value: string; unit: string; sub?: string; color?: string; onClick?: () => void;
  }) => (
    <Paper elevation={0} onClick={onClick}
      sx={{
        ...paperSx, p: 2.25, height: "100%",
        cursor: onClick ? "pointer" : "default",
        transition: "border-color .15s",
        "&:hover": onClick ? { borderColor: G.borderStr } : undefined,
      }}>
      <Stack direction="row" justifyContent="space-between" alignItems="center">
        <Typography sx={{ fontSize: 12.5, fontWeight: 600, color: G.textMuted }}>{label}</Typography>
        {onClick && <ChevronRightIcon sx={{ fontSize: 18, color: G.textFaint }} />}
      </Stack>
      <Stack direction="row" alignItems="baseline" spacing={0.75} mt={0.75}>
        <Typography sx={{ fontFamily: MONO, fontSize: 22, fontWeight: 700, color: color ?? G.text, lineHeight: 1.2 }}>
          {value}
        </Typography>
        <Typography sx={{ fontSize: 13, color: G.textMuted }}>{unit}</Typography>
      </Stack>
      {sub && <Typography sx={{ fontSize: 12, color: G.textFaint, mt: 0.5 }}>{sub}</Typography>}
    </Paper>
  );

  const typeColor = (t: TxType) =>
    t === "buy" || t === "melt" ? { color: G.success, bgcolor: G.successBg }
    : t === "withdraw" ? { color: G.accent, bgcolor: G.accent3 + "55" }
    : t === "sell" ? { color: G.danger, bgcolor: G.dangerBg }
    : { color: G.warning, bgcolor: G.warningBg };

  return (
    <Box sx={{ bgcolor: G.bg, minHeight: "100vh", p: { xs: 1.5, sm: 3, md: 4 } }}>
    <Box sx={{ maxWidth: 1300, mx: "auto" }}>

      {/* ── หัวข้อ ── */}
      <Box sx={{ mb: 2.5 }}>
        <PageTitle title="พอร์ตทอง" accent="บนเว็บ" />
        <Typography sx={{ fontSize: 13, color: G.textMuted, mt: 0.75 }}>ซื้อ/ขายทองบนเว็บ · เบิกแท่ง · หลอมเข้าพอร์ต</Typography>
      </Box>

      {/* ── ยอดคงเหลือ: แถวบน = ทองของร้านอยู่ที่ไหน / แถวล่าง = ตู้ ค้างส่ง และสุทธิ ── */}
      <Grid container spacing={2} mb={3}>
        <Grid item xs={6} md={3}>
          <StatCard label="พอร์ต 96.5% เว็บ" unit="บาท"
            value={summary ? fmt(summary.port_965.balance_baht, 4) : "-"}
            sub={summary?.port_965.avg_cost_per_baht ? `ต้นทุนเฉลี่ย ${fmt(summary.port_965.avg_cost_per_baht)} ฿/บาท` : "ยังไม่มีต้นทุน"}
            color={summary && summary.port_965.balance_baht < 0 ? G.danger : G.accent} />
        </Grid>
        <Grid item xs={6} md={3}>
          <StatCard label="พอร์ต 99.99% เว็บ" unit="กรัม"
            value={summary ? fmt(summary.port_9999.balance_gram, 3) : "-"}
            sub={summary?.port_9999.avg_cost_per_gram ? `ต้นทุนเฉลี่ย ${fmt(summary.port_9999.avg_cost_per_gram)} ฿/กรัม` : "จากการหลอม / ปรับยอด"}
            color={summary && summary.port_9999.balance_gram < 0 ? G.danger : G.accent} />
        </Grid>
        <Grid item xs={6} md={3}>
          <StatCard label="99.99% ในมือ" unit="กรัม"
            value={summary?.hand_9999 ? fmt(summary.hand_9999.balance_gram, 2) : "-"}
            sub={summary?.hand_9999 ? `${fmt(summary.hand_9999.bars_1kg, 3)} แท่ง (แท่งละ 1 กิโล)` : undefined}
            color={summary?.hand_9999 && summary.hand_9999.balance_gram < 0 ? G.danger : G.brass} />
        </Grid>
        <Grid item xs={6} md={3}>
          <StatCard label="ฝากไว้ที่ร้านส่ง" unit="กรัม"
            value={summary?.wholesaler_deposit ? fmt(summary.wholesaler_deposit.balance_965_gram, 2) : "-"}
            sub={summary?.wholesaler_deposit
              ? `≈ ${fmt(summary.wholesaler_deposit.balance_965_baht, 2)} บาท (96.5%) · ${summary.wholesaler_deposit.shops} ร้าน`
              : undefined}
            color={summary?.wholesaler_deposit && summary.wholesaler_deposit.balance_965_gram < -0.5 ? G.danger : G.accent}
            onClick={() => navigate("/wholesaler-pickup-list")} />
        </Grid>
        <Grid item xs={6} md={3}>
          <StatCard label="แท่งในตู้" unit="บาท"
            value={summary ? fmt(summary.cabinet_baht, 4) : "-"} sub="หักทองที่ค้างส่งแล้ว"
            color={summary && summary.cabinet_baht < 0 ? G.danger : undefined}
            onClick={() => navigate("/bar-stock")} />
        </Grid>
        <Grid item xs={6} md={3}>
          <StatCard label="ค้างส่งลูกค้า" unit="บาท"
            value={summary ? fmt(summary.pending_baht, 4) : "-"}
            sub={summary ? `${summary.pending_bills} บิล` : undefined}
            color={summary && summary.pending_bills > 0 ? G.warning : undefined}
            onClick={() => navigate("/bar-pending")} />
        </Grid>
        <Grid item xs={12} md={6}>
          <StatCard label="ทองของร้านทั้งหมด (เทียบ 96.5%)" unit="บาท"
            value={summary ? fmt(summary.net_all_baht ?? summary.net_965_baht, 4) : "-"}
            sub={summary
              ? `96.5% ${fmt(summary.net_965_baht, 2)} บาท (พอร์ต + ตู้ + ฝากร้านส่ง) + 99.99% ${fmt(summary.fine_9999_gram ?? 0, 2)} ก. (พอร์ต + ในมือ)`
              : undefined}
            color={G.brass} />
        </Grid>
      </Grid>

      <Grid container spacing={3}>
        {/* ── ฟอร์ม ── */}
        <Grid item xs={12}>
          <Paper elevation={0} sx={{ ...paperSx, overflow: "hidden" }}>
            <Tabs value={type} onChange={(_, v) => changeType(v)} variant="scrollable" scrollButtons="auto"
              sx={{ borderBottom: `1px solid ${G.border}`, px: 1,
                "& .MuiTab-root": { fontWeight: 600, minWidth: 0, px: 1.5 },
                "& .Mui-selected": { color: `${G.accent} !important` },
                "& .MuiTabs-indicator": { bgcolor: G.accent } }}>
              {TYPE_OPTIONS.map((o) => <Tab key={o.value} value={o.value} label={o.label} />)}
            </Tabs>

            <Box p={2.5}>
              <Typography sx={{ fontSize: 13, color: G.textMuted, mb: 2 }}>
                {TYPE_OPTIONS.find((o) => o.value === type)?.hint}
              </Typography>

              <Stack spacing={2}>
                <Stack direction={{ xs: "column", sm: "row" }} spacing={2}>
                  <TextField select label="พอร์ต" size="small" value={port} sx={{ minWidth: 160, ...fieldSx }}
                    disabled={type === "melt"}
                    onChange={(e) => setPort(e.target.value as Port)}>
                    <MenuItem value="965">96.5% บนเว็บ (บาท)</MenuItem>
                    <MenuItem value="9999">99.99% บนเว็บ (กรัม)</MenuItem>
                    {type === "adjust" && <MenuItem value="9999h">99.99% ในมือ (กรัม)</MenuItem>}
                  </TextField>
                  <TextField label="วันที่ (เว้นว่าง = ตอนนี้)" type="datetime-local" size="small"
                    sx={{ ...fieldSx, width: { xs: "100%", sm: 260 } }}
                    value={date} onChange={(e) => setDate(e.target.value)} InputLabelProps={{ shrink: true }} />
                </Stack>

                {withdrawBars ? (
                  <>
                    <BarLinesEditor sizes={withdrawSizes} value={sel} onChange={setSel} allowOther={false} stock={stock} />
                    {port965Low && (
                      <Alert severity="warning" sx={{ borderRadius: "10px" }}>
                        เบิก {fmt(totals.baht, 4)} บาท มากกว่ายอดพอร์ตในระบบ ({fmt(summary?.port_965.balance_baht, 4)} บาท)
                        — ถ้ายังไม่ได้ลงยอดยกมา ให้ใช้แท็บ "ปรับยอด" ก่อน
                      </Alert>
                    )}
                  </>
                ) : (
                  <>
                    {type === "melt" && (
                      <TextField label="รูปพรรณที่ส่งหลอม (กรัม)" type="number" size="small"
                        sx={{ ...fieldSx, width: { xs: "100%", sm: 436 } }}
                        value={ornamentGram} onChange={(e) => setOrnamentGram(e.target.value)} />
                    )}
                    <TextField
                      label={type === "melt" ? "99.99% ที่เว็บเติมให้ (กรัม)"
                        : type === "adjust" ? `ปรับ (${unitOf(port)}) ใส่ − เพื่อลด`
                        : type === "withdraw" ? "น้ำหนัก 99.99% ที่เบิก (กรัม)"
                        : `น้ำหนัก (${unitOf(port)})`}
                      type="number" size="small" sx={{ ...fieldSx, width: { xs: "100%", sm: 436 } }}
                      value={weight} onChange={(e) => setWeight(e.target.value)} />
                    {((type === "withdraw" && port === "9999") || port === "9999h") && (
                      <Stack direction="row" spacing={1}>
                        {[1, 2, 3].map(n => (
                          <Button key={n} size="small" variant="outlined" onClick={() => setWeight(String(n * FINE_BAR_GRAM))}
                            sx={{ borderRadius: "10px", borderColor: G.border, color: G.textSub, fontWeight: 600,
                              "&:hover": { borderColor: G.accent, color: G.accent } }}>
                            {n} แท่ง ({(n * FINE_BAR_GRAM).toLocaleString()} ก.)
                          </Button>
                        ))}
                      </Stack>
                    )}
                    {type === "melt" && og > 0 && w > 0 && (
                      <Box sx={{ p: 1.5, borderRadius: "10px", bgcolor: G.brassBg, border: `1px solid ${G.brassBorder}` }}>
                        <Typography sx={{ fontSize: 13, color: G.textSub }}>
                          ได้คืน <b style={{ fontFamily: MONO }}>{fmt((w / og) * 100)}%</b> ของน้ำหนักรูปพรรณ
                          · <b style={{ fontFamily: MONO }}>{fmt((w / (og * 0.965)) * 100)}%</b> ของเนื้อทอง 96.5%
                        </Typography>
                      </Box>
                    )}
                    {(type === "buy" || type === "sell") && (
                      <Stack direction={{ xs: "column", sm: "row" }} spacing={2}>
                        <TextField label="ยอดเงินรวม (บาท)" type="number" size="small" fullWidth sx={fieldSx}
                          value={amount} onChange={(e) => setAmount(e.target.value)} />
                        <TextField label={`ราคาต่อ${unitOf(port)} — คำนวณอัตโนมัติ`} size="small" fullWidth disabled
                          sx={{ ...fieldSx, "& .MuiInputBase-input.Mui-disabled": { WebkitTextFillColor: G.accent, fontFamily: MONO, fontWeight: 700 } }}
                          value={unitPrice ? fmt(unitPrice) : ""} placeholder="ยอดเงิน ÷ น้ำหนัก" />
                      </Stack>
                    )}
                  </>
                )}

                <Stack direction={{ xs: "column", sm: "row" }} spacing={2}>
                  <TextField label="เลขอ้างอิงบนเว็บ" size="small" fullWidth sx={fieldSx}
                    value={refNo} onChange={(e) => setRefNo(e.target.value)} />
                  <TextField label="หมายเหตุ" size="small" fullWidth sx={fieldSx}
                    value={note} onChange={(e) => setNote(e.target.value)} />
                </Stack>

                <Button variant="contained" onClick={save} disabled={saving}
                  sx={{ borderRadius: "10px", bgcolor: G.accent, fontWeight: 600, py: 1.1,
                        "&:hover": { bgcolor: G.accent2 } }}>
                  {saving ? "กำลังบันทึก..." : `บันทึก${TYPE_OPTIONS.find((o) => o.value === type)?.label}`}
                </Button>
              </Stack>
            </Box>
          </Paper>
        </Grid>

        {/* ── รายการ (อยู่ใต้ฟอร์ม) ── */}
        <Grid item xs={12}>
          <Stack direction="row" justifyContent="space-between" alignItems="center" mb={1} flexWrap="wrap" gap={1}>
            <Typography variant="h6" fontWeight={600} sx={{ color: G.text }}>รายการพอร์ต</Typography>
            <ToggleButtonGroup size="small" value={period} exclusive onChange={(_, v) => v && setPeriod(v)}
              sx={{ "& .MuiToggleButton-root": { px: 1.5, fontWeight: 600 },
                    "& .Mui-selected": { color: `${G.accent} !important`, bgcolor: `${G.accent3}55 !important` } }}>
              <ToggleButton value="day">วันนี้</ToggleButton>
              <ToggleButton value="week">สัปดาห์</ToggleButton>
              <ToggleButton value="month">เดือน</ToggleButton>
              <ToggleButton value="all">ทั้งหมด</ToggleButton>
            </ToggleButtonGroup>
          </Stack>

          <Paper elevation={0} sx={{ ...paperSx, overflow: "hidden" }}>
            {loading && rows.length === 0 ? (
              <Box p={4} textAlign="center"><CircularProgress /></Box>
            ) : (
              <MobileCardTable>
              <Table size="small">
                <TableHead>
                  <TableRow>
                    <TableCell>วันที่/เวลา</TableCell>
                    <TableCell>ประเภท</TableCell>
                    <TableCell align="right">น้ำหนัก</TableCell>
                    <TableCell align="right">ราคา/หน่วย</TableCell>
                    <TableCell align="right">ยอดเงิน</TableCell>
                    <TableCell>รายละเอียด</TableCell>
                    <TableCell />
                  </TableRow>
                </TableHead>
                <TableBody>
                  {rows.length === 0 && (
                    <TableRow>
                      <TableCell colSpan={7} align="center" sx={{ py: 3, color: "text.secondary" }}>ยังไม่มีรายการ</TableCell>
                    </TableRow>
                  )}
                  {rows.map((r) => (
                    <TableRow key={r.id} hover>
                      <TableCell sx={{ whiteSpace: "nowrap" }}>{dayjs.utc(r.date).local().format("DD/MM/YYYY HH:mm")}</TableCell>
                      <TableCell sx={{ whiteSpace: "nowrap" }}>
                        <Chip size="small" label={r.type === "withdraw" && r.port === "9999" ? "เบิกมาไว้ในมือ" : r.type_label}
                          sx={{ ...typeColor(r.type), fontWeight: 600, borderRadius: "8px", mr: 0.75 }} />
                        <Typography component="span" sx={{ fontSize: 12, color: G.textMuted }}>
                          {portShort(r.port)}
                        </Typography>
                      </TableCell>
                      <TableCell align="right" sx={{ whiteSpace: "nowrap" }}>
                        <Typography sx={{ fontFamily: MONO, fontWeight: 700, fontSize: 14,
                          color: r.weight < 0 ? G.danger : G.success }}>
                          {r.weight > 0 ? "+" : ""}{fmt(r.weight, 4)}
                        </Typography>
                        <Typography sx={{ fontSize: 11.5, color: G.textMuted }}>{r.unit}</Typography>
                      </TableCell>
                      <TableCell align="right" sx={{ fontFamily: MONO }}>{fmt(r.price_per_unit)}</TableCell>
                      <TableCell align="right" sx={{ fontFamily: MONO, color: G.brass }}>{fmt(r.amount)}</TableCell>
                      <TableCell sx={{ fontSize: 13 }}>
                        {r.items.length > 0 && r.items.map((i) => `${i.label} × ${i.qty}`).join(", ")}
                        {r.type === "melt" && r.ornament_gram != null && (
                          <span>รูปพรรณ {fmt(r.ornament_gram, 3)} ก. · ได้คืน {fmt(r.yield_pct)}%</span>
                        )}
                        {[r.ref_no && `อ้างอิง ${r.ref_no}`, r.note].filter(Boolean).length > 0 && (
                          <Typography sx={{ fontSize: 12, color: G.textMuted }}>
                            {[r.ref_no && `อ้างอิง ${r.ref_no}`, r.note].filter(Boolean).join(" · ")}
                          </Typography>
                        )}
                        {r.items.length === 0 && r.type !== "melt" && !r.ref_no && !r.note && "-"}
                      </TableCell>
                      <TableCell align="right">
                        <Tooltip title="ลบรายการ">
                          <IconButton size="small" onClick={() => remove(r)} sx={{ color: G.textFaint, "&:hover": { color: G.danger } }}>
                            <DeleteOutlineIcon fontSize="small" />
                          </IconButton>
                        </Tooltip>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              </MobileCardTable>
            )}
          </Paper>
        </Grid>
      </Grid>

      <Snackbar open={!!toast} autoHideDuration={4000} onClose={() => setToast(null)}
        anchorOrigin={{ vertical: "bottom", horizontal: "center" }}>
        <Alert severity={toast?.sev ?? "success"} onClose={() => setToast(null)}>{toast?.msg}</Alert>
      </Snackbar>
    </Box>
    </Box>
  );
}
