// path: gold/src/pages/WholesalerPickupPage.tsx
import { useState, useEffect, useCallback, useMemo } from "react";
import { useNavigate } from "react-router-dom";
import dayjs from "dayjs";
import buddhistEra from "dayjs/plugin/buddhistEra";
import "dayjs/locale/th";
import {
  Box, TextField, Typography, Paper, Button, Stack, Grid, alpha,
  Autocomplete, Snackbar, Alert, Dialog, DialogTitle, DialogContent, DialogActions,
  IconButton, Tooltip, CircularProgress, List, ListItem,
  Accordion, AccordionSummary, AccordionDetails, useMediaQuery,
} from "@mui/material";
import { LocalizationProvider } from "@mui/x-date-pickers/LocalizationProvider";
import { DatePicker } from "@mui/x-date-pickers/DatePicker";
import { AdapterDayjs } from "@mui/x-date-pickers/AdapterDayjs";
import { useTheme } from "@mui/material/styles";
import AddIcon from "@mui/icons-material/Add";
import SettingsOutlinedIcon from "@mui/icons-material/SettingsOutlined";
import DeleteOutlineIcon from "@mui/icons-material/DeleteOutline";
import ExpandMoreIcon from "@mui/icons-material/ExpandMore";
import BookmarkAddOutlinedIcon from "@mui/icons-material/BookmarkAddOutlined";
import CloseIcon from "@mui/icons-material/Close";
import AutoFixHighIcon from "@mui/icons-material/AutoFixHigh";

import { errText } from "../utils/errText";
import { API_BASE, GOLD_BAHT_TO_GRAM_ORNAMENT } from "../config";
import { useNotify } from "../hooks/useNotify";
import { usePersistedForm } from "../hooks/usePersistedForm";
import { makeG } from "../utils/dashboardTokens";
import { Wholesaler } from "../types";
import type { DepositAging, AgingBucket } from "../types/barStock";
import BarLinesEditor, { emptySelection, selectionTotals, toApiLines, useBarSizes, type BarSelection, type BarSize } from "../components/BarLinesEditor";
dayjs.extend(buddhistEra);

const KANIT = '"Kanit","Sarabun",system-ui,sans-serif';
const SARABUN = '"Sarabun",system-ui,sans-serif';
/** ขนาดที่ใช้บ่อย — bar grid จะโชว์แค่ 4 ตัวนี้ก่อน (บาท) */
const COMMON_BAHT_SIZES = [5, 10, 1, 2];

const MONO = '"JetBrains Mono", ui-monospace, monospace';
const DRAWER_WIDTH = 264; // ตาม MainLayout
const STICKY_PAD_DESKTOP = 100; // padding bottom สำหรับ sticky bar
const STICKY_PAD_MOBILE = 200;

const INITIAL = {
  wholesaler_id: null as number | null,
  pickup_date: "",
  weight_baht: "",
  weight_gram: "",
  bar_used_baht: "",
  making_fee: "",
  fine_gram: "",      // 🟡 ทอง 99.99% ที่จ่ายไป (กรัม) — แท่งละ 1,000 ก.
  remark: "",
};

const FINE_BAR_GRAM = 1000;            // แท่ง 99.99% แท่งละ 1 กิโล
const FINE_TO_965 = 0.9999 / 0.965;    // เทียบเนื้อทอง 99.99% → กรัม 96.5%

// ───── Quick combo persistence ─────
interface QuickCombo {
  id: string;
  name: string;
  counts: Record<number, number>; // size_id -> qty
}
const COMBO_KEY = "wh-combos";

const DEFAULT_COMBO_SEEDS = [
  { baht: 5, qty: 2 },
  { baht: 10, qty: 1 },
  { baht: 2, qty: 5 },
  { baht: 1, qty: 10 },
];

function loadCombos(): QuickCombo[] {
  try {
    const raw = localStorage.getItem(COMBO_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((c): c is QuickCombo =>
      c && typeof c.id === "string" && typeof c.name === "string" && c.counts && typeof c.counts === "object");
  } catch {
    return [];
  }
}
function saveCombos(list: QuickCombo[]) {
  try { localStorage.setItem(COMBO_KEY, JSON.stringify(list)); } catch { /* ignore */ }
}

function seedCombosIfEmpty(existing: QuickCombo[], sizes: BarSize[]): QuickCombo[] {
  if (existing.length > 0 || sizes.length === 0) return existing;
  const seeds: QuickCombo[] = [];
  DEFAULT_COMBO_SEEDS.forEach(seed => {
    const match = sizes.find(s => Math.abs(s.weight_baht - seed.baht) < 0.01);
    if (match) {
      seeds.push({
        id: `seed-${seed.baht}x${seed.qty}`,
        name: `${seed.baht} บาท × ${seed.qty}`,
        counts: { [match.id]: seed.qty },
      });
    }
  });
  return seeds;
}

function comboWeight(combo: QuickCombo, sizes: BarSize[]): number {
  let g = 0;
  sizes.forEach(s => {
    const q = combo.counts[s.id] || 0;
    g += q * s.weight_gram;
  });
  return g;
}

export default function WholesalerPickupPage() {
  const theme = useTheme();
  const G = makeG(theme);
  const navigate = useNavigate();
  const { snackbar, notify, handleClose } = useNotify();
  const isMobile = useMediaQuery(theme.breakpoints.down("md")); // md breakpoint: < 720px treated as mobile layout at <900

  const [form, setForm, clearForm] = usePersistedForm("wholesaler-pickup", INITIAL);
  const [wholesalers, setWholesalers] = useState<Wholesaler[]>([]);
  const [saving, setSaving] = useState(false);
  const [dateEdited, setDateEdited] = useState(false);

  // Add-wholesaler dialog
  const [addOpen, setAddOpen] = useState(false);
  const [newWsName, setNewWsName] = useState("");
  const [savingWs, setSavingWs] = useState(false);

  // Manage-wholesaler dialog
  const [manageOpen, setManageOpen] = useState(false);
  const [deletingId, setDeletingId] = useState<number | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);

  // 🪙 แท่งจากตู้ที่เอาไปแลก → ตัดสต๊อกตามขนาด
  const [bars, setBars] = useState<BarSelection>(emptySelection());
  const { sizes, stock, hasOpening } = useBarSizes();
  const barTotals = selectionTotals(bars, sizes);
  // 🔁 แท่ง 96.5% ที่ร้านส่งให้กลับมา → เข้าตู้
  const [recvBars, setRecvBars] = useState<BarSelection>(emptySelection());
  const recvTotals = selectionTotals(recvBars, sizes);

  // 🟡 ทอง 99.99% ในมือ (จากหน้าพอร์ต)
  const [hand9999, setHand9999] = useState<number | null>(null);
  useEffect(() => {
    fetch(`${API_BASE}/web-port/summary`).then(r => r.ok ? r.json() : null)
      .then(j => setHand9999(j?.hand_9999?.balance_gram ?? null)).catch(() => setHand9999(null));
  }, []);

  // 🏦 ทองฝากคงเหลือที่ร้านส่งแต่ละร้าน (กรัม 96.5%)
  const [deposits, setDeposits] = useState<Record<number, number>>({});
  useEffect(() => {
    fetch(`${API_BASE}/wholesaler-pickup/balances`).then(r => r.ok ? r.json() : [])
      .then((rows: { wholesaler_id: number; balance_965_gram: number }[]) =>
        setDeposits(Object.fromEntries(rows.map(r => [r.wholesaler_id, r.balance_965_gram]))))
      .catch(() => setDeposits({}));
  }, []);

  // ⏳ ทองฝากค้างนาน (aging)
  const [aging, setAging] = useState<DepositAging[]>([]);
  const fetchAging = useCallback(() => {
    fetch(`${API_BASE}/wholesaler-pickup/deposit-aging`).then(r => r.ok ? r.json() : [])
      .then((rows: DepositAging[]) => setAging(Array.isArray(rows) ? rows : []))
      .catch(() => setAging([]));
  }, []);
  useEffect(() => { fetchAging(); }, [fetchAging]);

  const fineGram = parseFloat(form.fine_gram) || 0;
  const ornGram = parseFloat(form.weight_gram) || 0;
  const given965 = barTotals.gram + fineGram * FINE_TO_965;
  const received965 = ornGram + recvTotals.gram;

  // ───── Quick combos state ─────
  const [combos, setCombos] = useState<QuickCombo[]>(() => loadCombos());
  useEffect(() => {
    if (sizes.length > 0 && combos.length === 0) {
      const seeded = seedCombosIfEmpty([], sizes);
      if (seeded.length > 0) {
        setCombos(seeded);
        saveCombos(seeded);
      }
    }
  }, [sizes]); // eslint-disable-line

  // ───── bar-grid collapse (common 4 sizes + expand) ─────
  const [barsExpanded, setBarsExpanded] = useState(false);
  const [recvBarsExpanded, setRecvBarsExpanded] = useState(false);

  // ids ของขนาด "common" 4 ตัว (5/10/1/2 บาท) — ตามลำดับ mockup
  const commonIds = useMemo(() => {
    const ids: number[] = [];
    COMMON_BAHT_SIZES.forEach(b => {
      const s = sizes.find(x => Math.abs(x.weight_baht - b) < 0.01);
      if (s) ids.push(s.id);
    });
    return ids;
  }, [sizes]);

  const extraCount = Math.max(0, sizes.length - commonIds.length);

  /** sx ที่ซ่อน bar-card ที่ไม่ใช่ common เมื่อยังไม่ expand
   * BarLinesEditor โครงสร้าง: <Box>→<Typography>+<Grid container>→<Grid item/>
   * เราห่อ <Box> รอบอีกชั้น แล้วใช้ selector เจาะลงไปถึง Grid items ด้านใน
   */
  const makeBarGridCollapseSx = (expanded: boolean) => {
    if (expanded || sizes.length === 0 || commonIds.length === 0) return {};
    const hidden: Record<string, { display: 'none' }> = {};
    sizes.forEach((s, idx) => {
      if (!commonIds.includes(s.id)) {
        hidden[`& .MuiGrid-container > .MuiGrid-item:nth-of-type(${idx + 1})`] = { display: 'none' };
      }
    });
    return hidden;
  };

  const applyCombo = (c: QuickCombo) => {
    setBars({ counts: { ...c.counts }, others: [] });
    notify(`ใช้ combo: ${c.name}`, "success");
  };
  const saveCurrentAsCombo = () => {
    const lines = toApiLines(bars);
    if (lines.length === 0) { notify("ยังไม่มีแท่งในฟอร์ม ไม่สามารถบันทึก combo ได้", "error"); return; }
    const nameParts: string[] = [];
    Object.entries(bars.counts).forEach(([id, q]) => {
      if (q > 0) {
        const s = sizes.find(x => x.id === Number(id));
        if (s) nameParts.push(`${s.label} × ${q}`);
      }
    });
    const name = nameParts.join(" + ") || "Combo";
    const newCombo: QuickCombo = {
      id: `c-${Date.now()}`,
      name,
      counts: Object.fromEntries(Object.entries(bars.counts).filter(([, q]) => q > 0)),
    };
    const next = [newCombo, ...combos].slice(0, 20); // เก็บไว้ 20 รายการ
    setCombos(next);
    saveCombos(next);
    notify("บันทึก combo เรียบร้อย", "success");
  };
  const removeCombo = (id: string) => {
    const next = combos.filter(c => c.id !== id);
    setCombos(next);
    saveCombos(next);
  };

  const fetchWholesalers = useCallback(async () => {
    try {
      const res = await fetch(`${API_BASE}/wholesalers/list`);
      if (!res.ok) throw new Error();
      setWholesalers(await res.json());
    } catch {
      notify("โหลดรายชื่อร้านส่งไม่สำเร็จ", "error");
    }
  }, [notify]);

  useEffect(() => { fetchWholesalers(); }, [fetchWholesalers]);

  // reset persisted date once on mount so it always defaults to "now"
  useEffect(() => { setForm(prev => ({ ...prev, pickup_date: "" })); }, []); // eslint-disable-line

  const selectedWs = wholesalers.find(w => w.id === form.wholesaler_id) || null;

  const handleWeightChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const v = e.target.value;
    const grams = parseFloat(v) * GOLD_BAHT_TO_GRAM_ORNAMENT;
    setForm(prev => ({
      ...prev,
      weight_baht: v,
      weight_gram: isNaN(grams) ? "" : grams.toFixed(2),
    }));
  };

  const handleField = (e: React.ChangeEvent<HTMLInputElement>) => {
    const { name, value } = e.target;
    setForm(prev => ({ ...prev, [name]: value }));
  };

  const validate = () => {
    if (!form.wholesaler_id) { notify("กรุณาเลือกร้านส่ง", "error"); return null; }
    const wb = parseFloat(form.weight_baht) || 0;
    const gives = toApiLines(bars).length > 0 || fineGram > 0;
    const receives = wb > 0 || toApiLines(recvBars).length > 0;
    if (!gives && !receives) { notify("กรุณาใส่ทองที่ฝาก/จ่ายไป หรือทองที่หยิบกลับ อย่างน้อย 1 อย่าง", "error"); return null; }
    if (hand9999 != null && fineGram > hand9999 + 1e-6) { notify(`ทอง 99.99% ในมือมี ${hand9999.toLocaleString()} ก. ไม่พอ`, "error"); return null; }
    return { wb };
  };

  const handleSave = async () => {
    if (!validate()) return;
    setSaving(true);
    try {
      const now = dayjs();
      const dateIso = (() => {
        if (!dateEdited) return now.toISOString();
        const d = dayjs(form.pickup_date);
        return d.isValid()
          ? d.hour(now.hour()).minute(now.minute()).second(now.second()).toISOString()
          : now.toISOString();
      })();

      const wb = parseFloat(form.weight_baht) || 0;
      const wg = parseFloat(form.weight_gram);
      const payload = {
        wholesaler_id: form.wholesaler_id,
        pickup_date: dateIso,
        weight_baht: wb,
        weight_gram: isNaN(wg) ? wb * GOLD_BAHT_TO_GRAM_ORNAMENT : wg,
        bar_lines: toApiLines(bars),   // backend ตัดสต๊อก + คำนวณ bar_used_baht ให้
        making_fee: parseFloat(form.making_fee) || 0,
        fine_gram_used: fineGram,                    // 🟡 ตัดจาก 99.99% ในมือ
        received_lines: toApiLines(recvBars),        // 🔁 แท่งที่ได้กลับ → เข้าตู้
        remark: form.remark,
      };

      const res = await fetch(`${API_BASE}/wholesaler-pickup/create`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        const detail = await res.json().catch(() => ({}));
        throw new Error(errText(detail?.detail, `บันทึกไม่สำเร็จ (${res.status})`));
      }
      notify("บันทึกเรียบร้อย", "success");
      clearForm(); setBars(emptySelection()); setRecvBars(emptySelection());
      fetchAging();
      navigate("/wholesaler-pickup-list");
    } catch (err) {
      notify((err as Error).message, "error");
    } finally {
      setSaving(false);
    }
  };

  const handleClear = () => { clearForm(); setDateEdited(false); setBars(emptySelection()); setRecvBars(emptySelection()); };

  const handleDeleteWholesaler = async (id: number) => {
    setDeletingId(id);
    try {
      const res = await fetch(`${API_BASE}/wholesalers/delete/${id}`, { method: "DELETE" });
      if (!res.ok) throw new Error();
      const result = await res.json();
      if (result.status === "deactivated") {
        notify("ร้านนี้มีประวัติการหยิบทอง — ปิดการใช้งานแทน", "success");
      } else {
        notify("ลบร้านเรียบร้อย", "success");
      }
      if (form.wholesaler_id === id) {
        setForm(prev => ({ ...prev, wholesaler_id: null }));
      }
      await fetchWholesalers();
    } catch {
      notify("ลบไม่สำเร็จ", "error");
    } finally {
      setDeletingId(null);
      setConfirmDeleteId(null);
    }
  };

  const handleAddWholesaler = async () => {
    const name = newWsName.trim();
    if (!name) { notify("ต้องระบุชื่อร้าน", "error"); return; }
    setSavingWs(true);
    try {
      const res = await fetch(`${API_BASE}/wholesalers/create`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, active: true }),
      });
      if (!res.ok) throw new Error();
      const created: Wholesaler = await res.json();
      setWholesalers(prev => [...prev, created].sort((a, b) => a.name.localeCompare(b.name)));
      setForm(prev => ({ ...prev, wholesaler_id: created.id }));
      setNewWsName("");
      setAddOpen(false);
      notify("เพิ่มร้านส่งเรียบร้อย", "success");
    } catch {
      notify("เพิ่มร้านไม่สำเร็จ", "error");
    } finally {
      setSavingWs(false);
    }
  };

  const inputSx = {
    '& .MuiOutlinedInput-root': {
      borderRadius: '10px',
      bgcolor: G.bg2,
      fontFamily: KANIT,
      fontSize: 14,
      '& fieldset': { borderColor: G.border },
      '&:hover fieldset': { borderColor: G.accent },
      '&.Mui-focused fieldset': { borderColor: G.brass, boxShadow: `0 0 0 3px ${G.brassBg}` },
    },
    '& .MuiOutlinedInput-input': { py: '10px', px: '14px' },
    '& .MuiInputLabel-root': {
      fontFamily: KANIT, fontSize: 11, letterSpacing: '1px',
      color: G.textDim, textTransform: 'uppercase',
    },
    '& .MuiInputLabel-root.Mui-focused': { color: G.brass },
  };

  const labelSx = {
    fontFamily: KANIT,
    fontSize: 11, fontWeight: 400, color: G.textDim,
    textTransform: 'uppercase' as const,
    letterSpacing: '1px', mb: 0.75,
  };

  // ───── card styling (mockup .card) ─────
  const cardSx = {
    p: { xs: 2, sm: 3 },
    borderRadius: '14px',
    background: `linear-gradient(180deg, ${G.paper} 0%, ${G.bg2} 100%)`,
    border: `1px solid ${G.border}`,
    boxShadow: theme.palette.mode === 'dark'
      ? '0 1px 0 rgba(255,245,220,.02) inset, 0 24px 60px -36px rgba(0,0,0,.8)'
      : '0 1px 0 rgba(27,23,19,.04),0 8px 24px -14px rgba(27,23,19,.14)',
  } as const;

  // ───── numbered section title (mockup .section-title) ─────
  const SectionTitle = ({ num, title, hint }: { num: number; title: string; hint?: string }) => (
    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.25, mt: 2.25, mb: 1.5 }}>
      <Box sx={{
        display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
        width: 22, height: 22, borderRadius: '6px',
        bgcolor: G.brass, color: theme.palette.mode === 'dark' ? '#15110d' : G.paper,
        fontFamily: '"JetBrains Mono",ui-monospace,monospace', fontSize: 12, fontWeight: 700,
      }}>{num}</Box>
      <Typography sx={{
        fontFamily: KANIT, fontSize: 14, fontWeight: 600,
        color: G.brassLight, letterSpacing: '.5px',
      }}>
        {title}
      </Typography>
      {hint && (
        <Typography sx={{ fontFamily: SARABUN, fontSize: 12.5, color: G.textDim, flexShrink: 1, minWidth: 0 }} noWrap>
          · {hint}
        </Typography>
      )}
    </Box>
  );

  // ───── divider with centered text (mockup .divider-text) ─────
  const DividerText = ({ children }: { children: React.ReactNode }) => (
    <Box sx={{
      display: 'flex', alignItems: 'center', gap: 1.5,
      my: 2,
      color: G.textDim,
      fontFamily: KANIT,
      fontSize: 11.5,
      letterSpacing: '1.5px',
      textTransform: 'uppercase',
      '&::before, &::after': {
        content: '""', flex: 1, height: '1px', bgcolor: G.border,
      },
    }}>
      {children}
    </Box>
  );

  // ───── ⚡ คำนวณแท่งที่ควรรับคืน ให้สต๊อกครบเป้าหมาย ─────
  type RefillLine = { size_id: number; label: string; need: number; suggest: number; short: number };
  type Refill = { balance_965_gram: number; need_gram: number; suggest_gram: number;
                  remaining_gram: number; short_gram: number; lines: RefillLine[] };
  const [refill, setRefill] = useState<Refill | null>(null);
  const [refillLoading, setRefillLoading] = useState(false);
  useEffect(() => { setRefill(null); }, [form.wholesaler_id]);
  const runRefill = async () => {
    if (!form.wholesaler_id) { notify("เลือกร้านส่งก่อน", "error"); return; }
    setRefillLoading(true);
    try {
      const r = await fetch(`${API_BASE}/wholesaler-pickup/suggest-refill?wholesaler_id=${form.wholesaler_id}`);
      const j = await r.json();
      if (!r.ok) throw new Error(errText(j?.detail, "คำนวณไม่สำเร็จ"));
      const data = j as Refill;
      setRefill(data);
      if (data.lines.length === 0) {
        notify("ยังไม่ได้ตั้งยอดเป้าหมาย หรือทุกขนาดครบเป้าหมายแล้ว", "info");
        return;
      }
      const counts: Record<number, number> = {};
      data.lines.forEach(l => { if (l.suggest > 0) counts[l.size_id] = l.suggest; });
      setRecvBars(prev => ({ ...prev, counts }));
      if (data.lines.some(l => l.suggest > 0 && !commonIds.includes(l.size_id))) setRecvBarsExpanded(true);
    } catch (e) {
      notify((e as Error).message, "error");
    } finally {
      setRefillLoading(false);
    }
  };

  // ───── accordion open/closed state ─────
  const hasReceiveContent = ornGram > 0 || parseFloat(form.weight_baht) > 0 || toApiLines(recvBars).length > 0;
  const [accExpanded, setAccExpanded] = useState<boolean>(hasReceiveContent);
  useEffect(() => { if (hasReceiveContent) setAccExpanded(true); }, [hasReceiveContent]);
  const recvCount = toApiLines(recvBars).length + (parseFloat(form.weight_baht) > 0 ? 1 : 0);
  const recvSummaryText = (() => {
    const parts: string[] = [];
    const wb = parseFloat(form.weight_baht) || 0;
    if (wb > 0) parts.push(`ทองรูปพรรณ ${wb.toFixed(2)} บาท`);
    const bn = recvTotals.pieces;
    if (bn > 0) parts.push(`แท่งคืน ${bn} แท่ง`);
    return parts.length ? parts.join(" · ") : "เว้นว่างได้ — ถ้าแค่ไปฝาก";
  })();

  // ───── sticky summary ─────
  const diff965 = given965 - received965;
  const diffBaht = diff965 / 15.244;
  const diffColor = Math.abs(diff965) < 0.5
    ? G.textMuted
    : diff965 > 0 ? G.warning : G.success;
  const diffLabel = Math.abs(diff965) < 0.5
    ? "เสมอกัน"
    : diff965 > 0 ? "ร้านติดทองเรา" : "เราได้เกินที่ฝาก";

  // ───── aging tally ─────
  const tally = useMemo(() => {
    const t: Record<AgingBucket, number> = { fresh: 0, watch: 0, overdue: 0 };
    aging.forEach(a => { t[a.bucket] = (t[a.bucket] || 0) + 1; });
    return t;
  }, [aging]);

  const bucketColor: Record<AgingBucket, string> = {
    fresh: G.success, watch: G.warning, overdue: G.danger,
  };
  const bucketBg: Record<AgingBucket, string> = {
    fresh: G.successBg, watch: G.warningBg, overdue: G.dangerBg,
  };
  const bucketLabel: Record<AgingBucket, string> = {
    fresh: "ใหม่", watch: "เฝ้าระวัง", overdue: "ค้างนาน",
  };

  // ───── Aging card (shared between desktop sidebar + mobile card) ─────
  const AgingCard = (
    <Paper elevation={0} sx={{
      ...cardSx,
    }}>
      <Typography sx={{
        fontSize: 15, fontWeight: 600, color: G.text, mb: 1.5,
        display: 'flex', alignItems: 'center', gap: 1,
        '&::before': { content: '""', width: 4, height: 18, bgcolor: G.accent, borderRadius: 1, display: 'inline-block' },
      }}>
        ทองฝากค้างนาน
      </Typography>

      {/* Tally pills */}
      {aging.length > 0 && (
        <Stack direction="row" spacing={0.75} sx={{ mb: 1.5, flexWrap: 'wrap', gap: 0.75 }}>
          {(['overdue', 'watch', 'fresh'] as AgingBucket[]).map(b => (
            tally[b] > 0 && (
              <Box key={b} sx={{
                display: 'inline-flex', alignItems: 'center', gap: 0.5,
                px: 1, py: 0.25, borderRadius: '6px',
                fontSize: 11, fontWeight: 700,
                color: bucketColor[b], bgcolor: bucketBg[b],
              }}>
                <Box component="span" sx={{ width: 6, height: 6, borderRadius: '50%', bgcolor: bucketColor[b] }} />
                {bucketLabel[b]} {tally[b]}
              </Box>
            )
          ))}
        </Stack>
      )}

      {aging.length === 0 ? (
        <Typography sx={{ fontSize: 13, color: G.textMuted, fontStyle: 'italic' }}>
          ไม่มีทองฝากค้าง
        </Typography>
      ) : (
        <>
        <Box sx={{ display: 'grid', gap: 1, gridTemplateColumns: { xs: '1fr', sm: '1fr 1fr', md: '1fr 1fr 1fr' } }}>
          {aging.map(row => (
            <Box
              key={row.wholesaler_id}
              onClick={() => setForm(prev => ({ ...prev, wholesaler_id: row.wholesaler_id }))}
              sx={{
                p: 1.5, borderRadius: '10px',
                border: `1px solid ${G.border}`,
                borderLeft: `3px solid ${bucketColor[row.bucket]}`,
                bgcolor: form.wholesaler_id === row.wholesaler_id ? alpha(G.accent, 0.08) : 'transparent',
                cursor: 'pointer',
                transition: 'all .15s ease',
                '&:hover': {
                  bgcolor: alpha(G.accent, 0.05),
                  borderColor: G.borderStrong,
                  transform: 'translateY(-1px)',
                },
              }}
            >
              <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mb: 0.5 }}>
                <Typography sx={{ fontSize: 13.5, fontWeight: 600, color: G.text }} noWrap>
                  {row.wholesaler_name}
                </Typography>
                <Typography sx={{
                  fontFamily: MONO, fontSize: 12, fontWeight: 700,
                  color: bucketColor[row.bucket], flexShrink: 0, ml: 1,
                }}>
                  {row.days_outstanding} วัน
                </Typography>
              </Box>
              <Box sx={{ display: 'flex', justifyContent: 'space-between', fontSize: 11.5, color: G.textMuted }}>
                <Typography component="span" sx={{ fontSize: 11.5, color: G.textMuted }}>
                  <Box component="span" sx={{ fontFamily: MONO, color: G.text, fontWeight: 600 }}>
                    {row.balance_965_gram.toFixed(3)}
                  </Box> ก.
                </Typography>
                <Typography component="span" sx={{ fontSize: 11.5, color: G.textMuted }}>
                  {dayjs(row.oldest_unmatched_date).locale('th').format('D MMM BB')}
                </Typography>
              </Box>
            </Box>
          ))}
        </Box>
          <Box sx={{
            mt: 1.5, pt: 1.5, borderTop: `1px dashed ${G.border}`,
            fontSize: 11.5, color: G.textFaint, textAlign: 'center',
          }}>
            กดชื่อร้านเพื่อเลือกร้านในฟอร์มทันที
          </Box>
        </>
      )}
    </Paper>
  );

  return (
    <Box sx={{
      bgcolor: G.bg, minHeight: '100vh',
      p: { xs: 1.5, sm: 3, md: 4 },
      pb: { xs: `${STICKY_PAD_MOBILE}px`, md: `${STICKY_PAD_DESKTOP}px` },
    }}>
      {/* ───── Page header — elegant accent-word style ───── */}
      <Box sx={{ maxWidth: 980, mx: 'auto', mb: { xs: 2, sm: 3.5 } }}>
        <Stack
          direction={{ xs: 'column', sm: 'row' }}
          justifyContent="space-between"
          alignItems={{ xs: 'stretch', sm: 'flex-end' }}
          gap={{ xs: 1.25, sm: 2 }}
        >
          <Box>
            <Typography component="h1" sx={{
              fontFamily: KANIT,
              fontSize: { xs: '24px', sm: '28px', md: '36px' },
              fontWeight: 500, letterSpacing: '.5px', lineHeight: 1.1,
              color: G.text, m: 0,
            }}>
              หยิบทอง
              <Box component="span" sx={{ color: G.brassLight, fontWeight: 700 }}>จากร้านส่ง</Box>
            </Typography>
            <Typography sx={{
              fontFamily: SARABUN, fontSize: 13, color: G.textMuted, mt: 0.75,
            }}>
              {new Date().toLocaleString("th-TH", { dateStyle: 'full', timeStyle: 'short' })}
              <Box component="span" sx={{ display: { xs: 'none', sm: 'inline' } }}>
                {" · ฝากทอง 96.5% / 99.99% แล้วหยิบรูปพรรณหรือแท่งกลับได้"}
              </Box>
            </Typography>
          </Box>
        </Stack>
      </Box>

      <Box sx={{ maxWidth: 980, mx: 'auto' }}>
      <Grid container spacing={2.5}>
        {/* ───── MAIN FORM ───── */}
        <Grid item xs={12}>
          <Paper elevation={0} sx={cardSx}>

            <Grid container spacing={2.5}>
              {/* ร้านส่ง + วันที่ */}
              <Grid item xs={12} sm={8}>
                <Typography sx={labelSx}>ร้านส่ง</Typography>
                <Box sx={{ display: 'flex', gap: 1 }}>
                  <Autocomplete
                    fullWidth
                    options={wholesalers}
                    getOptionLabel={(o) => o.name}
                    value={selectedWs}
                    onChange={(_, v) => setForm(prev => ({ ...prev, wholesaler_id: v ? v.id : null }))}
                    renderInput={(params) => <TextField {...params} placeholder="ค้นหาหรือเลือกร้าน" sx={inputSx} />}
                    isOptionEqualToValue={(o, v) => o.id === v.id}
                  />
                  <Tooltip title="เพิ่มร้านใหม่" arrow>
                    <Button onClick={() => setAddOpen(true)} variant="outlined"
                      sx={{ borderRadius: '10px', borderColor: G.border, color: G.textSub, minWidth: 44, px: 1.5,
                        '&:hover': { borderColor: G.accent, color: G.accent } }}>
                      <AddIcon sx={{ fontSize: 18 }} />
                    </Button>
                  </Tooltip>
                  <Tooltip title="จัดการร้านส่ง" arrow>
                    <Button onClick={() => setManageOpen(true)} variant="outlined"
                      sx={{ borderRadius: '10px', borderColor: G.border, color: G.textSub, minWidth: 44, px: 1.5,
                        '&:hover': { borderColor: G.accent, color: G.accent } }}>
                      <SettingsOutlinedIcon sx={{ fontSize: 18 }} />
                    </Button>
                  </Tooltip>
                </Box>
              </Grid>
              <Grid item xs={12} sm={4}>
                <Typography sx={labelSx}>วันที่</Typography>
                <LocalizationProvider dateAdapter={AdapterDayjs} adapterLocale="th">
                  <DatePicker
                    value={form.pickup_date && dayjs(form.pickup_date).isValid() ? dayjs(form.pickup_date) : null}
                    onChange={(v) => {
                      setForm(prev => ({ ...prev, pickup_date: v?.isValid() ? v.format('YYYY-MM-DD') : "" }));
                      setDateEdited(!!v?.isValid());
                    }}
                    slotProps={{ textField: { fullWidth: true, placeholder: 'วันนี้', sx: inputSx } }}
                  />
                </LocalizationProvider>
              </Grid>

              {/* ───── SECTION 1: ฝาก / จ่ายไป ───── */}
              <Grid item xs={12}>
                <SectionTitle num={1} title="ฝาก / จ่ายไป" hint="เว้นว่างได้ ถ้าแค่มาหยิบของที่ฝากไว้" />
              </Grid>

              {/* Quick combos */}
              <Grid item xs={12}>
                <DividerText>⚡ COMBO ที่ใช้บ่อย</DividerText>
                <Box sx={{
                  display: 'grid', gap: 1,
                  gridTemplateColumns: { xs: 'repeat(2, minmax(0, 1fr))', sm: 'repeat(3, minmax(0, 1fr))', md: 'repeat(4, minmax(0, 1fr))' },
                  maxHeight: combos.length > 11 ? 156 : 'auto',
                  overflowY: combos.length > 11 ? 'auto' : 'visible',
                }}>
                  {combos.slice(0, 20).map(c => {
                    const w = comboWeight(c, sizes);
                    return (
                      <Box key={c.id} sx={{
                        display: 'flex', alignItems: 'center', gap: 0.5, minWidth: 0, height: 40,
                        bgcolor: G.bg2, border: `1px solid ${G.border}`,
                        borderRadius: '10px', pl: 1.25, pr: 0.5,
                        transition: 'all .15s ease',
                        '&:hover': { borderColor: G.accent, bgcolor: alpha(G.accent, 0.06) },
                      }}>
                        <Box
                          component="button"
                          type="button"
                          onClick={() => applyCombo(c)}
                          sx={{
                            all: 'unset', cursor: 'pointer', flex: 1, minWidth: 0, height: '100%',
                            display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 0.75,
                            fontSize: 12.5, color: G.text, fontWeight: 500,
                          }}
                        >
                          <Box component="span" sx={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{c.name}</Box>
                          {w > 0 && (
                            <Box component="span" sx={{
                              fontFamily: MONO, color: G.textMuted, fontSize: 11, flexShrink: 0,
                            }}>{w.toFixed(2)} ก.</Box>
                          )}
                        </Box>
                        <Tooltip title="ลบ combo นี้" arrow>
                          <IconButton
                            size="small"
                            onClick={() => removeCombo(c.id)}
                            sx={{ p: 0.25, color: G.textFaint, '&:hover': { color: G.danger } }}
                          >
                            <CloseIcon sx={{ fontSize: 12 }} />
                          </IconButton>
                        </Tooltip>
                      </Box>
                    );
                  })}
                  <Button
                    onClick={saveCurrentAsCombo}
                    startIcon={<BookmarkAddOutlinedIcon sx={{ fontSize: 14 }} />}
                    sx={{
                      borderRadius: '10px', height: 40, minWidth: 0,
                      border: `1px dashed ${G.border}`,
                      color: G.textFaint, fontSize: 12, textTransform: 'none',
                      px: 1.5, whiteSpace: 'nowrap',
                      '&:hover': { borderColor: G.accent, color: G.accent, bgcolor: alpha(G.accent, 0.04) },
                    }}
                  >
                    บันทึก combo ใหม่
                  </Button>
                </Box>
              </Grid>

              <Grid item xs={12}>
                <Typography sx={{ ...labelSx }}>ทองแท่ง 99.99% (แท่งละ 1 กิโล)</Typography>
                <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5} alignItems={{ sm: 'center' }}>
                  <Stack direction="row" spacing={1}>
                    {[0, 1, 2, 3].map(n => (
                      <Button key={n} variant="outlined" onClick={() => setForm(prev => ({ ...prev, fine_gram: n ? String(n * FINE_BAR_GRAM) : "" }))}
                        sx={{ borderRadius: '10px', minWidth: 64, minHeight: 44, fontWeight: 600,
                          borderColor: fineGram === n * FINE_BAR_GRAM ? G.accent : G.border,
                          color: fineGram === n * FINE_BAR_GRAM ? G.accent : G.textSub,
                          bgcolor: fineGram === n * FINE_BAR_GRAM ? alpha(G.accent, 0.08) : 'transparent' }}>
                        {n === 0 ? 'ไม่ใช้' : `${n} กิโล`}
                      </Button>
                    ))}
                  </Stack>
                  <TextField label="หรือกรอกกรัม" name="fine_gram" value={form.fine_gram} onChange={handleField}
                    type="number" inputProps={{ step: "0.01", min: 0 }} sx={{ ...inputSx, width: { xs: '100%', sm: 180 } }} />
                </Stack>
                <Typography sx={{ fontSize: 12, color: hand9999 != null && fineGram > hand9999 ? G.danger : G.textMuted, mt: 0.75 }}>
                  99.99% ในมือ: {hand9999 == null ? '-' : `${hand9999.toLocaleString()} ก. (${(hand9999 / FINE_BAR_GRAM).toLocaleString()} แท่ง)`}
                  {fineGram > 0 && ` · เทียบ 96.5% = ${(fineGram * FINE_TO_965).toFixed(2)} ก.`}
                </Typography>
              </Grid>

              <Grid item xs={12}>
                <DividerText>แท่ง 96.5% จากตู้</DividerText>
                {!hasOpening && (
                  <Box sx={{
                    mb: 1.5, px: 1.75, py: 1,
                    borderRadius: '10px',
                    bgcolor: G.brassBg,
                    border: `1px solid ${theme.palette.mode === 'dark' ? 'rgba(201,169,97,.3)' : 'rgba(154,122,53,.28)'}`,
                    fontSize: 12.5, color: G.text, fontFamily: SARABUN,
                    display: 'flex', alignItems: 'flex-start', gap: 1,
                  }}>
                    <Box component="span" sx={{ color: G.brass, fontSize: 13, flexShrink: 0 }}>ℹ</Box>
                    ยังไม่ได้นับสต๊อกยกมา — ระบบยังไม่บล็อกถ้าเลือกเกินสต๊อก
                  </Box>
                )}
                <Box sx={makeBarGridCollapseSx(barsExpanded)}>
                  <BarLinesEditor sizes={sizes} value={bars} onChange={setBars}
                    allowOther={false} stock={stock} warnOverStock={hasOpening} />
                </Box>
                {extraCount > 0 && commonIds.length > 0 && (
                  <Box sx={{ mt: 1.25 }}>
                    <Button
                      fullWidth
                      onClick={() => setBarsExpanded(e => !e)}
                      sx={{
                        borderRadius: '10px',
                        border: `1px dashed ${G.border}`,
                        color: G.textDim, fontSize: 12, textTransform: 'none',
                        fontFamily: KANIT, fontWeight: 400,
                        py: 1,
                        '&:hover': { borderColor: G.accent, color: G.accent, bgcolor: alpha(G.accent, 0.04) },
                      }}
                    >
                      {barsExpanded ? '− ซ่อนขนาดอื่น ๆ' : `+ ดูขนาดอื่น ๆ (${extraCount})`}
                    </Button>
                  </Box>
                )}
              </Grid>

              {/* ───── SECTION 2: ACCORDION — หยิบได้กลับ ───── */}
              <Grid item xs={12}>
                <Accordion
                  disableGutters
                  expanded={accExpanded}
                  onChange={(_, exp) => setAccExpanded(exp)}
                  elevation={0}
                  sx={{
                    mt: 1,
                    border: `1px solid ${accExpanded ? G.borderStrong : G.border}`,
                    borderRadius: '14px !important',
                    bgcolor: G.paper,
                    overflow: 'hidden',
                    '&::before': { display: 'none' },
                    '& .MuiAccordionSummary-root': {
                      px: 2.25, py: 0.5, minHeight: 56,
                      '&:hover': { bgcolor: alpha(G.accent, 0.03) },
                    },
                    '& .MuiAccordionSummary-content': {
                      display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                      gap: 1, flexWrap: 'wrap',
                    },
                  }}
                >
                  <AccordionSummary expandIcon={<ExpandMoreIcon sx={{ color: accExpanded ? G.brass : G.textMuted }} />}>
                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.25, flex: 1, minWidth: 0 }}>
                      <Box sx={{
                        display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                        width: 22, height: 22, borderRadius: '6px',
                        bgcolor: G.brass, color: theme.palette.mode === 'dark' ? '#15110d' : G.paper,
                        fontFamily: '"JetBrains Mono",ui-monospace,monospace', fontSize: 12, fontWeight: 700,
                      }}>2</Box>
                      <Typography sx={{
                        fontFamily: KANIT, fontSize: 14, fontWeight: 600,
                        color: G.brassLight, letterSpacing: '.5px',
                      }}>
                        หยิบได้กลับ
                      </Typography>
                      <Typography sx={{ fontFamily: SARABUN, fontSize: 12.5, color: G.textDim }} noWrap>
                        · เว้นว่างได้ ถ้าแค่ไปฝาก
                      </Typography>
                    </Box>
                    <Box sx={{
                      display: 'inline-flex', alignItems: 'center',
                      fontFamily: MONO, fontSize: 12, fontWeight: 600,
                      color: recvCount > 0 ? G.accent : G.textMuted,
                      bgcolor: recvCount > 0 ? alpha(G.accent, 0.1) : 'transparent',
                      border: `1px solid ${recvCount > 0 ? alpha(G.accent, 0.3) : G.border}`,
                      px: 1.25, py: 0.25, borderRadius: '999px',
                      mr: 1,
                    }}>
                      {recvCount > 0 ? `${recvCount} รายการ` : "ว่าง"}
                    </Box>
                  </AccordionSummary>
                  <AccordionDetails sx={{ px: 2.25, pt: 0, pb: 2.5 }}>
                    {!accExpanded && (
                      <Typography sx={{ fontSize: 12, color: G.textMuted, fontStyle: 'italic' }}>
                        {recvSummaryText}
                      </Typography>
                    )}
                    <Grid container spacing={2}>
                      <Grid item xs={12} sm={6}>
                        <TextField fullWidth label="ทองรูปพรรณที่ได้ (บาท)" name="weight_baht"
                          value={form.weight_baht} onChange={handleWeightChange}
                          type="number" inputProps={{ step: "0.01", min: 0 }} sx={inputSx} />
                      </Grid>
                      <Grid item xs={12} sm={6}>
                        <TextField fullWidth label="เทียบกรัม — คำนวณอัตโนมัติ" value={form.weight_gram}
                          disabled sx={inputSx}
                          InputProps={{ sx: { fontFamily: MONO, bgcolor: alpha(G.accent, 0.04) } }} />
                      </Grid>
                      <Grid item xs={12}>
                        <DividerText>แท่ง 96.5% ที่ได้กลับ (เข้าตู้)</DividerText>
                        <Box sx={{ mb: 1.5 }}>
                          <Button fullWidth variant="outlined" onClick={runRefill}
                            disabled={refillLoading || !form.wholesaler_id}
                            startIcon={refillLoading ? <CircularProgress size={16} /> : <AutoFixHighIcon />}
                            sx={{ borderRadius: '10px', borderColor: G.brass, color: G.brassLight,
                              fontFamily: KANIT, fontWeight: 500, py: 1,
                              '&:hover': { borderColor: G.brassLight, bgcolor: G.brassBg } }}>
                            คำนวณเติมสต๊อกอัตโนมัติ
                          </Button>
                          {!form.wholesaler_id && (
                            <Typography sx={{ fontSize: 11.5, color: G.textMuted, mt: 0.5, textAlign: 'center' }}>
                              เลือกร้านส่งก่อน ระบบจะคิดจากทองที่ฝากร้านนั้นไว้
                            </Typography>
                          )}
                          {refill && refill.lines.length > 0 && (
                            <Box sx={{ mt: 1.25, p: 1.5, borderRadius: '10px', bgcolor: G.paper2,
                              borderLeft: `4px solid ${refill.short_gram > 0.001 ? G.warning : G.success}` }}>
                              <Typography sx={{ fontSize: 12.5, color: G.text, fontWeight: 600, mb: 0.75 }}>
                                {refill.short_gram > 0.001
                                  ? `ทองฝากไม่พอ ยังขาดอีก ${refill.short_gram.toFixed(2)} ก.`
                                  : 'ทองฝากพอ เติมครบเป้าหมายทุกขนาด'}
                              </Typography>
                              <Box sx={{ display: 'grid', gridTemplateColumns: 'auto 1fr auto', columnGap: 1.5, rowGap: 0.25,
                                fontSize: 12.5, fontFamily: MONO }}>
                                {refill.lines.map(l => (
                                  <Box key={l.size_id} sx={{ display: 'contents' }}>
                                    <Box sx={{ fontFamily: SARABUN, color: G.textSub }}>{l.label}</Box>
                                    <Box sx={{ color: G.textMuted, fontFamily: SARABUN }}>ขาด {l.need}</Box>
                                    <Box sx={{ textAlign: 'right', color: l.short > 0 ? G.warning : G.success, fontWeight: 600 }}>
                                      หยิบ {l.suggest}{l.short > 0 ? ` (ขาด ${l.short})` : ''}
                                    </Box>
                                  </Box>
                                ))}
                              </Box>
                              <Typography sx={{ fontSize: 11.5, color: G.textMuted, mt: 0.75 }}>
                                ทองฝาก {refill.balance_965_gram.toFixed(2)} ก. · ใช้ {refill.suggest_gram.toFixed(2)} ก.
                                · เหลือ {refill.remaining_gram.toFixed(2)} ก. — แก้จำนวนด้านล่างได้ก่อนบันทึก
                              </Typography>
                            </Box>
                          )}
                        </Box>
                        <Box sx={makeBarGridCollapseSx(recvBarsExpanded)}>
                          <BarLinesEditor sizes={sizes} value={recvBars} onChange={setRecvBars} allowOther={false} />
                        </Box>
                        {extraCount > 0 && commonIds.length > 0 && (
                          <Box sx={{ mt: 1.25 }}>
                            <Button
                              fullWidth
                              onClick={() => setRecvBarsExpanded(e => !e)}
                              sx={{
                                borderRadius: '10px',
                                border: `1px dashed ${G.border}`,
                                color: G.textDim, fontSize: 12, textTransform: 'none',
                                fontFamily: KANIT, fontWeight: 400,
                                py: 1,
                                '&:hover': { borderColor: G.accent, color: G.accent, bgcolor: alpha(G.accent, 0.04) },
                              }}
                            >
                              {recvBarsExpanded ? '− ซ่อนขนาดอื่น ๆ' : `+ ดูขนาดอื่น ๆ (${extraCount})`}
                            </Button>
                          </Box>
                        )}
                      </Grid>
                    </Grid>
                  </AccordionDetails>
                </Accordion>
              </Grid>

              {/* ── เทียบเนื้อทอง ── */}
              {(given965 > 0 || received965 > 0 || (form.wholesaler_id != null && deposits[form.wholesaler_id])) && (
                <Grid item xs={12}>
                  <Box sx={{
                    p: { xs: 1.75, sm: 2.25 }, borderRadius: '12px',
                    bgcolor: G.paper2, border: `1px solid ${alpha(G.brass, 0.35)}`,
                    borderLeft: `4px solid ${G.brass}`,
                  }}>
                    <Typography sx={{ fontSize: 13.5, fontWeight: 600, color: G.brassLight, mb: 1.5 }}>
                      ทองฝากที่ร้านส่ง <Box component="span" sx={{ color: G.textMuted, fontWeight: 400, fontSize: 12 }}>· เทียบกรัม 96.5%</Box>
                    </Typography>
                    {(() => {
                      const before = form.wholesaler_id != null ? (deposits[form.wholesaler_id] || 0) : 0;
                      const after = before + given965 - received965;
                      const afterColor = Math.abs(after) < 0.5 ? G.success : after < 0 ? G.danger : G.warning;
                      return (
                        <Grid container spacing={1.5}>
                          {[
                            { l: 'ฝากค้างอยู่เดิม', v: before, c: G.text },
                            { l: '+ ฝาก/จ่ายไป', v: given965, c: G.text },
                            { l: '− หยิบกลับ', v: received965, c: G.text },
                          ].map(x => (
                            <Grid item xs={4} sm={3} key={x.l}>
                              <Typography sx={{ fontSize: 11.5, color: G.textMuted }}>{x.l}</Typography>
                              <Typography sx={{ fontFamily: MONO, fontWeight: 600, fontSize: 16, color: x.c }}>
                                {x.v.toFixed(2)}
                              </Typography>
                            </Grid>
                          ))}
                          <Grid item xs={12} sm={3}>
                            <Box sx={{ px: 1.25, py: 0.75, borderRadius: '8px', bgcolor: alpha(afterColor, 0.12), border: `1px solid ${alpha(afterColor, 0.4)}` }}>
                              <Typography sx={{ fontSize: 11.5, color: afterColor, fontWeight: 600 }}>คงเหลือหลังบันทึก</Typography>
                              <Typography sx={{ fontFamily: MONO, fontWeight: 700, fontSize: 18, color: afterColor }}>
                                {after.toFixed(2)} <Box component="span" sx={{ fontSize: 11, fontWeight: 400 }}>ก.</Box>
                              </Typography>
                            </Box>
                          </Grid>
                        </Grid>
                      );
                    })()}
                    <Typography sx={{ fontSize: 12, color: G.textMuted, mt: 1.25 }}>
                      คงเหลือ = ทองที่ร้านส่งยังติดเราอยู่ หยิบรอบหน้าได้ · ติดลบ = หยิบเกินที่ฝาก
                    </Typography>
                  </Box>
                </Grid>
              )}

              <Grid item xs={12} sm={6}>
                <TextField fullWidth label="ค่ากำเหน็จ (บาท) — เว้นว่างได้ถ้ายังไม่จ่าย" name="making_fee"
                  value={form.making_fee} onChange={handleField}
                  type="number" inputProps={{ step: "1", min: 0 }} sx={inputSx} />
              </Grid>

              <Grid item xs={12}>
                <TextField fullWidth multiline rows={2} label="หมายเหตุ" name="remark"
                  value={form.remark} onChange={handleField} sx={inputSx} />
              </Grid>
            </Grid>
          </Paper>
        </Grid>

        {/* ───── AGING CARD (ใต้ฟอร์ม) ───── */}
        <Grid item xs={12}>
          {AgingCard}
        </Grid>
      </Grid>
      </Box>

      {/* ───── STICKY SUMMARY BAR ───── */}
      <Box sx={{
        position: 'fixed', bottom: 0, right: 0,
        left: { xs: 0, sm: `${DRAWER_WIDTH}px` },
        zIndex: 30,
        bgcolor: alpha(G.paper, 0.92),
        backdropFilter: 'blur(16px)',
        WebkitBackdropFilter: 'blur(16px)',
        borderTop: `1px solid ${G.borderStrong}`,
        boxShadow: '0 -8px 30px -4px rgba(0,0,0,.15)',
        px: { xs: 1.5, sm: 3, md: 4 },
        py: { xs: 1.25, md: 1.5 },
      }}>
        {isMobile ? (
          // Mobile layout: 2x2 grid + stacked buttons
          <Stack spacing={1}>
            <Grid container spacing={1}>
              <Grid item xs={6}>
                <Typography sx={{ fontSize: 10, color: G.textFaint, letterSpacing: '.1em', textTransform: 'uppercase' }}>
                  จ่ายไป
                </Typography>
                <Typography sx={{ fontFamily: MONO, fontSize: 15, fontWeight: 700, color: G.text }}>
                  {given965.toFixed(2)}<Box component="span" sx={{ fontSize: 10, color: G.textMuted, ml: 0.5, fontWeight: 400 }}>ก.</Box>
                </Typography>
              </Grid>
              <Grid item xs={6}>
                <Typography sx={{ fontSize: 10, color: G.textFaint, letterSpacing: '.1em', textTransform: 'uppercase' }}>
                  ได้กลับ
                </Typography>
                <Typography sx={{ fontFamily: MONO, fontSize: 15, fontWeight: 700, color: G.text }}>
                  {received965.toFixed(2)}<Box component="span" sx={{ fontSize: 10, color: G.textMuted, ml: 0.5, fontWeight: 400 }}>ก.</Box>
                </Typography>
              </Grid>
              <Grid item xs={12}>
                <Typography sx={{ fontSize: 10, color: G.textFaint, letterSpacing: '.1em', textTransform: 'uppercase' }}>
                  ส่วนต่าง · {diffLabel}
                </Typography>
                <Typography sx={{ fontFamily: MONO, fontSize: 15, fontWeight: 700, color: diffColor }}>
                  {diff965 >= 0 ? '+' : ''}{diff965.toFixed(2)}
                  <Box component="span" sx={{ fontSize: 10, color: G.textMuted, ml: 0.5, fontWeight: 400 }}>ก.</Box>
                  <Box component="span" sx={{ fontFamily: 'inherit', fontSize: 11, color: G.textMuted, ml: 1 }}>
                    ({diff965 >= 0 ? '+' : ''}{diffBaht.toFixed(2)} บาท)
                  </Box>
                </Typography>
              </Grid>
            </Grid>
            <Stack direction="row" spacing={1}>
              <Button fullWidth variant="outlined" onClick={handleClear}
                sx={{ borderRadius: '10px', borderColor: G.border, color: G.textSub, minHeight: 40,
                  '&:hover': { borderColor: G.danger, color: G.danger } }}>
                เคลียร์
              </Button>
              <Button fullWidth variant="contained" onClick={handleSave} disabled={saving}
                sx={{ borderRadius: '10px', bgcolor: G.accent, color: G.paper, minHeight: 40, fontWeight: 600,
                  '&:hover': { bgcolor: alpha(G.accent, 0.85) } }}>
                {saving ? "กำลังบันทึก..." : "บันทึก"}
              </Button>
            </Stack>
          </Stack>
        ) : (
          // Desktop: three stats side-by-side + buttons on right
          <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 2.5 }}>
            <Stack direction="row" spacing={3} divider={
              <Box sx={{ width: '1px', height: 36, bgcolor: G.border }} />
            } alignItems="center">
              <Box>
                <Typography sx={{ fontSize: 10.5, color: G.textFaint, letterSpacing: '.12em', textTransform: 'uppercase' }}>
                  จ่ายไป (เทียบ 96.5%)
                </Typography>
                <Typography sx={{ fontFamily: MONO, fontSize: 20, fontWeight: 700, color: G.text, lineHeight: 1.1 }}>
                  {given965.toFixed(2)}<Box component="span" sx={{ fontSize: 12, color: G.textMuted, ml: 0.5, fontWeight: 400 }}>กรัม</Box>
                </Typography>
                <Typography sx={{ fontSize: 11, color: G.textMuted, mt: 0.25 }}>
                  แท่ง 96.5% {barTotals.pieces} แท่ง + 99.99% {fineGram.toLocaleString()} ก.
                </Typography>
              </Box>
              <Box>
                <Typography sx={{ fontSize: 10.5, color: G.textFaint, letterSpacing: '.12em', textTransform: 'uppercase' }}>
                  ได้กลับ (เทียบ 96.5%)
                </Typography>
                <Typography sx={{ fontFamily: MONO, fontSize: 20, fontWeight: 700, color: G.text, lineHeight: 1.1 }}>
                  {received965.toFixed(2)}<Box component="span" sx={{ fontSize: 12, color: G.textMuted, ml: 0.5, fontWeight: 400 }}>กรัม</Box>
                </Typography>
                <Typography sx={{ fontSize: 11, color: G.textMuted, mt: 0.25 }}>
                  รูปพรรณ {(parseFloat(form.weight_baht) || 0).toFixed(2)} บาท · แท่งคืน {recvTotals.pieces} แท่ง
                </Typography>
              </Box>
              <Box>
                <Typography sx={{ fontSize: 10.5, color: G.textFaint, letterSpacing: '.12em', textTransform: 'uppercase' }}>
                  ส่วนต่าง · {diffLabel}
                </Typography>
                <Typography sx={{ fontFamily: MONO, fontSize: 20, fontWeight: 700, color: diffColor, lineHeight: 1.1 }}>
                  {diff965 >= 0 ? '+' : ''}{diff965.toFixed(2)}
                  <Box component="span" sx={{ fontSize: 12, color: G.textMuted, ml: 0.5, fontWeight: 400 }}>กรัม</Box>
                </Typography>
                <Box sx={{
                  display: 'inline-flex', alignItems: 'center', mt: 0.25,
                  fontFamily: MONO, fontSize: 11, fontWeight: 600,
                  px: 0.75, py: 0.125, borderRadius: '6px',
                  color: diffColor,
                  bgcolor: diff965 > 0 ? G.warningBg : diff965 < 0 ? G.successBg : 'transparent',
                }}>
                  {diff965 >= 0 ? '+' : ''}{diffBaht.toFixed(2)} บาท (96.5%)
                </Box>
              </Box>
            </Stack>
            <Stack direction="row" spacing={1.25}>
              <Button variant="outlined" onClick={handleClear}
                sx={{ borderRadius: '10px', borderColor: G.border, color: G.textSub, minHeight: 44, px: 2.5,
                  '&:hover': { borderColor: G.danger, color: G.danger } }}>
                เคลียร์ฟอร์ม
              </Button>
              <Button variant="contained" onClick={handleSave} disabled={saving}
                sx={{ borderRadius: '10px', bgcolor: G.accent, color: G.paper, minHeight: 44, fontWeight: 600, px: 3,
                  '&:hover': { bgcolor: alpha(G.accent, 0.85) } }}>
                {saving ? "กำลังบันทึก..." : "บันทึก"}
              </Button>
            </Stack>
          </Box>
        )}
      </Box>

      {/* Add wholesaler dialog */}
      <Dialog open={addOpen} onClose={() => setAddOpen(false)}
        PaperProps={{ sx: { borderRadius: '14px', bgcolor: G.paper, border: `1px solid ${G.border}`, minWidth: { xs: 280, sm: 380 } } }}>
        <DialogTitle sx={{ color: G.text, fontWeight: 600 }}>เพิ่มร้านส่งใหม่</DialogTitle>
        <DialogContent>
          <TextField fullWidth label="ชื่อร้าน" value={newWsName}
            onChange={e => setNewWsName(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter' && !savingWs) handleAddWholesaler(); }}
            sx={{ ...inputSx, mt: 1 }} autoFocus />
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2, gap: 1 }}>
          <Button onClick={() => setAddOpen(false)}
            sx={{ color: G.textSub, border: `1px solid ${G.border}`, borderRadius: '8px' }}>
            ยกเลิก
          </Button>
          <Button onClick={handleAddWholesaler} disabled={savingWs}
            sx={{ bgcolor: G.accent, color: '#fff', borderRadius: '8px',
              '&:hover': { bgcolor: alpha(G.accent, 0.85) } }}>
            {savingWs ? "กำลังบันทึก..." : "เพิ่ม"}
          </Button>
        </DialogActions>
      </Dialog>

      {/* Manage wholesalers dialog */}
      <Dialog open={manageOpen} onClose={() => setManageOpen(false)} fullWidth maxWidth="xs"
        PaperProps={{ sx: { borderRadius: '14px', bgcolor: G.paper, border: `1px solid ${G.border}` } }}>
        <DialogTitle sx={{ color: G.text, fontWeight: 600 }}>จัดการร้านส่ง</DialogTitle>
        <DialogContent sx={{ p: 0 }}>
          {wholesalers.length === 0 ? (
            <Typography sx={{ p: 3, textAlign: 'center', color: G.textMuted, fontSize: 13 }}>
              ยังไม่มีร้านส่ง
            </Typography>
          ) : (
            <List sx={{ py: 0 }}>
              {wholesalers.map((w, i) => (
                <ListItem key={w.id}
                  sx={{
                    borderTop: i === 0 ? `1px solid ${G.border}` : 'none',
                    borderBottom: `1px solid ${G.border}`,
                    py: 1.5, px: 3,
                    display: 'flex', justifyContent: 'space-between', alignItems: 'center',
                  }}>
                  <Typography sx={{ fontSize: 14, color: G.text, fontWeight: 500 }}>
                    {w.name}
                  </Typography>
                  <Tooltip title="ลบ" arrow>
                    <IconButton size="small" onClick={() => setConfirmDeleteId(w.id)}
                      disabled={deletingId === w.id}
                      sx={{ color: G.danger, bgcolor: alpha(G.danger, 0.1), borderRadius: '7px',
                        '&:hover': { bgcolor: alpha(G.danger, 0.18) } }}>
                      {deletingId === w.id
                        ? <CircularProgress size={14} sx={{ color: G.danger }} />
                        : <DeleteOutlineIcon sx={{ fontSize: 16 }} />}
                    </IconButton>
                  </Tooltip>
                </ListItem>
              ))}
            </List>
          )}
          <Typography sx={{ p: 2, fontSize: 11, color: G.textMuted, fontStyle: 'italic' }}>
            ร้านที่มีประวัติการหยิบทอง จะถูกปิดการใช้งานแทนการลบ เพื่อเก็บประวัติไว้
          </Typography>
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2 }}>
          <Button onClick={() => setManageOpen(false)}
            sx={{ color: G.textSub, border: `1px solid ${G.border}`, borderRadius: '8px' }}>
            ปิด
          </Button>
        </DialogActions>
      </Dialog>

      {/* Confirm delete dialog */}
      <Dialog open={confirmDeleteId !== null} onClose={() => setConfirmDeleteId(null)}
        PaperProps={{ sx: { borderRadius: '14px', bgcolor: G.paper, border: `1px solid ${G.border}` } }}>
        <DialogTitle sx={{ color: G.text, fontWeight: 600 }}>ยืนยันการลบ</DialogTitle>
        <DialogContent>
          <Typography sx={{ color: G.textSub }}>
            ลบร้าน "{wholesalers.find(w => w.id === confirmDeleteId)?.name}" ใช่ไหม?
          </Typography>
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2, gap: 1 }}>
          <Button onClick={() => setConfirmDeleteId(null)}
            sx={{ color: G.textSub, border: `1px solid ${G.border}`, borderRadius: '8px' }}>
            ยกเลิก
          </Button>
          <Button onClick={() => confirmDeleteId && handleDeleteWholesaler(confirmDeleteId)}
            disabled={deletingId !== null}
            sx={{ bgcolor: G.danger, color: '#fff', borderRadius: '8px',
              '&:hover': { bgcolor: alpha(G.danger, 0.85) } }}>
            ลบ
          </Button>
        </DialogActions>
      </Dialog>

      <Snackbar open={snackbar.open}
        autoHideDuration={snackbar.severity === 'error' ? 6000 : 3000}
        onClose={handleClose} anchorOrigin={{ vertical: "bottom", horizontal: "center" }}>
        <Alert severity={snackbar.severity} onClose={handleClose}>{snackbar.message}</Alert>
      </Snackbar>
    </Box>
  );
}
