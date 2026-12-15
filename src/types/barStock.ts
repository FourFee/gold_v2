// path: src/types/barStock.ts
// Shared types for bar-stock + wholesaler-pickup deposit aging

export interface StockRow {
  size_id: number;
  label: string;
  weight_gram: number;
  qty: number;
  /** แท่งที่ลูกค้าจ่ายแล้ว ยังไม่มารับ (ยังวางอยู่ในตู้ แต่ตัดสต๊อกไปแล้ว) */
  reserved?: number;
  /** จำนวนที่ควรมีในตู้จริง = qty + reserved */
  on_shelf?: number;
  enforce_stock?: boolean;
  total_gram: number;
  total_baht: number;
  min_qty: number;
  target_qty: number;
  is_low: boolean;
}

export interface PendingPickup {
  bills: number;
  pieces: number;
  total_gram: number;
  total_baht: number;
}

export interface StockData {
  has_opening: boolean;
  last_count_date: string | null;
  pending_pickup?: PendingPickup;
  sizes: StockRow[];
  total_gram: number;
  total_baht: number;
  low_count: number;
}

export interface BarSizeInfo {
  id: number;
  code: string;
  label: string;
  weight_gram: number;
  weight_baht: number;
  enforce_stock: boolean;
  min_qty: number;
  target_qty: number;
}

/** ร่างค่าขั้นต่ำ/เป้าหมายใน Levels Dialog (เก็บเป็น string เพื่อ validate ก่อน parse) */
export interface LevelDraft {
  min: string;
  target: string;
}

/** Snapshot สำหรับ "คัดลอกจากรอบก่อน" ใน localStorage */
export interface LevelsSnapshot {
  saved_at: string;
  rows: Array<{ size_id: number; min_qty: number; target_qty: number }>;
}

export type AgingBucket = "fresh" | "watch" | "overdue";

export interface DepositAging {
  wholesaler_id: number;
  wholesaler_name: string;
  balance_965_gram: number;
  oldest_unmatched_date: string;
  days_outstanding: number;
  bucket: AgingBucket;
}
