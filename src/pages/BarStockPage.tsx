// path: src/pages/BarStockPage.tsx
// 📦 สต๊อกทองแท่งแยกตามขนาด + นับสต๊อก/ปรับยอด + ความเคลื่อนไหว

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Alert, Box, Button, Chip, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle,
  FormControl, InputLabel, LinearProgress, MenuItem, Paper, Select,
  Snackbar, Stack, Table, TableBody, TableCell, TableHead, TableRow, TextField, Typography,
  useMediaQuery,
} from "@mui/material";
import FactCheckIcon from "@mui/icons-material/FactCheck";
import TuneIcon from "@mui/icons-material/Tune";
import HistoryIcon from "@mui/icons-material/History";
import SwapHorizIcon from "@mui/icons-material/SwapHoriz";
import EventOutlinedIcon from "@mui/icons-material/EventOutlined";
import { CountHistoryDialog, RecastDialog, SnapshotDialog } from "../components/barStock/BarStockTools";
import dayjs from "dayjs";
import utc from "dayjs/plugin/utc";
import { API_BASE } from "../config";
import { useTheme } from "@mui/material/styles";
import { makeG, type GTokens } from "../utils/dashboardTokens";
import type { StockRow, StockData, BarSizeInfo, LevelDraft, LevelsSnapshot } from "../types/barStock";

const MONO = '"JetBrains Mono", ui-monospace, monospace';
const PREV_SNAPSHOT_KEY = "bar-stock-levels-prev";

dayjs.extend(utc);

interface Move {
  id: number;
  date: string;
  label: string;
  qty: number;
  weight_gram: number;
  source: string;
  source_label: string;
  customer: string | null;
  note: string | null;
}

type BarStatus = "ok" | "warn" | "danger" | "unset";

const fmt = (n: number, d = 2) => n.toLocaleString("th-TH", { minimumFractionDigits: d, maximumFractionDigits: d });
const reservedOf = (s: StockRow) => s.reserved ?? 0;
const shelfOf = (s: StockRow) => s.on_shelf ?? s.qty + reservedOf(s);
/** รับเฉพาะจำนวนเต็ม 0 ขึ้นไป — ไม่แปลงค่าเงียบๆ */
const parseCount = (v: string | undefined): number | null => {
  if (v === undefined || v.trim() === "") return null;
  return /^\d+$/.test(v.trim()) ? parseInt(v.trim(), 10) : NaN;
};

/** สถานะแท่งต่อ 1 ขนาด */
const statusOf = (s: StockRow): BarStatus => {
  if (s.target_qty <= 0 && s.min_qty <= 0) return "unset";
  if (s.qty === 0 && s.min_qty > 0) return "danger";
  if (s.is_low) return "warn";
  return "ok";
};

/** กรัม/แท่ง → ตัวเลขแสดงผล */
const gramPerBarLabel = (g: number) => g.toFixed(g < 1 ? 1 : 3);

// ─────────────── Progress bar component ───────────────
function BarProgress({ qty, min_qty, target_qty, status, G }: {
  qty: number; min_qty: number; target_qty: number; status: BarStatus; G: GTokens;
}) {
  const pct = target_qty > 0 ? Math.min(100, Math.max(0, (qty / target_qty) * 100)) : 0;
  const fillColor =
    status === "danger" ? `linear-gradient(90deg, ${G.brassDark}, ${G.danger})` :
    status === "warn" ? `linear-gradient(90deg, ${G.brassDark}, ${G.warning})` :
    `linear-gradient(90deg, ${G.brass}, ${G.brassLight})`;
  const trackColor =
    status === "danger" ? G.dangerBg :
    status === "warn" ? G.warningBg :
    G.brassBg;

  if (status === "unset") {
    return (
      <Typography component="span" sx={{ fontSize: 12, color: G.textDim }}>
        ยังไม่ตั้งค่า
      </Typography>
    );
  }

  const shortfall = Math.max(0, min_qty - qty);
  const leftLabel = (() => {
    if (status === "danger") return <>หมดสต๊อก · ต้องเติม <span style={{ fontFamily: MONO }}>{min_qty}</span></>;
    if (status === "warn") return <>ต้องเติม <span style={{ fontFamily: MONO }}>{shortfall}</span> ถึงขั้นต่ำ</>;
    if (qty >= target_qty) return <span style={{ color: G.success }}>อยู่ในเกณฑ์</span>;
    return <>คงเหลือ <span style={{ fontFamily: MONO }}>{qty}</span></>;
  })();
  const leftColor = status === "warn" || status === "danger" ? G.warning : G.textMuted;

  return (
    <Box sx={{ minWidth: 150 }}>
      <LinearProgress
        variant="determinate"
        value={pct}
        sx={{
          height: 8,
          borderRadius: 999,
          bgcolor: trackColor,
          "& .MuiLinearProgress-bar": {
            borderRadius: 999,
            background: fillColor,
          },
        }}
      />
      <Stack direction="row" justifyContent="space-between" sx={{ mt: 0.5, fontSize: 11, color: G.textDim }}>
        <Box component="span" sx={{ color: leftColor, fontWeight: status === "warn" || status === "danger" ? 600 : 400 }}>
          {leftLabel}
        </Box>
        <Box component="span" sx={{ fontFamily: MONO }}>
          {min_qty} / {target_qty}
        </Box>
      </Stack>
    </Box>
  );
}

// ─────────────── "ขาด N แท่ง" chip ───────────────
function ShortChip({ s, G }: { s: StockRow; G: GTokens }) {
  if (!s.is_low) return null;
  const shortfall = Math.max(0, s.min_qty - s.qty);
  if (s.qty === 0 && s.min_qty > 0) {
    return (
      <Chip size="small" label={`ขาด ${shortfall} แท่ง · หมดสต๊อก`}
        sx={{ bgcolor: G.dangerBg, color: G.danger, fontWeight: 600, border: `1px solid ${G.danger}`, height: 22 }} />
    );
  }
  return (
    <Chip size="small" label={`ขาด ${shortfall} แท่ง`}
      sx={{ bgcolor: G.warningBg, color: G.warning, fontWeight: 600, border: `1px solid ${G.warning}`, height: 22 }} />
  );
}

export default function BarStockPage() {
  const theme = useTheme();
  const G = makeG(theme);
  const isMobile = useMediaQuery(theme.breakpoints.down("sm"));
  const paperSx = {
    borderRadius: "14px",
    background: `linear-gradient(180deg, ${G.paper} 0%, ${G.bg2} 100%)`,
    border: `1px solid ${G.border}`,
    boxShadow: theme.palette.mode === "dark"
      ? "0 1px 0 rgba(255,245,220,.02) inset, 0 24px 60px -36px rgba(0,0,0,.8)"
      : "0 1px 0 rgba(27,23,19,.04),0 8px 24px -14px rgba(27,23,19,.14)",
  };
  const [stock, setStock] = useState<StockData | null>(null);
  const [moves, setMoves] = useState<Move[]>([]);
  const [filterSize, setFilterSize] = useState<number | "">("");
  const [loading, setLoading] = useState(true);
  const [counting, setCounting] = useState(false);
  const [counts, setCounts] = useState<Record<number, string>>({});
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState<{ msg: string; sev: "success" | "error" } | null>(null);

  // Levels dialog (min/target)
  const [levelsOpen, setLevelsOpen] = useState(false);
  const [levelsRows, setLevelsRows] = useState<BarSizeInfo[]>([]);
  const [levelsDraft, setLevelsDraft] = useState<Record<number, LevelDraft>>({});
  const [levelsInitial, setLevelsInitial] = useState<Record<number, LevelDraft>>({});
  const [levelsLoading, setLevelsLoading] = useState(false);
  const [levelsSaving, setLevelsSaving] = useState(false);
  const [hasPrevSnapshot, setHasPrevSnapshot] = useState(false);
  // 🧰 เครื่องมือ: ประวัติการนับ / แปลงแท่ง / สต๊อกย้อนหลัง
  const [tool, setTool] = useState<"history" | "recast" | "snapshot" | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const q = filterSize === "" ? "" : `?size_id=${filterSize}`;
      const [sRes, mRes] = await Promise.all([
        fetch(`${API_BASE}/bar-stock`),
        fetch(`${API_BASE}/bar-stock/moves${q}`),
      ]);
      if (!sRes.ok || !mRes.ok) throw new Error("โหลดสต๊อกไม่สำเร็จ");
      const sj: StockData = await sRes.json();
      // เรียงจากแท่งใหญ่ไปเล็ก (10 บาท → 0.3 กรัม)
      sj.sizes = [...(sj.sizes || [])].sort((x, y) => y.weight_gram - x.weight_gram);
      setStock(sj);
      setMoves(await mRes.json());
    } catch (e) {
      setToast({ msg: (e as Error).message, sev: "error" });
    } finally {
      setLoading(false);
    }
  }, [filterSize]);

  useEffect(() => {
    load();
  }, [load]);

  const anyReserved = !!stock?.sizes.some((s) => reservedOf(s) > 0);

  const startCount = () => {
    const init: Record<number, string> = {};
    stock?.sizes.forEach((s) => (init[s.size_id] = stock.has_opening ? String(shelfOf(s)) : ""));
    setCounts(init);
    setNote("");
    setCounting(true);
  };

  const diffs = useMemo(() => {
    const m: Record<number, number | null> = {};
    stock?.sizes.forEach((s) => {
      const n = parseCount(counts[s.size_id]);
      m[s.size_id] = n === null || Number.isNaN(n) ? null : n - shelfOf(s);
    });
    return m;
  }, [counts, stock]);

  const saveCount = async () => {
    if (!stock) return;
    const filled = stock.sizes.filter((s) => parseCount(counts[s.size_id]) !== null);
    const bad = filled.filter((s) => Number.isNaN(parseCount(counts[s.size_id])));
    if (bad.length > 0) {
      setToast({ msg: `จำนวนต้องเป็นจำนวนเต็ม 0 ขึ้นไป: ${bad.map((s) => s.label).join(", ")}`, sev: "error" });
      return;
    }
    const payload = filled.map((s) => ({ size_id: s.size_id, qty: parseCount(counts[s.size_id]) as number }));
    if (!stock.has_opening && payload.length < stock.sizes.length) {
      setToast({ msg: "นับครั้งแรก กรุณากรอกให้ครบทุกขนาด (ไม่มีให้ใส่ 0)", sev: "error" });
      return;
    }
    if (payload.length === 0) {
      setToast({ msg: "ยังไม่ได้กรอกจำนวนที่นับได้", sev: "error" });
      return;
    }
    setSaving(true);
    try {
      const res = await fetch(`${API_BASE}/bar-stock/count`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ counts: payload, note: note || null }),
      });
      const j = await res.json();
      if (!res.ok) throw new Error(typeof j?.detail === "string" ? j.detail : "บันทึกไม่สำเร็จ");
      const msg = j.source === "opening"
        ? "✅ บันทึกยอดยกมาแล้ว"
        : j.changes.length === 0
          ? "✅ นับตรงกับระบบทุกขนาด"
          : `✅ ปรับยอด ${j.changes.length} ขนาด`;
      setToast({ msg, sev: "success" });
      setCounting(false);
      load();
    } catch (e) {
      setToast({ msg: (e as Error).message, sev: "error" });
    } finally {
      setSaving(false);
    }
  };

  const openLevels = async () => {
    setLevelsOpen(true);
    setLevelsLoading(true);
    try {
      const res = await fetch(`${API_BASE}/bar-stock/sizes`);
      if (!res.ok) throw new Error("โหลดขนาดไม่สำเร็จ");
      const rows: BarSizeInfo[] = await res.json();
      setLevelsRows([...rows].sort((x, y) => y.weight_gram - x.weight_gram));
      const draft: Record<number, LevelDraft> = {};
      rows.forEach((r) => { draft[r.id] = { min: String(r.min_qty), target: String(r.target_qty) }; });
      setLevelsDraft(draft);
      setLevelsInitial(JSON.parse(JSON.stringify(draft)));
      // ตรวจว่ามี snapshot รอบก่อนไหม
      try {
        const raw = localStorage.getItem(PREV_SNAPSHOT_KEY);
        setHasPrevSnapshot(!!(raw && (JSON.parse(raw) as LevelsSnapshot)?.rows?.length));
      } catch {
        setHasPrevSnapshot(false);
      }
    } catch (e) {
      setToast({ msg: (e as Error).message, sev: "error" });
      setLevelsOpen(false);
    } finally {
      setLevelsLoading(false);
    }
  };

  // แถวที่ถูกแก้ไข (เทียบค่า draft กับ initial)
  const changedIds = useMemo(() => {
    const ids = new Set<number>();
    levelsRows.forEach((r) => {
      const d = levelsDraft[r.id];
      const i = levelsInitial[r.id];
      if (!d || !i) return;
      if (d.min.trim() !== i.min.trim() || d.target.trim() !== i.target.trim()) ids.add(r.id);
    });
    return ids;
  }, [levelsRows, levelsDraft, levelsInitial]);

  // qty map สำหรับโชว์ "คงเหลือ" ในตารางตั้งค่า
  const qtyBySize = useMemo(() => {
    const m: Record<number, number> = {};
    stock?.sizes.forEach((s) => { m[s.size_id] = s.qty; });
    return m;
  }, [stock]);

  // Preset actions
  const presetUniform = () => {
    const next: Record<number, LevelDraft> = {};
    levelsRows.forEach((r) => { next[r.id] = { min: "3", target: "5" }; });
    setLevelsDraft(next);
  };
  const presetHalfOfTarget = () => {
    const next: Record<number, LevelDraft> = {};
    levelsRows.forEach((r) => {
      const cur = levelsDraft[r.id] ?? { min: "0", target: "0" };
      const t = /^\d+$/.test(cur.target.trim()) ? parseInt(cur.target, 10) : 0;
      next[r.id] = { min: String(Math.floor(t / 2)), target: cur.target };
    });
    setLevelsDraft(next);
  };
  const presetClear = () => {
    const next: Record<number, LevelDraft> = {};
    levelsRows.forEach((r) => { next[r.id] = { min: "0", target: "0" }; });
    setLevelsDraft(next);
  };
  const presetFromPrev = () => {
    try {
      const raw = localStorage.getItem(PREV_SNAPSHOT_KEY);
      if (!raw) return;
      const snap = JSON.parse(raw) as LevelsSnapshot;
      const bySize: Record<number, { min: number; target: number }> = {};
      snap.rows.forEach((r) => { bySize[r.size_id] = { min: r.min_qty, target: r.target_qty }; });
      const next: Record<number, LevelDraft> = { ...levelsDraft };
      levelsRows.forEach((r) => {
        const hit = bySize[r.id];
        if (hit) next[r.id] = { min: String(hit.min), target: String(hit.target) };
      });
      setLevelsDraft(next);
      setToast({ msg: "คัดลอกจากรอบก่อนแล้ว", sev: "success" });
    } catch {
      setToast({ msg: "อ่าน snapshot รอบก่อนไม่สำเร็จ", sev: "error" });
    }
  };

  const saveLevels = async () => {
    const intPat = /^\d+$/;
    // validate เฉพาะแถวที่เปลี่ยน + แถวที่ถูกเขียนค่าไม่ถูกต้อง
    for (const r of levelsRows) {
      const d = levelsDraft[r.id];
      if (!d || !intPat.test(d.min.trim()) || !intPat.test(d.target.trim())) {
        setToast({ msg: `ค่าต้องเป็นจำนวนเต็ม 0 ขึ้นไป: ${r.label}`, sev: "error" });
        return;
      }
      if (parseInt(d.target, 10) < parseInt(d.min, 10)) {
        setToast({ msg: `เป้าหมายต้อง ≥ ขั้นต่ำ: ${r.label}`, sev: "error" });
        return;
      }
    }
    const toSave = levelsRows.filter((r) => changedIds.has(r.id));
    if (toSave.length === 0) {
      setToast({ msg: "ไม่มีการเปลี่ยนแปลง", sev: "error" });
      return;
    }
    setLevelsSaving(true);
    try {
      // snapshot ค่าก่อนบันทึก → localStorage (ใช้ initial = ค่าที่โหลดมาตอนเปิด dialog)
      const snap: LevelsSnapshot = {
        saved_at: new Date().toISOString(),
        rows: levelsRows.map((r) => {
          const ini = levelsInitial[r.id] ?? { min: "0", target: "0" };
          return {
            size_id: r.id,
            min_qty: intPat.test(ini.min.trim()) ? parseInt(ini.min, 10) : 0,
            target_qty: intPat.test(ini.target.trim()) ? parseInt(ini.target, 10) : 0,
          };
        }),
      };
      try { localStorage.setItem(PREV_SNAPSHOT_KEY, JSON.stringify(snap)); } catch { /* quota */ }

      await Promise.all(toSave.map(async (r) => {
        const d = levelsDraft[r.id];
        const res = await fetch(`${API_BASE}/bar-stock/sizes/${r.id}/levels`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ min_qty: parseInt(d.min, 10), target_qty: parseInt(d.target, 10) }),
        });
        if (!res.ok) {
          const j = await res.json().catch(() => ({}));
          throw new Error(typeof j?.detail === "string" ? j.detail : `บันทึกไม่สำเร็จ: ${r.label}`);
        }
      }));
      setToast({ msg: `✅ บันทึก ${toSave.length} รายการแล้ว`, sev: "success" });
      setLevelsOpen(false);
      load();
    } catch (e) {
      setToast({ msg: (e as Error).message, sev: "error" });
    } finally {
      setLevelsSaving(false);
    }
  };

  // ─────────────── Mobile card ───────────────
  const renderMobileCard = (s: StockRow) => {
    const st = statusOf(s);
    const low = s.is_low;
    return (
      <Paper
        key={s.size_id}
        elevation={0}
        sx={{
          borderRadius: "12px",
          p: 1.5,
          mb: 1,
          background: low
            ? `linear-gradient(90deg, ${G.warningBg} 0%, ${G.paper} 55%)`
            : `linear-gradient(180deg, ${G.paper} 0%, ${G.bg2} 100%)`,
          border: `1px solid ${low ? G.warning : G.border}`,
          borderLeft: low ? `3px solid ${G.warning}` : `1px solid ${G.border}`,
        }}
      >
        {/* Top: label + is_low chip */}
        <Stack direction="row" justifyContent="space-between" alignItems="center" mb={1}>
          <Stack>
            <Typography sx={{ fontSize: 15.5, fontWeight: 600, color: G.text }}>{s.label}</Typography>
            {s.enforce_stock === false && (
              <Typography sx={{ fontSize: 11, color: G.textMuted }}>ยอดประมาณ · ขายเกินได้</Typography>
            )}
          </Stack>
          <ShortChip s={s} G={G} />
        </Stack>

        {/* Middle: คงเหลือ (left) + น้ำหนัก (right) */}
        <Stack direction="row" justifyContent="space-between" alignItems="flex-start" mb={1}>
          <Stack>
            <Typography sx={{ fontSize: 10, letterSpacing: 1.2, color: G.textDim, textTransform: "uppercase" }}>
              คงเหลือ
            </Typography>
            <Typography sx={{
              fontSize: 24, fontWeight: 700, fontFamily: MONO, lineHeight: 1.1,
              color: st === "danger" ? G.danger : st === "warn" ? G.warning : G.text,
            }}>
              {s.qty}
            </Typography>
            {anyReserved && reservedOf(s) > 0 && (
              <Typography sx={{ fontSize: 11, color: G.accent, mt: 0.25 }}>
                จอง {reservedOf(s)} · ในตู้ {shelfOf(s)}
              </Typography>
            )}
          </Stack>
          <Stack alignItems="flex-end" spacing={0.25}>
            <Typography sx={{ fontSize: 10, letterSpacing: 1.2, color: G.textDim, textTransform: "uppercase" }}>
              น้ำหนัก
            </Typography>
            <Typography sx={{ fontSize: 13, fontFamily: MONO, color: G.text }}>
              {fmt(s.total_gram, 3)} ก.
            </Typography>
            <Typography sx={{ fontSize: 13, fontFamily: MONO, color: G.brass }}>
              {fmt(s.total_baht, 4)} บาท
            </Typography>
          </Stack>
        </Stack>

        {/* Bottom: progress bar */}
        <Box sx={{ pt: 1, borderTop: `1px dashed ${G.border}` }}>
          <BarProgress qty={s.qty} min_qty={s.min_qty} target_qty={s.target_qty} status={st} G={G} />
        </Box>

        {/* Counting input */}
        {counting && (
          <Stack direction="row" alignItems="center" gap={1} mt={1.5} sx={{ pt: 1, borderTop: `1px dashed ${G.border}` }}>
            <Typography sx={{ fontSize: 12, color: G.textMuted, minWidth: 90 }}>นับได้จริงในตู้</Typography>
            <TextField
              size="small"
              type="number"
              value={counts[s.size_id] ?? ""}
              error={Number.isNaN(parseCount(counts[s.size_id]))}
              onChange={(e) => setCounts({ ...counts, [s.size_id]: e.target.value })}
              inputProps={{ min: 0, step: 1, style: { textAlign: "center", width: 70 } }}
            />
            {(() => {
              const d = diffs[s.size_id];
              if (d === null) return null;
              if (d === 0) return <Chip size="small" label="ตรง" color="success" />;
              return <Chip size="small" label={d > 0 ? `+${d}` : d} color={d > 0 ? "info" : "error"} />;
            })()}
          </Stack>
        )}
      </Paper>
    );
  };

  // ─────────────── Desktop row ───────────────
  const renderDesktopRow = (s: StockRow) => {
    const st = statusOf(s);
    const d = diffs[s.size_id];
    const invalid = Number.isNaN(parseCount(counts[s.size_id]));
    return (
      <TableRow key={s.size_id} hover
        sx={s.is_low ? { borderLeft: `3px solid ${G.warning}`, bgcolor: G.warningBg } : undefined}>
        <TableCell>
          <Stack direction="row" alignItems="center" spacing={0.75} flexWrap="wrap">
            <b>{s.label}</b>
            {s.enforce_stock === false && (
              <Typography component="span" variant="caption" color="text.secondary">
                (ยอดประมาณ · ขายเกินได้)
              </Typography>
            )}
            <ShortChip s={s} G={G} />
          </Stack>
        </TableCell>
        <TableCell align="right" sx={{ fontFamily: MONO, color: G.textMuted }}>
          {gramPerBarLabel(s.weight_gram)}
        </TableCell>
        <TableCell align="right">
          <Typography fontWeight={700} sx={{ fontFamily: MONO,
            color: s.qty < 0 ? G.danger :
                   st === "danger" ? G.danger :
                   st === "warn" ? G.warning :
                   s.qty === 0 ? G.textDim : G.text,
          }}>
            {s.qty}
          </Typography>
        </TableCell>
        {anyReserved && (
          <TableCell align="right" sx={{ fontFamily: MONO, color: reservedOf(s) ? G.accent : G.textDim }}>
            {reservedOf(s) || "—"}
          </TableCell>
        )}
        {anyReserved && (
          <TableCell align="right" sx={{ fontFamily: MONO }}>{shelfOf(s)}</TableCell>
        )}
        <TableCell sx={{ minWidth: 190 }}>
          <BarProgress qty={s.qty} min_qty={s.min_qty} target_qty={s.target_qty} status={st} G={G} />
        </TableCell>
        <TableCell align="right" sx={{ fontFamily: MONO }}>{fmt(s.total_gram, 3)}</TableCell>
        <TableCell align="right" sx={{ fontFamily: MONO, color: G.brass }}>{fmt(s.total_baht, 4)}</TableCell>
        {counting && (
          <TableCell align="center">
            <TextField
              size="small"
              type="number"
              value={counts[s.size_id] ?? ""}
              error={invalid}
              onChange={(e) => setCounts({ ...counts, [s.size_id]: e.target.value })}
              inputProps={{ min: 0, step: 1, style: { textAlign: "center", width: 70 } }}
            />
          </TableCell>
        )}
        {counting && (
          <TableCell align="right">
            {d === null ? "—" : d === 0 ? <Chip size="small" label="ตรง" color="success" /> :
              <Chip size="small" label={d > 0 ? `+${d}` : d} color={d > 0 ? "info" : "error"} />}
          </TableCell>
        )}
      </TableRow>
    );
  };

  return (
    <Box sx={{ bgcolor: G.bg, minHeight: "100vh", p: { xs: 1.5, sm: 3, md: 4 } }}>
    <Box sx={{ maxWidth: 1100, mx: "auto" }}>
      {/* ───── Page header — elegant accent-word style ───── */}
      <Stack
        direction={{ xs: "column", sm: "row" }}
        justifyContent="space-between"
        alignItems={{ xs: "stretch", sm: "flex-end" }}
        mb={3.5}
        gap={{ xs: 1.25, sm: 2 }}
      >
        <Box>
          <Typography
            component="h1"
            sx={{
              fontFamily: '"Kanit","Sarabun",system-ui,sans-serif',
              fontSize: { xs: "24px", sm: "28px", md: "36px" },
              fontWeight: 500,
              letterSpacing: ".5px",
              lineHeight: 1.1,
              color: G.text,
              m: 0,
            }}
          >
            สต๊อก
            <Box component="span" sx={{ color: G.brassLight, fontWeight: 700 }}>ทองแท่ง</Box>
          </Typography>
          <Typography
            sx={{
              fontFamily: '"Sarabun",system-ui,sans-serif',
              fontSize: 13,
              color: G.textMuted,
              mt: 0.75,
            }}
          >
            แยกตามขนาด · นับสต๊อก/ปรับยอด · ดูการเคลื่อนไหวล่าสุด
          </Typography>
        </Box>
        <Stack direction="row" alignItems="center" spacing={1} flexWrap="wrap" sx={{ rowGap: 1 }}>
          {stock && stock.low_count > 0 && (
            <Chip size="small" label={`${stock.low_count} ขนาดต่ำกว่ากำหนด · ควรเติม`}
              sx={{ bgcolor: G.warningBg, color: G.warning, fontWeight: 600, border: `1px solid ${G.warning}` }} />
          )}
          {!counting ? (
            <>
              <Button variant="outlined" startIcon={<TuneIcon />} onClick={openLevels} disabled={!stock}
                sx={{ borderRadius: "10px", borderColor: G.border, color: G.textSub,
                  fontFamily: '"Kanit",sans-serif', fontWeight: 400,
                  "&:hover": { borderColor: G.accent, color: G.accent } }}>
                ตั้งค่ายอดขั้นต่ำ/เป้าหมาย
              </Button>
              <Button variant="contained" startIcon={<FactCheckIcon />} onClick={startCount} disabled={!stock}
                sx={{ borderRadius: "10px", bgcolor: G.brassLight, color: G.paper,
                  fontFamily: '"Kanit",sans-serif', fontWeight: 500, letterSpacing: ".4px",
                  "&:hover": { bgcolor: G.accent, filter: "brightness(1.05)" } }}>
                {stock?.has_opening ? "นับสต๊อก / ปรับยอด" : "นับสต๊อกครั้งแรก (ยอดยกมา)"}
              </Button>
            </>
          ) : (
            <>
              <Button variant="contained" color="success" onClick={saveCount} disabled={saving}>
                {saving ? "กำลังบันทึก..." : "บันทึกผลการนับ"}
              </Button>
              <Button variant="outlined" onClick={() => setCounting(false)}>ยกเลิก</Button>
            </>
          )}
        </Stack>
      </Stack>

      {!counting && (
        <Box sx={{ display: "grid", gridTemplateColumns: { xs: "repeat(3, minmax(0,1fr))", sm: "repeat(3, max-content)" },
          gap: 1, mt: -2, mb: 2.5 }}>
          {([
            { k: "history" as const, label: "ประวัติการนับ", Icon: HistoryIcon },
            { k: "recast" as const, label: "แปลงขนาดแท่ง", Icon: SwapHorizIcon },
            { k: "snapshot" as const, label: "สต๊อกย้อนหลัง", Icon: EventOutlinedIcon },
          ]).map(({ k, label, Icon }) => (
            <Button key={k} size="small" variant="outlined" onClick={() => setTool(k)} disabled={!stock}
              startIcon={isMobile ? undefined : <Icon fontSize="small" />}
              sx={{ borderRadius: "999px", borderColor: G.border, color: G.textSub, px: { xs: 0.5, sm: 1.75 },
                fontSize: { xs: 12, sm: 13 }, whiteSpace: "nowrap", flexDirection: { xs: "column", sm: "row" }, py: { xs: 0.75, sm: 0.5 },
                "&:hover": { borderColor: G.accent, color: G.accent } }}>
              {isMobile && <Icon sx={{ fontSize: 18, mb: 0.25 }} />}
              {label}
            </Button>
          ))}
        </Box>
      )}

      {stock && !stock.has_opening && (
        <Box sx={{
          mb: 2,
          px: 2, py: 1.25,
          borderRadius: "10px",
          bgcolor: G.warningBg,
          border: `1px solid ${theme.palette.mode === "dark" ? "rgba(201,160,90,.3)" : "rgba(154,110,40,.3)"}`,
          display: "flex", alignItems: "flex-start", gap: 1,
          fontSize: 12.5,
          color: G.text,
          lineHeight: 1.5,
        }}>
          <Box component="span" sx={{ color: G.warning, fontSize: 14, lineHeight: 1.3, flexShrink: 0 }}>⚠</Box>
          <Box component="span">
            ยังไม่ได้นับยอดยกมา — กด "นับสต๊อกครั้งแรก" แล้วใส่จำนวนแท่งที่มีจริงในตู้ทุกขนาด
            หลังจากนั้นแท่ง 1 บาทขึ้นไปจะขาย/แลกเกินจำนวนที่มีไม่ได้ (แท่งเล็กแค่เตือน)
          </Box>
        </Box>
      )}
      {anyReserved && stock?.pending_pickup && (
        <Box sx={{
          mb: 2,
          px: 2, py: 1.25,
          borderRadius: "10px",
          bgcolor: G.brassBg,
          border: `1px solid ${theme.palette.mode === "dark" ? "rgba(201,169,97,.3)" : "rgba(154,122,53,.28)"}`,
          display: "flex", alignItems: "flex-start", gap: 1,
          fontSize: 12.5,
          color: G.text,
          lineHeight: 1.5,
        }}>
          <Box component="span" sx={{ color: G.brass, fontSize: 14, lineHeight: 1.3, flexShrink: 0 }}>ℹ</Box>
          <Box component="span">
            มีบิลรอรับทอง {stock.pending_pickup.bills} บิล ({stock.pending_pickup.pieces} แท่ง) — ลูกค้าจ่ายแล้ว ระบบตัดสต๊อกไปแล้ว
            แต่แท่งยังอยู่ในตู้ ตอนนับให้นับ <b>ทุกแท่งในตู้รวมแท่งที่จองไว้</b> ระบบจะหักส่วนที่จองออกให้เอง
          </Box>
        </Box>
      )}
      {stock?.last_count_date && (
        <Typography variant="body2" color="text.secondary" mb={1}>
          นับสต๊อกล่าสุด: {dayjs.utc(stock.last_count_date).local().format("DD/MM/YYYY HH:mm")}
        </Typography>
      )}

      {/* Desktop table vs Mobile cards */}
      {isMobile ? (
        <Box mb={3}>
          {loading && !stock ? (
            <Box p={4} textAlign="center"><CircularProgress /></Box>
          ) : (
            <>
              {stock?.sizes.map(renderMobileCard)}
              {stock && (
                <Paper elevation={0} sx={{
                  borderRadius: '10px', p: 1.5, mt: 1,
                  bgcolor: G.brassBg, border: `1px solid ${G.borderStrong}`,
                }}>
                  <Stack direction="row" justifyContent="space-between" alignItems="center">
                    <Typography sx={{ fontSize: 12, letterSpacing: 1, textTransform: "uppercase", color: G.brassLight, fontWeight: 700 }}>
                      รวมทั้งหมด
                    </Typography>
                    <Stack alignItems="flex-end">
                      <Typography sx={{ fontFamily: MONO, fontSize: 15, color: G.brassLight, fontWeight: 700 }}>
                        {fmt(stock.total_gram, 3)} ก.
                      </Typography>
                      <Typography sx={{ fontFamily: MONO, fontSize: 13, color: G.brass }}>
                        {fmt(stock.total_baht, 4)} บาท
                      </Typography>
                    </Stack>
                  </Stack>
                </Paper>
              )}
            </>
          )}
        </Box>
      ) : (
        <Paper elevation={0} sx={{ ...paperSx, mb: 3, overflowX: "auto" }}>
          {loading && !stock ? (
            <Box p={4} textAlign="center"><CircularProgress /></Box>
          ) : (
            <Table size="small">
              <TableHead>
                <TableRow>
                  <TableCell>ขนาด</TableCell>
                  <TableCell align="right">กรัม/แท่ง</TableCell>
                  <TableCell align="right">คงเหลือ</TableCell>
                  {anyReserved && <TableCell align="right">จอง</TableCell>}
                  {anyReserved && <TableCell align="right">ในตู้</TableCell>}
                  <TableCell sx={{ minWidth: 190 }}>สถานะ · ขั้นต่ำ / เป้าหมาย</TableCell>
                  <TableCell align="right">น้ำหนัก (ก.)</TableCell>
                  <TableCell align="right">น้ำหนัก (บาท)</TableCell>
                  {counting && <TableCell align="center">นับได้จริงในตู้</TableCell>}
                  {counting && <TableCell align="right">ต่าง</TableCell>}
                </TableRow>
              </TableHead>
              <TableBody>
                {stock?.sizes.map(renderDesktopRow)}
                {stock && (
                  <TableRow sx={{ "& td": { fontWeight: 700, borderTop: 2, borderColor: "divider" } }}>
                    <TableCell colSpan={2}>รวม</TableCell>
                    <TableCell align="right" sx={{ fontFamily: MONO }}>
                      {stock.sizes.reduce((a, s) => a + s.qty, 0)}
                    </TableCell>
                    {anyReserved && (
                      <TableCell align="right" sx={{ fontFamily: MONO }}>
                        {stock.sizes.reduce((a, s) => a + reservedOf(s), 0)}
                      </TableCell>
                    )}
                    {anyReserved && (
                      <TableCell align="right" sx={{ fontFamily: MONO }}>
                        {stock.sizes.reduce((a, s) => a + shelfOf(s), 0)}
                      </TableCell>
                    )}
                    <TableCell />
                    <TableCell align="right" sx={{ fontFamily: MONO }}>{fmt(stock.total_gram, 3)}</TableCell>
                    <TableCell align="right" sx={{ fontFamily: MONO }}>{fmt(stock.total_baht, 4)}</TableCell>
                    {counting && <TableCell colSpan={2} />}
                  </TableRow>
                )}
              </TableBody>
            </Table>
          )}
        </Paper>
      )}

      {counting && (
        <TextField
          fullWidth size="small" label="หมายเหตุการนับ (ถ้ามี)" value={note}
          onChange={(e) => setNote(e.target.value)} sx={{ mb: 3 }}
        />
      )}

      <Stack direction="row" justifyContent="space-between" alignItems="center" mb={1}>
        <Typography variant="h6" fontWeight={600}>ความเคลื่อนไหวล่าสุด</Typography>
        <FormControl size="small" sx={{ minWidth: 160 }}>
          <InputLabel>ขนาด</InputLabel>
          <Select
            label="ขนาด"
            value={filterSize}
            onChange={(e) => setFilterSize(e.target.value === "" ? "" : Number(e.target.value))}
          >
            <MenuItem value="">ทุกขนาด</MenuItem>
            {stock?.sizes.map((s) => <MenuItem key={s.size_id} value={s.size_id}>{s.label}</MenuItem>)}
          </Select>
        </FormControl>
      </Stack>
      <Paper elevation={0} sx={{ ...paperSx, overflowX: "auto" }}>
        <Table size="small">
          <TableHead>
            <TableRow>
              <TableCell>วันที่/เวลา</TableCell>
              <TableCell>ขนาด</TableCell>
              <TableCell align="right">จำนวน</TableCell>
              <TableCell>ประเภท</TableCell>
              <TableCell>ลูกค้า / หมายเหตุ</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {moves.length === 0 && (
              <TableRow><TableCell colSpan={5} align="center" sx={{ py: 3, color: "text.secondary" }}>ยังไม่มีรายการ</TableCell></TableRow>
            )}
            {moves.map((m) => (
              <TableRow key={m.id} hover>
                <TableCell>{dayjs.utc(m.date).local().format("DD/MM/YYYY HH:mm")}</TableCell>
                <TableCell>{m.label}</TableCell>
                <TableCell align="right">
                  <Typography fontWeight={700} color={m.qty > 0 ? "success.main" : m.qty < 0 ? "error.main" : "text.secondary"}>
                    {m.qty > 0 ? `+${m.qty}` : m.qty}
                  </Typography>
                </TableCell>
                <TableCell>{m.source_label}</TableCell>
                <TableCell>{[m.customer, m.note].filter(Boolean).join(" · ") || "—"}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Paper>

      {/* ─────────────── Levels Dialog ─────────────── */}
      <Dialog open={levelsOpen} onClose={() => (levelsSaving ? null : setLevelsOpen(false))} fullWidth maxWidth="sm"
        PaperProps={{ sx: { borderRadius: '14px', bgcolor: G.paper, border: `1px solid ${G.border}` } }}>
        <DialogTitle sx={{ color: G.text, fontWeight: 600, pb: 1 }}>
          ตั้งค่ายอดขั้นต่ำ / เป้าหมาย (ต่อขนาด)
          <Typography component="div" sx={{ fontSize: 12, color: G.textMuted, fontWeight: 400, mt: 0.5 }}>
            กำหนดจำนวนแท่งขั้นต่ำที่ควรมี และจำนวนเป้าหมายที่อยากเติมให้ถึง
          </Typography>
        </DialogTitle>
        <DialogContent dividers>
          {levelsLoading ? (
            <Box p={3} textAlign="center"><CircularProgress /></Box>
          ) : (
            <>
              {/* Preset row */}
              <Stack direction="row" alignItems="center" flexWrap="wrap" gap={1} mb={2}>
                <Typography sx={{ fontSize: 11, color: G.textDim, letterSpacing: 1, textTransform: "uppercase", mr: 0.5 }}>
                  PRESET
                </Typography>
                <Button size="small" onClick={presetFromPrev} disabled={!hasPrevSnapshot}
                  sx={{
                    textTransform: "none", fontSize: 12, px: 1.25, py: 0.4, borderRadius: "6px",
                    border: `1px dashed ${G.border}`, color: G.textMuted,
                    "&:hover": { borderStyle: "solid", borderColor: G.brass, color: G.brassLight, bgcolor: G.brassBg },
                    "&.Mui-disabled": { opacity: 0.4 },
                  }}>
                  คัดลอกจากรอบก่อน
                </Button>
                <Button size="small" onClick={presetUniform}
                  sx={{
                    textTransform: "none", fontSize: 12, px: 1.25, py: 0.4, borderRadius: "6px",
                    border: `1px dashed ${G.border}`, color: G.textMuted,
                    "&:hover": { borderStyle: "solid", borderColor: G.brass, color: G.brassLight, bgcolor: G.brassBg },
                  }}>
                  ขั้นต่ำ = 3, เป้า = 5 ทั้งหมด
                </Button>
                <Button size="small" onClick={presetHalfOfTarget}
                  sx={{
                    textTransform: "none", fontSize: 12, px: 1.25, py: 0.4, borderRadius: "6px",
                    border: `1px dashed ${G.border}`, color: G.textMuted,
                    "&:hover": { borderStyle: "solid", borderColor: G.brass, color: G.brassLight, bgcolor: G.brassBg },
                  }}>
                  ขั้นต่ำ = เป้า ÷ 2
                </Button>
                <Button size="small" onClick={presetClear}
                  sx={{
                    textTransform: "none", fontSize: 12, px: 1.25, py: 0.4, borderRadius: "6px",
                    border: `1px dashed ${G.border}`, color: G.textMuted,
                    "&:hover": { borderStyle: "solid", borderColor: G.danger, color: G.danger, bgcolor: G.dangerBg },
                  }}>
                  ล้างค่าทั้งหมด
                </Button>
              </Stack>

              <Table size="small">
                <TableHead>
                  <TableRow>
                    <TableCell>ขนาด</TableCell>
                    <TableCell align="right">คงเหลือ</TableCell>
                    <TableCell align="right">ขั้นต่ำ (แท่ง)</TableCell>
                    <TableCell align="right">เป้าหมาย (แท่ง)</TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {levelsRows.map((r) => {
                    const d = levelsDraft[r.id] ?? { min: "0", target: "0" };
                    const minBad = !/^\d+$/.test(d.min.trim());
                    const targetBad = !/^\d+$/.test(d.target.trim()) ||
                      (!minBad && parseInt(d.target, 10) < parseInt(d.min, 10));
                    const isChanged = changedIds.has(r.id);
                    const qty = qtyBySize[r.id] ?? 0;
                    const qtyColor = qty === 0 ? G.danger : qty < parseInt(d.min || "0", 10) ? G.warning : G.success;
                    return (
                      <TableRow key={r.id}
                        sx={isChanged ? { bgcolor: G.brassBg } : undefined}>
                        <TableCell>
                          <Stack direction="row" alignItems="center" spacing={0.75}>
                            {isChanged && (
                              <Box component="span" sx={{ color: G.brass, fontSize: 14, lineHeight: 1 }}>●</Box>
                            )}
                            <b>{r.label}</b>
                          </Stack>
                        </TableCell>
                        <TableCell align="right" sx={{ fontFamily: MONO, color: qtyColor, fontWeight: 600 }}>
                          {qty}
                        </TableCell>
                        <TableCell align="right">
                          <TextField size="small" type="number" value={d.min} error={minBad}
                            onChange={(e) => setLevelsDraft({ ...levelsDraft, [r.id]: { ...d, min: e.target.value } })}
                            inputProps={{ min: 0, step: 1, style: { textAlign: "right", width: 70, fontFamily: MONO } }}
                            sx={isChanged ? {
                              "& .MuiOutlinedInput-notchedOutline": { borderColor: G.brass },
                              "&:hover .MuiOutlinedInput-notchedOutline": { borderColor: G.brassLight },
                            } : undefined} />
                        </TableCell>
                        <TableCell align="right">
                          <TextField size="small" type="number" value={d.target} error={targetBad}
                            onChange={(e) => setLevelsDraft({ ...levelsDraft, [r.id]: { ...d, target: e.target.value } })}
                            inputProps={{ min: 0, step: 1, style: { textAlign: "right", width: 70, fontFamily: MONO } }}
                            sx={isChanged ? {
                              "& .MuiOutlinedInput-notchedOutline": { borderColor: G.brass },
                              "&:hover .MuiOutlinedInput-notchedOutline": { borderColor: G.brassLight },
                            } : undefined} />
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
              <Typography sx={{ fontSize: 12, color: G.textMuted, mt: 1.5 }}>
                ขั้นต่ำ ≤ เป้าหมาย · ระบบจะเตือนเมื่อคงเหลือต่ำกว่า "ขั้นต่ำ"
              </Typography>
            </>
          )}
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2, gap: 1, flexWrap: "wrap", justifyContent: "space-between" }}>
          <Typography sx={{
            fontSize: 12.5,
            color: changedIds.size > 0 ? G.warning : "transparent",
            fontWeight: 600,
            minHeight: 20,
          }}>
            ● {changedIds.size} แถวถูกแก้ไข — ยังไม่ได้บันทึก
          </Typography>
          <Stack direction="row" gap={1}>
            <Button onClick={() => setLevelsOpen(false)} disabled={levelsSaving}
              sx={{ color: G.textSub, border: `1px solid ${G.border}`, borderRadius: "8px" }}>
              ยกเลิก
            </Button>
            <Button onClick={saveLevels} disabled={levelsSaving || levelsLoading || changedIds.size === 0}
              sx={{ bgcolor: G.accent, color: "#fff", borderRadius: "8px",
                "&:hover": { bgcolor: G.accent2 },
                "&.Mui-disabled": { bgcolor: G.border, color: G.textDim } }}>
              {levelsSaving ? "กำลังบันทึก..." :
                changedIds.size > 0 ? `บันทึก ${changedIds.size} รายการ` : "บันทึก"}
            </Button>
          </Stack>
        </DialogActions>
      </Dialog>

      <CountHistoryDialog open={tool === "history"} onClose={() => setTool(null)} />
      <RecastDialog open={tool === "recast"} onClose={() => setTool(null)} sizes={stock?.sizes ?? []}
        onDone={(msg) => { setToast({ msg, sev: "success" }); load(); }} />
      <SnapshotDialog open={tool === "snapshot"} onClose={() => setTool(null)} current={stock?.sizes ?? []} />

      <Snackbar open={!!toast} autoHideDuration={4000} onClose={() => setToast(null)}
        anchorOrigin={{ vertical: "bottom", horizontal: "center" }}>
        <Alert severity={toast?.sev ?? "success"} onClose={() => setToast(null)}>{toast?.msg}</Alert>
      </Snackbar>
    </Box>
    </Box>
  );
}
