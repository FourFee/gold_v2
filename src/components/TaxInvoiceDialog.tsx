// src/components/TaxInvoiceDialog.tsx
// หน้าต่างออกใบกำกับภาษี จากบิลขายออก 1 บิล หรือหลายบิลรวมเป็นใบเดียว (ใช้ในหน้ารายการทองรูปพรรณ/ทองแท่ง)
import { useEffect, useState } from "react";
import {
  Alert, Autocomplete, Box, Button, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle,
  Grid, IconButton, InputAdornment, Stack, TextField, Typography, alpha,
} from "@mui/material";
import DeleteOutlineIcon from "@mui/icons-material/DeleteOutline";
import { useTheme } from "@mui/material/styles";
import { makeG } from "../utils/dashboardTokens";
import {
  createTaxCustomer, createTaxInvoice, openBlankWindow, previewTaxInvoice, rdLookup, searchTaxCustomers,
  taxInvoicePrintUrl, voidTaxInvoice,
  type RdResult, type TaxCustomer, type TaxEntity, type TaxInvoiceRef, type TaxPreview,
} from "../utils/taxInvoice";

export interface TaxBill {
  id: number;
  amount: number;
  weightGram: number;
  customerName: string;
}

interface Props {
  open: boolean;
  onClose: () => void;
  entity: TaxEntity;
  bills: TaxBill[];                  // 1 บิล หรือหลายบิล (ลูกค้าได้ใบเสร็จแยก แต่ขอใบกำกับรวม 1 ใบ)
  existing?: TaxInvoiceRef;          // เปิดจากปุ่มของบิลที่ออกใบกำกับไปแล้ว → พิมพ์ซ้ำ / ยกเลิก
  onChanged: () => void;             // ออกใบ/ยกเลิกแล้ว → ให้หน้ารายการโหลดสถานะใหม่
  notify: (msg: string, severity: "success" | "error" | "info" | "warning") => void;
}

const MONO = '"JetBrains Mono", ui-monospace, monospace';
const fmt = (n: number) => n.toLocaleString("th-TH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmtTaxId = (t: string) => t.length === 13 ? `${t[0]}-${t.slice(1, 5)}-${t.slice(5, 10)}-${t.slice(10, 12)}-${t[12]}` : t;
const branchText = (b: string) => (b || "00000") === "00000" ? "สำนักงานใหญ่" : `สาขาที่ ${b}`;
const EMPTY_NEW = { name: "", tax_id: "", branch: "00000", address: "", phone: "" };
const num = (v: string) => parseFloat(String(v).replace(/,/g, "")) || 0;
const r2 = (n: number) => Math.round(n * 100) / 100;

type LineForm = { description: string; weight: string; amount: string };
type BillForm = { labor: string; lines: LineForm[] };

export default function TaxInvoiceDialog({ open, onClose, entity, bills, existing, onChanged, notify }: Props) {
  const theme = useTheme();
  const G = makeG(theme);
  const isOrnament = entity === "ornament_gold";
  const label = isOrnament ? "ทองรูปพรรณ 96.5%" : "ทองคำแท่ง 96.5%";
  const multi = bills.length > 1;

  const [customer, setCustomer] = useState<TaxCustomer | null>(null);
  const [options, setOptions] = useState<TaxCustomer[]>([]);
  const [query, setQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [newMode, setNewMode] = useState(false);
  const [newCust, setNewCust] = useState(EMPTY_NEW);
  const [rdBusy, setRdBusy] = useState(false);
  const [rdMsg, setRdMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [rdChoices, setRdChoices] = useState<RdResult[]>([]);   // มีหลายสาขา → ให้เลือก
  const [buyback, setBuyback] = useState("");
  const [forms, setForms] = useState<BillForm[]>([]);   // ช่องกรอกของแต่ละบิล (ค่าแรง + แยกรายการ)
  const [preview, setPreview] = useState<TaxPreview | null>(null);
  const [previewErr, setPreviewErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [voidMode, setVoidMode] = useState(false);
  const [voidReason, setVoidReason] = useState("");

  // เปิดใหม่ทุกครั้งเริ่มฟอร์มใหม่
  useEffect(() => {
    if (!open || bills.length === 0) return;
    setCustomer(null); setQuery(""); setNewMode(false); setNewCust(EMPTY_NEW); setBuyback("");
    setRdMsg(null); setRdChoices([]);
    setForms(bills.map(b => ({
      labor: "",
      lines: [{ description: label, weight: b.weightGram ? String(b.weightGram) : "", amount: String(b.amount) }],
    })));
    setPreview(null); setPreviewErr(""); setVoidMode(false); setVoidReason("");
  }, [open, bills, label]);

  // ค้นลูกค้า (หน่วง 300ms)
  useEffect(() => {
    if (!open || existing) return;
    setSearching(true);
    const t = setTimeout(() => {
      searchTaxCustomers(query).then(setOptions).catch(() => setOptions([])).finally(() => setSearching(false));
    }, 300);
    return () => clearTimeout(t);
  }, [query, open, existing]);

  // ── ตรวจยอดของแต่ละบิล: รวมทุกรายการต้องเท่ากับบิล (ทองแท่ง: ยอดบิลหักค่าแรง) ──
  const checks = bills.map((b, i) => {
    const f = forms[i] ?? { labor: "", lines: [] };
    const laborNum = isOrnament ? 0 : num(f.labor);
    const goldTarget = r2(b.amount - laborNum);
    const sumW = r2(f.lines.reduce((t, l) => t + num(l.weight), 0));
    const sumA = r2(f.lines.reduce((t, l) => t + num(l.amount), 0));
    const filled = f.lines.length > 0 && f.lines.every(l => l.description.trim() && num(l.weight) > 0 && num(l.amount) > 0);
    const wOk = b.weightGram > 0 ? Math.abs(sumW - r2(b.weightGram)) < 0.005 : sumW > 0;
    const aOk = Math.abs(sumA - goldTarget) < 0.005;
    return { laborNum, goldTarget, sumW, sumA, wOk, aOk, valid: filled && wOk && aOk && laborNum < b.amount };
  });
  const allValid = forms.length === bills.length && checks.every(c => c.valid);
  const billsPayload = bills.map((b, i) => ({
    entity_id: b.id,
    labor_fee: isOrnament ? null : checks[i]?.laborNum ?? 0,
    lines: (forms[i]?.lines ?? []).map(l => ({ description: l.description.trim(), weight_gram: num(l.weight), amount: num(l.amount) })),
  }));
  const payloadKey = JSON.stringify(billsPayload);

  const setForm = (i: number, patch: Partial<BillForm>) => setForms(fs => fs.map((f, k) => k === i ? { ...f, ...patch } : f));
  const setLine = (bi: number, li: number, patch: Partial<LineForm>) =>
    setForms(fs => fs.map((f, k) => k !== bi ? f : { ...f, lines: f.lines.map((l, j) => j === li ? { ...l, ...patch } : l) }));
  const addLine = (bi: number) =>
    setForms(fs => fs.map((f, k) => k !== bi ? f : { ...f, lines: [...f.lines, { description: label, weight: "", amount: "" }] }));
  const removeLine = (bi: number, li: number) =>
    setForms(fs => fs.map((f, k) => k !== bi ? f : { ...f, lines: f.lines.filter((_, j) => j !== li) }));
  const handleLabor = (bi: number, v: string) => {
    const f = forms[bi];
    // รายการเดียว → ยอดทองปรับตามค่าแรงให้อัตโนมัติ
    if (f && f.lines.length === 1) {
      setForm(bi, { labor: v, lines: [{ ...f.lines[0], amount: String(r2(bills[bi].amount - num(v))) }] });
    } else setForm(bi, { labor: v });
  };

  // คำนวณ VAT ให้ดูก่อน (หน่วง 300ms)
  useEffect(() => {
    if (!open || bills.length === 0 || existing) return;
    const bb = num(buyback);
    if (!allValid || (isOrnament && !(bb > 0))) { setPreview(null); setPreviewErr(""); return; }
    const t = setTimeout(() => {
      previewTaxInvoice({ entity, bills: JSON.parse(payloadKey), buyback_price_per_baht: isOrnament ? bb : null })
        .then(p => { setPreview(p); setPreviewErr(""); })
        .catch(e => { setPreview(null); setPreviewErr((e as Error).message); });
    }, 300);
    return () => clearTimeout(t);
  }, [open, bills, existing, entity, isOrnament, payloadKey, allValid, buyback]);

  // 🏛️ ดึงชื่อ/ที่อยู่จากกรมสรรพากรด้วยเลขผู้เสียภาษี
  const applyRd = (r: RdResult) => {
    setNewCust(c => ({ ...c, tax_id: r.tax_id, name: r.name, branch: r.branch, address: r.address }));
    setRdChoices([]);
    setRdMsg({ ok: true, text: `ดึงข้อมูลแล้ว · ${branchText(r.branch)}${r.branch_name ? ` (${r.branch_name})` : ""} — ตรวจอีกครั้งก่อนบันทึก` });
  };
  const handleRdLookup = async (raw?: string) => {
    const tid = (raw ?? newCust.tax_id).replace(/\D/g, "");
    if (tid.length !== 13) return;
    setRdBusy(true); setRdMsg(null); setRdChoices([]);
    try {
      const rows = await rdLookup(tid);
      if (rows.length === 1) applyRd(rows[0]);
      else { setRdChoices(rows); setRdMsg({ ok: true, text: `พบ ${rows.length} สาขา — เลือกสาขาที่ขอใบกำกับ` }); }
    } catch (e) { setRdMsg({ ok: false, text: (e as Error).message }); }
    finally { setRdBusy(false); }
  };

  const handleSaveCustomer = async () => {
    setBusy(true);
    try {
      const c = await createTaxCustomer({ ...newCust, tax_id: newCust.tax_id.replace(/\D/g, "") });
      setCustomer(c); setOptions(o => [c, ...o]); setNewMode(false); setNewCust(EMPTY_NEW);
      notify(`เพิ่มลูกค้า ${c.name} แล้ว`, "success");
    } catch (e) { notify((e as Error).message, "error"); }
    finally { setBusy(false); }
  };

  const handleIssue = async () => {
    if (!customer || !preview) return;
    const win = openBlankWindow();
    setBusy(true);
    try {
      const inv = await createTaxInvoice({
        entity, bills: billsPayload, customer_id: customer.id,
        buyback_price_per_baht: isOrnament ? num(buyback) : null,
      });
      if (win) win.location.href = taxInvoicePrintUrl(inv.id);
      else window.open(taxInvoicePrintUrl(inv.id), "_blank");
      notify(`ออกใบกำกับภาษีเลขที่ ${inv.number} แล้ว`, "success");
      onChanged(); onClose();
    } catch (e) {
      win?.close();
      notify((e as Error).message, "error");
    } finally { setBusy(false); }
  };

  const handleVoid = async () => {
    if (!existing || !voidReason.trim()) return;
    setBusy(true);
    try {
      await voidTaxInvoice(existing.id, voidReason.trim());
      notify(`ยกเลิกใบกำกับภาษีเลขที่ ${existing.number} แล้ว — ออกใบใหม่ได้`, "success");
      onChanged(); onClose();
    } catch (e) { notify((e as Error).message, "error"); }
    finally { setBusy(false); }
  };

  const paperSx = { borderRadius: '14px', bgcolor: G.paper, border: `1px solid ${G.border}` };
  const sectionSx = { p: 1.75, borderRadius: '10px', border: `1px solid ${G.border}`, bgcolor: G.surface };
  const head = (t: string) => <Typography sx={{ fontSize: 13, fontWeight: 600, color: G.textSub, mb: 1, mt: 1 }}>{t}</Typography>;
  const row = (lbl: string, value: string, strong = false) => (
    <Stack direction="row" justifyContent="space-between" sx={{ py: 0.4 }}>
      <Typography sx={{ fontSize: 13.5, color: strong ? G.text : G.textSub, fontWeight: strong ? 600 : 400 }}>{lbl}</Typography>
      <Typography sx={{ fontFamily: MONO, fontSize: 13.5, color: strong ? G.accent : G.text, fontWeight: strong ? 700 : 500 }}>{value}</Typography>
    </Stack>
  );

  if (bills.length === 0) return null;

  // ── ออกใบไปแล้ว: พิมพ์ซ้ำ / ยกเลิก ──
  if (existing) {
    return (
      <Dialog open={open} onClose={onClose} maxWidth="xs" fullWidth PaperProps={{ sx: paperSx }}>
        <DialogTitle sx={{ color: G.text, fontWeight: 600 }}>ใบกำกับภาษีเลขที่ {existing.number}</DialogTitle>
        <DialogContent>
          <Typography sx={{ color: G.textSub, fontSize: 14, mb: 2 }}>
            บิลนี้อยู่ในใบกำกับภาษีแล้ว ถ้าข้อมูลผิดให้ยกเลิกใบนี้แล้วออกใบใหม่ (ใบที่ยกเลิกจะเก็บไว้ ไม่ถูกลบ
            และถ้าใบนี้รวมหลายบิล ทุกบิลในใบจะกลับมาออกใบใหม่ได้)
          </Typography>
          {voidMode && (
            <TextField fullWidth autoFocus size="small" label="เหตุผลที่ยกเลิก" value={voidReason}
              onChange={e => setVoidReason(e.target.value)} placeholder="เช่น ชื่อลูกค้าผิด, ที่อยู่ผิด" />
          )}
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2, gap: 1 }}>
          {!voidMode ? (<>
            <Button onClick={() => setVoidMode(true)} sx={{ color: G.danger, mr: "auto" }}>ยกเลิกใบนี้</Button>
            <Button onClick={onClose} sx={{ color: G.textSub }}>ปิด</Button>
            <Button variant="contained" onClick={() => window.open(taxInvoicePrintUrl(existing.id), "_blank")}
              sx={{ bgcolor: G.accent, borderRadius: "8px", "&:hover": { bgcolor: alpha(G.accent, 0.85) } }}>พิมพ์ซ้ำ</Button>
          </>) : (<>
            <Button onClick={() => setVoidMode(false)} sx={{ color: G.textSub }}>ย้อนกลับ</Button>
            <Button variant="contained" disabled={!voidReason.trim() || busy} onClick={handleVoid}
              sx={{ bgcolor: G.danger, borderRadius: "8px", "&:hover": { bgcolor: alpha(G.danger, 0.85) } }}>
              {busy ? <CircularProgress size={18} sx={{ color: "#fff" }} /> : "ยืนยันยกเลิก"}
            </Button>
          </>)}
        </DialogActions>
      </Dialog>
    );
  }

  // ── ออกใบใหม่ ──
  const totalAmount = bills.reduce((t, b) => t + b.amount, 0);
  const canIssue = !!customer && !!preview && !busy && (preview.already_invoiced?.length ?? 0) === 0;
  return (
    <Dialog open={open} onClose={onClose} maxWidth="sm" fullWidth PaperProps={{ sx: paperSx }}>
      <DialogTitle sx={{ color: G.text, fontWeight: 600, pb: 0.5 }}>
        ออกใบกำกับภาษี{multi ? ` (รวม ${bills.length} บิล)` : ""}
      </DialogTitle>
      <DialogContent>
        <Typography sx={{ color: G.textMuted, fontSize: 13, mb: 2 }}>
          {multi
            ? `บิล ${bills.map(b => `#${b.id}`).join(", ")} · รวม ${fmt(totalAmount)} บาท`
            : `บิล #${bills[0].id} · ${bills[0].customerName || "-"} · ${fmt(bills[0].amount)} บาท`}
        </Typography>

        {/* 1. ลูกค้า */}
        {head("1. ลูกค้าที่ขอใบกำกับ")}
        {!newMode ? (
          <Stack direction="row" spacing={1} alignItems="flex-start" mb={1}>
            <Autocomplete
              fullWidth size="small" options={options} value={customer} loading={searching}
              onChange={(_, v) => setCustomer(v)} onInputChange={(_, v, reason) => reason === "input" && setQuery(v)}
              getOptionLabel={o => o.name} isOptionEqualToValue={(a, b) => a.id === b.id} filterOptions={x => x}
              noOptionsText={query ? "ไม่พบ — กดเพิ่มลูกค้าใหม่" : "ยังไม่มีลูกค้า"}
              renderOption={(props, o) => (
                <li {...props} key={o.id}>
                  <Box>
                    <Typography sx={{ fontSize: 14 }}>{o.name}</Typography>
                    <Typography sx={{ fontSize: 12, color: G.textMuted }}>{fmtTaxId(o.tax_id)} · {branchText(o.branch)}</Typography>
                  </Box>
                </li>
              )}
              renderInput={p => <TextField {...p} label="ค้นจากชื่อบริษัท หรือเลขผู้เสียภาษี" autoFocus />}
            />
            <Button onClick={() => setNewMode(true)} sx={{ whiteSpace: "nowrap", color: G.accent, minHeight: 40 }}>+ ลูกค้าใหม่</Button>
          </Stack>
        ) : (
          <Box sx={{ ...sectionSx, mb: 1 }}>
            <Grid container spacing={1.25}>
              <Grid item xs={12}>
                <Stack direction="row" spacing={1} alignItems="flex-start">
                  <TextField fullWidth size="small" autoFocus label="เลขประจำตัวผู้เสียภาษี 13 หลัก" value={newCust.tax_id}
                    inputProps={{ inputMode: "numeric" }}
                    helperText="ใส่ครบ 13 หลัก ระบบดึงชื่อ/ที่อยู่จากกรมสรรพากรให้ (เฉพาะผู้จด VAT)"
                    onChange={e => {
                      const v = e.target.value;
                      setNewCust({ ...newCust, tax_id: v });
                      if (v.replace(/\D/g, "").length === 13) handleRdLookup(v);
                    }} />
                  <Button onClick={() => handleRdLookup()} disabled={rdBusy || newCust.tax_id.replace(/\D/g, "").length !== 13}
                    sx={{ whiteSpace: "nowrap", color: G.accent, minHeight: 40 }}>
                    {rdBusy ? <CircularProgress size={16} /> : "ดึงข้อมูล"}
                  </Button>
                </Stack>
                {rdMsg && (
                  <Typography sx={{ fontSize: 12.5, mt: 0.5, color: rdMsg.ok ? G.success : G.warning }}>{rdMsg.text}</Typography>
                )}
                {rdChoices.length > 0 && (
                  <Stack spacing={0.5} mt={0.75}>
                    {rdChoices.map(r => (
                      <Button key={r.branch} size="small" onClick={() => applyRd(r)} variant="outlined"
                        sx={{ justifyContent: "flex-start", textAlign: "left", color: G.text, borderColor: G.border, textTransform: "none" }}>
                        <Box>
                          <Typography sx={{ fontSize: 13, fontWeight: 600 }}>
                            {branchText(r.branch)}{r.branch_name ? ` · ${r.branch_name}` : ""}
                          </Typography>
                          <Typography sx={{ fontSize: 12, color: G.textMuted }}>{r.address}</Typography>
                        </Box>
                      </Button>
                    ))}
                  </Stack>
                )}
              </Grid>
              <Grid item xs={8}><TextField fullWidth size="small" label="ชื่อบริษัท / ชื่อลูกค้า" value={newCust.name}
                onChange={e => setNewCust({ ...newCust, name: e.target.value })} /></Grid>
              <Grid item xs={4}><TextField fullWidth size="small" label="สาขา" value={newCust.branch}
                onChange={e => setNewCust({ ...newCust, branch: e.target.value })} helperText="00000 = สนญ." /></Grid>
              <Grid item xs={12}><TextField fullWidth size="small" multiline minRows={2} label="ที่อยู่" value={newCust.address}
                onChange={e => setNewCust({ ...newCust, address: e.target.value })} /></Grid>
              <Grid item xs={12}><TextField fullWidth size="small" label="โทรศัพท์ (ไม่บังคับ)" value={newCust.phone}
                onChange={e => setNewCust({ ...newCust, phone: e.target.value })} /></Grid>
            </Grid>
            <Stack direction="row" justifyContent="flex-end" spacing={1} mt={1.25}>
              <Button size="small" onClick={() => setNewMode(false)} sx={{ color: G.textSub }}>ยกเลิก</Button>
              <Button size="small" variant="contained" onClick={handleSaveCustomer}
                disabled={busy || !newCust.name.trim() || !newCust.address.trim() || newCust.tax_id.replace(/\D/g, "").length !== 13}
                sx={{ bgcolor: G.accent, "&:hover": { bgcolor: alpha(G.accent, 0.85) } }}>บันทึกลูกค้า</Button>
            </Stack>
          </Box>
        )}
        {customer && !newMode && (
          <Box sx={{ ...sectionSx, mb: 2 }}>
            <Typography sx={{ fontSize: 14, fontWeight: 600, color: G.text }}>{customer.name}</Typography>
            <Typography sx={{ fontSize: 12.5, color: G.textSub }}>{customer.address}</Typography>
            <Typography sx={{ fontSize: 12.5, color: G.textMuted }}>
              เลขผู้เสียภาษี {fmtTaxId(customer.tax_id)} · {branchText(customer.branch)}
            </Typography>
          </Box>
        )}

        {/* 2. ราคารับซื้อคืน (รูปพรรณ ใช้ทั้งใบ) */}
        {isOrnament && (<>
          {head("2. ราคารับซื้อคืน")}
          <TextField fullWidth size="small" sx={{ mb: 1.5 }}
            label="ราคารับซื้อคืนฐานภาษี (สมาคม ทองรูปพรรณรับซื้อ วันที่ขาย)" value={buyback}
            onChange={e => setBuyback(e.target.value)}
            InputProps={{ endAdornment: <InputAdornment position="end">บาท/บาททอง</InputAdornment> }} inputProps={{ inputMode: "decimal" }} />
        </>)}

        {/* 3. รายการ แยกตามบิล */}
        {head(`${isOrnament ? 3 : 2}. รายการในใบกำกับ`)}
        <Stack spacing={1.5} mb={1.5}>
          {bills.map((b, bi) => {
            const f = forms[bi];
            const ck = checks[bi];
            if (!f || !ck) return null;
            return (
              <Box key={b.id} sx={multi ? sectionSx : undefined}>
                {multi && (
                  <Typography sx={{ fontSize: 13, fontWeight: 600, color: G.text, mb: 1 }}>
                    บิล #{b.id} · {b.customerName || "-"} · {fmt(b.amount)} บาท
                  </Typography>
                )}
                {!isOrnament && (
                  <TextField fullWidth size="small" sx={{ mb: 1 }} label="ค่าแรง (รวมอยู่ในยอดบิลแล้ว)" value={f.labor}
                    onChange={e => handleLabor(bi, e.target.value)} placeholder="0" helperText="ไม่มีค่าแรง เว้นว่าง"
                    InputProps={{ endAdornment: <InputAdornment position="end">บาท</InputAdornment> }} inputProps={{ inputMode: "decimal" }} />
                )}
                <Stack spacing={1}>
                  {f.lines.map((l, li) => (
                    <Stack key={li} direction="row" spacing={1} alignItems="center">
                      <TextField size="small" label="รายการ" value={l.description} sx={{ flex: 2.2 }}
                        onChange={e => setLine(bi, li, { description: e.target.value })} placeholder="เช่น แหวนทอง 96.5%" />
                      <TextField size="small" label="กรัม" value={l.weight} sx={{ flex: 1 }} inputProps={{ inputMode: "decimal" }}
                        onChange={e => setLine(bi, li, { weight: e.target.value })} />
                      <TextField size="small" label="บาท" value={l.amount} sx={{ flex: 1.3 }} inputProps={{ inputMode: "decimal" }}
                        onChange={e => setLine(bi, li, { amount: e.target.value })} />
                      <IconButton size="small" onClick={() => removeLine(bi, li)} disabled={f.lines.length === 1} sx={{ color: G.textMuted }}>
                        <DeleteOutlineIcon sx={{ fontSize: 18 }} />
                      </IconButton>
                    </Stack>
                  ))}
                </Stack>
                <Stack direction="row" justifyContent="space-between" alignItems="center" sx={{ px: 0.5, mt: 0.75 }}>
                  <Button size="small" onClick={() => addLine(bi)} disabled={f.lines.length >= 10}
                    sx={{ color: G.accent, minWidth: 0, px: 0.5 }}>+ แยกรายการ</Button>
                  <Typography sx={{ fontSize: 12.5, color: ck.wOk ? G.success : G.danger }}>
                    {fmt(ck.sumW)} ก. {ck.wOk ? "✓" : `≠ บิล ${fmt(b.weightGram)}`}
                  </Typography>
                  <Typography sx={{ fontSize: 12.5, color: ck.aOk ? G.success : G.danger }}>
                    {fmt(ck.sumA)} {ck.aOk ? "✓" : `≠ ${ck.laborNum ? "บิลหักค่าแรง" : "บิล"} ${fmt(ck.goldTarget)}`}
                  </Typography>
                </Stack>
              </Box>
            );
          })}
        </Stack>

        {previewErr && <Alert severity="error" sx={{ mb: 1 }}>{previewErr}</Alert>}
        {preview && (preview.already_invoiced?.length ?? 0) > 0 && (
          <Alert severity="warning" sx={{ mb: 1 }}>ออกใบกำกับไปแล้ว: {preview.already_invoiced.join(", ")}</Alert>
        )}
        {preview && (
          <Box sx={sectionSx}>
            {row(preview.vat_exempt && !preview.labor_fee ? "ราคาขายรวม" : "ราคาขายรวม (รวม VAT แล้ว)", fmt(preview.total_amount))}
            {!preview.vat_exempt && row("หัก ราคารับซื้อคืนฐานภาษี", fmt(preview.buyback_value))}
            {!preview.vat_exempt && row("ส่วนต่างก่อน VAT", fmt(preview.margin_ex_vat))}
            {preview.labor_fee > 0 && row("ทองคำแท่ง (ยกเว้น VAT)", fmt(preview.gold_amount))}
            {preview.labor_fee > 0 && row("ค่าแรง ก่อน VAT", fmt(preview.labor_ex_vat))}
            {row(preview.labor_fee > 0 ? "VAT 7% ของค่าแรง (รวมอยู่ในราคาแล้ว)"
                : preview.vat_exempt ? "VAT (ทองคำแท่ง ยกเว้น)" : "VAT 7% (รวมอยู่ในราคาแล้ว)", fmt(preview.vat_amount), true)}
            <Typography sx={{ fontSize: 12, color: G.textMuted, mt: 0.75 }}>
              ({preview.amount_text}) · {preview.lines.length} บรรทัด · จะได้เลขที่ {preview.next_number}
            </Typography>
          </Box>
        )}
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2, gap: 1 }}>
        <Button onClick={onClose} sx={{ color: G.textSub, border: `1px solid ${G.border}`, borderRadius: "8px" }}>ยกเลิก</Button>
        <Button variant="contained" disabled={!canIssue} onClick={handleIssue}
          sx={{ bgcolor: G.accent, borderRadius: "8px", fontWeight: 600, "&:hover": { bgcolor: alpha(G.accent, 0.85) } }}>
          {busy ? <CircularProgress size={18} sx={{ color: "#fff" }} /> : "ออกใบกำกับ + พิมพ์"}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
