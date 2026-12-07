export interface PawnRecord {
  id: number;
  date: string;
  firstname: string;
  lastname: string;
  idcard: string;
  address: string;
  phone: string;
  weight: number;
  amount: number;
  remark: string;
  status: string | null;
}

export interface BarGoldRecord {
  id: number;
  date: string;
  mode: 'buy' | 'sell';
  firstname: string;
  lastname: string;
  idcard: string;
  address: string;
  phone: string;
  weightBaht: number;
  weightGram: number;
  amount: number;
  remark: string | null;
  /** รายการแท่ง (ขนาด × จำนวน) — [] = บิลเก่าก่อนแยกขนาด */
  items?: import("../components/BarLinesEditor").BarItem[];
  /** 📦 ลูกค้าจ่ายก่อน รับทองทีหลัง: pending = รอรับทอง, delivered = ส่งแล้ว, sold_back = ขายคืน */
  pickup_status?: "pending" | "delivered" | "sold_back" | null;
  pickup_closed_at?: string | null;
  sold_back_bill_id?: number | null;
}

export interface OrnamentGoldRecord {
  id: number;
  date: string;
  mode: 'buy' | 'sell';
  firstname: string;
  lastname: string;
  idcard: string;
  address: string;
  phone: string;
  weight: number;
  amount: number;
  remark: string | null;
}

export interface SummaryData {
  sellOut: number; exchange: number; buyIn: number;
  bar_buy: number; bar_sell: number; plated_gold: number;
  redeem: number; interest: number;
  pawn: number; total_pawn_flow: number; expenses: number;
  gold_out: number; diamondBuyIn: number; diamondSellOut: number;
  bar_buy_amount: number; bar_sell_amount: number;
  avg_bar_buy_price_per_baht: number; avg_bar_sell_price_per_baht: number;
  avg_bar_buy_price_per_gram: number; avg_bar_sell_price_per_gram: number;
  bar_profit: number;
  avg_orn_buy_price_per_baht: number; avg_orn_sell_price_per_baht: number;
  // 🪙 ต้นทุนทองแท่ง = ซื้อบนเว็บ + รับซื้อลูกค้า
  web_buy_baht?: number; web_buy_amount?: number; avg_web_buy_price_per_baht?: number;
  bar_cost_per_baht?: number; bar_cost_source?: 'period' | 'port' | 'none'; bar_real_profit?: number;
  web_sell_baht?: number; web_sell_amount?: number; avg_web_sell_price_per_baht?: number;
  web_sell_965_baht?: number; web_sell_9999_gram?: number; web_sell_profit?: number;
  // 💍 กำไรรูปพรรณ + 💰 กำไรสุทธิ (เงินบาทล้วน)
  orn_buy_amount?: number; orn_sell_amount?: number;
  orn_cost_per_baht?: number; orn_cost_source?: 'period' | 'recent90' | 'none';
  orn_sell_baht?: number; orn_trade_profit?: number; exchange_income?: number;
  orn_profit?: number; orn_incomplete_days?: number;
  diamond_net?: number; net_profit?: number;
  orn_from_wholesaler_gram?: number; orn_melt_gram?: number;
}

export interface CalcResult {
  rev: number; cost: number; profit: number; margin: number; pawnProfit: number;
}

export interface ChartEntry {
  [key: string]: string | number;
  label: string; date: string;
  redeem: number; interest: number; pawn: number;
  buyIn: number; exchange: number; sellOut: number;
  expenses: number; diamondBuyIn: number; diamondSellOut: number;
  platedGold: number;
  bar_buy: number; bar_sell: number; total_pawn_flow: number;
  total_revenue: number; total_cost: number; net_profit: number;
  bar_buy_baht: number; bar_sell_baht: number;
  bar_buy_amount: number; bar_sell_amount: number;
}

export interface Wholesaler {
  id: number;
  name: string;
  phone: string;
  address: string;
  note: string;
  active: boolean;
}

export interface WholesalerPickupRecord {
  id: number;
  wholesaler_id: number;
  wholesaler_name: string;
  pickup_date: string;
  weight_baht: number;
  weight_gram: number;
  bar_used_baht: number;
  making_fee: number;
  remark: string;
  /** แท่งจากตู้ที่เอาไปแลก — [] = รายการเก่าก่อนแยกขนาด */
  bar_items?: import("../components/BarLinesEditor").BarItem[];
  /** 🟡 ทอง 99.99% ที่จ่ายไป (กรัม) */
  fine_gram_used?: number;
  /** 🔁 แท่ง 96.5% ที่ได้กลับเข้าตู้ */
  received_items?: import("../components/BarLinesEditor").BarItem[];
  /** ⚖️ เทียบเนื้อทอง (กรัม 96.5%) */
  given_965_gram?: number; received_965_gram?: number; diff_965_gram?: number;
}

export interface WholesalerSummaryItem {
  wholesaler_id: number;
  wholesaler_name: string;
  count: number;
  weight_baht_sum: number;
  bar_used_baht_sum: number;
  making_fee_sum: number;
  given_965_sum?: number;
  received_965_sum?: number;
  last_pickup_date: string | null;
}

export interface SearchHit {
  entity: 'bar_gold' | 'ornament_gold' | 'pawn' | 'wholesaler' | 'wholesaler_pickup';
  id: number;
  title: string;
  subtitle: string;
  date: string | null;
  route: string;
  query: string;
}

export interface SearchResults {
  bar_gold: SearchHit[];
  ornament_gold: SearchHit[];
  pawn: SearchHit[];
  wholesaler: SearchHit[];
  wholesaler_pickup: SearchHit[];
  total: number;
}

export interface AuditLogEntry {
  id: number;
  timestamp: string;
  user: string;
  action: 'CREATE' | 'UPDATE' | 'DELETE';
  entity: string;
  entity_id: number | null;
  changes: string;
}

export interface AllGoldTransactionRecord {
  id: number;
  date: string;
  // 💵 ลิ้นชักเงินสด (บาท)
  buyInAmount?: number;
  sellOutAmount?: number;
  exchangeAmount?: number;
  transferIn?: number;
  transferOut?: number;
  openingCash?: number | null;
  countedCash?: number | null;
  redeem: number;
  interest: number;
  pawn: number;
  buyIn: number;
  exchange: number;
  sellOut: number;
  expenses: number;
  diamondBuyIn: number;
  diamondSellOut: number;
  platedGold: number;
}
