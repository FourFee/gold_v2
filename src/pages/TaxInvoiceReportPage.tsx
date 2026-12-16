// path: gold/src/pages/TaxInvoiceReportPage.tsx
// 🧾 รายงานภาษีขายรายเดือน (ใช้ประกอบการยื่น ภ.พ.30) — backend: GET /tax-invoice/report
import { useEffect, useState, useCallback } from "react";
import {
  Box, Paper, Typography, Table, TableHead, TableRow, TableCell, TableBody,
  Button, Grid, MenuItem, TextField, Chip, Skeleton, Snackbar, Alert, alpha,
} from "@mui/material";
import { Print, ChevronLeft, ChevronRight } from "@mui/icons-material";
import { useTheme } from "@mui/material/styles";
import dayjs from "dayjs";
import utc from "dayjs/plugin/utc";

import { API_BASE } from "../config";
import { useNotify } from "../hooks/useNotify";
import { makeG } from "../utils/dashboardTokens";

dayjs.extend(utc);

const MONO = '"JetBrains Mono", ui-monospace, monospace';
const MONTHS = ["มกราคม","กุมภาพันธ์","มีนาคม","เมษายน","พฤษภาคม","มิถุนายน",
                "กรกฎาคม","สิงหาคม","กันยายน","ตุลาคม","พฤศจิกายน","ธันวาคม"];

interface ReportRow {
  id: number; number: string; seq: number; date: string; status: "issued" | "void";
  void_reason: string; entity: "ornament_gold" | "bar_gold";
  customer_name: string; customer_tax_id?: string; customer_branch?: string;
  weight_gram: number; total_amount: number; vat_amount: number; vat_exempt: boolean; labor_fee: number;
}
interface Report {
  year_be: number; month: number; rows: ReportRow[];
  count_issued: number; count_void: number;
  total_amount: number; vat_amount: number; exempt_amount: number;
}

const money = (n: number) => n.toLocaleString("th-TH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const thDate = (d: string) => { const x = dayjs.utc(d).local(); return `${x.format("DD/MM")}/${x.year() + 543}`; };
const esc = (s: string) => s.replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));

export default function TaxInvoiceReportPage() {
  const theme = useTheme();
  const G = makeG(theme);
  const { snackbar, notify, handleClose } = useNotify();

  const now = dayjs();
  const [yearBe, setYearBe] = useState(now.year() + 543);
  const [month, setMonth]   = useState(now.month() + 1);
  const [data, setData]     = useState<Report | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await fetch(`${API_BASE}/tax-invoice/report?year_be=${yearBe}&month=${month}`);
      if (!r.ok) throw new Error();
      setData(await r.json());
    } catch {
      notify("โหลดรายงานภาษีขายไม่สำเร็จ", "error");
      setData(null);
    } finally {
      setLoading(false);
    }
  }, [yearBe, month, notify]);

  useEffect(() => { load(); }, [load]);

  const shift = (d: -1 | 1) => {
    let m = month + d, y = yearBe;
    if (m < 1) { m = 12; y -= 1; }
    if (m > 12) { m = 1; y += 1; }
    setMonth(m); setYearBe(y);
  };

  // ยอดที่ต้องเสีย VAT (รวม VAT) = ยอดขายรวม − ยอดยกเว้น (ทองแท่งส่วนที่ไม่ใช่ค่าแรง)
  const taxable = data ? data.total_amount - data.exempt_amount : 0;

  const print = () => {
    if (!data) return;
    const rows = data.rows.map((r, i) => `<tr class="${r.status === "void" ? "void" : ""}">
      <td>${i + 1}</td><td>${thDate(r.date)}</td><td>${esc(r.number)}</td>
      <td>${esc(r.customer_name)}${r.status === "void" ? ` <b>(ยกเลิก: ${esc(r.void_reason || "")})</b>` : ""}</td>
      <td>${esc(r.customer_tax_id || "")}</td><td>${esc(r.customer_branch || "")}</td>
      <td class="n">${r.status === "void" ? "-" : money(r.total_amount)}</td>
      <td class="n">${r.status === "void" ? "-" : money(r.vat_amount)}</td>
      <td>${r.entity === "bar_gold" ? (r.vat_exempt ? "ทองแท่ง (ยกเว้น)" : "ทองแท่ง + ค่าแรง") : "ทองรูปพรรณ"}</td></tr>`).join("");
    const w = window.open("", "_blank");
    if (!w) { notify("เบราว์เซอร์บล็อกหน้าต่างพิมพ์ — อนุญาต popup ก่อน", "warning"); return; }
    w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>รายงานภาษีขาย ${MONTHS[month - 1]} ${yearBe}</title>
      <style>body{font-family:'Sarabun',sans-serif;font-size:13px;margin:24px}h2{margin:0 0 4px;font-size:18px}
      table{border-collapse:collapse;width:100%;margin-top:12px}th,td{border:1px solid #999;padding:4px 6px}
      th{background:#eee}.n{text-align:right;font-family:monospace}.void td{color:#999}
      tfoot td{font-weight:bold}@page{size:A4 landscape;margin:12mm}</style></head><body>
      <h2>รายงานภาษีขาย</h2>
      <div>เดือนภาษี ${MONTHS[month - 1]} พ.ศ. ${yearBe}</div>
      <table><thead><tr><th>ลำดับ</th><th>วันที่</th><th>เลขที่</th><th>ชื่อผู้ซื้อ</th><th>เลขประจำตัวผู้เสียภาษี</th><th>สาขา</th>
      <th>ยอดขายรวม VAT</th><th>ภาษีมูลค่าเพิ่ม</th><th>ประเภท</th></tr></thead><tbody>${rows}</tbody>
      <tfoot><tr><td colspan="6">รวม ${data.count_issued} ใบ (ยกเลิก ${data.count_void} ใบ)</td>
      <td class="n">${money(data.total_amount)}</td><td class="n">${money(data.vat_amount)}</td><td></td></tr></tfoot></table>
      <p>ยอดยกเว้น VAT (ทองแท่ง): ${money(data.exempt_amount)} บาท · ยอดที่มี VAT: ${money(taxable)} บาท</p>
      <script>window.onload=()=>window.print()</script></body></html>`);
    w.document.close();
  };

  const paperSx = { border: `1px solid ${G.border}`, bgcolor: G.paper, borderRadius: '14px', boxShadow: "none" };
  const thSx = { fontSize: 12, fontWeight: 600, color: G.textMuted, bgcolor: alpha(G.accent, 0.04), borderColor: G.border, py: 1.25, px: 2, whiteSpace: "nowrap" as const };
  const years = Array.from({ length: 5 }, (_, i) => now.year() + 543 - i);

  return (
    <Box sx={{ p: { xs: 2, md: 3 }, maxWidth: 1400, mx: "auto" }}>
      <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 2, mb: 3 }}>
        <Box>
          <Typography sx={{ fontSize: 22, fontWeight: 600, color: G.text }}>รายงานภาษีขาย</Typography>
          <Typography sx={{ fontSize: 13, color: G.textMuted }}>ใบกำกับภาษีที่ออกในเดือน เรียงตามเลขที่ · ใช้ประกอบการยื่น ภ.พ.30</Typography>
        </Box>
        <Box sx={{ display: "flex", alignItems: "center", gap: 1, flexWrap: "wrap", width: { xs: "100%", sm: "auto" } }}>
          <Button size="small" onClick={() => shift(-1)} sx={{ minWidth: 36, color: G.textSub }}><ChevronLeft /></Button>
          <TextField select size="small" value={month} onChange={e => setMonth(Number(e.target.value))} sx={{ width: { xs: "auto", sm: 140 }, flex: { xs: 1, sm: "none" }, minWidth: 0 }}>
            {MONTHS.map((m, i) => <MenuItem key={m} value={i + 1}>{m}</MenuItem>)}
          </TextField>
          <TextField select size="small" value={yearBe} onChange={e => setYearBe(Number(e.target.value))} sx={{ width: { xs: 88, sm: 100 } }}>
            {years.map(y => <MenuItem key={y} value={y}>{y}</MenuItem>)}
          </TextField>
          <Button size="small" onClick={() => shift(1)} sx={{ minWidth: 36, color: G.textSub }}><ChevronRight /></Button>
          <Button variant="contained" startIcon={<Print />} onClick={print} disabled={!data || data.rows.length === 0}
            sx={{ ml: { xs: 0, sm: 1 }, width: { xs: "100%", sm: "auto" }, minHeight: { xs: 44, sm: "auto" },
              bgcolor: G.accent, borderRadius: "10px", boxShadow: "none" }}>
            พิมพ์รายงาน
          </Button>
        </Box>
      </Box>

      <Grid container spacing={2} sx={{ mb: 3 }}>
        {[
          { label: "ใบกำกับที่ออก", val: data ? `${data.count_issued} ใบ` : "-", sub: data?.count_void ? `ยกเลิก ${data.count_void} ใบ (ไม่นับยอด)` : "ไม่มีใบยกเลิก", color: G.text },
          { label: "ยอดขายรวม (รวม VAT)", val: data ? `฿${money(data.total_amount)}` : "-", sub: "ทุกใบที่ไม่ยกเลิก", color: G.text },
          { label: "ยอดยกเว้น VAT", val: data ? `฿${money(data.exempt_amount)}` : "-", sub: `ยอดที่มี VAT ฿${money(taxable)}`, color: G.textSub },
          { label: "ภาษีขาย (VAT)", val: data ? `฿${money(data.vat_amount)}` : "-", sub: "ยอดที่ต้องนำส่ง (ก่อนหักภาษีซื้อ)", color: G.accent },
        ].map(c => (
          <Grid item xs={6} md={3} key={c.label}>
            <Paper sx={{ ...paperSx, p: { xs: 1.5, sm: 2.25 }, height: "100%" }}>
              <Typography sx={{ fontSize: 12.5, color: G.textMuted, fontWeight: 600 }}>{c.label}</Typography>
              <Typography sx={{ fontFamily: MONO, fontSize: { xs: 16, sm: 22 }, fontWeight: 700, color: c.color, mt: 0.5, overflowWrap: "anywhere" }}>
                {loading ? <Skeleton width={120} /> : c.val}
              </Typography>
              <Typography sx={{ fontSize: 12, color: G.textFaint, mt: 0.5 }}>{c.sub}</Typography>
            </Paper>
          </Grid>
        ))}
      </Grid>

      <Paper sx={{ ...paperSx, overflow: "hidden" }}>
        <Box sx={{ overflowX: "auto" }}>
          <Table sx={{ minWidth: 900 }}>
            <TableHead>
              <TableRow>
                {["ลำดับ", "วันที่", "เลขที่", "ชื่อผู้ซื้อ", "เลขผู้เสียภาษี", "สาขา", "ยอดขายรวม VAT", "VAT", "ประเภท"].map((h, i) => (
                  <TableCell key={h} sx={thSx} align={i >= 6 && i <= 7 ? "right" : "left"}>{h}</TableCell>
                ))}
              </TableRow>
            </TableHead>
            <TableBody>
              {loading ? (
                <TableRow><TableCell colSpan={9}><Skeleton height={40} /></TableCell></TableRow>
              ) : !data || data.rows.length === 0 ? (
                <TableRow><TableCell colSpan={9} align="center" sx={{ py: 6, color: G.textMuted }}>
                  ไม่มีใบกำกับภาษีใน{MONTHS[month - 1]} {yearBe}
                </TableCell></TableRow>
              ) : data.rows.map((r, i) => {
                const v = r.status === "void";
                const cell = { borderColor: G.border, px: 2, py: 1.1, fontSize: 13, color: v ? G.textFaint : G.text };
                return (
                  <TableRow key={r.id} sx={{ bgcolor: i % 2 ? alpha(G.accent, 0.03) : "transparent" }}>
                    <TableCell sx={cell}>{i + 1}</TableCell>
                    <TableCell sx={{ ...cell, fontFamily: MONO }}>{thDate(r.date)}</TableCell>
                    <TableCell sx={{ ...cell, fontFamily: MONO, fontWeight: 600 }}>{r.number}</TableCell>
                    <TableCell sx={cell}>
                      {r.customer_name}
                      {v && <Typography sx={{ fontSize: 11, color: G.danger }}>ยกเลิก: {r.void_reason}</Typography>}
                    </TableCell>
                    <TableCell sx={{ ...cell, fontFamily: MONO }}>{r.customer_tax_id || "—"}</TableCell>
                    <TableCell sx={cell}>{r.customer_branch || "—"}</TableCell>
                    <TableCell sx={{ ...cell, fontFamily: MONO, textDecoration: v ? "line-through" : "none" }} align="right">{money(r.total_amount)}</TableCell>
                    <TableCell sx={{ ...cell, fontFamily: MONO, textDecoration: v ? "line-through" : "none" }} align="right">{money(r.vat_amount)}</TableCell>
                    <TableCell sx={cell}>
                      {v ? <Chip size="small" label="ยกเลิก" sx={{ bgcolor: G.dangerBg, color: G.danger, fontWeight: 600 }} />
                        : <Chip size="small" label={r.entity === "bar_gold" ? (r.vat_exempt ? "ทองแท่ง (ยกเว้น)" : "ทองแท่ง + ค่าแรง") : "ทองรูปพรรณ"}
                            sx={{ bgcolor: alpha(r.entity === "bar_gold" ? G.accent : G.brass, 0.12), color: r.entity === "bar_gold" ? G.accent : G.brass, fontWeight: 600 }} />}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </Box>
      </Paper>

      <Snackbar open={snackbar.open} autoHideDuration={3000} onClose={handleClose} anchorOrigin={{ vertical: "bottom", horizontal: "center" }}>
        <Alert severity={snackbar.severity} onClose={handleClose}>{snackbar.message}</Alert>
      </Snackbar>
    </Box>
  );
}
