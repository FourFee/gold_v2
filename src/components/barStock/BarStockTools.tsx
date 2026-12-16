// path: gold/src/components/barStock/BarStockTools.tsx
// 🧰 เครื่องมือเสริมของหน้าสต๊อกทองแท่ง
//   - CountHistoryDialog : ประวัติการนับสต๊อก + สรุปขาด/เกินรายขนาด
//   - RecastDialog       : แปลงขนาดแท่ง (หลอม 10 บาท → 1 บาท × 10) + ยกเลิกได้
//   - SnapshotDialog     : ดูยอดสต๊อก ณ สิ้นวันที่เลือก
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Alert, Box, Button, Chip, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle,
  IconButton, MenuItem, Stack, TextField, Tooltip, Typography, useMediaQuery,
} from "@mui/material";
import { useTheme } from "@mui/material/styles";
import DeleteOutlineIcon from "@mui/icons-material/DeleteOutline";
import dayjs from "dayjs";
import utc from "dayjs/plugin/utc";
import buddhistEra from "dayjs/plugin/buddhistEra";
import "dayjs/locale/th";
import { API_BASE } from "../../config";
import { errText } from "../../utils/errText";
import { makeG, type GTokens } from "../../utils/dashboardTokens";
import type { StockRow } from "../../types/barStock";

dayjs.extend(utc);
dayjs.extend(buddhistEra);

const MONO = '"JetBrains Mono", ui-monospace, monospace';
const KANIT = '"Kanit","Sarabun",system-ui,sans-serif';
const fmt = (n: number, d = 2) => n.toLocaleString("th-TH", { minimumFractionDigits: d, maximumFractionDigits: d });
/** วันที่จาก backend เป็น UTC ไม่มี timezone → แสดงเป็นเวลาไทย */
const thDate = (s: string) => dayjs.utc(s).local().locale("th").format("D MMM BB HH:mm");
const signed = (n: number) => (n > 0 ? `+${n}` : String(n));

function ToolDialog({ open, onClose, title, children, actions, maxWidth = "sm" }: {
  open: boolean; onClose: () => void; title: React.ReactNode; children: React.ReactNode;
  actions?: React.ReactNode; maxWidth?: "sm" | "md";
}) {
  const theme = useTheme();
  const G = makeG(theme);
  const full = useMediaQuery(theme.breakpoints.down("sm"));
  return (
    <Dialog open={open} onClose={onClose} fullWidth maxWidth={maxWidth} fullScreen={full}
      PaperProps={{ sx: { bgcolor: G.paper, backgroundImage: "none", border: full ? "none" : `1px solid ${G.border}` } }}>
      <DialogTitle sx={{ fontFamily: KANIT, fontWeight: 500, color: G.text, pb: 1 }}>{title}</DialogTitle>
      <DialogContent dividers sx={{ borderColor: G.border }}>{children}</DialogContent>
      <DialogActions sx={{ px: 3, pb: 2, gap: 1, flexWrap: "wrap" }}>
        {actions}
        <Button onClick={onClose} sx={{ color: G.textMuted }}>ปิด</Button>
      </DialogActions>
    </Dialog>
  );
}

function StatBox({ label, value, color, G }: { label: string; value: React.ReactNode; color?: string; G: GTokens }) {
  return (
    <Box sx={{ p: 1.5, borderRadius: "10px", bgcolor: G.paper2, border: `1px solid ${G.border}`, minWidth: 0 }}>
      <Typography sx={{ fontSize: 11, color: G.textMuted, letterSpacing: 0.5 }}>{label}</Typography>
      <Typography sx={{ fontFamily: MONO, fontWeight: 700, fontSize: { xs: 16, sm: 19 }, color: color ?? G.text }}>
        {value}
      </Typography>
    </Box>
  );
}

// ───────────────────────── 📊 ประวัติการนับ ─────────────────────────
type HistRow = { size_id: number | null; label: string; diff: number; diff_gram: number };
type HistSession = { date: string; source: "opening" | "adjust"; note: string; rows: HistRow[];
                     short_pieces: number; over_pieces: number; net_gram: number };
type HistBySize = { size_id: number; label: string; short_times: number; short_pieces: number;
                    over_pieces: number; net_pieces: number; net_gram: number };
type History = { sessions: HistSession[]; by_size: HistBySize[]; total_short_pieces: number;
                 total_over_pieces: number; total_net_gram: number };

export function CountHistoryDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const theme = useTheme();
  const G = makeG(theme);
  const [data, setData] = useState<History | null>(null);
  const [err, setErr] = useState("");
  useEffect(() => {
    if (!open) return;
    setData(null); setErr("");
    fetch(`${API_BASE}/bar-stock/count-history?limit=100`)
      .then(async r => { const j = await r.json(); if (!r.ok) throw new Error(errText(j?.detail, "โหลดไม่สำเร็จ")); return j; })
      .then(setData).catch(e => setErr((e as Error).message));
  }, [open]);
  const adjustCount = data?.sessions.filter(s => s.source === "adjust").length ?? 0;

  return (
    <ToolDialog open={open} onClose={onClose} maxWidth="md" title="ประวัติการนับสต๊อก">
      {err && <Alert severity="error">{err}</Alert>}
      {!data && !err && <Box sx={{ textAlign: "center", py: 4 }}><CircularProgress size={28} /></Box>}
      {data && (
        <Stack spacing={2.5}>
          <Box sx={{ display: "grid", gridTemplateColumns: { xs: "1fr 1fr", sm: "repeat(4, 1fr)" }, gap: 1 }}>
            <StatBox G={G} label="ครั้งที่นับไม่ตรง" value={adjustCount} />
            <StatBox G={G} label="แท่งขาดรวม" value={data.total_short_pieces} color={data.total_short_pieces ? G.danger : undefined} />
            <StatBox G={G} label="แท่งเกินรวม" value={data.total_over_pieces} />
            <StatBox G={G} label="ส่วนต่างสุทธิ (ก.)" value={fmt(data.total_net_gram, 2)}
              color={data.total_net_gram < 0 ? G.danger : undefined} />
          </Box>

          {data.by_size.length > 0 && (
            <Box>
              <Typography sx={{ fontFamily: KANIT, fontSize: 14, color: G.text, mb: 1 }}>สรุปรายขนาด</Typography>
              <Box sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", sm: "1fr 1fr" }, gap: 1 }}>
                {data.by_size.map(r => (
                  <Box key={r.size_id} sx={{ p: 1.25, borderRadius: "10px", border: `1px solid ${G.border}`,
                    borderLeft: `3px solid ${r.short_times >= 2 ? G.danger : r.short_times ? G.warning : G.success}` }}>
                    <Stack direction="row" justifyContent="space-between" alignItems="center">
                      <Typography sx={{ fontWeight: 600, color: G.text }}>{r.label}</Typography>
                      <Typography sx={{ fontFamily: MONO, fontWeight: 700, color: r.net_pieces < 0 ? G.danger : G.text }}>
                        {signed(r.net_pieces)} แท่ง
                      </Typography>
                    </Stack>
                    <Typography sx={{ fontSize: 12, color: G.textMuted }}>
                      ขาด {r.short_times} ครั้ง ({r.short_pieces} แท่ง) · เกิน {r.over_pieces} แท่ง · {fmt(r.net_gram, 2)} ก.
                    </Typography>
                  </Box>
                ))}
              </Box>
            </Box>
          )}

          <Box>
            <Typography sx={{ fontFamily: KANIT, fontSize: 14, color: G.text, mb: 1 }}>การนับแต่ละครั้ง</Typography>
            {data.sessions.length === 0 && (
              <Typography sx={{ color: G.textMuted, fontSize: 13 }}>ยังไม่เคยนับสต๊อก</Typography>
            )}
            <Stack spacing={1}>
              {data.sessions.map(s => (
                <Box key={s.date} sx={{ p: 1.25, borderRadius: "10px", bgcolor: G.paper2, border: `1px solid ${G.border}` }}>
                  <Stack direction="row" justifyContent="space-between" alignItems="center" flexWrap="wrap" gap={0.5}>
                    <Typography sx={{ fontFamily: MONO, fontSize: 13, color: G.text }}>{thDate(s.date)}</Typography>
                    {s.source === "opening"
                      ? <Chip size="small" label="ยอดยกมา" sx={{ bgcolor: G.brassBg, color: G.brassLight }} />
                      : <Stack direction="row" gap={0.5}>
                          {s.short_pieces > 0 && <Chip size="small" label={`ขาด ${s.short_pieces}`} sx={{ bgcolor: G.dangerBg, color: G.danger }} />}
                          {s.over_pieces > 0 && <Chip size="small" label={`เกิน ${s.over_pieces}`} sx={{ bgcolor: G.successBg, color: G.success }} />}
                        </Stack>}
                  </Stack>
                  {s.note && <Typography sx={{ fontSize: 12, color: G.textMuted, mt: 0.25 }}>📝 {s.note}</Typography>}
                  {s.source === "adjust" && (
                    <Box sx={{ mt: 0.75, display: "flex", flexWrap: "wrap", gap: 0.75 }}>
                      {s.rows.map((r, i) => (
                        <Box key={i} sx={{ fontSize: 12.5, px: 1, py: 0.25, borderRadius: "8px", border: `1px solid ${G.border}` }}>
                          {r.label} <Box component="b" sx={{ fontFamily: MONO, color: r.diff < 0 ? G.danger : G.success }}>{signed(r.diff)}</Box>
                        </Box>
                      ))}
                    </Box>
                  )}
                </Box>
              ))}
            </Stack>
            <Typography sx={{ fontSize: 11.5, color: G.textDim, mt: 1 }}>
              * ครั้งที่นับแล้วตรงกับระบบทุกขนาดจะไม่แสดงในประวัติ
            </Typography>
          </Box>
        </Stack>
      )}
    </ToolDialog>
  );
}

// ───────────────────────── 🔄 แปลงขนาดแท่ง ─────────────────────────
type Recast = { id: number; date: string; note: string;
                from: { label: string; qty: number; weight_gram: number } | null;
                to: { label: string; qty: number; weight_gram: number } | null };

export function RecastDialog({ open, onClose, sizes, onDone }: {
  open: boolean; onClose: () => void; sizes: StockRow[]; onDone: (msg: string) => void;
}) {
  const theme = useTheme();
  const G = makeG(theme);
  const [fromId, setFromId] = useState<number | "">("");
  const [fromQty, setFromQty] = useState("1");
  const [toId, setToId] = useState<number | "">("");
  const [toQty, setToQty] = useState("");
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState("");
  const [list, setList] = useState<Recast[]>([]);
  const [confirmDel, setConfirmDel] = useState<number | null>(null);

  const loadList = useCallback(() => {
    fetch(`${API_BASE}/bar-stock/recast?limit=20`).then(r => (r.ok ? r.json() : [])).then(setList).catch(() => setList([]));
  }, []);
  useEffect(() => {
    if (!open) return;
    setFromId(""); setFromQty("1"); setToId(""); setToQty(""); setNote(""); setErr(""); setConfirmDel(null);
    loadList();
  }, [open, loadList]);

  const from = sizes.find(s => s.size_id === fromId);
  const to = sizes.find(s => s.size_id === toId);
  const fq = parseInt(fromQty, 10) || 0;
  const tq = parseInt(toQty, 10) || 0;
  const fromGram = from ? from.weight_gram * fq : 0;
  const toGram = to ? to.weight_gram * tq : 0;
  const diff = toGram - fromGram;
  // จำนวนปลายทางที่น้ำหนักเท่ากันพอดี (ถ้าหารลงตัว)
  const exactTo = useMemo(() => {
    if (!from || !to || fq <= 0) return null;
    const n = (from.weight_gram * fq) / to.weight_gram;
    return Math.abs(n - Math.round(n)) < 0.01 ? Math.round(n) : null;
  }, [from, to, fq]);
  useEffect(() => { if (exactTo !== null) setToQty(String(exactTo)); }, [exactTo]);

  const save = async () => {
    setErr("");
    if (!from || !to || fq <= 0 || tq <= 0) { setErr("เลือกขนาดและกรอกจำนวนให้ครบ"); return; }
    setSaving(true);
    try {
      const r = await fetch(`${API_BASE}/bar-stock/recast`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ from_size_id: from.size_id, from_qty: fq, to_size_id: to.size_id, to_qty: tq, note: note || null }),
      });
      const j = await r.json();
      if (!r.ok) throw new Error(errText(j?.detail, "บันทึกไม่สำเร็จ"));
      onDone(`✅ แปลงแท่งแล้ว: ${j.label}`);
      setFromId(""); setToId(""); setToQty(""); setFromQty("1"); setNote("");
      loadList();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const del = async (id: number) => {
    setErr("");
    try {
      const r = await fetch(`${API_BASE}/bar-stock/recast/${id}`, { method: "DELETE" });
      const j = await r.json();
      if (!r.ok) throw new Error(errText(j?.detail, "ยกเลิกไม่สำเร็จ"));
      onDone("✅ ยกเลิกการแปลงแท่งแล้ว");
      setConfirmDel(null);
      loadList();
    } catch (e) {
      setErr((e as Error).message);
    }
  };

  const sizeMenu = sizes.map(s => (
    <MenuItem key={s.size_id} value={s.size_id}>{s.label} <Box component="span" sx={{ ml: 1, color: G.textMuted, fontSize: 12 }}>มี {s.qty}</Box></MenuItem>
  ));

  return (
    <ToolDialog open={open} onClose={() => (saving ? null : onClose())} title="แปลงขนาดแท่ง"
      actions={
        <Button variant="contained" onClick={save} disabled={saving || !from || !to || fq <= 0 || tq <= 0}
          sx={{ bgcolor: G.brassLight, color: G.paper, fontFamily: KANIT, "&:hover": { bgcolor: G.brass } }}>
          {saving ? "กำลังบันทึก..." : "บันทึกการแปลง"}
        </Button>
      }>
      <Typography sx={{ fontSize: 13, color: G.textMuted, mb: 2 }}>
        เช่น หลอมแท่ง 10 บาท 1 แท่ง ทำเป็นแท่ง 1 บาท 10 แท่ง — ระบบจะตัดขนาดต้นทางและเพิ่มขนาดปลายทางให้
      </Typography>
      {err && <Alert severity="error" sx={{ mb: 2 }}>{err}</Alert>}
      <Box sx={{ display: "grid", gridTemplateColumns: "minmax(0,1fr) 96px", gap: 1.25, mb: 1.25 }}>
        <TextField select size="small" label="จากขนาด (ตัดออก)" value={fromId} onChange={e => setFromId(Number(e.target.value))}>{sizeMenu}</TextField>
        <TextField size="small" type="number" label="จำนวน" value={fromQty} onChange={e => setFromQty(e.target.value)} inputProps={{ min: 1 }} />
        <TextField select size="small" label="เป็นขนาด (เพิ่มเข้า)" value={toId} onChange={e => setToId(Number(e.target.value))}>{sizeMenu}</TextField>
        <TextField size="small" type="number" label="จำนวน" value={toQty} onChange={e => setToQty(e.target.value)} inputProps={{ min: 1 }} />
      </Box>
      <TextField fullWidth size="small" label="หมายเหตุ (ไม่บังคับ)" value={note} onChange={e => setNote(e.target.value)} sx={{ mb: 1.5 }} />
      {from && to && fq > 0 && tq > 0 && (
        <Box sx={{ p: 1.25, borderRadius: "10px", bgcolor: G.paper2,
          borderLeft: `4px solid ${Math.abs(diff) < 0.01 ? G.success : G.warning}`, fontSize: 13 }}>
          <Box sx={{ fontFamily: MONO }}>{fmt(fromGram, 3)} ก. → {fmt(toGram, 3)} ก.</Box>
          <Box sx={{ color: Math.abs(diff) < 0.01 ? G.success : G.warning, fontWeight: 600 }}>
            {Math.abs(diff) < 0.01 ? "น้ำหนักเท่ากันพอดี" : `น้ำหนัก${diff > 0 ? "เพิ่มขึ้น" : "ลดลง"} ${fmt(Math.abs(diff), 3)} ก. — ตรวจจำนวนอีกครั้ง`}
          </Box>
          {from.enforce_stock !== false && fq > from.qty && (
            <Box sx={{ color: G.danger, mt: 0.5 }}>{from.label} มีแค่ {from.qty} แท่ง</Box>
          )}
        </Box>
      )}

      <Typography sx={{ fontFamily: KANIT, fontSize: 14, color: G.text, mt: 3, mb: 1 }}>แปลงล่าสุด</Typography>
      {list.length === 0 && <Typography sx={{ fontSize: 13, color: G.textMuted }}>ยังไม่มีรายการ</Typography>}
      <Stack spacing={0.75}>
        {list.map(r => (
          <Stack key={r.id} direction="row" alignItems="center" gap={1}
            sx={{ p: 1, borderRadius: "10px", border: `1px solid ${G.border}` }}>
            <Box sx={{ flex: 1, minWidth: 0 }}>
              <Typography sx={{ fontSize: 13.5, color: G.text, fontWeight: 600 }}>
                {r.from ? `${r.from.label} × ${r.from.qty}` : "?"} → {r.to ? `${r.to.label} × ${r.to.qty}` : "?"}
              </Typography>
              <Typography sx={{ fontSize: 11.5, color: G.textMuted, fontFamily: MONO }}>{thDate(r.date)}</Typography>
            </Box>
            {confirmDel === r.id ? (
              <>
                <Button size="small" color="error" variant="contained" onClick={() => del(r.id)}>ยืนยันยกเลิก</Button>
                <Button size="small" onClick={() => setConfirmDel(null)}>ไม่</Button>
              </>
            ) : (
              <Tooltip title="ยกเลิกการแปลงนี้ (คืนยอดทั้ง 2 ขนาด)">
                <IconButton size="small" onClick={() => setConfirmDel(r.id)} sx={{ color: G.textMuted }}>
                  <DeleteOutlineIcon fontSize="small" />
                </IconButton>
              </Tooltip>
            )}
          </Stack>
        ))}
      </Stack>
    </ToolDialog>
  );
}

// ───────────────────────── 📈 สต๊อกย้อนหลัง ─────────────────────────
type Snap = { date: string; total_gram: number; total_baht: number;
              sizes: { size_id: number; label: string; weight_gram: number; qty: number; total_gram: number; total_baht: number }[] };

export function SnapshotDialog({ open, onClose, current }: { open: boolean; onClose: () => void; current: StockRow[] }) {
  const theme = useTheme();
  const G = makeG(theme);
  const [day, setDay] = useState(() => dayjs().subtract(1, "day").format("YYYY-MM-DD"));
  const [snap, setSnap] = useState<Snap | null>(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState("");
  useEffect(() => {
    if (!open || !day) return;
    setLoading(true); setErr("");
    fetch(`${API_BASE}/bar-stock/snapshot?date=${day}`)
      .then(async r => { const j = await r.json(); if (!r.ok) throw new Error(errText(j?.detail, "โหลดไม่สำเร็จ")); return j; })
      .then(setSnap).catch(e => { setErr((e as Error).message); setSnap(null); })
      .finally(() => setLoading(false));
  }, [open, day]);
  const nowBy = useMemo(() => Object.fromEntries(current.map(s => [s.size_id, s.qty])), [current]);
  const rows = snap ? [...snap.sizes].sort((a, b) => b.weight_gram - a.weight_gram) : [];

  return (
    <ToolDialog open={open} onClose={onClose} title="ดูสต๊อกย้อนหลัง">
      <Stack direction="row" gap={1} alignItems="center" flexWrap="wrap" sx={{ mb: 2 }}>
        <TextField size="small" type="date" label="ยอด ณ สิ้นวันที่" value={day}
          onChange={e => setDay(e.target.value)} InputLabelProps={{ shrink: true }}
          inputProps={{ max: dayjs().format("YYYY-MM-DD") }} sx={{ flex: { xs: "1 1 100%", sm: "0 0 200px" } }} />
        {[1, 7, 30].map(n => (
          <Chip key={n} label={n === 1 ? "เมื่อวาน" : `${n} วันก่อน`} onClick={() => setDay(dayjs().subtract(n, "day").format("YYYY-MM-DD"))}
            variant={day === dayjs().subtract(n, "day").format("YYYY-MM-DD") ? "filled" : "outlined"} />
        ))}
      </Stack>
      {err && <Alert severity="error">{err}</Alert>}
      {loading && <Box sx={{ textAlign: "center", py: 3 }}><CircularProgress size={26} /></Box>}
      {snap && !loading && (
        <>
          <Box sx={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 1, mb: 2 }}>
            <StatBox G={G} label={`รวม ณ ${dayjs(snap.date).locale("th").format("D MMM BB")} (ก.)`} value={fmt(snap.total_gram, 3)} />
            <StatBox G={G} label="รวม (บาท)" value={fmt(snap.total_baht, 4)} color={G.brassLight} />
          </Box>
          <Box sx={{ display: "grid", gridTemplateColumns: "minmax(0,1fr) auto auto", columnGap: 0, rowGap: 0, alignItems: "stretch" }}>
            <Typography sx={{ fontSize: 11, color: G.textMuted }}>ขนาด</Typography>
            <Typography sx={{ fontSize: 11, color: G.textMuted, textAlign: "right", pl: 3, pb: 0.5 }}>วันนั้น</Typography>
            <Typography sx={{ fontSize: 11, color: G.textMuted, textAlign: "right", pl: 3, pb: 0.5 }}>เทียบวันนี้</Typography>
            {rows.map(r => {
              const d = (nowBy[r.size_id] ?? 0) - r.qty;
              return (
                <Box key={r.size_id} sx={{ display: "contents" }}>
                  <Typography sx={{ display: "flex", alignItems: "center", fontSize: 14, color: G.text, py: 0.5, borderTop: `1px solid ${G.border}` }}>{r.label}</Typography>
                  <Typography sx={{ fontFamily: MONO, fontWeight: 700, display: "flex", alignItems: "center", justifyContent: "flex-end", pl: 3, py: 0.5, borderTop: `1px solid ${G.border}`,
                    color: r.qty === 0 ? G.textDim : G.text }}>{r.qty}</Typography>
                  <Typography sx={{ fontFamily: MONO, fontSize: 13, display: "flex", alignItems: "center", justifyContent: "flex-end", pl: 3, py: 0.5, borderTop: `1px solid ${G.border}`,
                    color: d === 0 ? G.textDim : d > 0 ? G.success : G.danger }}>{d === 0 ? "—" : signed(d)}</Typography>
                </Box>
              );
            })}
          </Box>
          <Typography sx={{ fontSize: 11.5, color: G.textDim, mt: 1.5 }}>
            * คำนวณจากความเคลื่อนไหวทั้งหมดจนถึงสิ้นวันที่เลือก (เวลาไทย) · บิลรอรับทองนับว่าออกไปแล้ว
          </Typography>
        </>
      )}
    </ToolDialog>
  );
}
