// path: src/components/BarLinesEditor.tsx
// 🪙 เลือกขนาดทองแท่ง × จำนวน (+ แท่ง "อื่นๆ" ที่น้ำหนักไม่มาตรฐาน — ไม่นับสต๊อก)
// ใช้ร่วมกันในหน้า ซื้อขายทองแท่ง / แลกทองแท่ง / แก้ไขรายการ

import { useCallback, useEffect, useState } from "react";
import {
  Box, Button, Card, CardActionArea, Chip, Grid, IconButton, Stack,
  TextField, Typography, alpha,
} from "@mui/material";
import { useTheme } from "@mui/material/styles";
import { makeG } from "../utils/dashboardTokens";
import AddIcon from "@mui/icons-material/Add";
import RemoveIcon from "@mui/icons-material/Remove";
import DeleteIcon from "@mui/icons-material/Delete";
import { API_BASE } from "../config";

export const BAR_GRAM_PER_BAHT = 15.244; // ทองแท่ง 96.5%

export interface BarSize {
  id: number;
  code: string;
  label: string;
  weight_gram: number;
  weight_baht: number;
  /** false = แท่งเล็ก ยอดประมาณ ขายเกินสต๊อกได้ (แค่เตือน) */
  enforce_stock?: boolean;
}

export interface OtherLine {
  weight_gram: string; // กรัมต่อแท่ง
  qty: number;
}

export interface BarSelection {
  counts: Record<number, number>; // size_id -> จำนวนแท่ง
  others: OtherLine[];
}

export interface ApiLine {
  size_id: number | null;
  qty: number;
  weight_gram?: number;
}

export interface BarItem {
  size_id: number | null;
  label: string;
  qty: number;
  weight_gram: number;
  weight_gram_each: number;
  in_stock: boolean;
}

export const emptySelection = (): BarSelection => ({ counts: {}, others: [] });

export function toApiLines(sel: BarSelection): ApiLine[] {
  const lines: ApiLine[] = Object.entries(sel.counts)
    .filter(([, q]) => q > 0)
    .map(([id, q]) => ({ size_id: Number(id), qty: q }));
  sel.others.forEach((o) => {
    const g = parseFloat(o.weight_gram);
    if (g > 0 && o.qty > 0) lines.push({ size_id: null, qty: o.qty, weight_gram: g });
  });
  return lines;
}

export function selectionFromItems(items: BarItem[]): BarSelection {
  const sel = emptySelection();
  items.forEach((i) => {
    if (i.size_id != null) sel.counts[i.size_id] = (sel.counts[i.size_id] || 0) + i.qty;
    else sel.others.push({ weight_gram: String(i.weight_gram_each), qty: i.qty });
  });
  return sel;
}

export function selectionTotals(sel: BarSelection, sizes: BarSize[]) {
  let pieces = 0;
  let gram = 0;
  let stockGram = 0;
  sizes.forEach((s) => {
    const q = sel.counts[s.id] || 0;
    pieces += q;
    gram += q * s.weight_gram;
    stockGram += q * s.weight_gram;
  });
  sel.others.forEach((o) => {
    const g = parseFloat(o.weight_gram);
    if (g > 0 && o.qty > 0) {
      pieces += o.qty;
      gram += g * o.qty;
    }
  });
  return { pieces, gram, baht: gram / BAR_GRAM_PER_BAHT, stockGram, otherGram: gram - stockGram };
}

/** รายการแท่งเป็นข้อความสำหรับพิมพ์ใบเสร็จ เช่น ["5 บาท x 2", "อื่นๆ 3.20 ก. x 1"] */
export function selectionItemsText(sel: BarSelection, sizes: BarSize[]): string[] {
  const out: string[] = [];
  sizes.forEach((s) => {
    const q = sel.counts[s.id] || 0;
    if (q > 0) out.push(`${s.label} x ${q}`);
  });
  sel.others.forEach((o) => {
    const g = parseFloat(o.weight_gram);
    if (g > 0 && o.qty > 0) out.push(`อื่นๆ ${g.toFixed(2)} ก. x ${o.qty}`);
  });
  return out;
}

/** รายการแท่งของบิลที่บันทึกแล้ว เป็นข้อความสำหรับพิมพ์ */
export function itemsText(items: BarItem[]): string[] {
  return items.map((i) => (i.size_id != null
    ? `${i.label} x ${i.qty}`
    : `อื่นๆ ${i.weight_gram_each.toFixed(2)} ก. x ${i.qty}`));
}

/** โหลดขนาดแท่ง + สต๊อกคงเหลือ */
export function useBarSizes() {
  const [sizes, setSizes] = useState<BarSize[]>([]);
  const [stock, setStock] = useState<Record<number, number>>({});
  const [hasOpening, setHasOpening] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    try {
      const [sRes, kRes] = await Promise.all([
        fetch(`${API_BASE}/bar-stock/sizes`),
        fetch(`${API_BASE}/bar-stock`),
      ]);
      if (!sRes.ok || !kRes.ok) throw new Error("โหลดขนาดทองแท่งไม่สำเร็จ");
      const s: BarSize[] = await sRes.json();
      const k = await kRes.json();
      setSizes(s);
      const m: Record<number, number> = {};
      (k.sizes || []).forEach((r: any) => (m[r.size_id] = r.qty));
      setStock(m);
      setHasOpening(!!k.has_opening);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  useEffect(() => {
    reload();
  }, [reload]);

  return { sizes, stock, hasOpening, error, reload };
}

interface Props {
  sizes: BarSize[];
  value: BarSelection;
  onChange: (v: BarSelection) => void;
  /** แสดงช่อง "อื่นๆ" (หน้าแลกทองไม่ใช้) */
  allowOther?: boolean;
  /** แสดงจำนวนคงเหลือและเตือนถ้าเลือกเกิน (ใช้ตอนร้านขายออก / แลก) */
  stock?: Record<number, number>;
  warnOverStock?: boolean;
  /** จำนวนแท่งที่บิลนี้ถืออยู่แล้ว (ตอนแก้ไขบิล ให้นับคืนก่อนเทียบสต๊อก) */
  heldByThisBill?: Record<number, number>;
}

export default function BarLinesEditor({
  sizes, value, onChange, allowOther = true, stock, warnOverStock = false, heldByThisBill = {},
}: Props) {
  const G = makeG(useTheme());
  const setCount = (id: number, q: number) => {
    const counts = { ...value.counts, [id]: Math.max(0, Math.floor(q || 0)) };
    onChange({ ...value, counts });
  };

  const setOther = (idx: number, patch: Partial<OtherLine>) => {
    const others = value.others.map((o, i) => (i === idx ? { ...o, ...patch } : o));
    onChange({ ...value, others });
  };

  const totals = selectionTotals(value, sizes);

  return (
    <Box>
      <Typography sx={{ fontSize: 13, fontWeight: 600, color: G.textSub, mb: 1 }}>
        เลือกขนาดแท่งและจำนวน
      </Typography>

      <Grid container spacing={1.5}>
        {sizes.map((s) => {
          const q = value.counts[s.id] || 0;
          const available = stock ? (stock[s.id] || 0) + (heldByThisBill[s.id] || 0) : undefined;
          const over = warnOverStock && available !== undefined && q > available;
          const soft = s.enforce_stock === false; // แท่งเล็ก: เตือนเท่านั้น ไม่บล็อก
          return (
            <Grid item xs={6} sm={4} md={3} key={s.id}>
              <Card
                variant="outlined"
                sx={{
                  borderWidth: q > 0 ? 2 : 1, borderRadius: "12px",
                  borderColor: over ? (soft ? G.warning : G.danger) : q > 0 ? G.accent : G.border,
                  bgcolor: q > 0 ? alpha(G.accent, 0.06) : G.paper,
                }}
              >
                <CardActionArea onClick={() => setCount(s.id, q + 1)} sx={{ p: 1.25, pb: 0.5 }}>
                  <Typography fontWeight={700}>{s.label}</Typography>
                  <Typography variant="caption" color="text.secondary">
                    {s.weight_gram.toFixed(s.weight_gram < 1 ? 1 : 3)} ก.
                  </Typography>
                  {available !== undefined && (
                    <Chip
                      size="small"
                      label={over && soft ? `มี ${available} · เกินได้` : `มี ${available}`}
                      color={over ? (soft ? "warning" : "error") : available > 0 ? "default" : "warning"}
                      sx={{ ml: 1, height: 18, fontSize: 11 }}
                    />
                  )}
                </CardActionArea>
                <Stack direction="row" alignItems="center" justifyContent="center" sx={{ pb: 1 }}>
                  <IconButton size="small" onClick={() => setCount(s.id, q - 1)} disabled={q === 0}>
                    <RemoveIcon fontSize="small" />
                  </IconButton>
                  <TextField
                    value={q || ""}
                    placeholder="0"
                    onChange={(e) => setCount(s.id, parseInt(e.target.value, 10))}
                    inputProps={{ inputMode: "numeric", style: { textAlign: "center", width: 36, padding: 4 } }}
                    size="small"
                  />
                  <IconButton size="small" onClick={() => setCount(s.id, q + 1)}>
                    <AddIcon fontSize="small" />
                  </IconButton>
                </Stack>
              </Card>
            </Grid>
          );
        })}
      </Grid>

      {allowOther && (
        <Box mt={2} p={1.5} sx={{ border: `1px dashed ${G.borderStr}`, borderRadius: "12px" }}>
          <Stack direction="row" justifyContent="space-between" alignItems="center">
            <Box>
              <Typography fontWeight={600}>อื่นๆ (น้ำหนักไม่มาตรฐาน)</Typography>
              <Typography variant="caption" color="text.secondary">
                บันทึกในบิล แต่ไม่นับรวมในสต๊อก
              </Typography>
            </Box>
            <Button
              size="small"
              startIcon={<AddIcon />}
              onClick={() => onChange({ ...value, others: [...value.others, { weight_gram: "", qty: 1 }] })}
            >
              เพิ่ม
            </Button>
          </Stack>
          {value.others.map((o, i) => (
            <Stack direction="row" spacing={1} mt={1} key={i} alignItems="center">
              <TextField
                label="กรัมต่อแท่ง"
                size="small"
                type="number"
                value={o.weight_gram}
                onChange={(e) => setOther(i, { weight_gram: e.target.value })}
                inputProps={{ step: "0.01", min: "0" }}
                error={o.weight_gram !== "" && !(parseFloat(o.weight_gram) > 0)}
              />
              <TextField
                label="จำนวน"
                size="small"
                type="number"
                value={o.qty}
                onChange={(e) => setOther(i, { qty: Math.max(1, parseInt(e.target.value, 10) || 1) })}
                sx={{ width: 90 }}
              />
              <IconButton
                color="error"
                onClick={() => onChange({ ...value, others: value.others.filter((_, j) => j !== i) })}
              >
                <DeleteIcon />
              </IconButton>
            </Stack>
          ))}
        </Box>
      )}

      <Stack direction="row" spacing={3} mt={2} flexWrap="wrap">
        <Typography>รวม <b>{totals.pieces}</b> แท่ง</Typography>
        <Typography>น้ำหนัก <b>{totals.gram.toFixed(3)}</b> กรัม</Typography>
        <Typography>= <b>{totals.baht.toFixed(4)}</b> บาท</Typography>
        {totals.otherGram > 0 && (
          <Typography color="text.secondary">(อื่นๆ {totals.otherGram.toFixed(3)} ก. ไม่นับสต๊อก)</Typography>
        )}
      </Stack>
    </Box>
  );
}
