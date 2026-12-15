import React, { useState, useEffect } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { Box, TextField, Typography, Paper, Button, Stack, Grid, alpha } from "@mui/material";
import { useTheme } from "@mui/material/styles";
import { Snackbar, Alert } from "@mui/material";
import { LocalizationProvider } from "@mui/x-date-pickers/LocalizationProvider";
import { DatePicker } from "@mui/x-date-pickers/DatePicker";
import { AdapterDayjs } from "@mui/x-date-pickers/AdapterDayjs";
import dayjs from "dayjs";
import "dayjs/locale/th";
import utc from "dayjs/plugin/utc";
import { API_BASE } from "../config";
import { useNotify } from "../hooks/useNotify";
import { makeG } from "../utils/dashboardTokens";
import { usePersistedForm } from "../hooks/usePersistedForm";

dayjs.extend(utc);

const MONO = '"JetBrains Mono", ui-monospace, monospace';

const FIELDS: { name: string; label: string; unit: string }[] = [
  { name: "redeem",        label: "ไถ่จำนำ",      unit: "บาท"  },
  { name: "interest",      label: "ดอกเบี้ย",      unit: "บาท"  },
  { name: "pawn",          label: "จำนำ",          unit: "บาท"  },
  { name: "expenses",      label: "ค่าใช้จ่าย",   unit: "บาท"  },
  { name: "buyIn",         label: "ซื้อเข้า",      unit: "กรัม" },
  { name: "exchange",      label: "เปลี่ยน",       unit: "กรัม" },
  { name: "sellOut",       label: "ขายออก",        unit: "กรัม" },
  { name: "diamondBuyIn",  label: "ซื้อเข้าเพชร", unit: "บาท"  },
  { name: "diamondSellOut",label: "ขายออกเพชร",   unit: "บาท"  },
  { name: "platedGold",    label: "ทองชุบ",        unit: "กรัม" },
];

// 💵 ลิ้นชักเงินสด (บาท)
const CASH_SECTIONS: { title: string; fields: { name: string; label: string; help?: string }[] }[] = [
  { title: "ทองรูปพรรณ: จำนวนเงิน (บาท) — รวมเงินสดและเงินโอน", fields: [
    { name: "buyInAmount",    label: "ซื้อเข้า (บาท)",     help: "เงินที่ร้านจ่ายรับซื้อทองทั้งวัน" },
    { name: "sellOutAmount",  label: "ขายออก (บาท)",      help: "เงินที่ร้านได้จากขายทองทั้งวัน" },
    { name: "exchangeAmount", label: "เปลี่ยนทอง (บาท)",  help: "เงินส่วนต่าง/ค่ากำเหน็จที่ได้รับ" },
  ]},
  { title: "เงินโอน / QR (บาท) — ยอดที่ไม่ได้ผ่านลิ้นชัก", fields: [
    { name: "transferIn",  label: "รับโอนรวม (บาท)",  help: "เงินที่ลูกค้าโอนเข้าบัญชีร้านทั้งวัน" },
    { name: "transferOut", label: "จ่ายโอนรวม (บาท)", help: "เงินที่ร้านโอนจ่ายลูกค้า/ค่าใช้จ่ายทั้งวัน" },
  ]},
  { title: "ลิ้นชักเงินสด (บาท)", fields: [
    { name: "openingCash", label: "เงินตั้งต้นตอนเปิดร้าน", help: "เว้นว่างได้ถ้ายังไม่ได้ใส่" },
    { name: "countedCash", label: "นับเงินจริงตอนปิดร้าน",  help: "เว้นว่างได้ถ้ายังไม่ได้นับ" },
  ]},
];

const TRANS_INITIAL = {
  date: "", redeem: "", interest: "", pawn: "", buyIn: "",
  exchange: "", sellOut: "", expenses: "0", diamondBuyIn: "0",
  diamondSellOut: "0", platedGold: "0",
  buyInAmount: "", sellOutAmount: "", exchangeAmount: "", transferIn: "", transferOut: "",
  openingCash: "", countedCash: "",
};

const numOrNull = (v: string) => (v.trim() === "" ? null : parseFloat(v));

export default function AllGoldTransactionsPage() {
  const theme = useTheme();
  const G = makeG(theme);
  const navigate = useNavigate();
  const { id } = useParams();
  const { snackbar, notify, handleClose } = useNotify();

  const [form, setForm, clearForm] = usePersistedForm("all-transactions", TRANS_INITIAL);
  const [editId, setEditId] = useState<number | null>(null);
  const [originalDateIso, setOriginalDateIso] = useState<string | null>(null);

  // 📅 เพิ่มรายการใหม่ → วันที่เป็น "วันนี้" ทุกครั้งที่เปิดหน้า
  //    (ไม่ใช้วันที่ที่ค้างในร่างฟอร์มจากวันก่อน · ลงย้อนหลังให้กดเลือกเองในหน้านี้)
  //    แก้ไขรายการเดิม → ใช้วันที่ของรายการนั้น
  useEffect(() => {
    if (!id) setForm(f => ({ ...f, date: dayjs().format('YYYY-MM-DD') }));
  }, [id, setForm]);
  // หลังกดบันทึก (ฟอร์มถูกล้าง) → กลับมาเป็นวันนี้
  useEffect(() => {
    if (!id && !form.date) setForm(f => ({ ...f, date: dayjs().format('YYYY-MM-DD') }));
  }, [id, form.date, setForm]);

  useEffect(() => {
    if (!id) return;
    setEditId(parseInt(id));
    fetch(`${API_BASE}/all-gold-transactions/${id}`)
      .then(r => r.json())
      .then(data => {
        setOriginalDateIso(data.date || null);
        setForm({
          // อ่าน UTC จาก DB → แปลงเป็น local เพื่อโชว์ใน DatePicker
          date: data.date ? dayjs.utc(data.date).local().format('YYYY-MM-DD') : "",
          redeem:        String(data.redeem        ?? ""),
          interest:      String(data.interest      ?? ""),
          pawn:          String(data.pawn          ?? ""),
          buyIn:         String(data.buyIn         ?? ""),
          exchange:      String(data.exchange      ?? ""),
          sellOut:       String(data.sellOut       ?? ""),
          expenses:      String(data.expenses      ?? 0),
          diamondBuyIn:  String(data.diamondBuyIn  ?? 0),
          diamondSellOut:String(data.diamondSellOut ?? 0),
          platedGold:    String(data.platedGold    ?? 0),
          buyInAmount:   String(data.buyInAmount   || ""),
          sellOutAmount: String(data.sellOutAmount || ""),
          exchangeAmount:String(data.exchangeAmount|| ""),
          transferIn:    String(data.transferIn    || ""),
          transferOut:   String(data.transferOut   || ""),
          openingCash:   data.openingCash == null ? "" : String(data.openingCash),   // 0 กับ "ไม่ได้กรอก" ต่างกัน
          countedCash:   data.countedCash == null ? "" : String(data.countedCash),
        });
      })
      .catch(() => notify("ไม่สามารถโหลดข้อมูลได้", "error"));
  }, [id]);

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) =>
    setForm(f => ({ ...f, [e.target.name]: e.target.value }));

  const handleSubmit = async () => {
    const payload = {
      date: form.date ? (() => {
        const picked = dayjs(form.date);
        // โหมด edit: คงเวลา (ชม./นาที/วินาที) ของ record เดิม
        if (editId && originalDateIso) {
          const origLocal = dayjs.utc(originalDateIso).local();
          return picked
            .hour(origLocal.hour())
            .minute(origLocal.minute())
            .second(origLocal.second())
            .millisecond(origLocal.millisecond())
            .toISOString();
        }
        // โหมด create: วันเดียวกับวันนี้ → ใช้เวลาปัจจุบัน, วันอื่น → 12:00
        const now = dayjs();
        return (picked.isSame(now, 'day') ? now : picked.hour(12).minute(0).second(0)).toISOString();
      })() : dayjs().toISOString(),   // ไม่ได้เลือกวันที่ → ใช้วันเวลาที่กดบันทึก
      redeem:         parseFloat(form.redeem        || "0"),
      interest:       parseFloat(form.interest      || "0"),
      pawn:           parseFloat(form.pawn          || "0"),
      buyIn:          parseFloat(form.buyIn         || "0"),
      exchange:       parseFloat(form.exchange      || "0"),
      sellOut:        parseFloat(form.sellOut       || "0"),
      expenses:       parseFloat(form.expenses      || "0"),
      diamondBuyIn:   parseFloat(form.diamondBuyIn  || "0"),
      diamondSellOut: parseFloat(form.diamondSellOut|| "0"),
      platedGold:     parseFloat(form.platedGold    || "0"),
      buyInAmount:    parseFloat(form.buyInAmount   || "0"),
      sellOutAmount:  parseFloat(form.sellOutAmount || "0"),
      exchangeAmount: parseFloat(form.exchangeAmount|| "0"),
      transferIn:     parseFloat(form.transferIn    || "0"),
      transferOut:    parseFloat(form.transferOut   || "0"),
      openingCash:    numOrNull(form.openingCash || ""),
      countedCash:    numOrNull(form.countedCash || ""),
    };
    try {
      const url = editId
        ? `${API_BASE}/all-gold-transactions/update/${editId}`
        : `${API_BASE}/all-gold-transactions/create`;
      const res = await fetch(url, {
        method: editId ? "PUT" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!res.ok) { const e = await res.json(); throw new Error(e.detail || "บันทึกไม่สำเร็จ"); }
      clearForm();
      notify("บันทึกข้อมูลสำเร็จ", "success");
      setTimeout(() => navigate("/all-transactions-list"), 800);
    } catch (err) { notify((err as Error).message, "error"); }
  };

  const totalBuyInExchange = (parseFloat(form.buyIn || "0") + parseFloat(form.exchange || "0")).toFixed(2);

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
    <LocalizationProvider dateAdapter={AdapterDayjs} adapterLocale="th">
    <Box sx={{ bgcolor: G.bg, minHeight: '100vh', p: { xs: 1.5, sm: 3, md: 4 } }}>
      <Paper elevation={0} sx={{
        p: { xs: 2.5, sm: 3.5 }, borderRadius: 3, maxWidth: 820, mx: 'auto',
        bgcolor: G.paper, border: `1px solid ${G.border}`,
        boxShadow: '0 1px 0 rgba(27,23,19,.04),0 8px 24px -14px rgba(27,23,19,.14)',
      }}>
        <Box sx={{ mb: 3, pb: 2.5, borderBottom: `1px solid ${G.border}` }}>
          <Typography sx={{
            fontSize: 18, fontWeight: 600, color: G.text, letterSpacing: '-.01em',
            display: 'flex', alignItems: 'center', gap: 1,
            '&::before': { content: '""', width: 4, height: 20, bgcolor: G.accent, borderRadius: 1, display: 'inline-block' },
          }}>
            {editId ? "แก้ไข" : "บันทึก"}รายการธุรกรรมทอง
          </Typography>
          <Typography sx={{ color: G.textMuted, fontSize: 12.5, mt: 0.5, fontFamily: MONO }}>
            {new Date().toLocaleString("th-TH", { dateStyle: 'full', timeStyle: 'short' })}
          </Typography>
        </Box>

        <Grid container spacing={2.5}>
          <Grid item xs={12} sm={6}>
            <DatePicker
              label="วันที่"
              value={form.date ? dayjs(form.date) : null}
              onChange={(v) => setForm(f => ({ ...f, date: v ? v.format('YYYY-MM-DD') : '' }))}
              format="DD/MM/YYYY"
              slotProps={{
                textField: { fullWidth: true, sx: inputSx },
                popper: { sx: { '& .MuiPickersDay-root.Mui-selected': { bgcolor: G.accent } } },
              }}
            />
          </Grid>

          {FIELDS.map(f => (
            <Grid item xs={12} sm={6} key={f.name}>
              <TextField fullWidth label={`${f.label} (${f.unit})`} name={f.name}
                value={(form as any)[f.name]} onChange={handleChange}
                type="number" inputProps={{ min: 0 }} sx={inputSx} />
            </Grid>
          ))}

          <Grid item xs={12}>
            <Box sx={{ p: 2, borderRadius: 2, bgcolor: alpha(G.accent, 0.06), border: `1px solid ${alpha(G.accent, 0.2)}` }}>
              <Typography sx={{ fontSize: 13, color: G.textSub }}>ผลรวม ซื้อเข้า + เปลี่ยน</Typography>
              <Typography sx={{ fontSize: 20, fontWeight: 700, color: G.accent, fontFamily: MONO }}>
                {totalBuyInExchange} <Typography component="span" sx={{ fontSize: 13, color: G.textMuted }}>กรัม</Typography>
              </Typography>
            </Box>
          </Grid>

          {CASH_SECTIONS.map(sec => (
            <React.Fragment key={sec.title}>
              <Grid item xs={12}>
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5, mt: 1 }}>
                  <Typography sx={{ fontSize: 11, fontWeight: 700, color: G.textFaint, textTransform: 'uppercase', letterSpacing: '.1em', fontFamily: MONO, flexShrink: 0 }}>
                    {sec.title}
                  </Typography>
                  <Box sx={{ flex: 1, height: '1px', bgcolor: G.border }} />
                </Box>
              </Grid>
              {sec.fields.map(f => (
                <Grid item xs={12} sm={6} key={f.name}>
                  <TextField fullWidth label={f.label} name={f.name} helperText={f.help}
                    value={(form as any)[f.name] ?? ""} onChange={handleChange}
                    type="number" inputProps={{ min: 0 }} sx={inputSx} />
                </Grid>
              ))}
            </React.Fragment>
          ))}
          <Grid item xs={12}>
            <Typography sx={{ fontSize: 12, color: G.textMuted }}>
              * ยอดซื้อ/ขายทองแท่งดึงจากหน้า "ซื้อขายทองแท่ง" ให้อัตโนมัติ ไม่ต้องกรอกที่นี่
            </Typography>
          </Grid>

          <Grid item xs={12}>
            <Stack direction={{ xs: "column", sm: "row" }} spacing={1.5} justifyContent="flex-end">
              <Button variant="contained" onClick={handleSubmit}
                sx={{ borderRadius: '10px', bgcolor: G.accent, minHeight: 44, fontWeight: 600,
                  '&:hover': { bgcolor: alpha(G.accent, 0.85) } }}>
                {editId ? "อัปเดต" : "บันทึก"}
              </Button>
            </Stack>
          </Grid>
        </Grid>
      </Paper>

      <Snackbar open={snackbar.open} autoHideDuration={3000} onClose={handleClose}
        anchorOrigin={{ vertical: "bottom", horizontal: "center" }}>
        <Alert severity={snackbar.severity} onClose={handleClose}>{snackbar.message}</Alert>
      </Snackbar>
    </Box>
    </LocalizationProvider>
  );
}
