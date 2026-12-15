// path: src/utils/errText.ts
/** แปลง `detail` ที่ FastAPI ตอบกลับ ให้เป็นข้อความที่อ่านออก
 *  - HTTPException → detail เป็น string
 *  - 422 ของ Pydantic → detail เป็น array [{loc, msg}] (เดิมแสดงเป็น "[object Object]")
 */
export function errText(detail: unknown, fallback = "บันทึกไม่สำเร็จ"): string {
  if (typeof detail === "string" && detail) return detail;
  if (Array.isArray(detail)) {
    const msgs = detail
      .map((d: any) => {
        const field = Array.isArray(d?.loc) ? d.loc.filter((x: unknown) => x !== "body").join(".") : "";
        return d?.msg ? (field ? `${field}: ${d.msg}` : String(d.msg)) : "";
      })
      .filter(Boolean);
    if (msgs.length) return msgs.join(" · ");
  }
  return fallback;
}
