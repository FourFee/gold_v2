// src/utils/taxInvoice.ts — ใบกำกับภาษี/ใบเสร็จรับเงิน (backend: routers/tax_invoice.py)
import { API_BASE } from "../config";

export type TaxEntity = "ornament_gold" | "bar_gold";

export interface TaxCustomer {
  id: number; name: string; tax_id: string; branch: string;
  address: string; phone: string; note: string;
}

export interface TaxInvoiceRef { id: number; number: string; }

export interface TaxPreview {
  description: string; weight_gram: number; vat_exempt: boolean;
  total_amount: number; gold_amount: number; labor_fee: number; labor_ex_vat: number;
  buyback_value: number; margin: number;
  vat_amount: number; margin_ex_vat: number; amount_text: string;
  lines: { no: number; description: string; weight_gram: number | null; amount: number }[];
  already_invoiced: string[]; next_number: string;
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    ...init, headers: { "Content-Type": "application/json", ...(init?.headers || {}) },
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(typeof body?.detail === "string" ? body.detail : `ผิดพลาด (${res.status})`);
  }
  return res.json();
}

/** {bill id → ใบกำกับที่ยังไม่ยกเลิก} สำหรับแสดงปุ่มในหน้ารายการ */
export async function fetchTaxInvoiceMap(entity: TaxEntity): Promise<Map<number, TaxInvoiceRef>> {
  const obj = await call<Record<string, TaxInvoiceRef>>(`/tax-invoice/by-entity?entity=${entity}`);
  return new Map(Object.entries(obj).map(([k, v]) => [Number(k), v]));
}

export const searchTaxCustomers = (q: string) =>
  call<TaxCustomer[]>(`/tax-customers?q=${encodeURIComponent(q)}`);

export const createTaxCustomer = (c: Omit<TaxCustomer, "id" | "note"> & { note?: string }) =>
  call<TaxCustomer>(`/tax-customers`, { method: "POST", body: JSON.stringify(c) });

export const previewTaxInvoice = (body: object) =>
  call<TaxPreview>(`/tax-invoice/preview`, { method: "POST", body: JSON.stringify(body) });

export const createTaxInvoice = (body: object) =>
  call<TaxInvoiceRef & { status: string }>(`/tax-invoice/create`, { method: "POST", body: JSON.stringify(body) });

export const voidTaxInvoice = (id: number, reason: string) =>
  call<TaxInvoiceRef>(`/tax-invoice/${id}/void`, { method: "POST", body: JSON.stringify({ reason }) });

export const taxInvoicePrintUrl = (id: number) => `${API_BASE}/tax-invoice/${id}/print`;

/** เปิดหน้าต่างก่อนรอ API — กันเบราว์เซอร์บล็อก popup */
export function openBlankWindow(): Window | null {
  const w = window.open("", "_blank");
  if (w) w.document.write("<p style='font-family:sans-serif'>กำลังเปิดใบกำกับภาษี...</p>");
  return w;
}

export interface RdResult { name: string; branch_name: string; tax_id: string; branch: string; address: string; }

/** ดึงชื่อ/ที่อยู่จากกรมสรรพากร (เฉพาะผู้จด VAT) — ได้ทุกสาขาของเลขนี้ */
export const rdLookup = (taxId: string) =>
  call<{ results: RdResult[] }>(`/tax-customers/rd-lookup?tax_id=${encodeURIComponent(taxId)}`).then(r => r.results);
