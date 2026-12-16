//path: gold/src/pages/BarGoldList.tsx
import { useEffect, useState, useCallback, useMemo } from "react";
import {
  Box, Paper, Typography, Table, TableHead, TableRow, TableCell, TableBody,
  Button, TextField, IconButton, TablePagination, Grid, alpha, CircularProgress,
  Skeleton, InputAdornment, Tooltip,
} from "@mui/material";
import { Chip, Dialog, DialogTitle, DialogContent, DialogActions } from "@mui/material";
import { Edit, Save, Delete, Search as SearchIcon, TrendingUp, TrendingDown, Refresh, Add, Print } from "@mui/icons-material";
import { useNavigate, useLocation } from "react-router-dom";
import { useTheme } from "@mui/material/styles";
import dayjs, { Dayjs } from 'dayjs';
import utc from 'dayjs/plugin/utc';
import { LocalizationProvider } from '@mui/x-date-pickers/LocalizationProvider';
import { AdapterDayjs } from '@mui/x-date-pickers/AdapterDayjs';
import { DatePicker } from '@mui/x-date-pickers/DatePicker';
import { Snackbar, Alert } from "@mui/material";
import { API_BASE, GOLD_BAHT_TO_GRAM_BAR } from "../config";
import BarLinesEditor, { selectionFromItems, selectionTotals, toApiLines, useBarSizes, type BarItem, type BarSelection } from "../components/BarLinesEditor";
import { useNotify } from "../hooks/useNotify";
import { makeG } from "../utils/dashboardTokens";
import { dateHaystack, buildSearchFilter, billTag } from "../utils/listFilter";
import { BarGoldRecord } from "../types";
import PeriodNavigator, { Period, isInPeriod } from "../components/PeriodNavigator";
import { usePrint } from "../components/ReceiptPrint";
import PictureAsPdfIcon from "@mui/icons-material/PictureAsPdf";
import FlagIcon from "@mui/icons-material/Flag";
import FlagOutlinedIcon from "@mui/icons-material/FlagOutlined";
import {
  AML_EXTRA_INITIAL, amlRefText, extraFromAmlSnapshot, fetchAmlMap, fetchStrMap, openAmlRecordPdf,
  type AmlExtra, type AmlRecord, type AmlTxInfo, type StrRecord,
} from "../utils/amlFlow";
import StrReportDialog from "../components/StrReportDialog";
import TaxInvoiceDialog, { type TaxBill } from "../components/TaxInvoiceDialog";
import { fetchTaxInvoiceMap, type TaxInvoiceRef } from "../utils/taxInvoice";
import ReceiptLongIcon from "@mui/icons-material/ReceiptLong";
import Checkbox from "@mui/material/Checkbox";
import { PageTitle } from "../components/ui/PageHeader";
import MobileCardTable from "../components/ui/MobileCardTable";

dayjs.extend(utc);

const MONO = '"JetBrains Mono", ui-monospace, monospace';

/** หน้ารายการไม่ได้รับเลขบัตร/ที่อยู่จาก backend (ได้แค่เลขบัตร 4 ตัวท้ายไว้ค้นหา)
 *  ข้อมูลเต็มดึงจาก /bar-gold/get/{id} เฉพาะตอนแก้ไข พิมพ์ หรือรายงาน ปปง. */
type BarGoldListRow = Omit<BarGoldRecord, 'idcard' | 'address'> & {
  idcard?: string;
  address?: string;
  idcard_last4?: string;
};

type BarGoldEditForm = Omit<Partial<BarGoldRecord>, 'date' | 'weightBaht' | 'weightGram' | 'amount'> & {
  date?: Dayjs | null;
  weightBaht?: number | string;
  weightGram?: number | string;
  amount?: number | string;
};

const PICKUP_LABEL: Record<string, { label: string; color: "warning" | "success" | "info" }> = {
  pending:   { label: "📦 รอรับทอง", color: "warning" },
  delivered: { label: "ส่งทองแล้ว", color: "success" },
  sold_back: { label: "ขายคืนก่อนรับ", color: "info" },
};

/** สถานะรอรับทอง (ลูกค้าจ่ายก่อน) */
function PickupChip({ status }: { status?: string | null }) {
  const p = status ? PICKUP_LABEL[status] : undefined;
  if (!p) return null;
  return <Chip size="small" color={p.color} label={p.label} sx={{ height: 18, fontSize: 10.5, mt: 0.25 }} />;
}

/** รายการแท่งของบิล เช่น "1 บาท ×2" */
function ItemLine({ items, color }: { items?: BarItem[]; color: string }) {
  if (!items || items.length === 0) return null;
  return (
    <Typography sx={{ fontSize: 11, color, mt: 0.25, whiteSpace: 'normal', lineHeight: 1.3 }}>
      {items.map(it => it.in_stock ? `${it.label} ×${it.qty}` : `อื่นๆ ${it.weight_gram_each}ก. ×${it.qty}`).join(', ')}
    </Typography>
  );
}

const MODES = [
  { value: 'buy',  label: 'ขายออก', Icon: TrendingUp  },
  { value: 'sell', label: 'ซื้อเข้า', Icon: TrendingDown },
] as const;

export default function BarGoldList() {
  const theme = useTheme();
  const G = makeG(theme);
  const navigate = useNavigate();
  const { snackbar, notify, handleClose } = useNotify();
  const { print } = usePrint();

  const [data, setData]             = useState<BarGoldListRow[]>([]);
  const [mode, setMode]             = useState<"buy" | "sell">("buy");
  // ✏️ อ้างบิลที่กำลังแก้ด้วย id (ไม่ใช่ตำแหน่งแถว) — เปลี่ยนหน้า/ตัวกรองแล้วจะไม่ไปเขียนทับบิลอื่น
  const [editId, setEditId]         = useState<number | null>(null);
  const [opening, setOpening]       = useState<number | null>(null);
  const [savingEdit, setSavingEdit] = useState(false);
  const [form, setForm]             = useState<BarGoldEditForm>({});
  const [deleting, setDeleting]     = useState<number | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [pendingDeleteId, setPendingDeleteId] = useState<number | null>(null);
  const [page, setPage]             = useState(0);
  const [rowsPerPage, setRowsPerPage] = useState(10);
  const [period, setPeriod]         = useState<Period>("month");
  const [selectedDate, setSelectedDate] = useState<Dayjs>(dayjs());
  const [loading, setLoading]       = useState(true);
  const [search, setSearch]         = useState("");
  const [amlMap, setAmlMap]         = useState<Map<number, AmlRecord>>(new Map());
  const [amlOpening, setAmlOpening] = useState<number | null>(null);
  const [strMap, setStrMap]         = useState<Map<number, StrRecord[]>>(new Map());
  // 🧾 ใบกำกับภาษี: {bill id → ใบที่ออกแล้ว}, บิลที่ติ๊กเลือกไว้ออกใบรวม, บิลที่กำลังเปิดหน้าต่างออกใบ
  const [taxMap, setTaxMap]         = useState<Map<number, TaxInvoiceRef>>(new Map());
  const [taxSel, setTaxSel]         = useState<Set<number>>(new Set());
  const [taxBills, setTaxBills]     = useState<TaxBill[]>([]);
  const loadTaxMap = useCallback(() => { fetchTaxInvoiceMap("bar_gold").then(setTaxMap).catch(() => setTaxMap(new Map())); }, []);
  const toggleTaxSel = (id: number) => setTaxSel(s => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const [strTx, setStrTx]           = useState<AmlTxInfo | null>(null);
  const [strInitial, setStrInitial] = useState<AmlExtra>(AML_EXTRA_INITIAL);
  // 🪙 แก้รายการแท่งของบิลที่กำลังแก้ (null = ไม่เปลี่ยน)
  const { sizes, stock, hasOpening, reload: reloadStock } = useBarSizes();
  const [editLines, setEditLines] = useState<BarSelection | null>(null);
  const [linesOpen, setLinesOpen] = useState(false);
  const [draftLines, setDraftLines] = useState<BarSelection>({ counts: {}, others: [] });

  // Pre-fill search จาก ?q= ใน URL (มาจาก GlobalSearch)
  const location = useLocation();
  useEffect(() => {
    const q = new URLSearchParams(location.search).get('q');
    if (q !== null) setSearch(q);
  }, [location.search]);

  const API = `${API_BASE}/bar-gold`;

  const fetchData = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(`${API}/list?sort_order=desc&period=all`);
      if (!res.ok) throw new Error();
      const json = await res.json();
      setData(Array.isArray(json) ? json : []);
      setPage(0);
    } catch {
      notify("โหลดข้อมูลไม่สำเร็จ", "error");
    } finally {
      setLoading(false);
    }
  }, [API, notify]);

  useEffect(() => { fetchData(); }, [fetchData]);

  /** ข้อมูลเต็มของบิล (รวมเลขบัตร/ที่อยู่) */
  const fetchFull = useCallback(async (id: number): Promise<BarGoldRecord> => {
    const res = await fetch(`${API}/get/${id}`);
    if (!res.ok) throw new Error("โหลดข้อมูลบิลไม่สำเร็จ");
    return res.json();
  }, [API]);

  // ข้อมูลแบบ ปปง. (เลขลำดับ + ข้อมูลไว้พิมพ์ซ้ำ) — โหลดไม่ได้ก็ยังใช้หน้ารายการได้ปกติ
  useEffect(() => {
    fetchAmlMap("bar_gold").then(setAmlMap).catch(() => setAmlMap(new Map()));
    fetchStrMap("bar_gold").then(setStrMap).catch(() => setStrMap(new Map()));
  }, [data]);
  useEffect(() => { loadTaxMap(); }, [data, loadTaxMap]);
  useEffect(() => { setTaxSel(new Set()); }, [mode]);
  const toTaxBill = (item: typeof data[number]): TaxBill => ({
    id: item.id, amount: Number(item.amount), weightGram: Number(item.weightGram) || 0,
    customerName: `${item.firstname || ""} ${item.lastname || ""}`.trim(),
  });

  // รายงานธุรกรรมที่มีเหตุอันควรสงสัย (ปปง.1-05-10) — ต้องใช้ข้อมูลเต็ม
  const openStrDialog = async (row: typeof data[number], prefill?: AmlExtra) => {
    setOpening(row.id);
    try {
      const item = await fetchFull(row.id);
      setStrInitial(prefill ?? extraFromAmlSnapshot(amlMap.get(item.id)?.data));
      setStrTx({
        entity: "bar_gold", id: item.id, date: item.date, mode: item.mode,
        firstname: item.firstname || "", lastname: item.lastname || "", idcard: item.idcard || "",
        address: item.address || "", phone: item.phone || "",
        weight: Number(item.weightBaht) || 0, amount: Number(item.amount) || 0,
      });
    } catch (e) { notify((e as Error).message, "error"); }
    finally { setOpening(null); }
  };

  // มาจากหน้าบันทึกที่ติ๊ก "ธุรกรรมน่าสงสัย" → ?str=<id> เปิดหน้าต่างรายงานให้ทันที
  useEffect(() => {
    const strId = Number(new URLSearchParams(location.search).get("str"));
    if (!strId || loading) return;
    const item = data.find(d => d.id === strId);
    if (!item) return;
    const prefill = (location.state as { strPrefill?: AmlExtra } | null)?.strPrefill;
    openStrDialog(item, prefill);
    navigate(location.pathname, { replace: true });
  }, [data, loading, location.search]); // eslint-disable-line react-hooks/exhaustive-deps

  const reprintAml = async (rec: AmlRecord) => {
    setAmlOpening(rec.entity_id);
    try { await openAmlRecordPdf(rec); }
    catch (err) { notify(`เปิดแบบ ปปง. ไม่สำเร็จ: ${(err as Error).message}`, "error"); }
    finally { setAmlOpening(null); }
  };

  // BarGoldList.tsx (บรรทัด 87-97)
  // 🔍 มีคำค้น → ค้นทุกช่วงเวลา (ไม่สนเดือนที่เลือก) · ไม่มีคำค้น → แสดงตามช่วงเวลาเหมือนเดิม
  const searching = search.trim() !== "";
  const searchMatches = useMemo(() => {
    const matches = buildSearchFilter(search);
    return data.filter(item => {
      const localDate = dayjs.utc(item.date).local().format();
      if (!searching && !isInPeriod(localDate, period, selectedDate)) return false;
      return matches([
        billTag(item.id),
        dateHaystack(localDate),
        item.firstname,
        item.lastname,
        `${item.firstname || ''}${item.lastname || ''}`,   // พิมพ์ชื่อติดนามสกุลก็เจอ
        item.idcard_last4,   // ค้นด้วยเลขบัตร 4 ตัวท้ายได้
        item.phone,
        item.remark,
        String(item.amount ?? ''),
        (item.items || []).map(it => it.label).join(' '),
      ].join(' | '));
    });
  }, [data, search, searching, period, selectedDate]);

  const filteredData = useMemo(() => searchMatches.filter(item => item.mode === mode), [searchMatches, mode]);
  const otherMode: "buy" | "sell" = mode === "buy" ? "sell" : "buy";
  const otherCount = searching ? searchMatches.length - filteredData.length : 0;

  // ค้นแล้วแท็บนี้ไม่เจอ แต่อีกแท็บเจอ → สลับแท็บให้เอง (เช่นกดมาจากช่องค้นหาด้านบน)
  useEffect(() => {
    if (searching && filteredData.length === 0 && otherCount > 0) { setMode(otherMode); setPage(0); }
  }, [searching, filteredData.length, otherCount, otherMode]);
  useEffect(() => { setPage(0); }, [search]);

  // เปลี่ยนหน้า / ประเภท / คำค้น / ช่วงเวลา → ยกเลิกการแก้ที่ค้างอยู่
  useEffect(() => {
    setEditId(null);
    setEditLines(null);
  }, [page, rowsPerPage, mode, search, period, selectedDate]);

  const displayedData = filteredData.slice(page * rowsPerPage, page * rowsPerPage + rowsPerPage);

  const totals = useMemo(() => filteredData.reduce((acc, item) => ({
    totalWeightBaht: acc.totalWeightBaht + (item.weightBaht || 0),
    totalWeightGram: acc.totalWeightGram + (item.weightGram || 0),
    totalAmount:     acc.totalAmount     + (item.amount     || 0),
  }), { totalWeightBaht: 0, totalWeightGram: 0, totalAmount: 0 }), [filteredData]);

  const handleDelete = (id: number) => { setPendingDeleteId(id); setConfirmOpen(true); };

  const confirmDelete = async () => {
    if (!pendingDeleteId) return;
    setDeleting(pendingDeleteId); setConfirmOpen(false);
    try {
      const res = await fetch(`${API}/delete/${pendingDeleteId}`, { method: "DELETE" });
      if (!res.ok) {
        const j = await res.json().catch(() => null);
        throw new Error(typeof j?.detail === "string" ? j.detail : "ลบข้อมูลไม่สำเร็จ");
      }
      if (pendingDeleteId === editId) setEditId(null);
      await fetchData(); reloadStock();
    } catch (e) { notify((e as Error).message || "ลบข้อมูลไม่สำเร็จ", "error"); }
    finally { setDeleting(null); setPendingDeleteId(null); }
  };

  const editingItem = editId !== null ? data.find(d => d.id === editId) ?? null : null;
  const editTotals = editLines ? selectionTotals(editLines, sizes) : null;
  // แท่งที่บิลขายออกนี้ถืออยู่ — นับคืนก่อนเทียบสต๊อกตอนแก้
  const heldByEditing = useMemo(() => {
    const m: Record<number, number> = {};
    if (editingItem?.mode === "buy") (editingItem.items || []).forEach(it => {
      if (it.size_id != null) m[it.size_id] = (m[it.size_id] || 0) + it.qty;
    });
    return m;
  }, [editingItem]);

  const startEdit = async (row: typeof data[number]) => {
    setOpening(row.id);
    try {
      const item = await fetchFull(row.id);   // ต้องมีเลขบัตร/ที่อยู่เดิม ไม่งั้นบันทึกแล้วจะถูกล้าง
      setEditLines(null);
      // อ่านเป็น UTC แล้วแปลงเป็น local — ตรงกับวิธีที่ตารางแสดงผล
      setForm({ ...item, date: item.date ? dayjs.utc(item.date).local() : dayjs(),
        weightBaht: String(item.weightBaht || ""),
        weightGram: String(item.weightGram || ""),
        amount:     String(item.amount     || ""),
      });
      setEditId(row.id);
    } catch (e) { notify((e as Error).message, "error"); }
    finally { setOpening(null); }
  };

  const saveEdit = async () => {
    if (editId === null || savingEdit) return;
    const original = editingItem;
    if (!original) { notify("ไม่พบบิลที่กำลังแก้ กรุณากดแก้ไขใหม่", "error"); setEditId(null); return; }
    const id = original.id;

    const amount = parseFloat(String(form.amount ?? "").replace(/,/g, ""));
    if (!Number.isFinite(amount) || amount <= 0) { notify("จำนวนเงินต้องมากกว่า 0", "error"); return; }

    // คงเวลา (ชั่วโมง/นาที/วินาที) ของ record เดิม แม้ผู้ใช้จะเลือกวันใหม่
    // เพราะ DatePicker คืนค่าที่เวลา 00:00 เสมอ
    let dateIso: string | null = null;
    if (form.date) {
      const originalDt = dayjs.utc(original.date).local();
      const picked = form.date as Dayjs;
      dateIso = picked
        .hour(originalDt.hour())
        .minute(originalDt.minute())
        .second(originalDt.second())
        .millisecond(originalDt.millisecond())
        .toISOString();
    }

    const lines = editLines ? toApiLines(editLines) : undefined;
    if (lines && lines.length === 0) { notify("ต้องมีรายการแท่งอย่างน้อย 1 รายการ", "error"); return; }

    setSavingEdit(true);
    try {
      const res = await fetch(`${API}/update/${id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          date:      dateIso ?? undefined,
          firstname: form.firstname ?? "",
          lastname:  form.lastname ?? "",
          idcard:    form.idcard ?? "",
          address:   form.address ?? "",
          phone:     form.phone ?? "",
          remark:    form.remark ?? "",
          amount,
          lines,     // ไม่ส่ง = รายการแท่งเดิม (น้ำหนักคำนวณจากรายการแท่ง แก้ตรงๆ ไม่ได้แล้ว)
        }),
      });
      if (!res.ok) {
        const j = await res.json().catch(() => null);
        throw new Error(typeof j?.detail === "string" ? j.detail : "บันทึกไม่สำเร็จ");
      }
      notify("บันทึกเรียบร้อย", "success");
      setEditId(null); setEditLines(null); fetchData(); reloadStock();
    } catch (e) { notify((e as Error).message || "บันทึกไม่สำเร็จ", "error"); }
    finally { setSavingEdit(false); }
  };

  const printItem = async (row: typeof data[number]) => {
    setOpening(row.id);
    try {
      const item = await fetchFull(row.id);
      print({
        type: "bar",
        firstname: item.firstname,
        lastname:  item.lastname,
        idcard:    item.idcard,
        phone:     item.phone,
        address:   item.address,
        weight:    item.weightBaht,
        amount:    item.amount,
        goldType:  item.mode === 'buy' ? 'ขายออก (ร้านขายให้ลูกค้า)' : 'ซื้อเข้า (ลูกค้าขายให้ร้าน)',
        remark: item.remark ?? undefined,
        date:      dayjs.utc(item.date).local().format(),
      });
    } catch (e) { notify((e as Error).message, "error"); }
    finally { setOpening(null); }
  };

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const { name, value } = e.target;
    setForm(f => ({
      ...f,
      [name]: value,
      // ปรับน้ำหนักกรัมตามบาทอัตโนมัติ (1 บาท = 15.244 ก. สำหรับทองแท่ง)
      ...(name === 'weightBaht'
        ? { weightGram: value === '' ? '' : (parseFloat(value) * GOLD_BAHT_TO_GRAM_BAR).toFixed(2) }
        : {}),
    }));
  };

  const paperSx = {
    border: `1px solid ${G.border}`,
    bgcolor: G.paper,
    borderRadius: '14px',
    boxShadow: '0 1px 0 rgba(27,23,19,.04),0 8px 24px -14px rgba(27,23,19,.14)',
    overflow: 'hidden',
  };

  const thSx = {
    fontSize: '0.78rem', fontWeight: 700, color: G.textMuted,
    textTransform: 'uppercase' as const, letterSpacing: '.06em',
    borderBottom: `1px solid ${G.border}`, bgcolor: G.bg, py: 1.5, px: 2,
  };

  if (loading) return (
    <Box sx={{ p: { xs: 2, md: 4 }, bgcolor: G.bg, minHeight: '100vh' }}>
      <Skeleton width={220} height={40} sx={{ mb: 1 }} />
      <Skeleton width={160} height={20} sx={{ mb: 3 }} />
      <Grid container spacing={2} sx={{ mb: 3 }}>
        {[0,1,2].map(i => <Grid item xs={i === 2 ? 12 : 6} md={4} key={i}><Skeleton variant="rectangular" height={110} sx={{ borderRadius: '14px' }} /></Grid>)}
      </Grid>
      <Skeleton variant="rectangular" height={56} sx={{ borderRadius: '14px', mb: 2 }} />
      <Skeleton variant="rectangular" height={380} sx={{ borderRadius: '14px' }} />
    </Box>
  );

  return (
    <Box sx={{ p: { xs: 2, md: 4 }, bgcolor: G.bg, minHeight: '100vh', maxWidth: 1560, mx: 'auto' }}>

      {/* ── Header ── */}
      <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 2, mb: 3 }}>
        <Box>
          <PageTitle title="รายการ" accent="ทองแท่ง" />
          <Typography sx={{ color: G.textMuted, fontSize: 13, mt: 0.75 }}>
            จัดการธุรกรรมทองแท่งทั้งหมด · {filteredData.length} รายการ
          </Typography>
        </Box>
        <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap', width: { xs: '100%', sm: 'auto' }, '& > .MuiButton-root': { flex: { xs: '1 1 auto', sm: 'none' }, minHeight: { xs: 40, sm: 'auto' } } }}>
          <Button size="small" startIcon={<Add sx={{ fontSize: 15 }} />}
            onClick={() => navigate('/bar')}
            sx={{ color: '#fff', bgcolor: G.accent, borderRadius: '8px',
              fontWeight: 600, fontSize: 13, px: 2,
              '&:hover': { bgcolor: alpha(G.accent, 0.85) } }}>
            เพิ่มรายการ
          </Button>
          {mode === 'buy' && taxSel.size > 0 && (
            <Button size="small" startIcon={<ReceiptLongIcon sx={{ fontSize: 15 }} />}
              onClick={() => setTaxBills(data.filter(d => taxSel.has(d.id)).map(toTaxBill))}
              sx={{ color: '#fff', bgcolor: G.success, borderRadius: '8px', fontWeight: 600, fontSize: 13, px: 2,
                '&:hover': { bgcolor: alpha(G.success, 0.85) } }}>
              ออกใบกำกับภาษี ({taxSel.size} บิล)
            </Button>
          )}
          <Button size="small" startIcon={<Refresh sx={{ fontSize: 15 }} />} onClick={fetchData}
            sx={{ color: G.textSub, border: `1px solid ${G.border}`, borderRadius: '8px',
              bgcolor: G.paper, fontWeight: 500, fontSize: 13, px: 2,
              '&:hover': { bgcolor: G.bg, borderColor: G.accent, color: G.accent } }}>
            รีเฟรช
          </Button>
        </Box>
      </Box>

      {/* ── Stats Cards ── */}
      <Grid container spacing={2} sx={{ mb: 3 }}>
        {[
          { label: 'น้ำหนักรวม', value: totals.totalWeightBaht.toFixed(2), unit: 'บาทน้ำหนัก', color: G.accent },
          { label: 'น้ำหนัก (กรัม)', value: totals.totalWeightGram.toFixed(2), unit: 'กรัม', color: G.brass },
          { label: 'มูลค่ารวม', value: `฿${totals.totalAmount.toLocaleString('th-TH', { minimumFractionDigits: 2 })}`, unit: 'บาท', color: G.success },
        ].map((c, ci) => (
          <Grid item xs={ci === 2 ? 12 : 6} md={4} key={c.label}>
            <Paper sx={paperSx} elevation={0}>
              <Box sx={{ p: { xs: 1.75, sm: 2.5 } }}>
                <Typography sx={{ fontSize: 11, fontWeight: 700, color: G.textMuted, textTransform: 'uppercase', letterSpacing: '.1em', mb: 1.25 }}>
                  {c.label}
                </Typography>
                <Typography sx={{ fontFamily: MONO, fontSize: { xs: 17, sm: 20, md: 26 }, fontWeight: 600, color: c.color, letterSpacing: '-.015em', lineHeight: 1 }}>
                  {c.value}
                </Typography>
                <Typography sx={{ fontSize: 11.5, color: G.textMuted, mt: 0.75 }}>{c.unit}</Typography>
              </Box>
            </Paper>
          </Grid>
        ))}
      </Grid>

      {/* ── Controls ── */}
      <Paper sx={{ ...paperSx, mb: 2 }} elevation={0}>
        <Box sx={{ p: 2.5, display: 'flex', flexDirection: { xs: 'column', sm: 'row' }, justifyContent: 'space-between', alignItems: { xs: 'stretch', sm: 'center' }, gap: 2 }}>
          <Box sx={{ display: 'flex', gap: 2, flexWrap: 'wrap', alignItems: 'flex-start', overflowX: 'auto' }}>
            <PeriodNavigator
              period={period}
              onPeriodChange={(p) => { setPeriod(p); setPage(0); }}
              selectedDate={selectedDate}
              onDateChange={(d) => { setSelectedDate(d); setPage(0); }}
            />

            {/* Mode selector */}
            <Box>
              <Typography sx={{ fontSize: 10.5, fontWeight: 700, color: G.textFaint, textTransform: 'uppercase', letterSpacing: '.1em', mb: 0.75, fontFamily: MONO }}>
                ประเภท
              </Typography>
              <Box sx={{ display: 'inline-flex', p: '3px', bgcolor: G.bg, border: `1px solid ${G.border}`, borderRadius: '10px' }}>
                {MODES.map(m => (
                  <Box key={m.value} component="button" onClick={() => { setMode(m.value); setPage(0); }}
                    sx={{ border: mode === m.value ? `1px solid ${G.border}` : '1px solid transparent',
                      borderRadius: '7px', px: 1.5, py: 0.625, cursor: 'pointer',
                      bgcolor: mode === m.value ? G.paper : 'transparent',
                      color:  mode === m.value ? (m.value === 'buy' ? G.success : G.danger) : G.textMuted,
                      fontWeight: mode === m.value ? 600 : 400,
                      fontSize: 13, fontFamily: 'inherit', transition: 'all .15s',
                      display: 'flex', alignItems: 'center', gap: 0.5,
                      '&:hover': { color: G.text } }}>
                    <m.Icon sx={{ fontSize: 14 }} />
                    {m.label}
                  </Box>
                ))}
              </Box>
            </Box>
          </Box>

          {/* Search */}
          <TextField variant="outlined" placeholder="ค้นหา ชื่อ, เลขบิล #123, เลขบัตร, เบอร์..." value={search}
            onChange={e => setSearch(e.target.value)} size="small"
            sx={{ width: { xs: '100%', sm: 320 },
              '& .MuiOutlinedInput-root': { borderRadius: '10px', bgcolor: G.bg, fontSize: 13,
                '& fieldset': { borderColor: G.border },
                '&:hover fieldset': { borderColor: G.accent },
                '&.Mui-focused fieldset': { borderColor: G.accent } } }}
            InputProps={{
              startAdornment: <InputAdornment position="start"><SearchIcon sx={{ fontSize: 16, color: G.textMuted }} /></InputAdornment>,
              endAdornment: search ? (
                <InputAdornment position="end">
                  <IconButton size="small" onClick={() => setSearch('')} sx={{ color: G.textMuted }}>
                    <Delete sx={{ fontSize: 14 }} />
                  </IconButton>
                </InputAdornment>
              ) : null,
            }}
          />
        </Box>
      </Paper>

      {/* 🔍 แถบบอกผลการค้นหา */}
      {searching && (
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap', mb: 1.5, fontSize: 12.5, color: G.textMuted }}>
          <span>ค้นหา "{search.trim()}" ทุกช่วงเวลา · เจอ {filteredData.length} บิลในแท็บนี้</span>
          {otherCount > 0 && (
            <Box component="button" onClick={() => { setMode(otherMode); setPage(0); }}
              sx={{ border: `1px solid ${G.accent}`, color: G.accent, bgcolor: 'transparent', borderRadius: '8px',
                px: 1.25, py: 0.25, fontSize: 12.5, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit' }}>
              เจออีก {otherCount} บิลในแท็บ{otherMode === 'buy' ? 'ขายออก' : 'ซื้อเข้า'} →
            </Box>
          )}
        </Box>
      )}

      {/* ── Table ── */}
      <Paper sx={{ ...paperSx, mb: 2 }} elevation={0}>
        <MobileCardTable>
          <Table sx={{ minWidth: { xs: 560, md: 900 } }}>
            <TableHead>
              <TableRow>
                {mode === 'buy' && <TableCell padding="checkbox" sx={thSx} />}
                {[
                  { h: 'วันที่/เวลา' },
                  { h: 'ชื่อ' },
                  { h: 'นามสกุล' },
                  { h: 'เบอร์โทร' },
                  { h: 'น้ำหนัก (บาท)', right: true },
                  { h: 'น้ำหนัก (กรัม)', right: true, xs: true },
                  { h: 'จำนวนเงิน', right: true },
                  { h: 'หมายเหตุ', xs: true },
                  { h: 'จัดการ', center: true },
                ].map(({ h, right, center, xs }) => (
                  <TableCell key={h}
                    align={right ? 'right' : center ? 'center' : 'left'}
                    sx={{ ...thSx, ...(xs ? { display: { xs: 'none', md: 'table-cell' } } : {}) }}>
                    {h}
                  </TableCell>
                ))}
              </TableRow>
            </TableHead>
            <TableBody>
              {displayedData.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={mode === 'buy' ? 10 : 9} align="center" sx={{ py: 8, color: G.textMuted }}>
                    <SearchIcon sx={{ fontSize: 40, mb: 1, opacity: .4, display: 'block', mx: 'auto' }} />
                    <Typography sx={{ fontSize: 14, color: G.textMuted }}>
                      {search ? `ไม่พบ "${search}"` : 'ยังไม่มีข้อมูล'}
                    </Typography>
                  </TableCell>
                </TableRow>
              ) : displayedData.map((item, i) => (
                <TableRow key={item.id} sx={{
                  bgcolor: i % 2 !== 0 ? alpha(G.accent, 0.03) : 'transparent',
                  '&:hover': { bgcolor: `${alpha(G.accent, 0.08)} !important` },
                  '&:last-child td': { borderBottom: 0 },
                  '& td': { borderColor: G.border, px: 2, py: 1.25 },
                }}>
                  {mode === 'buy' && (
                    <TableCell padding="checkbox">
                      <Tooltip title={taxMap.has(item.id) ? `อยู่ในใบกำกับเลขที่ ${taxMap.get(item.id)!.number} แล้ว` : "เลือกเพื่อออกใบกำกับรวม"} arrow>
                        <span><Checkbox size="small" checked={taxSel.has(item.id)} disabled={taxMap.has(item.id) || editId !== null}
                          onChange={() => toggleTaxSel(item.id)} sx={{ color: G.textMuted, '&.Mui-checked': { color: G.success } }} /></span>
                      </Tooltip>
                    </TableCell>
                  )}
                  {editId === item.id ? (
                    <>
                      <TableCell>
                        <LocalizationProvider dateAdapter={AdapterDayjs}>
                          <DatePicker value={form.date as Dayjs | null}
                            onChange={v => setForm(f => ({ ...f, date: v }))}
                            slotProps={{ textField: { size: 'small', sx: { minWidth: 140 } } }} />
                        </LocalizationProvider>
                      </TableCell>
                      <TableCell>
                        <TextField size="small" name="firstname" value={form.firstname || ''} onChange={handleChange} fullWidth />
                      </TableCell>
                      <TableCell>
                        {/* เลขบัตร/ที่อยู่ไม่แสดงในตาราง แต่ยังแก้ได้ตอนกดแก้ไข */}
                        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 0.75, minWidth: 180 }}>
                          <TextField size="small" name="lastname" label="นามสกุล" value={form.lastname || ''} onChange={handleChange} fullWidth />
                          <TextField size="small" name="idcard" label="เลขบัตร" value={form.idcard || ''} onChange={handleChange} fullWidth />
                          <TextField size="small" name="address" label="ที่อยู่" value={form.address || ''} onChange={handleChange} fullWidth />
                        </Box>
                      </TableCell>
                      <TableCell>
                        <TextField size="small" name="phone" value={form.phone || ''} onChange={handleChange} fullWidth />
                      </TableCell>
                      <TableCell align="right">
                        <Typography sx={{ fontFamily: MONO, fontSize: 13, fontWeight: 600, color: G.brass }}>
                          {(editTotals ? editTotals.baht : Number(item.weightBaht) || 0).toFixed(editTotals ? 4 : 2)}
                        </Typography>
                        {editLines
                          ? <Typography sx={{ fontSize: 11, color: G.accent }}>แก้แล้ว {toApiLines(editLines).length} รายการ</Typography>
                          : <ItemLine items={item.items} color={G.textMuted} />}
                        <PickupChip status={item.pickup_status} />
                        <Button size="small" sx={{ fontSize: 11, p: 0, minWidth: 0, color: G.accent }}
                          onClick={() => { setDraftLines(editLines ?? selectionFromItems(item.items || [])); setLinesOpen(true); }}>
                          แก้รายการแท่ง
                        </Button>
                      </TableCell>
                      <TableCell align="right" sx={{ display: { xs: 'none', md: 'table-cell' } }}>
                        <Typography sx={{ fontFamily: MONO, fontSize: 13, color: G.textSub }}>
                          {(editTotals ? editTotals.gram : Number(item.weightGram) || 0).toFixed(2)}
                        </Typography>
                      </TableCell>
                      <TableCell align="right">
                        <TextField size="small" name="amount" type="number"
                          value={form.amount || ''} onChange={handleChange} fullWidth
                          inputProps={{ min: 0 }} />
                      </TableCell>
                      <TableCell sx={{ display: { xs: 'none', md: 'table-cell' } }}>
                        <TextField size="small" name="remark"
                          value={form.remark || ''} onChange={handleChange} fullWidth />
                      </TableCell>
                    </>
                  ) : (
                    <>
                      <TableCell>
                        <Typography sx={{ fontSize: 13, fontWeight: 600, color: G.text, fontFamily: MONO }}>
                          {dayjs.utc(item.date).local().format('DD/MM/YY')}
                        </Typography>
                        <Typography sx={{ fontSize: 11, color: G.textMuted, fontFamily: MONO }}>
                          {dayjs.utc(item.date).local().format('HH:mm')} · #{item.id}
                        </Typography>
                      </TableCell>
                      <TableCell><Typography sx={{ fontSize: 13, color: G.text }}>{item.firstname}</Typography></TableCell>
                      <TableCell><Typography sx={{ fontSize: 13, color: G.text }}>{item.lastname}</Typography></TableCell>
                      <TableCell><Typography sx={{ fontSize: 13, color: G.textSub, fontFamily: MONO }}>{item.phone}</Typography></TableCell>
                      <TableCell align="right">
                        <Typography sx={{ fontFamily: MONO, fontSize: 13, fontWeight: 600, color: G.brass }}>
                          {item.weightBaht?.toFixed(2)}
                        </Typography>
                        <ItemLine items={item.items} color={G.textMuted} />
                        <PickupChip status={item.pickup_status} />
                      </TableCell>
                      <TableCell align="right" sx={{ display: { xs: 'none', md: 'table-cell' } }}>
                        <Typography sx={{ fontFamily: MONO, fontSize: 13, color: G.textSub }}>
                          {item.weightGram?.toFixed(2)}
                        </Typography>
                      </TableCell>
                      <TableCell align="right">
                        <Typography sx={{ fontFamily: MONO, fontSize: 13, fontWeight: 600, color: mode === 'buy' ? G.success : G.danger }}>
                          ฿{item.amount?.toLocaleString('th-TH', { minimumFractionDigits: 2 })}
                        </Typography>
                      </TableCell>
                      <TableCell sx={{ display: { xs: 'none', md: 'table-cell' } }}>
                        <Typography sx={{ fontSize: 12, color: G.textMuted, maxWidth: 120, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {item.remark || '—'}
                        </Typography>
                      </TableCell>
                    </>
                  )}
                  <TableCell align="center">
                    <Box sx={{ display: 'flex', gap: 0.75, justifyContent: 'center' }}>
                      {editId === item.id ? (
                        <Tooltip title="บันทึก" arrow>
                          <span>
                            <IconButton size="small" onClick={saveEdit} disabled={savingEdit}
                              sx={{ color: G.success, bgcolor: alpha(G.success, 0.1), borderRadius: '7px',
                                '&:hover': { bgcolor: alpha(G.success, 0.18) } }}>
                              {savingEdit
                                ? <CircularProgress size={14} sx={{ color: G.success }} />
                                : <Save sx={{ fontSize: 16 }} />}
                            </IconButton>
                          </span>
                        </Tooltip>
                      ) : (
                        <Tooltip title="แก้ไข" arrow>
                          <span>
                            <IconButton size="small" onClick={() => startEdit(item)}
                              disabled={opening === item.id || editId !== null}
                              sx={{ color: G.accent, bgcolor: alpha(G.accent, 0.1), borderRadius: '7px',
                                '&:hover': { bgcolor: alpha(G.accent, 0.18) } }}>
                              {opening === item.id
                                ? <CircularProgress size={14} sx={{ color: G.accent }} />
                                : <Edit sx={{ fontSize: 16 }} />}
                            </IconButton>
                          </span>
                        </Tooltip>
                      )}

                      {/* ✅ ปุ่มพิมพ์ — เพิ่มตรงนี้ */}
                      {editId === null && (
                        <Tooltip title="พิมพ์ใบเสร็จ" arrow>
                          <IconButton size="small" onClick={() => printItem(item)} disabled={opening === item.id}
                            sx={{ color: G.brass, bgcolor: alpha(G.brass, 0.1), borderRadius: '7px',
                              '&:hover': { bgcolor: alpha(G.brass, 0.18) } }}>
                            <Print sx={{ fontSize: 16 }} />
                          </IconButton>
                        </Tooltip>
                      )}
                      {editId === null && mode === 'buy' && (() => {
                        const inv = taxMap.get(item.id);
                        return (
                          <Tooltip title={inv ? `ใบกำกับภาษีเลขที่ ${inv.number} (พิมพ์ซ้ำ / ยกเลิก)` : "ออกใบกำกับภาษี (บิลนี้บิลเดียว)"} arrow>
                            <IconButton size="small" onClick={() => setTaxBills([toTaxBill(item)])}
                              sx={{ color: inv ? G.success : G.textMuted, bgcolor: alpha(inv ? G.success : G.textMuted, 0.1), borderRadius: '7px',
                                '&:hover': { bgcolor: alpha(G.accent, 0.16), color: G.accent } }}>
                              <ReceiptLongIcon sx={{ fontSize: 16 }} />
                            </IconButton>
                          </Tooltip>
                        );
                      })()}

                      {editId === null && amlMap.get(item.id)?.status === "report" && (() => {
                        const rec = amlMap.get(item.id)!;
                        return (
                          <Tooltip title={`พิมพ์แบบ ปปง. เลขที่ ${amlRefText(rec)}`} arrow>
                            <IconButton size="small" onClick={() => reprintAml(rec)} disabled={amlOpening === item.id}
                              sx={{ color: G.danger, bgcolor: alpha(G.danger, 0.1), borderRadius: '7px',
                                '&:hover': { bgcolor: alpha(G.danger, 0.18) } }}>
                              {amlOpening === item.id
                                ? <CircularProgress size={14} sx={{ color: G.danger }} />
                                : <PictureAsPdfIcon sx={{ fontSize: 16 }} />}
                            </IconButton>
                          </Tooltip>
                        );
                      })()}
                      {editId === null && (() => {
                        const strs = strMap.get(item.id) ?? [];
                        return (
                          <Tooltip arrow title={strs.length
                            ? `รายงานธุรกรรมน่าสงสัยแล้ว (${strs.map(amlRefText).join(", ")})`
                            : "รายงานธุรกรรมที่มีเหตุอันควรสงสัย (ปปง.1-05-10)"}>
                            <IconButton size="small" onClick={() => openStrDialog(item)}
                              sx={{ color: strs.length ? G.danger : G.textMuted, bgcolor: alpha(strs.length ? G.danger : G.textMuted, 0.08), borderRadius: '7px',
                                '&:hover': { bgcolor: alpha(G.danger, 0.16), color: G.danger } }}>
                              {strs.length ? <FlagIcon sx={{ fontSize: 16 }} /> : <FlagOutlinedIcon sx={{ fontSize: 16 }} />}
                            </IconButton>
                          </Tooltip>
                        );
                      })()}
                      <Tooltip title="ลบ" arrow>
                        <IconButton size="small" onClick={() => handleDelete(item.id)} disabled={deleting === item.id || editId === item.id}
                          sx={{ color: G.danger, bgcolor: alpha(G.danger, 0.1), borderRadius: '7px',
                            '&:hover': { bgcolor: alpha(G.danger, 0.18) } }}>
                          {deleting === item.id
                            ? <CircularProgress size={14} sx={{ color: G.danger }} />
                            : <Delete sx={{ fontSize: 16 }} />}
                        </IconButton>
                      </Tooltip>
                    </Box>
                  </TableCell>
                </TableRow>
              ))}

              {/* Totals row */}
              {displayedData.length > 0 && (
                <TableRow sx={{ bgcolor: alpha(G.accent, 0.04), '& td': { borderTop: `1px solid ${G.border}`, py: 1.5, px: 2 } }}>
                  {mode === 'buy' && <TableCell />}
                  {/* วันที่ + ชื่อ + นามสกุล + เบอร์โทร */}
                  <TableCell colSpan={4}>
                    <Typography sx={{ fontSize: 13, fontWeight: 600, color: G.textSub }}>
                      รวม {filteredData.length} รายการ
                    </Typography>
                  </TableCell>
                  <TableCell align="right">
                    <Typography sx={{ fontFamily: MONO, fontSize: 13, fontWeight: 700, color: G.brass }}>
                      {totals.totalWeightBaht.toFixed(2)}
                    </Typography>
                  </TableCell>
                  <TableCell align="right" sx={{ display: { xs: 'none', md: 'table-cell' } }}>
                    <Typography sx={{ fontFamily: MONO, fontSize: 13, fontWeight: 600, color: G.textSub }}>
                      {totals.totalWeightGram.toFixed(2)}
                    </Typography>
                  </TableCell>
                  <TableCell align="right">
                    <Typography sx={{ fontFamily: MONO, fontSize: 13, fontWeight: 700, color: G.success }}>
                      ฿{totals.totalAmount.toLocaleString('th-TH', { minimumFractionDigits: 2 })}
                    </Typography>
                  </TableCell>
                  <TableCell sx={{ display: { xs: 'none', md: 'table-cell' } }} />
                  <TableCell />
                </TableRow>
              )}
            </TableBody>
          </Table>
        </MobileCardTable>

        <Box sx={{ borderTop: `1px solid ${G.border}` }}>
          <TablePagination
            rowsPerPageOptions={[5, 10, 25, 50]}
            component="div"
            count={filteredData.length}
            rowsPerPage={rowsPerPage}
            page={page}
            onPageChange={(_, p) => setPage(p)}
            onRowsPerPageChange={e => { setRowsPerPage(parseInt(e.target.value, 10)); setPage(0); }}
            labelRowsPerPage="แถวต่อหน้า:"
            labelDisplayedRows={({ from, to, count }) => `${from}–${to} จาก ${count}`}
            sx={{ '& .MuiTablePagination-toolbar': { color: G.textMuted, fontSize: 12.5 } }}
          />
        </Box>
      </Paper>

      {/* ── Summary stats ── */}
      <Paper sx={paperSx} elevation={0}>
        <Box sx={{ p: 2.5, borderBottom: `1px dashed ${G.border}` }}>
          <Typography sx={{ fontSize: 14, fontWeight: 600, color: G.text }}>สรุปสถิติ</Typography>
        </Box>
        <Grid container>
          {[
            { label: 'รายการทั้งหมด', value: data.filter(d => d.mode === 'buy' || d.mode === 'sell').length, color: G.accent },   // ไม่นับรายการแลกเปลี่ยน
            { label: 'รายการที่แสดง', value: filteredData.length, color: G.success },
            { label: 'น้ำหนักเฉลี่ย (บาท)', value: filteredData.length > 0 ? (totals.totalWeightBaht / filteredData.length).toFixed(2) : '0.00', color: G.brass },
            { label: 'มูลค่าเฉลี่ย (฿)', value: filteredData.length > 0 ? (totals.totalAmount / filteredData.length).toFixed(2) : '0.00', color: G.textSub },
          ].map((s, i) => (
            <Grid item xs={6} md={3} key={s.label}>
              <Box sx={{ p: 2.5, borderRight: i < 3 ? `1px solid ${G.border}` : 0 }}>
                <Typography sx={{ fontSize: 11, color: G.textMuted, mb: 0.75, textTransform: 'uppercase', letterSpacing: '.06em', fontWeight: 600 }}>{s.label}</Typography>
                <Typography sx={{ fontFamily: MONO, fontSize: 22, fontWeight: 600, color: s.color }}>{s.value}</Typography>
              </Box>
            </Grid>
          ))}
        </Grid>
      </Paper>

      <TaxInvoiceDialog open={taxBills.length > 0} onClose={() => setTaxBills([])} entity="bar_gold" bills={taxBills}
        existing={taxBills.length === 1 ? taxMap.get(taxBills[0].id) : undefined}
        onChanged={() => { loadTaxMap(); setTaxSel(new Set()); }} notify={notify} />

      <StrReportDialog open={!!strTx} onClose={() => setStrTx(null)} tx={strTx}
        existing={strTx ? strMap.get(strTx.id) ?? [] : []} initialExtra={strInitial} notify={notify}
        onCreated={(rec) => setStrMap(m => new Map(m).set(rec.entity_id, [...(m.get(rec.entity_id) ?? []), rec]))} />

      {/* 🪙 แก้รายการแท่งของบิล */}
      <Dialog open={linesOpen} onClose={() => setLinesOpen(false)} maxWidth="md" fullWidth
        PaperProps={{ sx: { borderRadius: '14px', bgcolor: G.paper, border: `1px solid ${G.border}` } }}>
        <DialogTitle sx={{ color: G.text, fontWeight: 600 }}>แก้รายการแท่ง</DialogTitle>
        <DialogContent dividers>
          {editingItem && (editingItem.items || []).length === 0 && (
            <Alert severity="info" sx={{ mb: 2 }}>
              บิลนี้เป็นบิลเก่าที่ไม่ได้แยกขนาด (น้ำหนักเดิม {editingItem.weightBaht} บาท) — ถ้าใส่รายการแท่ง บิลจะเริ่มมีผลกับสต๊อก
            </Alert>
          )}
          <BarLinesEditor sizes={sizes} value={draftLines} onChange={setDraftLines} allowOther
            stock={stock} warnOverStock={editingItem?.mode === "buy" && hasOpening} heldByThisBill={heldByEditing} />
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2, gap: 1 }}>
          <Button onClick={() => setLinesOpen(false)}
            sx={{ color: G.textSub, border: `1px solid ${G.border}`, borderRadius: '8px' }}>ยกเลิก</Button>
          <Button disabled={toApiLines(draftLines).length === 0}
            onClick={() => { setEditLines(draftLines); setLinesOpen(false); }}
            sx={{ bgcolor: G.accent, color: '#fff', borderRadius: '8px', '&:hover': { bgcolor: alpha(G.accent, 0.85) } }}>
            ใช้รายการนี้
          </Button>
        </DialogActions>
      </Dialog>

      <Snackbar open={snackbar.open} autoHideDuration={snackbar.severity === 'success' ? 3000 : 7000} onClose={handleClose}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}>
        <Alert severity={snackbar.severity} onClose={handleClose}>{snackbar.message}</Alert>
      </Snackbar>

      <Dialog open={confirmOpen} PaperProps={{ sx: { borderRadius: '14px', bgcolor: G.paper, border: `1px solid ${G.border}` } }}>
        <DialogTitle sx={{ color: G.text, fontWeight: 600 }}>ยืนยันการลบ</DialogTitle>
        <DialogContent><Typography sx={{ color: G.textSub }}>คุณต้องการลบรายการนี้หรือไม่?</Typography></DialogContent>
        <DialogActions sx={{ px: 3, pb: 2, gap: 1 }}>
          <Button onClick={() => setConfirmOpen(false)}
            sx={{ color: G.textSub, border: `1px solid ${G.border}`, borderRadius: '8px' }}>
            ยกเลิก
          </Button>
          <Button onClick={confirmDelete}
            sx={{ bgcolor: G.danger, color: '#fff', borderRadius: '8px',
              '&:hover': { bgcolor: alpha(G.danger, 0.85) } }}>
            ลบ
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
}
