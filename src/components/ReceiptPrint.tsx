import { useCallback } from "react";
import dayjs from "dayjs";
import { API_BASE } from "../config";

export interface ReceiptData {
  type: "pawn" | "bar" | "ornament" | "redeem" | "bar_stub";
  shopName?: string;
  receiptNo?: string;
  date?: string;
  // ลูกค้า
  firstname?: string;
  lastname?: string;
  idcard?: string;
  phone?: string;
  address?: string;
  // รายการ
  weight?: number;
  weightUnit?: string;
  amount?: number;
  pricePerGram?: number;
  goldType?: string;
  purity?: string;
  remark?: string;
  // จำนำ
  interest?: number;
  dueDate?: string;
  // ทองแท่ง: รายการแท่ง เช่น ["5 บาท x 2"] และพิมพ์หลายฉบับ เช่น ["ฉบับร้าน", "ฉบับลูกค้า"]
  items?: string[];
  copies?: string[];
}

const TYPE_LABEL: Record<string, string> = {
  pawn: "ใบรับจำนำ",
  bar: "ใบซื้อขายทองแท่ง",
  ornament: "ใบซื้อขายทองรูปพรรณ",
  redeem: "ใบไถ่จำนำ",
  bar_stub: "ใบต้นขั้วรับทอง",
};

const STUB_NOTES: Record<string, string> = {
  "ฉบับร้าน": "ลูกค้าเขียนวันที่/ชื่อ และเซ็นรับเมื่อมารับทอง",
  "ฉบับลูกค้า": "นำใบนี้มาแสดงเพื่อรับทอง (ร้านเก็บคืน)",
};

function buildReceiptHtml(data: ReceiptData): string {
  const shopName = data.shopName || "ห้างทองจินดา";
  const dateStr = data.date ? dayjs(data.date).format("DD/MM/YYYY HH:mm") : dayjs().format("DD/MM/YYYY HH:mm");
  const typeLabel = TYPE_LABEL[data.type] || "ใบเสร็จ";
  const fullName = [data.firstname, data.lastname].filter(Boolean).join(" ") || "-";
  const fmt = (n?: number) => n != null ? n.toLocaleString("th-TH", { minimumFractionDigits: 2 }) : "-";

  const rows: [string, string][] = [];

  if (data.weight) rows.push(["น้ำหนัก", `${fmt(data.weight)} ${data.weightUnit || (data.type === "ornament" ? "กรัม" : "บาท")}`]);
  if (data.pricePerGram) rows.push(["ราคา/กรัม", `${fmt(data.pricePerGram)} บาท`]);
  if (data.goldType) rows.push(["ประเภททอง", data.goldType]);
  if (data.purity) rows.push(["ความบริสุทธิ์", data.purity]);
  if (data.amount) rows.push(["ยอดรวม", `${fmt(data.amount)} บาท`]);
  if (data.interest) rows.push(["ดอกเบี้ย/เดือน", `${fmt(data.interest)} บาท`]);
  if (data.dueDate) rows.push(["วันครบกำหนด", data.dueDate]);
  if (data.remark) rows.push(["หมายเหตุ", data.remark]);

  const rowsHtml = rows.map(([label, val]) => `
    <tr>
      <td style="padding:1.5mm 0;color:#333">${label}</td>
      <td style="padding:1.5mm 0;text-align:right;font-weight:600">${val}</td>
    </tr>`).join("");

  const stub = data.type === "bar_stub";
  const itemsHtml = (data.items || []).map((t) => `<div style="padding:0.5mm 0 0.5mm 3mm">- ${t}</div>`).join("");
  const section = (copy?: string) => `
  <div class="logo-container">
    <svg viewBox="0 0 100 100" xmlns="http://www.w3.org/2000/svg">
      <!-- วงกลมพื้นหลัง -->
      <circle cx="50" cy="50" r="46" fill="#8B0000" stroke="#D4AF37" stroke-width="2.5"/>
      
      <!-- ตัวอักษร JD -->
      <text 
        x="50" 
        y="50" 
        fill="#FFD700" 
        font-size="36" 
        font-weight="bold" 
        font-family="'Times New Roman', Times, serif" 
        text-anchor="middle" 
        dominant-baseline="central" 
        letter-spacing="1">JD</text>
    </svg>
  </div>
  <div class="center">
    <div class="shop">${shopName}</div>
    <div style="font-size:12px;color:#444">ห้างทองจินดา · โทร 038-222299</div>
  </div>
  <div class="line"></div>
  <div class="center">
    <div class="type">${typeLabel}</div>
    ${copy ? `<div style="font-size:12px;font-weight:700">(${copy})</div>` : ""}
    <div style="font-size:12px;color:#333">${stub ? "วันที่จ่ายเงิน" : "วันที่"}: ${dateStr}</div>
    ${data.receiptNo ? `<div style="font-size:12px;color:#333">เลขที่บิล: ${data.receiptNo}</div>` : ""}
  </div>
  <div class="line"></div>

  <table>
    <tr>
      <td style="padding:1.5mm 0;color:#333">ชื่อ-นามสกุล</td>
      <td style="padding:1.5mm 0;text-align:right;font-weight:600">${fullName}</td>
    </tr>
    ${data.idcard ? `<tr><td style="padding:1.5mm 0;color:#333">เลขบัตร</td><td style="padding:1.5mm 0;text-align:right">${data.idcard}</td></tr>` : ""}
    ${data.phone ? `<tr><td style="padding:1.5mm 0;color:#333">โทร</td><td style="padding:1.5mm 0;text-align:right">${data.phone}</td></tr>` : ""}
  </table>

  <div class="line"></div>

  <table>${rowsHtml}</table>
  ${itemsHtml}

  <div class="line"></div>
  ${stub ? `
  <div class="center" style="font-weight:700;font-size:14px">*** ยังไม่ได้รับทอง ***</div>
  <div class="line"></div>
  <div style="font-size:12px;color:#333;margin-bottom:2mm">กรอกเมื่อมารับทอง</div>
  <div style="line-height:9mm">
    <div>วันที่รับทอง ........................................</div>
    <div>ชื่อผู้รับ ..............................................</div>
    <div>ลายเซ็นผู้รับ .........................................</div>
    <div>ลายเซ็นพนักงาน ....................................</div>
  </div>
  ${copy && STUB_NOTES[copy] ? `<div class="line"></div><div class="center" style="font-size:12px">${STUB_NOTES[copy]}</div>` : ""}
  ` : `
  <div class="sign">
    <div class="sign-box">
      <div class="sign-line">ลายเซ็นพนักงาน</div>
    </div>
    <div class="sign-box">
      <div class="sign-line">ลายเซ็นลูกค้า</div>
    </div>
  </div>
  `}

  <div class="footer">
    ขอบคุณที่ใช้บริการ · ${shopName}
  </div>
`;

  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8"/>
<style>
  @page { size: 80mm auto; margin: 3mm 4mm; }
  * { box-sizing: border-box; }
  body {
    width: 72mm;
    font-family: 'Sarabun', 'Tahoma', sans-serif;
    font-size: 13px;
    color: #111;
    margin: 0; padding: 0;
  }

  /* จัดการเรื่องโลโก้ให้ตรงสเปกกระดาษ 80mm */
  .logo-container { 
    text-align: center; 
    margin: 0 auto 3mm auto; 
    width: 100%;
  }
  .logo-container svg { 
    width: 55px;  /* ปรับขนาดโลโก้ให้พอดีกับสลิป 80mm */
    height: 55px; 
    display: inline-block;
  }

  .center { text-align: center; }
  .line   { border-top: 1px dashed #666; margin: 3mm 0; }
  .shop   { font-size: 18px; font-weight: 700; margin-bottom: 0.5mm; color: #111; }
  .type   { font-size: 16px; font-weight: 700; margin: 1.5mm 0; }
  table   { width: 100%; border-collapse: collapse; font-size: 13px; }
  .sign   { margin-top: 6mm; display: flex; justify-content: space-between; }
  .sign-box { text-align: center; width: 45%; }
  .sign-line { border-top: 1px solid #333; margin-top: 9mm; font-size: 12px; padding-top: 1.5mm; }
  .footer { text-align: center; font-size: 11px; color: #444; margin-top: 4mm; }
  .logo-container { text-align: center; margin-bottom: 2mm; }
  .logo-container svg { width: 50%; height: auto; }
</style>
</head>
<body>
${(data.copies && data.copies.length ? data.copies : [undefined]).map((c, i) => `${i > 0 ? '<div style="page-break-before:always"></div>' : ""}${section(c)}`).join("")}
</body>
</html>`;
}

function browserPrint(data: ReceiptData) {
  const html = buildReceiptHtml(data);
  const blob = new Blob([html], { type: "text/html;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const win = window.open(url, "_blank", "width=400,height=600");
  if (!win) { alert("กรุณาอนุญาต popup เพื่อพิมพ์ใบเสร็จ"); URL.revokeObjectURL(url); return; }
  win.focus();
  setTimeout(() => { win.print(); win.close(); URL.revokeObjectURL(url); }, 600);
}

export function usePrint() {
  const print = useCallback(async (data: ReceiptData) => {
    try {
      const checkRes = await fetch(`${API_BASE}/print/check`, { signal: AbortSignal.timeout(3000) });
      const { online } = await checkRes.json();
      if (online) {
        await fetch(`${API_BASE}/print/receipt`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(data),
        });
        return;
      }
    } catch {
      // printer not reachable — fall through to browser print
    }
    browserPrint(data);
  }, []);

  return { print };
}
