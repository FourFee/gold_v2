// path: src/pages/PendingPickupPage.tsx
// 📦 ค้างส่งทองลูกค้า — ลูกค้าจ่ายเงินแล้ว รอรับทองแท่ง
//   ส่งทองแล้ว → พิมพ์ใบจริง · ขายคืนก่อนรับ → เปิดฟอร์มซื้อเข้า · พิมพ์ใบต้นขั้วซ้ำ

import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  Alert, Box, Button, Checkbox, Chip, CircularProgress, Dialog, DialogActions, DialogContent,
  DialogTitle, FormControlLabel, IconButton, Paper, Snackbar, Stack, Tab, Table, TableBody,
  TableCell, TableHead, TableRow, Tabs, Tooltip, Typography,
} from "@mui/material";
import { useTheme } from "@mui/material/styles";
import PendingActionsOutlinedIcon from "@mui/icons-material/PendingActionsOutlined";
import PrintIcon from "@mui/icons-material/Print";
import dayjs from "dayjs";
import utc from "dayjs/plugin/utc";
import { API_BASE } from "../config";
import { makeG } from "../utils/dashboardTokens";
import { fmt, fmtD } from "../utils/numberFormat";
import { usePrint } from "../components/ReceiptPrint";
import { itemsText, useBarSizes, type BarItem } from "../components/BarLinesEditor";

dayjs.extend(utc);

interface PendingBill {
  id: number;
  date: string;
  firstname: string;
  lastname: string;
  idcard: string;
  phone: string;
  address: string;
  amount: number;
  weightBaht: number;
  remark: string;
  pickup_status: "pending" | "delivered" | "sold_back";
  pickup_closed_at: string | null;
  sold_back_bill_id: number | null;
  items: BarItem[];
}

const fmtDate = (s: string | null) => (s ? dayjs.utc(s).local().format("DD/MM/YYYY HH:mm") : "-");
const name = (b: PendingBill) => `${b.firstname || ""} ${b.lastname || ""}`.trim() || "-";

export default function PendingPickupPage() {
  const G = makeG(useTheme());
  const navigate = useNavigate();
  const { print } = usePrint();
  const { stock, reload: reloadStock } = useBarSizes();
  const [tab, setTab] = useState<"pending" | "closed">("pending");
  const [rows, setRows] = useState<PendingBill[]>([]);
  const [loading, setLoading] = useState(true);
  const [deliver, setDeliver] = useState<PendingBill | null>(null);
  const [printReal, setPrintReal] = useState(true);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<{ msg: string; sev: "success" | "error" } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(`${API_BASE}/bar-gold/pending-pickups?status=${tab}`);
      if (!res.ok) throw new Error("โหลดรายการไม่สำเร็จ");
      setRows(await res.json());
    } catch (e) {
      setToast({ msg: (e as Error).message, sev: "error" });
    } finally {
      setLoading(false);
    }
  }, [tab]);

  useEffect(() => { load(); }, [load]);

  // ขนาดที่สต๊อกยังติดลบ = ทองยังมาไม่ครบสำหรับบิลค้างส่งทั้งหมดของขนาดนั้น
  const shortBy = useCallback((b: PendingBill) => b.items
    .filter((i) => i.size_id != null && (stock[i.size_id] || 0) < 0)
    .map((i) => `${i.label} ขาด ${-(stock[i.size_id as number] || 0)}`), [stock]);

  const totals = useMemo(() => ({
    pieces: rows.reduce((a, b) => a + b.items.reduce((x, i) => x + i.qty, 0), 0),
    baht: rows.reduce((a, b) => a + (b.weightBaht || 0), 0),
    amount: rows.reduce((a, b) => a + (b.amount || 0), 0),
  }), [rows]);

  const receiptBase = (b: PendingBill) => ({
    firstname: b.firstname, lastname: b.lastname, idcard: b.idcard, phone: b.phone, address: b.address,
    weight: b.weightBaht, amount: b.amount, remark: b.remark, receiptNo: String(b.id),
    date: dayjs.utc(b.date).toISOString(), items: itemsText(b.items),
  });
  // 🔒 รายการค้างส่งไม่มีเลขบัตร/ที่อยู่ → ดึงบิลเต็มตอนพิมพ์
  const withFull = async (b: PendingBill): Promise<PendingBill | null> => {
    try {
      const res = await fetch(`${API_BASE}/bar-gold/get/${b.id}`);
      if (!res.ok) throw new Error();
      return { ...b, ...(await res.json()) };
    } catch {
      setToast({ msg: "โหลดข้อมูลบิลเพื่อพิมพ์ไม่สำเร็จ", sev: "error" });
      return null;
    }
  };
  const printStub = async (b: PendingBill) => {
    const f = await withFull(b); if (!f) return;
    print({ ...receiptBase(f), type: "bar_stub", goldType: "ขายออก (รอรับทอง)", copies: ["ฉบับร้าน", "ฉบับลูกค้า"] });
  };
  const printRealBill = async (b: PendingBill) => {
    const f = await withFull(b); if (!f) return;
    print({ ...receiptBase(f), type: "bar", goldType: "ขายออก (ร้านขายให้ลูกค้า)" });
  };

  const confirmDeliver = async () => {
    if (!deliver) return;
    setBusy(true);
    try {
      const res = await fetch(`${API_BASE}/bar-gold/${deliver.id}/deliver`, { method: "POST" });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(typeof j?.detail === "string" ? j.detail : "บันทึกไม่สำเร็จ");
      if (printReal) printRealBill(deliver);
      setToast({ msg: `✅ ส่งทองบิล #${deliver.id} แล้ว`, sev: "success" });
      setDeliver(null);
      load(); reloadStock();
    } catch (e) {
      setToast({ msg: (e as Error).message, sev: "error" });
    } finally {
      setBusy(false);
    }
  };

  const undoDeliver = async (b: PendingBill) => {
    if (!window.confirm(`ยกเลิกการส่งทองบิล #${b.id} (กลับไปรอรับทอง)?`)) return;
    const res = await fetch(`${API_BASE}/bar-gold/${b.id}/undo-deliver`, { method: "POST" });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) { setToast({ msg: typeof j?.detail === "string" ? j.detail : "ไม่สำเร็จ", sev: "error" }); return; }
    setToast({ msg: `บิล #${b.id} กลับไปรอรับทองแล้ว`, sev: "success" });
    load();
  };

  const paperSx = { borderRadius: 3, bgcolor: G.paper, border: `1px solid ${G.border}`, boxShadow: "0 1px 0 rgba(27,23,19,.04),0 8px 24px -14px rgba(27,23,19,.14)" };
  const deliverShort = deliver ? shortBy(deliver) : [];

  return (
    <Box sx={{ bgcolor: G.bg, minHeight: "100vh", p: { xs: 1.5, sm: 3, md: 4 } }}>
      <Box sx={{ maxWidth: 1200, mx: "auto" }}>
        <Stack direction="row" alignItems="center" gap={1} mb={0.5}>
          <PendingActionsOutlinedIcon sx={{ color: G.accent }} />
          <Typography sx={{ fontSize: 18, fontWeight: 600, color: G.text }}>ค้างส่งทองลูกค้า</Typography>
        </Stack>
        <Typography sx={{ fontSize: 12.5, color: G.textMuted, mb: 2 }}>
          ลูกค้าจ่ายเงินแล้ว รอรับทองแท่ง · สต๊อกถูกตัดไปตั้งแต่วันจ่ายเงิน
        </Typography>

        <Tabs value={tab} onChange={(_, v) => setTab(v)} sx={{ mb: 2 }}>
          <Tab value="pending" label="ค้างส่ง" />
          <Tab value="closed" label="ส่งแล้ว / ขายคืน" />
        </Tabs>

        {tab === "pending" && rows.length > 0 && (
          <Alert severity="warning" icon={false} sx={{ mb: 2 }}>
            ค้างส่ง <b>{rows.length}</b> บิล · <b>{totals.pieces}</b> แท่ง · <b>{fmtD(totals.baht)}</b> บาท
            · ยอดเงินรับแล้ว <b>{fmt(totals.amount)}</b> บาท
          </Alert>
        )}

        <Paper elevation={0} sx={{ ...paperSx, overflowX: "auto" }}>
          {loading ? (
            <Box p={4} textAlign="center"><CircularProgress /></Box>
          ) : (
            <Table size="small">
              <TableHead>
                <TableRow>
                  <TableCell>เลขบิล</TableCell>
                  <TableCell>วันที่จ่ายเงิน</TableCell>
                  <TableCell>ลูกค้า</TableCell>
                  <TableCell>รายการแท่ง</TableCell>
                  <TableCell align="right">ยอดเงิน</TableCell>
                  <TableCell>{tab === "pending" ? "ทองในตู้" : "สถานะ"}</TableCell>
                  <TableCell align="right">จัดการ</TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {rows.length === 0 && (
                  <TableRow><TableCell colSpan={7} align="center" sx={{ py: 3, color: "text.secondary" }}>
                    {tab === "pending" ? "ไม่มีทองค้างส่ง" : "ยังไม่มีรายการ"}
                  </TableCell></TableRow>
                )}
                {rows.map((b) => {
                  const short = shortBy(b);
                  return (
                    <TableRow key={b.id} hover>
                      <TableCell><b>#{b.id}</b></TableCell>
                      <TableCell>{fmtDate(b.date)}</TableCell>
                      <TableCell>
                        {name(b)}
                        {b.phone && <Typography variant="caption" display="block" color="text.secondary">โทร {b.phone}</Typography>}
                      </TableCell>
                      <TableCell>{itemsText(b.items).join(", ") || "-"}</TableCell>
                      <TableCell align="right">{fmt(b.amount)}</TableCell>
                      <TableCell>
                        {tab === "pending" ? (
                          short.length === 0
                            ? <Chip size="small" color="success" label="มีทองพร้อมส่ง" />
                            : <Chip size="small" color="warning" label={`รอทอง: ${short.join(", ")}`} />
                        ) : b.pickup_status === "delivered" ? (
                          <><Chip size="small" color="success" label="ส่งทองแล้ว" />
                            <Typography variant="caption" display="block" color="text.secondary">{fmtDate(b.pickup_closed_at)}</Typography></>
                        ) : (
                          <><Chip size="small" color="info" label={`ขายคืน (บิล #${b.sold_back_bill_id})`} />
                            <Typography variant="caption" display="block" color="text.secondary">{fmtDate(b.pickup_closed_at)}</Typography></>
                        )}
                      </TableCell>
                      <TableCell align="right" sx={{ whiteSpace: "nowrap" }}>
                        {tab === "pending" ? (
                          <>
                            <Tooltip title="พิมพ์ใบต้นขั้วรับทองซ้ำ (2 ฉบับ)">
                              <IconButton size="small" onClick={() => printStub(b)}><PrintIcon fontSize="small" /></IconButton>
                            </Tooltip>
                            <Button size="small" variant="outlined" sx={{ ml: 0.5 }}
                              onClick={() => navigate(`/bar?sellback=${b.id}`)}>ขายคืน</Button>
                            <Button size="small" variant="contained" color="success" sx={{ ml: 0.5 }}
                              onClick={() => { setPrintReal(true); setDeliver(b); }}>ส่งทองแล้ว</Button>
                          </>
                        ) : b.pickup_status === "delivered" ? (
                          <>
                            <Tooltip title="พิมพ์ใบจริงซ้ำ">
                              <IconButton size="small" onClick={() => printRealBill(b)}><PrintIcon fontSize="small" /></IconButton>
                            </Tooltip>
                            <Button size="small" color="inherit" onClick={() => undoDeliver(b)}>ยกเลิกการส่ง</Button>
                          </>
                        ) : null}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </Paper>
      </Box>

      <Dialog open={!!deliver} onClose={() => !busy && setDeliver(null)} maxWidth="xs" fullWidth>
        <DialogTitle>ส่งทองบิล #{deliver?.id}</DialogTitle>
        <DialogContent>
          {deliver && (
            <>
              <Typography mb={1}><b>{name(deliver)}</b> · {itemsText(deliver.items).join(", ")}</Typography>
              {deliverShort.length > 0 && (
                <Alert severity="warning" sx={{ mb: 1.5 }}>
                  สต๊อกยังติดลบ ({deliverShort.join(", ")}) — เช็กให้แน่ใจว่ามีทองให้ลูกค้าจริง
                </Alert>
              )}
              <Typography fontWeight={600} fontSize={14} mb={0.5}>ก่อนกดยืนยัน</Typography>
              <Typography fontSize={14} component="div">
                1. เก็บใบต้นขั้ว <b>ฉบับลูกค้า</b> คืน<br />
                2. ให้ผู้รับเขียนวันที่ ชื่อ และเซ็นรับบนใบต้นขั้ว <b>ฉบับร้าน</b><br />
                3. พนักงานเซ็นบนใบต้นขั้วฉบับร้าน
              </Typography>
              <FormControlLabel sx={{ mt: 1 }}
                control={<Checkbox checked={printReal} onChange={(e) => setPrintReal(e.target.checked)} />}
                label="พิมพ์ใบจริงให้ลูกค้า" />
            </>
          )}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setDeliver(null)} disabled={busy}>ยกเลิก</Button>
          <Button variant="contained" color="success" onClick={confirmDeliver} disabled={busy}>
            {busy ? "กำลังบันทึก..." : "ยืนยันส่งทอง"}
          </Button>
        </DialogActions>
      </Dialog>

      <Snackbar open={!!toast} autoHideDuration={4000} onClose={() => setToast(null)}
        anchorOrigin={{ vertical: "bottom", horizontal: "center" }}>
        <Alert severity={toast?.sev ?? "success"} onClose={() => setToast(null)}>{toast?.msg}</Alert>
      </Snackbar>
    </Box>
  );
}
