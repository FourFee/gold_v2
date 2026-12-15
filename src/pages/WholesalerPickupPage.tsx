// path: gold/src/pages/WholesalerPickupPage.tsx
import { useState, useEffect, useCallback } from "react";
import { useNavigate } from "react-router-dom";
import dayjs from "dayjs";
import "dayjs/locale/th";
import {
  Box, TextField, Typography, Paper, Button, Stack, Grid, alpha,
  Autocomplete, Snackbar, Alert, Dialog, DialogTitle, DialogContent, DialogActions,
  IconButton, Tooltip, CircularProgress, List, ListItem,
} from "@mui/material";
import { LocalizationProvider } from "@mui/x-date-pickers/LocalizationProvider";
import { DatePicker } from "@mui/x-date-pickers/DatePicker";
import { AdapterDayjs } from "@mui/x-date-pickers/AdapterDayjs";
import { useTheme } from "@mui/material/styles";
import AddIcon from "@mui/icons-material/Add";
import SettingsOutlinedIcon from "@mui/icons-material/SettingsOutlined";
import DeleteOutlineIcon from "@mui/icons-material/DeleteOutline";

import { errText } from "../utils/errText";
import { API_BASE, GOLD_BAHT_TO_GRAM_ORNAMENT } from "../config";
import { useNotify } from "../hooks/useNotify";
import { usePersistedForm } from "../hooks/usePersistedForm";
import { makeG } from "../utils/dashboardTokens";
import { Wholesaler } from "../types";
import type { DepositAging, AgingBucket } from "../types/barStock";
import BarLinesEditor, { emptySelection, selectionTotals, toApiLines, useBarSizes, type BarSelection } from "../components/BarLinesEditor";

const MONO = '"JetBrains Mono", ui-monospace, monospace';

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

export default function WholesalerPickupPage() {
  const theme = useTheme();
  const G = makeG(theme);
  const navigate = useNavigate();
  const { snackbar, notify, handleClose } = useNotify();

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
      // ถ้าร้านมีประวัติ backend จะปิดการใช้งานแทนลบ
      if (result.status === "deactivated") {
        notify("ร้านนี้มีประวัติการหยิบทอง — ปิดการใช้งานแทน", "success");
      } else {
        notify("ลบร้านเรียบร้อย", "success");
      }
      // ถ้าร้านที่ลบกำลังถูกเลือกอยู่ → เคลียร์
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
      '& fieldset': { borderColor: G.border },
      '&:hover fieldset': { borderColor: G.accent },
      '&.Mui-focused fieldset': { borderColor: G.accent },
    },
    '& .MuiInputLabel-root.Mui-focused': { color: G.accent },
  };

  const labelSx = {
    fontSize: 11, fontWeight: 700, color: G.textFaint, textTransform: 'uppercase' as const,
    letterSpacing: '.1em', mb: 1, fontFamily: MONO,
  };

  return (
    <Box sx={{ bgcolor: G.bg, minHeight: '100vh', p: { xs: 1.5, sm: 3, md: 4 } }}>
      <Paper elevation={0} sx={{
        p: { xs: 2.5, sm: 3.5 }, borderRadius: 3, maxWidth: 720, mx: 'auto',
        bgcolor: G.paper, border: `1px solid ${G.border}`,
        boxShadow: '0 1px 0 rgba(27,23,19,.04),0 8px 24px -14px rgba(27,23,19,.14)',
      }}>
        {/* Header */}
        <Box sx={{ mb: 3, pb: 2.5, borderBottom: `1px solid ${G.border}` }}>
          <Typography sx={{
            fontSize: 18, fontWeight: 600, color: G.text, letterSpacing: '-.01em',
            display: 'flex', alignItems: 'center', gap: 1,
            '&::before': { content: '""', width: 4, height: 20, bgcolor: G.accent, borderRadius: 1, display: 'inline-block' },
          }}>
            หยิบทองจากร้านส่ง
          </Typography>
          <Typography sx={{ color: G.textMuted, fontSize: 12.5, mt: 0.5, fontFamily: MONO }}>
            {new Date().toLocaleString("th-TH", { dateStyle: 'full', timeStyle: 'short' })}
          </Typography>
          <Typography sx={{ color: G.textMuted, fontSize: 12, mt: 0.5 }}>
            ฝากทองแท่ง 96.5% / 99.99% ไว้ที่ร้านส่ง แล้วหยิบรูปพรรณหรือแท่ง 96.5% กลับตามเนื้อทอง (ฝากกับหยิบแยกรายการได้)
          </Typography>
        </Box>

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

          {/* ── จ่ายไป ── */}
          <Grid item xs={12}>
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5, mt: 0.5 }}>
              <Typography sx={{ ...labelSx, mb: 0, flexShrink: 0 }}>ฝาก / จ่ายไป</Typography>
              <Typography sx={{ fontSize: 11.5, color: G.textFaint, flexShrink: 0 }}>เว้นว่างได้ ถ้าแค่มาหยิบของที่ฝากไว้</Typography>
              <Box sx={{ flex: 1, height: '1px', bgcolor: G.border }} />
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
            <Typography sx={{ ...labelSx }}>แท่ง 96.5% จากตู้ (ตัดสต๊อก)</Typography>
            {!hasOpening && (
              <Alert severity="info" sx={{ mb: 1.5 }}>ยังไม่ได้นับสต๊อกยกมา — ระบบยังไม่บล็อกถ้าเลือกเกินสต๊อก</Alert>
            )}
            <BarLinesEditor sizes={sizes} value={bars} onChange={setBars}
              allowOther={false} stock={stock} warnOverStock={hasOpening} />
          </Grid>

          {/* ── ได้กลับ ── */}
          <Grid item xs={12}>
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5, mt: 1 }}>
              <Typography sx={{ ...labelSx, mb: 0, flexShrink: 0 }}>หยิบได้กลับ</Typography>
              <Typography sx={{ fontSize: 11.5, color: G.textFaint, flexShrink: 0 }}>เว้นว่างได้ ถ้าแค่ไปฝาก</Typography>
              <Box sx={{ flex: 1, height: '1px', bgcolor: G.border }} />
            </Box>
          </Grid>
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
            <Typography sx={{ ...labelSx }}>แท่ง 96.5% ที่ได้กลับ (เข้าตู้)</Typography>
            <BarLinesEditor sizes={sizes} value={recvBars} onChange={setRecvBars} allowOther={false} />
          </Grid>

          {/* ── เทียบเนื้อทอง ── */}
          {(given965 > 0 || received965 > 0 || (form.wholesaler_id != null && deposits[form.wholesaler_id])) && (
            <Grid item xs={12}>
              <Box sx={{ p: 2, borderRadius: '12px', bgcolor: G.brassLight, border: `1px solid ${G.brassBorder}` }}>
                <Typography sx={{ ...labelSx, mb: 1 }}>ทองฝากที่ร้านส่ง (เทียบกรัม 96.5%)</Typography>
                {(() => {
                  const before = form.wholesaler_id != null ? (deposits[form.wholesaler_id] || 0) : 0;
                  const after = before + given965 - received965;
                  return (
                    <Grid container spacing={1}>
                      {[
                        { l: 'ฝากค้างอยู่เดิม', v: before, c: G.textSub },
                        { l: '+ ฝาก/จ่ายไป', v: given965, c: G.text },
                        { l: '− หยิบกลับ', v: received965, c: G.text },
                        { l: 'คงเหลือหลังบันทึก', v: after,
                          c: Math.abs(after) < 0.5 ? G.success : after < 0 ? G.danger : G.accent },
                      ].map(x => (
                        <Grid item xs={6} sm={3} key={x.l}>
                          <Typography sx={{ fontSize: 12, color: G.textMuted }}>{x.l}</Typography>
                          <Typography sx={{ fontFamily: MONO, fontWeight: 700, fontSize: 17, color: x.c }}>
                            {x.v.toFixed(2)}
                          </Typography>
                        </Grid>
                      ))}
                    </Grid>
                  );
                })()}
                <Typography sx={{ fontSize: 12, color: G.textMuted, mt: 1 }}>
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

          <Grid item xs={12}>
            <Stack direction={{ xs: "column", sm: "row" }} spacing={1.5} justifyContent="flex-end">
              <Button variant="outlined" onClick={handleClear}
                sx={{ borderRadius: '10px', borderColor: G.border, color: G.textSub, minHeight: 44,
                  '&:hover': { borderColor: G.danger, color: G.danger } }}>
                เคลียร์ฟอร์ม
              </Button>
              <Button variant="contained" onClick={handleSave} disabled={saving}
                sx={{ borderRadius: '10px', bgcolor: G.accent, minHeight: 44, fontWeight: 600,
                  '&:hover': { bgcolor: alpha(G.accent, 0.85) } }}>
                {saving ? "กำลังบันทึก..." : "บันทึก"}
              </Button>
            </Stack>
          </Grid>
        </Grid>
      </Paper>

      {/* ⏳ ทองฝากค้างนาน */}
      <Paper elevation={0} sx={{
        p: { xs: 2.5, sm: 3 }, borderRadius: 3, maxWidth: 720, mx: 'auto', mt: 2.5,
        bgcolor: G.paper, border: `1px solid ${G.border}`,
        boxShadow: '0 1px 0 rgba(27,23,19,.04),0 8px 24px -14px rgba(27,23,19,.14)',
      }}>
        <Typography sx={{
          fontSize: 15, fontWeight: 600, color: G.text, mb: 1.5,
          display: 'flex', alignItems: 'center', gap: 1,
          '&::before': { content: '""', width: 4, height: 18, bgcolor: G.accent, borderRadius: 1, display: 'inline-block' },
        }}>
          ทองฝากค้างนาน
        </Typography>
        {aging.length === 0 ? (
          <Typography sx={{ fontSize: 13, color: G.textMuted, fontStyle: 'italic' }}>
            ไม่มีทองฝากค้าง
          </Typography>
        ) : (
          <Stack spacing={1}>
            {aging.map(row => {
              const bucketColor: Record<AgingBucket, string> = {
                fresh: G.success, watch: G.warning, overdue: G.danger,
              };
              const bucketBg: Record<AgingBucket, string> = {
                fresh: G.successBg, watch: G.warningBg, overdue: G.dangerBg,
              };
              const bucketLabel: Record<AgingBucket, string> = {
                fresh: "ใหม่", watch: "เฝ้าระวัง", overdue: "ค้างนาน",
              };
              return (
                <Box key={row.wholesaler_id} sx={{
                  p: 1.5, borderRadius: '10px', border: `1px solid ${G.border}`,
                  borderLeft: `3px solid ${bucketColor[row.bucket]}`,
                  display: 'flex', alignItems: 'center', gap: 1.5, flexWrap: 'wrap',
                }}>
                  <Box sx={{ flex: '1 1 160px', minWidth: 0 }}>
                    <Typography sx={{ fontSize: 14, fontWeight: 600, color: G.text }} noWrap>
                      {row.wholesaler_name}
                    </Typography>
                    <Typography sx={{ fontSize: 11.5, color: G.textMuted }}>
                      ฝากตั้งแต่ {dayjs(row.oldest_unmatched_date).locale('th').format('D MMM BB')}
                    </Typography>
                  </Box>
                  <Box sx={{ textAlign: 'right' }}>
                    <Typography sx={{ fontFamily: MONO, fontWeight: 700, fontSize: 15, color: G.text }}>
                      {row.balance_965_gram.toFixed(3)} <span style={{ fontSize: 11, color: G.textMuted, fontWeight: 400 }}>ก.</span>
                    </Typography>
                    <Typography sx={{ fontSize: 11.5, color: G.textMuted, fontFamily: MONO }}>
                      ค้าง {row.days_outstanding} วัน
                    </Typography>
                  </Box>
                  <Box sx={{
                    px: 1, py: 0.25, borderRadius: '6px', fontSize: 11, fontWeight: 700,
                    color: bucketColor[row.bucket], bgcolor: bucketBg[row.bucket],
                    border: `1px solid ${bucketColor[row.bucket]}`,
                  }}>
                    {bucketLabel[row.bucket]}
                  </Box>
                </Box>
              );
            })}
          </Stack>
        )}
      </Paper>

      {/* Add wholesaler dialog */}
      <Dialog open={addOpen} onClose={() => setAddOpen(false)}
        PaperProps={{ sx: { borderRadius: 3, bgcolor: G.paper, border: `1px solid ${G.border}`, minWidth: { xs: 280, sm: 380 } } }}>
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
        PaperProps={{ sx: { borderRadius: 3, bgcolor: G.paper, border: `1px solid ${G.border}` } }}>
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
        PaperProps={{ sx: { borderRadius: 3, bgcolor: G.paper, border: `1px solid ${G.border}` } }}>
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
