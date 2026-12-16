import React, { useLayoutEffect, useRef } from "react";
import { Box, SxProps, Theme } from "@mui/material";
import { useTheme } from "@mui/material/styles";
import { makeG } from "../../utils/dashboardTokens";

/**
 * ห่อ <Table> ของ MUI — บนจอ ≥ sm แสดงเป็นตารางปกติ
 * บนมือถือ (< sm) แต่ละแถวกลายเป็นการ์ด: "หัวคอลัมน์ ........ ค่า"
 * หัวคอลัมน์ดึงจาก <thead> อัตโนมัติ (ใส่ data-label ให้ทุก <td>) ไม่ต้องแก้แต่ละหน้า
 */
export default function MobileCardTable({ children, sx }: { children: React.ReactNode; sx?: SxProps<Theme> }) {
  const G = makeG(useTheme());
  const ref = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const root = ref.current;
    if (!root) return;
    const label = () => {
      root.querySelectorAll("table").forEach(table => {
        const headRow = table.querySelector("thead tr:last-child");
        if (!headRow) return;
        // คำนวณตำแหน่งคอลัมน์โดยนับ colSpan ของหัวตาราง
        const heads: string[] = [];
        headRow.querySelectorAll("th, td").forEach(th => {
          const span = (th as HTMLTableCellElement).colSpan || 1;
          const t = (th.textContent || "").trim();
          for (let i = 0; i < span; i++) heads.push(t);
        });
        table.querySelectorAll("tbody tr, tfoot tr").forEach(tr => {
          let col = 0;
          tr.querySelectorAll(":scope > td, :scope > th").forEach(td => {
            const cell = td as HTMLTableCellElement;
            const want = cell.colSpan > 1 ? "" : (heads[col] || "");
            if (cell.getAttribute("data-label") !== want) cell.setAttribute("data-label", want);
            col += cell.colSpan || 1;
          });
        });
      });
    };
    label();
    const mo = new MutationObserver(label);
    mo.observe(root, { childList: true, subtree: true, characterData: true });
    return () => mo.disconnect();
  }, []);

  return (
    <Box ref={ref} sx={{
      overflowX: { xs: "visible", sm: "auto" },
      "@media (max-width: 599.95px)": {
        "& table": { minWidth: "0 !important", width: "100%", display: "block" },
        "& thead": { display: "none" },
        "& tbody, & tfoot": { display: "block" },
        "& tbody tr, & tfoot tr": {
          display: "block", m: 1.25, p: 1.25, borderRadius: "12px",
          border: `1px solid ${G.border}`, bgcolor: `${G.paper} !important`,
        },
        "& tfoot tr": { borderColor: G.borderStrong },
        // แถวรายละเอียดแบบพับได้ที่ยังปิดอยู่ ไม่ต้องโชว์เป็นการ์ดเปล่า
        "& tbody tr:has(.MuiCollapse-hidden), & tbody tr:not(:has(> td:not(:empty)))": { display: "none" },
        // grid: หัวคอลัมน์ซ้าย / ค่า (กี่บรรทัดก็ได้) ชิดขวา — กัน align="right" ของ MUI ที่ใช้ row-reverse
        "& tbody td, & tbody th, & tfoot td, & tfoot th": {
          display: "grid", gridTemplateColumns: "auto minmax(0, 1fr)", alignItems: "center",
          columnGap: 1.5, rowGap: 0.25, justifyItems: "end", flexDirection: "row !important",
          "& > *": { gridColumn: 2, maxWidth: "100%" },
          border: "0 !important", px: "4px !important", py: "5px !important",
          textAlign: "right !important", whiteSpace: "normal", position: "static !important",
          minHeight: 0, width: "auto !important", maxWidth: "none !important",
          bgcolor: "transparent !important",
        },
        "& td[data-label]::before, & th[data-label]::before": {
          content: "attr(data-label)", gridColumn: 1, gridRow: 1, alignSelf: "start", justifySelf: "start", textAlign: "left", whiteSpace: "nowrap",
          fontSize: 11.5, fontWeight: 600, color: G.textMuted, maxWidth: "45%",
        },
        "& td[data-label='']::before, & th[data-label='']::before": { display: "none" },
        "& td[data-label=''], & th[data-label='']": { gridTemplateColumns: "1fr", justifyItems: "center", textAlign: "center !important", "& > *": { gridColumn: 1 } },
        "& td:empty": { display: "none" },
      },
      ...(sx as object),
    }}>
      {children}
    </Box>
  );
}
