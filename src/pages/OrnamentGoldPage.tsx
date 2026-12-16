import React from "react";
import { useNavigate } from "react-router-dom";
import { Box, TextField, Typography, Paper, Button, Stack, Grid, alpha } from "@mui/material";
import { useTheme } from "@mui/material/styles";
import { useState } from "react";
import { API_BASE } from "../config";
import { errText } from "../utils/errText";
import { Snackbar, Alert } from "@mui/material";
import { useNotify } from "../hooks/useNotify";
import { usePersistedForm } from "../hooks/usePersistedForm";
import { usePrint } from "../components/ReceiptPrint";
import PrintIcon from "@mui/icons-material/Print";
import TrendingUpIcon from "@mui/icons-material/TrendingUp";
import TrendingDownIcon from "@mui/icons-material/TrendingDown";
import CustomerForm from "../components/CustomerForm";
import { makeG } from "../utils/dashboardTokens";
import AmlReportPanel from "../components/AmlReportPanel";
import { Checkbox, FormControlLabel, Tooltip } from "@mui/material";
import {
  AML_EXTRA_INITIAL, amlFromCard, amlPayload, amlRefText, buildAmlInput, isOverAmlThreshold,
  openAmlRecordPdf, previewAmlPdf, validateAml, type AmlExtra, type AmlRecord,
} from "../utils/amlFlow";

const MONO = '"JetBrains Mono", ui-monospace, monospace';

const MODES = [
  { value: 'buy',  label: 'ขายออก', sub: 'ร้านขายให้ลูกค้า', Icon: TrendingUpIcon  },
  { value: 'sell', label: 'ซื้อเข้า', sub: 'ลูกค้าขายให้ร้าน', Icon: TrendingDownIcon },
] as const;

const ORN_INITIAL = {
  firstname: "", lastname: "", idcard: "", address: "", phone: "",
  weight: "", amount: "", remark: "",
};

export default function OrnamentGoldPage() {
  const theme = useTheme();
  const G = makeG(theme);
  const [form, setForm, clearForm] = usePersistedForm("ornament", ORN_INITIAL);
  const { snackbar, notify, handleClose } = useNotify();
  const { print } = usePrint();
  const navigate = useNavigate();
  const [mode, setMode] = useState<"buy" | "sell">("buy");
  const [saving, setSaving] = useState(false);
  const [aml, setAml] = useState<AmlExtra>(AML_EXTRA_INITIAL);
  const [previewing, setPreviewing] = useState(false);
  // ติ๊กไว้ = หลังบันทึกเปิดหน้าต่างรายงานธุรกรรมน่าสงสัย (ปปง.1-05-10) ในหน้ารายการ
  const [suspicious, setSuspicious] = useState(false);

  // ธุรกรรมตั้งแต่ 2 ล้านขึ้นไป ต้องเลือกว่าส่ง ปปง. หรือไม่
  const amountNum = parseFloat(form.amount);
  const overThreshold = isOverAmlThreshold(amountNum);

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) =>
    setForm(f => ({ ...f, [e.target.name]: e.target.value }));

  const validate = () => {
    const w = parseFloat(form.weight);
    const a = parseFloat(form.amount);
    if (!form.firstname) { notify("กรุณากรอกชื่อ", "error"); return null; }
    if (isNaN(w) || w <= 0) { notify("น้ำหนักต้องมากกว่า 0", "error"); return null; }
    if (isNaN(a) || a <= 0) { notify("จำนวนเงินต้องมากกว่า 0", "error"); return null; }
    if (overThreshold) {
      const err = validateAml(aml, form.idcard);
      if (err) { notify(err, "error"); return null; }
    }
    return { w, a };
  };

  const makeAmlInput = (date: Date) => buildAmlInput({
    mode, date, goods: "ทองรูปพรรณ", customer: form,
    weight: parseFloat(form.weight) || 0, weightUnit: "gram",
    amount: parseFloat(form.amount) || 0, extra: aml,
  });

  const handlePreviewAml = async () => {
    const v = validate(); if (!v) return;
    setPreviewing(true);
    try { await previewAmlPdf(makeAmlInput(new Date())); }
    catch (err) { notify((err as Error).message, "error"); }
    finally { setPreviewing(false); }
  };

  const saveToServer = async (w: number, a: number): Promise<{ id: number; aml: AmlRecord | null }> => {
    const date = new Date();
    const res = await fetch(`${API_BASE}/ornament-gold/create`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...form,
        mode,
        weight: w,
        amount: a,
        date: date.toISOString(),
        aml: overThreshold ? amlPayload(aml, makeAmlInput(date)) : null,
      }),
    });

    if (!res.ok) {
      const detail = await res.json().catch(() => ({}));
      throw new Error(errText(detail?.detail));
    }
    return res.json();
  };

  // บันทึกก่อน (backend ออกเลข ปปง.) แล้วค่อยเปิด PDF — ถ้า PDF ไม่สำเร็จ รายการบันทึกแล้ว พิมพ์ซ้ำได้จากหน้ารายการ
  const doSave = async (withReceipt: boolean) => {
    const v = validate(); if (!v) return;
    setSaving(true);
    try {
      const saved = await saveToServer(v.w, v.a);
      if (withReceipt) {
        print({ type: "ornament", firstname: form.firstname, lastname: form.lastname, idcard: form.idcard, phone: form.phone, address: form.address, weight: v.w, amount: v.a, goldType: mode === "buy" ? "ขายออก (ร้านขายให้ลูกค้า)" : "ซื้อเข้า (ลูกค้าขายให้ร้าน)", remark: form.remark });
      }
      const strPrefill = aml;
      clearForm(); setAml(AML_EXTRA_INITIAL); setSuspicious(false);
      if (saved.aml?.status === "report") {
        try { await openAmlRecordPdf(saved.aml); }
        catch (err) {
          notify(`บันทึกแล้ว (ปปง. เลขที่ ${amlRefText(saved.aml)}) แต่เปิด PDF ไม่สำเร็จ: ${(err as Error).message} — พิมพ์ซ้ำได้ที่หน้ารายการ`, "error");
          return;
        }
      }
      notify("บันทึกเรียบร้อย", "success");
      if (suspicious) navigate(`/ornament-list?str=${saved.id}`, { state: { strPrefill } });
      else navigate("/ornament-list");
    } catch (err) { notify((err as Error).message, "error"); }
    finally { setSaving(false); }
  };
  const handleSave = () => doSave(false);
  const handleSaveAndPrint = () => doSave(true);

  const handleReadCard = async () => {
    try {
      const res = await fetch("/api/idcard/latest");
      if (!res.ok) throw new Error();
      const data = await res.json();
      if (!data?.citizen_id) { notify("ไม่พบข้อมูลบัตร — เสียบบัตรใหม่แล้วกดอ่านอีกครั้ง", "error"); return; }
      const [fname, lname = ""] = data.name_th.split(" ");
      setForm(prev => ({ ...prev, idcard: data.citizen_id, firstname: fname, lastname: lname, address: data.address }));
      setAml(prev => amlFromCard(data, prev)); // วันออก/หมดอายุ/ผู้ออกบัตร สำหรับแบบ ปปง.
      // 🔒 ล้างบัตรที่ server ทันที — ลูกค้าคนถัดไปจะไม่ได้ข้อมูลบัตรคนนี้
      fetch("/api/idcard/clear", { method: "POST" }).catch(() => {});
    } catch { notify("ดึงข้อมูลบัตรล้มเหลว", "error"); }
  };

  const handleClear = () => { clearForm(); setAml(AML_EXTRA_INITIAL); };

  const inputSx = {
    '& .MuiOutlinedInput-root': {
      borderRadius: '10px',
      '& fieldset': { borderColor: G.border },
      '&:hover fieldset': { borderColor: G.accent },
      '&.Mui-focused fieldset': { borderColor: G.accent },
    },
    '& .MuiInputLabel-root.Mui-focused': { color: G.accent },
  };

  return (
    <Box sx={{ bgcolor: G.bg, minHeight: '100vh', p: { xs: 1.5, sm: 3, md: 4 } }}>
      <Paper elevation={0} sx={{
        p: { xs: 2.5, sm: 3.5 }, borderRadius: 3, maxWidth: 820, mx: 'auto',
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
            ซื้อขายทองรูปพรรณ
          </Typography>
          <Typography sx={{ color: G.textMuted, fontSize: 12.5, mt: 0.5, fontFamily: MONO }}>
            {new Date().toLocaleString("th-TH", { dateStyle: 'full', timeStyle: 'short' })}
          </Typography>
        </Box>

        {/* Mode selector */}
        <Box sx={{ mb: 3 }}>
          <Typography sx={{ fontSize: 11, fontWeight: 700, color: G.textFaint, textTransform: 'uppercase', letterSpacing: '.1em', mb: 1, fontFamily: MONO }}>
            ประเภทธุรกรรม
          </Typography>
          <Box sx={{ display: 'flex', gap: 1.5, flexWrap: 'wrap' }}>
            {MODES.map(m => (
              <Box key={m.value} component="button" onClick={() => setMode(m.value)}
                sx={{
                  flex: { xs: '1 1 calc(50% - 6px)', sm: 'none' },
                  minWidth: 140, border: `2px solid ${mode === m.value ? (m.value === 'buy' ? G.success : G.danger) : G.border}`,
                  borderRadius: '12px', p: '10px 16px', cursor: 'pointer',
                  bgcolor: mode === m.value ? (m.value === 'buy' ? alpha(G.success, 0.08) : alpha(G.danger, 0.08)) : G.bg,
                  color:   mode === m.value ? (m.value === 'buy' ? G.success : G.danger) : G.textMuted,
                  fontFamily: 'inherit', transition: 'all .15s',
                  display: 'flex', alignItems: 'center', gap: 1,
                }}>
                <m.Icon sx={{ fontSize: 18 }} />
                <Box sx={{ textAlign: 'left' }}>
                  <Typography sx={{ fontSize: 14, fontWeight: 600, color: 'inherit', lineHeight: 1.2 }}>{m.label}</Typography>
                  <Typography sx={{ fontSize: 11, color: G.textMuted, lineHeight: 1.2 }}>{m.sub}</Typography>
                </Box>
              </Box>
            ))}
          </Box>
        </Box>

        <Grid container spacing={2.5}>
          {/* ── ข้อมูลลูกค้า ── */}
          <Grid item xs={12}>
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5 }}>
              <Typography sx={{ fontSize: 11, fontWeight: 700, color: G.textFaint, textTransform: 'uppercase', letterSpacing: '.1em', fontFamily: MONO, flexShrink: 0 }}>
                ข้อมูลลูกค้า
              </Typography>
              <Box sx={{ flex: 1, height: '1px', bgcolor: G.border }} />
            </Box>
          </Grid>
          <CustomerForm values={form} onChange={handleChange} onReadCard={handleReadCard} onClear={handleClear} />
          {/* ── รายละเอียดทอง ── */}
          <Grid item xs={12}>
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5, mt: 0.5 }}>
              <Typography sx={{ fontSize: 11, fontWeight: 700, color: G.textFaint, textTransform: 'uppercase', letterSpacing: '.1em', fontFamily: MONO, flexShrink: 0 }}>
                รายละเอียดทอง
              </Typography>
              <Box sx={{ flex: 1, height: '1px', bgcolor: G.border }} />
            </Box>
          </Grid>
          <Grid item xs={12} sm={6}>
            <TextField fullWidth label="น้ำหนักทอง (กรัม)" name="weight" value={form.weight}
              onChange={handleChange} type="number" inputProps={{ min: 0 }} sx={inputSx} />
          </Grid>
          <Grid item xs={12} sm={6}>
            <TextField fullWidth label="จำนวนเงิน (บาท)" name="amount" value={form.amount}
              onChange={handleChange} type="number" inputProps={{ min: 0 }} sx={inputSx} />
          </Grid>
          {overThreshold && (
            <Grid item xs={12}>
              <AmlReportPanel value={aml} onChange={setAml} mode={mode} goods="ทองรูปพรรณ" amount={amountNum}
                onPreview={handlePreviewAml} previewing={previewing} inputSx={inputSx} />
            </Grid>
          )}
          <Grid item xs={12}>
            <TextField fullWidth multiline rows={2} label="หมายเหตุ" name="remark"
              value={form.remark} onChange={handleChange} sx={inputSx} />
          </Grid>
          <Grid item xs={12}>
            <Stack direction={{ xs: "column", sm: "row" }} spacing={1.5} justifyContent="flex-end" alignItems={{ sm: "center" }}>
              <Tooltip arrow title="ติ๊กเมื่อสงสัยว่าเป็นธุรกรรมผิดปกติ — หลังบันทึกจะเปิดแบบรายงานธุรกรรมที่มีเหตุอันควรสงสัยให้ (ห้ามบอกลูกค้า)">
                <FormControlLabel sx={{ mr: 'auto', '& .MuiTypography-root': { fontSize: 12.5, color: G.textMuted } }}
                  control={<Checkbox size="small" checked={suspicious} onChange={(e) => setSuspicious(e.target.checked)} />}
                  label="รายงาน 1-05-10 หลังบันทึก" />
              </Tooltip>
              <Button variant="outlined" onClick={handleSave} disabled={saving}
                sx={{ borderRadius: '10px', borderColor: G.accent, color: G.accent, minHeight: 44, fontWeight: 600,
                  '&:hover': { bgcolor: alpha(G.accent, 0.08) } }}>
                {saving ? "กำลังบันทึก..." : "บันทึก"}
              </Button>
              <Button startIcon={<PrintIcon />} variant="outlined"
                onClick={() => print({ type: "ornament", firstname: form.firstname, lastname: form.lastname, idcard: form.idcard, phone: form.phone, address: form.address, weight: parseFloat(form.weight) || 0, amount: parseFloat(form.amount) || 0, goldType: mode === "buy" ? "ขายออก" : "ซื้อเข้า", remark: form.remark })}
                sx={{ borderRadius: '10px', borderColor: G.border, color: G.textSub, minHeight: 44,
                  '&:hover': { borderColor: G.accent, color: G.accent } }}>
                พิมพ์ใบเสร็จ
              </Button>
              <Button variant="contained" onClick={handleSaveAndPrint} disabled={saving}
                sx={{ borderRadius: '10px', bgcolor: G.accent, minHeight: 44, fontWeight: 600,
                  '&:hover': { bgcolor: alpha(G.accent, 0.85) } }}>
                {saving ? "กำลังบันทึก..." : "บันทึก + พิมพ์"}
              </Button>
            </Stack>
          </Grid>
        </Grid>
      </Paper>
      <Snackbar open={snackbar.open} autoHideDuration={snackbar.severity === 'error' ? 6000 : 3000} onClose={handleClose} anchorOrigin={{ vertical: "bottom", horizontal: "center" }}>
        <Alert severity={snackbar.severity} onClose={handleClose}>{snackbar.message}</Alert>
      </Snackbar>
    </Box>
  );
}
