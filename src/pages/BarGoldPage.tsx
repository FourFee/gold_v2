import { useState, useEffect } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import dayjs from "dayjs";
import { LocalizationProvider } from "@mui/x-date-pickers/LocalizationProvider";
import { DatePicker } from "@mui/x-date-pickers/DatePicker";
import { AdapterDayjs } from "@mui/x-date-pickers/AdapterDayjs";
import { Box, TextField, Typography, Paper, Button, Stack, Grid, alpha } from "@mui/material";
import { useTheme } from "@mui/material/styles";
import { API_BASE } from "../config";
import { errText } from "../utils/errText";
import BarLinesEditor, { emptySelection, selectionFromItems, selectionItemsText, selectionTotals, toApiLines, useBarSizes, type BarSelection } from "../components/BarLinesEditor";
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

const BAR_INITIAL = {
  date: "",
  firstname: "", lastname: "", idcard: "", address: "", phone: "",
  weightBaht: "", weightGram: "", amount: "", remark: "",
};

export default function BarGoldPage() {
  const theme = useTheme();
  const G = makeG(theme);
  const [form, setForm, clearForm] = usePersistedForm("bar", BAR_INITIAL);
  const { snackbar, notify, handleClose } = useNotify();
  const { print } = usePrint();
  const navigate = useNavigate();
  const [mode, setMode] = useState<"buy" | "sell">("buy");
  const [saving, setSaving] = useState(false);
  const [dateEdited, setDateEdited] = useState(false);
  const [aml, setAml] = useState<AmlExtra>(AML_EXTRA_INITIAL);
  const [previewing, setPreviewing] = useState(false);
  // ติ๊กไว้ = หลังบันทึกเปิดหน้าต่างรายงานธุรกรรมน่าสงสัย (ปปง.1-05-10) ในหน้ารายการ
  const [suspicious, setSuspicious] = useState(false);
  // 🪙 รายการแท่ง (ขนาด × จำนวน) — น้ำหนักรวมคำนวณจากตรงนี้
  const [selection, setSelection] = useState<BarSelection>(emptySelection());
  const { sizes, stock, hasOpening, error: sizesError } = useBarSizes();
  // 📦 ลูกค้าจ่ายก่อน รับทองทีหลัง (เฉพาะขายออก)
  const [pendingPickup, setPendingPickup] = useState(false);
  // 🔁 ลูกค้าขายคืนทองที่ยังไม่ได้รับ (เปิดจากหน้า ค้างส่งทอง ?sellback=<id>)
  const [searchParams] = useSearchParams();
  const [soldBackFrom, setSoldBackFrom] = useState<number | null>(null);
  const totals = selectionTotals(selection, sizes);
  const weightBahtNum = totals.baht;

  // ธุรกรรมตั้งแต่ 2 ล้านขึ้นไป (ทั้งขายออกและซื้อเข้า) ต้องเลือกว่าส่ง ปปง. หรือไม่
  const amountNum = parseFloat(form.amount);
  const overThreshold = isOverAmlThreshold(amountNum);

  useEffect(() => { setForm(prev => ({ ...prev, date: "" })); }, []);

  useEffect(() => {
    const id = Number(searchParams.get("sellback"));
    if (!id) return;
    fetch(`${API_BASE}/bar-gold/get/${id}`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error("ไม่พบบิลรอรับทอง"))))
      .then((b) => {
        if (b.pickup_status !== "pending") throw new Error("บิลนี้ปิดไปแล้ว");
        setForm(prev => ({ ...prev, firstname: b.firstname || "", lastname: b.lastname || "", idcard: b.idcard || "",
          address: b.address || "", phone: b.phone || "", amount: "", remark: `ขายคืนจากบิลรอรับทอง #${b.id}` }));
        setMode("sell");
        setPendingPickup(false);
        setSelection(selectionFromItems(b.items || []));
        setSoldBackFrom(b.id);
      })
      .catch((e) => notify((e as Error).message, "error"));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams]);


  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const { name, value } = e.target;
    setForm(prev => ({ ...prev, [name]: value }));
  };

  const validate = () => {
    const wb = weightBahtNum;
    const a  = parseFloat(form.amount);
    if (!form.firstname) { notify("กรุณากรอกชื่อ", "error"); return null; }
    if (toApiLines(selection).length === 0 || !(wb > 0)) { notify("กรุณาเลือกขนาดแท่งอย่างน้อย 1 แท่ง", "error"); return null; }
    if (isNaN(a)  || a  <= 0) { notify("จำนวนเงินต้องมากกว่า 0", "error"); return null; }
    if (overThreshold) {
      const err = validateAml(aml, form.idcard);
      if (err) { notify(err, "error"); return null; }
    }
    return { wb, a };
  };

  // วันที่ทำรายการ: ถ้าไม่ได้เลือกใช้เวลาปัจจุบัน ถ้าเลือกวันใช้วันนั้น + เวลาปัจจุบัน
  const txDate = () => {
    const now = dayjs();
    if (!dateEdited) return now;
    const d = dayjs(form.date);
    return d.isValid() ? d.hour(now.hour()).minute(now.minute()).second(now.second()) : now;
  };

  const makeAmlInput = (date: Date) => buildAmlInput({
    mode, date, goods: "ทองคำแท่ง", customer: form,
    weight: weightBahtNum, weightUnit: "baht",
    amount: parseFloat(form.amount) || 0, extra: aml,
  });

  const handlePreviewAml = async () => {
    const v = validate(); if (!v) return;
    setPreviewing(true);
    try { await previewAmlPdf(makeAmlInput(txDate().toDate())); }
    catch (err) { notify((err as Error).message, "error"); }
    finally { setPreviewing(false); }
  };

  const saveToServer = async (_wb: number, a: number): Promise<{ id: number; aml: AmlRecord | null }> => {
    const date = txDate();
    const { weightBaht: _b, weightGram: _g, ...customer } = form;
    const payload = {
      ...customer,
      mode,
      lines: toApiLines(selection),   // ⚖️ backend คำนวณน้ำหนักรวม + ตัดสต๊อกตามขนาด
      pending_pickup: mode === "buy" && pendingPickup,
      sold_back_from_id: mode === "sell" ? soldBackFrom : null,
      amount: a,
      date: date.toISOString(),
      aml: overThreshold ? amlPayload(aml, makeAmlInput(date.toDate())) : null,
    };
    const res = await fetch(`${API_BASE}/bar-gold/create`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const detail = await res.json().catch(() => ({}));
      throw new Error(errText(detail?.detail, `บันทึกไม่สำเร็จ (${res.status})`));
    }
    return res.json();
  };

  // บันทึกก่อน (backend ออกเลข ปปง.) แล้วค่อยเปิด PDF — ถ้า PDF ไม่สำเร็จ รายการบันทึกแล้ว พิมพ์ซ้ำได้จากหน้ารายการ
  const doSave = async (withReceipt: boolean) => {
    const v = validate(); if (!v) return;
    setSaving(true);
    try {
      const saved = await saveToServer(v.wb, v.a);
      const isPending = mode === "buy" && pendingPickup;
      if (withReceipt) {
        const base = { firstname: form.firstname, lastname: form.lastname, idcard: form.idcard, phone: form.phone, address: form.address,
          weight: weightBahtNum, amount: v.a, remark: form.remark, receiptNo: String(saved.id), items: selectionItemsText(selection, sizes) };
        if (isPending) {
          // 📦 ยังไม่มีทอง: ใบต้นขั้วรับทอง 2 ฉบับ (ใบจริงออกตอนลูกค้ามารับ)
          print({ ...base, type: "bar_stub", goldType: "ขายออก (รอรับทอง)", copies: ["ฉบับร้าน", "ฉบับลูกค้า"] });
        } else {
          print({ ...base, type: "bar", goldType: mode === "buy" ? "ขายออก (ร้านขายให้ลูกค้า)" : "ซื้อเข้า (ลูกค้าขายให้ร้าน)" });
        }
      }
      const strPrefill = aml;
      clearForm(); setDateEdited(false); setAml(AML_EXTRA_INITIAL); setSuspicious(false); setSelection(emptySelection());
      setPendingPickup(false); setSoldBackFrom(null);
      if (saved.aml?.status === "report") {
        try { await openAmlRecordPdf(saved.aml); }
        catch (err) {
          notify(`บันทึกแล้ว (ปปง. เลขที่ ${amlRefText(saved.aml)}) แต่เปิด PDF ไม่สำเร็จ: ${(err as Error).message} — พิมพ์ซ้ำได้ที่หน้ารายการ`, "error");
          return;
        }
      }
      notify("บันทึกเรียบร้อย", "success");
      if (suspicious) navigate(`/bar-list?str=${saved.id}`, { state: { strPrefill } });
      else if (isPending || soldBackFrom) navigate("/bar-pending");
      else navigate("/bar-list");
    } catch (err) { notify((err as Error).message, "error"); }
    finally { setSaving(false); }
  };
  const handleSave = () => doSave(false);
  // 🖨️ พิมพ์โดยยังไม่บันทึก = ใบร่าง — ตรวจข้อมูลก่อน และพิมพ์คำว่า "ร่าง" ไว้ในหมายเหตุ
  const handlePrintDraft = () => {
    const v = validate(); if (!v) return;
    print({ type: "bar", firstname: form.firstname, lastname: form.lastname, idcard: form.idcard, phone: form.phone, address: form.address,
      weight: weightBahtNum, amount: v.a, goldType: mode === "buy" ? "ขายออก" : "ซื้อเข้า",
      remark: `[ร่าง — ยังไม่ได้บันทึก] ${form.remark || ""}`.trim() });
  };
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

  const handleClear = () => { clearForm(); setDateEdited(false); setAml(AML_EXTRA_INITIAL); setSelection(emptySelection()); setPendingPickup(false); setSoldBackFrom(null); };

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
            ซื้อขายทองแท่ง
          </Typography>
          <Typography sx={{ color: G.textMuted, fontSize: 12.5, mt: 0.5, fontFamily: MONO }}>
            {new Date().toLocaleString("th-TH", { dateStyle: 'full', timeStyle: 'short' })}
          </Typography>
        </Box>

        {/* Mode selector + Date row */}
        <Box sx={{ mb: 3, display: 'flex', gap: 3, flexWrap: 'wrap', alignItems: 'flex-start' }}>
          <Box sx={{ flex: '1 1 260px' }}>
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
          <Box sx={{ flex: '0 0 auto', minWidth: 190 }}>
            <Typography sx={{ fontSize: 11, fontWeight: 700, color: G.textFaint, textTransform: 'uppercase', letterSpacing: '.1em', mb: 1, fontFamily: MONO }}>
              วันที่ทำรายการ
            </Typography>
            <LocalizationProvider dateAdapter={AdapterDayjs} adapterLocale="th">
              <DatePicker
                value={form.date && dayjs(form.date).isValid() ? dayjs(form.date) : null}
                onChange={(v) => { setForm(prev => ({ ...prev, date: v?.isValid() ? v.format('YYYY-MM-DD') : "" })); setDateEdited(!!v?.isValid()); }}
                slotProps={{ textField: { fullWidth: true, placeholder: 'ใช้เวลาปัจจุบัน', sx: inputSx } }}
              />
            </LocalizationProvider>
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
          <CustomerForm values={form} onChange={handleChange} onReadCard={handleReadCard} onClear={handleClear} inputSx={inputSx}
            actionButtons={
              <Grid item xs={12}>
                <Stack direction="row" spacing={1.5}>
                  <Button variant="outlined" onClick={handleReadCard}
                    sx={{ borderRadius: '10px', borderColor: G.border, color: G.textSub, minHeight: 44,
                      '&:hover': { borderColor: G.accent, color: G.accent } }}>
                    📥 อ่านบัตรประชาชน
                  </Button>
                  <Button variant="outlined" onClick={handleClear}
                    sx={{ borderRadius: '10px', borderColor: G.border, color: G.textSub, minHeight: 44,
                      '&:hover': { borderColor: G.danger, color: G.danger } }}>
                    🧹 เคลียร์ฟอร์ม
                  </Button>
                </Stack>
              </Grid>
            }
          />
          {/* ── รายละเอียดทอง ── */}
          <Grid item xs={12}>
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5, mt: 0.5 }}>
              <Typography sx={{ fontSize: 11, fontWeight: 700, color: G.textFaint, textTransform: 'uppercase', letterSpacing: '.1em', fontFamily: MONO, flexShrink: 0 }}>
                รายละเอียดทอง
              </Typography>
              <Box sx={{ flex: 1, height: '1px', bgcolor: G.border }} />
            </Box>
          </Grid>
          <Grid item xs={12}>
            {sizesError && <Alert severity="error" sx={{ mb: 1.5 }}>{sizesError}</Alert>}
            {mode === "buy" && !hasOpening && (
              <Alert severity="info" sx={{ mb: 1.5 }}>
                ยังไม่ได้นับสต๊อกยกมา — ระบบยังไม่บล็อกการขายเกินสต๊อก (นับได้ที่เมนู 📦 สต๊อกทองแท่ง)
              </Alert>
            )}
            {soldBackFrom && (
              <Alert severity="info" sx={{ mb: 1.5 }}
                action={<Button size="small" onClick={handleClear}>ยกเลิก</Button>}>
                🔁 ลูกค้าขายคืนทองจากบิลรอรับทอง #{soldBackFrom} — ใส่ราคาวันนี้ แล้วเก็บใบต้นขั้วฉบับลูกค้าคืน
              </Alert>
            )}
            <BarLinesEditor sizes={sizes} value={selection} onChange={setSelection}
              allowOther stock={stock} warnOverStock={mode === "buy" && hasOpening && !pendingPickup} />
            {mode === "buy" && (
              <Box sx={{ mt: 1.5, p: 1.25, borderRadius: '10px', border: `1px solid ${pendingPickup ? G.warning : G.border}`,
                bgcolor: pendingPickup ? alpha(G.warning, 0.08) : 'transparent' }}>
                <FormControlLabel
                  control={<Checkbox checked={pendingPickup} onChange={(e) => setPendingPickup(e.target.checked)} />}
                  label={<Typography fontWeight={600}>📦 ลูกค้าจ่ายเงินก่อน รอรับทอง</Typography>} />
                {pendingPickup && (
                  <Typography sx={{ fontSize: 12.5, color: G.textSub, ml: 4 }}>
                    บันทึกได้แม้สต๊อกไม่พอ · "บันทึก + พิมพ์" จะพิมพ์ใบต้นขั้วรับทอง 2 ใบ (ร้าน/ลูกค้า) ·
                    ใบจริงออกตอนลูกค้ามารับที่เมนู "ค้างส่งทอง"
                  </Typography>
                )}
              </Box>
            )}
          </Grid>
          <Grid item xs={12} sm={6}>
            <TextField fullWidth label="น้ำหนักรวม (บาทน้ำหนัก) — คำนวณอัตโนมัติ" value={weightBahtNum ? weightBahtNum.toFixed(4) : ""}
              disabled sx={inputSx}
              InputProps={{ sx: { fontFamily: MONO, bgcolor: alpha(G.accent, 0.04) } }} />
          </Grid>
          <Grid item xs={12} sm={6}>
            <TextField fullWidth label="น้ำหนักรวม (กรัม) — คำนวณอัตโนมัติ" value={totals.gram ? totals.gram.toFixed(3) : ""}
              disabled sx={inputSx}
              InputProps={{ sx: { fontFamily: MONO, bgcolor: alpha(G.accent, 0.04) } }} />
          </Grid>
          <Grid item xs={12}>
            <TextField fullWidth
              label="จำนวนเงิน (บาท)"
              name="amount" value={form.amount}
              onChange={handleChange} type="number" inputProps={{ min: 0 }}
              sx={inputSx}
            />
          </Grid>
          {overThreshold && (
            <Grid item xs={12}>
              <AmlReportPanel value={aml} onChange={setAml} mode={mode} goods="ทองคำแท่ง" amount={amountNum}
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
                onClick={handlePrintDraft}
                sx={{ borderRadius: '10px', borderColor: G.border, color: G.textSub, minHeight: 44,
                  '&:hover': { borderColor: G.accent, color: G.accent } }}>
                พิมพ์ร่าง (ยังไม่บันทึก)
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
