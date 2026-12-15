// path: src/pages/BarStockPage.tsx
// 📦 สต๊อกทองแท่งแยกตามขนาด + นับสต๊อก/ปรับยอด + ความเคลื่อนไหว

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Alert, Box, Button, Chip, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle,
  FormControl, InputLabel, MenuItem, Paper, Select,
  Snackbar, Stack, Table, TableBody, TableCell, TableHead, TableRow, TextField, Typography,
} from "@mui/material";
import InventoryIcon from "@mui/icons-material/Inventory";
import FactCheckIcon from "@mui/icons-material/FactCheck";
import TuneIcon from "@mui/icons-material/Tune";
import dayjs from "dayjs";
import utc from "dayjs/plugin/utc";
import { API_BASE } from "../config";
import { useTheme } from "@mui/material/styles";
import { makeG } from "../utils/dashboardTokens";
import type { StockRow, StockData, BarSizeInfo } from "../types/barStock";

const MONO = '"JetBrains Mono", ui-monospace, monospace';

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

const fmt = (n: number, d = 2) => n.toLocaleString("th-TH", { minimumFractionDigits: d, maximumFractionDigits: d });
const reservedOf = (s: StockRow) => s.reserved ?? 0;
const shelfOf = (s: StockRow) => s.on_shelf ?? s.qty + reservedOf(s);
/** รับเฉพาะจำนวนเต็ม 0 ขึ้นไป — ไม่แปลงค่าเงียบๆ */
const parseCount = (v: string | undefined): number | null => {
  if (v === undefined || v.trim() === "") return null;
  return /^\d+$/.test(v.trim()) ? parseInt(v.trim(), 10) : NaN;
};

export default function BarStockPage() {
  const G = makeG(useTheme());
  const paperSx = { borderRadius: 3, bgcolor: G.paper, border: `1px solid ${G.border}`, boxShadow: "0 1px 0 rgba(27,23,19,.04),0 8px 24px -14px rgba(27,23,19,.14)" };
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
  const [levelsDraft, setLevelsDraft] = useState<Record<number, { min: string; target: string }>>({});
  const [levelsLoading, setLevelsLoading] = useState(false);
  const [levelsSaving, setLevelsSaving] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const q = filterSize === "" ? "" : `?size_id=${filterSize}`;
      const [sRes, mRes] = await Promise.all([
        fetch(`${API_BASE}/bar-stock`),
        fetch(`${API_BASE}/bar-stock/moves${q}`),
      ]);
      if (!sRes.ok || !mRes.ok) throw new Error("โหลดสต๊อกไม่สำเร็จ");
      setStock(await sRes.json());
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
    // ครั้งแรกให้เริ่มจากช่องว่าง (ต้องนับจริงทุกช่อง) / ครั้งต่อไปเติม "จำนวนที่ควรมีในตู้" ไว้ให้แก้เฉพาะที่ไม่ตรง
    stock?.sizes.forEach((s) => (init[s.size_id] = stock.has_opening ? String(shelfOf(s)) : ""));
    setCounts(init);
    setNote("");
    setCounting(true);
  };

  // ต่าง = นับได้ − ที่ควรมีในตู้ (คงเหลือ + ที่จองไว้)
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
      setLevelsRows(rows);
      const draft: Record<number, { min: string; target: string }> = {};
      rows.forEach((r) => { draft[r.id] = { min: String(r.min_qty), target: String(r.target_qty) }; });
      setLevelsDraft(draft);
    } catch (e) {
      setToast({ msg: (e as Error).message, sev: "error" });
      setLevelsOpen(false);
    } finally {
      setLevelsLoading(false);
    }
  };

  const saveLevels = async () => {
    const intPat = /^\d+$/;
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
    setLevelsSaving(true);
    try {
      await Promise.all(levelsRows.map(async (r) => {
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
      setToast({ msg: "✅ บันทึกค่าขั้นต่ำ/เป้าหมายแล้ว", sev: "success" });
      setLevelsOpen(false);
      load();
    } catch (e) {
      setToast({ msg: (e as Error).message, sev: "error" });
    } finally {
      setLevelsSaving(false);
    }
  };

  return (
    <Box sx={{ bgcolor: G.bg, minHeight: "100vh", p: { xs: 1.5, sm: 3, md: 4 } }}>
    <Box sx={{ maxWidth: 1100, mx: "auto" }}>
      <Stack direction="row" justifyContent="space-between" alignItems="center" mb={2} flexWrap="wrap" gap={2}>
        <Stack direction="row" alignItems="center" gap={1} flexWrap="wrap">
          <Typography sx={{ fontSize: 18, fontWeight: 600, color: G.text }} display="flex" alignItems="center" gap={1}>
            <InventoryIcon sx={{ color: G.accent }} /> สต๊อกทองแท่ง (แยกตามขนาด)
          </Typography>
          {stock && stock.low_count > 0 && (
            <Chip size="small" label={`${stock.low_count} ขนาดต่ำกว่ากำหนด`}
              sx={{ bgcolor: G.warningBg, color: G.warning, fontWeight: 600, border: `1px solid ${G.warning}` }} />
          )}
        </Stack>
        {!counting ? (
          <Stack direction="row" spacing={1} flexWrap="wrap">
            <Button variant="outlined" startIcon={<TuneIcon />} onClick={openLevels} disabled={!stock}
              sx={{ borderRadius: "10px", borderColor: G.border, color: G.textSub,
                "&:hover": { borderColor: G.accent, color: G.accent } }}>
              ตั้งค่ายอดขั้นต่ำ/เป้าหมาย
            </Button>
            <Button variant="contained" startIcon={<FactCheckIcon />} onClick={startCount} disabled={!stock}
              sx={{ borderRadius: "10px", bgcolor: G.accent, fontWeight: 600, "&:hover": { bgcolor: G.accent2 } }}>
              {stock?.has_opening ? "นับสต๊อก / ปรับยอด" : "นับสต๊อกครั้งแรก (ยอดยกมา)"}
            </Button>
          </Stack>
        ) : (
          <Stack direction="row" spacing={1}>
            <Button variant="contained" color="success" onClick={saveCount} disabled={saving}>
              {saving ? "กำลังบันทึก..." : "บันทึกผลการนับ"}
            </Button>
            <Button variant="outlined" onClick={() => setCounting(false)}>ยกเลิก</Button>
          </Stack>
        )}
      </Stack>

      {stock && !stock.has_opening && (
        <Alert severity="warning" sx={{ mb: 2 }}>
          ยังไม่ได้นับยอดยกมา — กด "นับสต๊อกครั้งแรก" แล้วใส่จำนวนแท่งที่มีจริงในตู้ทุกขนาด
          หลังจากนั้นแท่ง 1 บาทขึ้นไปจะขาย/แลกเกินจำนวนที่มีไม่ได้ (แท่งเล็กแค่เตือน)
        </Alert>
      )}
      {anyReserved && stock?.pending_pickup && (
        <Alert severity="info" sx={{ mb: 2 }}>
          มีบิลรอรับทอง {stock.pending_pickup.bills} บิล ({stock.pending_pickup.pieces} แท่ง) — ลูกค้าจ่ายแล้ว ระบบตัดสต๊อกไปแล้ว
          แต่แท่งยังอยู่ในตู้ ตอนนับให้นับ <b>ทุกแท่งในตู้รวมแท่งที่จองไว้</b> ระบบจะหักส่วนที่จองออกให้เอง
        </Alert>
      )}
      {stock?.last_count_date && (
        <Typography variant="body2" color="text.secondary" mb={1}>
          นับสต๊อกล่าสุด: {dayjs.utc(stock.last_count_date).local().format("DD/MM/YYYY HH:mm")}
        </Typography>
      )}

      <Paper elevation={0} sx={{ ...paperSx, mb: 3, overflowX: "auto" }}>
        {loading && !stock ? (
          <Box p={4} textAlign="center"><CircularProgress /></Box>
        ) : (
          <Table size="small">
            <TableHead>
              <TableRow>
                <TableCell>ขนาด</TableCell>
                <TableCell align="right">กรัม/แท่ง</TableCell>
                <TableCell align="right">คงเหลือขายได้ (แท่ง)</TableCell>
                {anyReserved && <TableCell align="right">จองไว้ (รอรับ)</TableCell>}
                {anyReserved && <TableCell align="right">ควรมีในตู้</TableCell>}
                <TableCell align="right">ขั้นต่ำ</TableCell>
                <TableCell align="right">เป้าหมาย</TableCell>
                <TableCell align="right">น้ำหนักรวม (กรัม)</TableCell>
                <TableCell align="right">น้ำหนักรวม (บาท)</TableCell>
                {counting && <TableCell align="center">นับได้จริงในตู้</TableCell>}
                {counting && <TableCell align="right">ต่าง</TableCell>}
              </TableRow>
            </TableHead>
            <TableBody>
              {stock?.sizes.map((s) => {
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
                        {s.is_low && (
                          <Chip size="small" label="ต่ำกว่ากำหนด"
                            sx={{ bgcolor: G.warningBg, color: G.warning, fontWeight: 600, border: `1px solid ${G.warning}` }} />
                        )}
                      </Stack>
                    </TableCell>
                    <TableCell align="right">{s.weight_gram.toFixed(s.weight_gram < 1 ? 1 : 3)}</TableCell>
                    <TableCell align="right">
                      <Typography fontWeight={700} color={s.qty < 0 ? "error" : s.qty === 0 ? "text.disabled" : "text.primary"}>
                        {s.qty}
                      </Typography>
                    </TableCell>
                    {anyReserved && (
                      <TableCell align="right" sx={{ color: reservedOf(s) ? G.accent : "text.disabled" }}>
                        {reservedOf(s) || "-"}
                      </TableCell>
                    )}
                    {anyReserved && <TableCell align="right">{shelfOf(s)}</TableCell>}
                    <TableCell align="right" sx={{ color: G.textMuted }}>{s.min_qty}</TableCell>
                    <TableCell align="right" sx={{ color: G.textMuted }}>{s.target_qty}</TableCell>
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
                        {d === null ? "-" : d === 0 ? <Chip size="small" label="ตรง" color="success" /> :
                          <Chip size="small" label={d > 0 ? `+${d}` : d} color={d > 0 ? "info" : "error"} />}
                      </TableCell>
                    )}
                  </TableRow>
                );
              })}
              {stock && (
                <TableRow sx={{ "& td": { fontWeight: 700, borderTop: 2, borderColor: "divider" } }}>
                  <TableCell colSpan={2}>รวม</TableCell>
                  <TableCell align="right">{stock.sizes.reduce((a, s) => a + s.qty, 0)}</TableCell>
                  {anyReserved && <TableCell align="right">{stock.sizes.reduce((a, s) => a + reservedOf(s), 0)}</TableCell>}
                  {anyReserved && <TableCell align="right">{stock.sizes.reduce((a, s) => a + shelfOf(s), 0)}</TableCell>}
                  <TableCell />
                  <TableCell />
                  <TableCell align="right">{fmt(stock.total_gram, 3)}</TableCell>
                  <TableCell align="right">{fmt(stock.total_baht, 4)}</TableCell>
                  {counting && <TableCell colSpan={2} />}
                </TableRow>
              )}
            </TableBody>
          </Table>
        )}
      </Paper>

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
                <TableCell>{[m.customer, m.note].filter(Boolean).join(" · ") || "-"}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Paper>

      <Dialog open={levelsOpen} onClose={() => (levelsSaving ? null : setLevelsOpen(false))} fullWidth maxWidth="sm"
        PaperProps={{ sx: { borderRadius: 3, bgcolor: G.paper, border: `1px solid ${G.border}` } }}>
        <DialogTitle sx={{ color: G.text, fontWeight: 600 }}>ตั้งค่ายอดขั้นต่ำ / เป้าหมาย (ต่อขนาด)</DialogTitle>
        <DialogContent dividers>
          {levelsLoading ? (
            <Box p={3} textAlign="center"><CircularProgress /></Box>
          ) : (
            <Table size="small">
              <TableHead>
                <TableRow>
                  <TableCell>ขนาด</TableCell>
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
                  return (
                    <TableRow key={r.id}>
                      <TableCell><b>{r.label}</b></TableCell>
                      <TableCell align="right">
                        <TextField size="small" type="number" value={d.min} error={minBad}
                          onChange={(e) => setLevelsDraft({ ...levelsDraft, [r.id]: { ...d, min: e.target.value } })}
                          inputProps={{ min: 0, step: 1, style: { textAlign: "right", width: 80 } }} />
                      </TableCell>
                      <TableCell align="right">
                        <TextField size="small" type="number" value={d.target} error={targetBad}
                          onChange={(e) => setLevelsDraft({ ...levelsDraft, [r.id]: { ...d, target: e.target.value } })}
                          inputProps={{ min: 0, step: 1, style: { textAlign: "right", width: 80 } }} />
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
          <Typography sx={{ fontSize: 12, color: G.textMuted, mt: 1.5 }}>
            ขั้นต่ำ ≤ เป้าหมาย · ระบบจะเตือนเมื่อคงเหลือต่ำกว่า "ขั้นต่ำ"
          </Typography>
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2, gap: 1 }}>
          <Button onClick={() => setLevelsOpen(false)} disabled={levelsSaving}
            sx={{ color: G.textSub, border: `1px solid ${G.border}`, borderRadius: "8px" }}>
            ยกเลิก
          </Button>
          <Button onClick={saveLevels} disabled={levelsSaving || levelsLoading}
            sx={{ bgcolor: G.accent, color: "#fff", borderRadius: "8px",
              "&:hover": { bgcolor: G.accent2 } }}>
            {levelsSaving ? "กำลังบันทึก..." : "บันทึก"}
          </Button>
        </DialogActions>
      </Dialog>

      <Snackbar open={!!toast} autoHideDuration={4000} onClose={() => setToast(null)}
        anchorOrigin={{ vertical: "bottom", horizontal: "center" }}>
        <Alert severity={toast?.sev ?? "success"} onClose={() => setToast(null)}>{toast?.msg}</Alert>
      </Snackbar>
    </Box>
    </Box>
  );
}
