import dayjs from 'dayjs';

const TH_MONTHS_FULL = ['มกราคม','กุมภาพันธ์','มีนาคม','เมษายน','พฤษภาคม','มิถุนายน',
                        'กรกฎาคม','สิงหาคม','กันยายน','ตุลาคม','พฤศจิกายน','ธันวาคม'];
const TH_MONTHS_SHORT = ['ม.ค.','ก.พ.','มี.ค.','เม.ย.','พ.ค.','มิ.ย.',
                         'ก.ค.','ส.ค.','ก.ย.','ต.ค.','พ.ย.','ธ.ค.'];

// Debug: เปิด ?debug=1 ใน URL เพื่อดู console log ของ search
const DEBUG = typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('debug') === '1';

/**
 * แปลงวันที่เป็น String หลากหลายรูปแบบ (Haystack)
 */
export function dateHaystack(date?: string | null): string {
  if (!date) return '';
  let d = dayjs(date);
  if (!d.isValid()) {
    const nd = new Date(date);
    if (!isNaN(nd.getTime())) d = dayjs(nd);
  }
  if (!d.isValid()) return '';
  
  const day = d.date();
  const month = d.month();
  const yearCE = d.year();
  const yearBE = yearCE + 543;
  const dd = String(day).padStart(2, '0');
  const mm = String(month + 1).padStart(2, '0');
  const m1 = month + 1;
  const monthName = TH_MONTHS_FULL[month];
  const monthShort = TH_MONTHS_SHORT[month];

  return [
    `${day}/${m1}/${yearBE}`, `${dd}/${mm}/${yearBE}`,
    `${day}/${m1}/${yearCE}`, `${dd}/${mm}/${yearCE}`,
    `${day}/${m1}/${yearBE % 100}`, `${dd}/${mm}/${String(yearBE % 100).padStart(2,'0')}`,
    `${day}/${m1}/${yearCE % 100}`, `${dd}/${mm}/${String(yearCE % 100).padStart(2,'0')}`,
    `${day}/${m1}`, `${dd}/${mm}`,
    `${day} ${monthName}`, `${day} ${monthShort}`,
    `${day} ${monthName} ${yearBE}`,
    `${monthName}`, `${monthShort}`,
    `${monthName} ${yearBE}`,
    `${yearBE}`, `${yearCE}`,
    d.format('YYYY-MM-DD'),
  ].join(' ');
}

/**
 * ทำข้อความให้เทียบกันได้: ตัวพิมพ์เล็ก, Unicode NFC, สระอำ 2 แบบ (ํ+า / ำ) ให้เป็นแบบเดียว,
 * ตัดตัวอักษรล่องหน (zero-width) ที่ติดมาจากเครื่องอ่านบัตร/copy-paste
 */
export function normalizeText(s: string): string {
  return (s || '')
    .normalize('NFC')
    .replace(/\u0e4d\u0e32/g, '\u0e33')
    .replace(/[\u200b-\u200d\ufeff]/g, '')
    .toLowerCase();
}

/** ใส่ใน haystack เพื่อให้ค้นเลขบิลแบบตรงตัวได้ด้วย "#123" (ไม่ไปเจอ #1234) */
export const billTag = (id?: number | null) => (id ? ` #${id} ` : '');

export function buildSearchFilter(search: string): (haystack: string) => boolean {
  const cleanSearch = typeof search === 'string' ? search : String(search ?? '');
  const terms = normalizeText(cleanSearch).trim().split(/\s+/).filter(Boolean);

  if (DEBUG && terms.length > 0) {
    console.log('[search] terms:', terms);
  }

  if (terms.length === 0) return () => true;

  return (haystack: string) => {
    if (!haystack) return false;
    const hay = ` ${normalizeText(haystack).replace(/\|/g, ' ')} `;
    const compact = hay.replace(/[-\s]/g, '');          // เบอร์/เลขบัตรที่มีหรือไม่มีขีดก็เจอ
    return terms.every(t => {
      if (/^#\d+$/.test(t)) return hay.includes(` ${t} `);   // #เลขบิล = ตรงตัว
      return hay.includes(t) || compact.includes(t.replace(/-/g, ''));
    });
  };
}