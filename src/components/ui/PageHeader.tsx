import React from "react";
import { Box, Typography } from "@mui/material";
import { useTheme } from "@mui/material/styles";
import { makeG } from "../../utils/dashboardTokens";

/**
 * หัวข้อหน้าแบบ mockup v2 — ตัวใหญ่ Kanit + คำท้ายสีทอง, คำอธิบายใต้หัวข้อ,
 * ปุ่ม action ด้านขวา (บนมือถือปุ่มลงมาแถวใหม่และยืดเต็มแถว)
 */
export default function PageHeader({ title, accent, subtitle, actions, mb = 3 }: {
  title: string;
  accent?: string;
  subtitle?: React.ReactNode;
  actions?: React.ReactNode;
  mb?: number;
}) {
  const G = makeG(useTheme());
  return (
    <Box sx={{
      display: "flex", justifyContent: "space-between", alignItems: { xs: "stretch", sm: "flex-end" },
      flexDirection: { xs: "column", sm: "row" }, gap: { xs: 1.5, sm: 2 }, mb,
    }}>
      <Box sx={{ minWidth: 0 }}>
        <Typography component="h1" sx={{
          fontFamily: '"Kanit", "Sarabun", sans-serif', fontWeight: 600,
          fontSize: "clamp(24px, 3.2vw, 34px)", lineHeight: 1.15, letterSpacing: "-.01em", color: G.text,
        }}>
          {title}
          {accent && <Box component="span" sx={{ color: G.brassLight, fontWeight: 700 }}>{accent}</Box>}
        </Typography>
        {subtitle && (
          <Typography component="div" sx={{ color: G.textMuted, fontSize: 13, mt: 0.75 }}>{subtitle}</Typography>
        )}
      </Box>
      {actions && (
        <Box sx={{
          display: "flex", gap: 1, flexWrap: "wrap", flexShrink: 0,
          "& > .MuiButton-root": { flex: { xs: "1 1 auto", sm: "none" }, minHeight: { xs: 40, sm: "auto" } },
        }}>
          {actions}
        </Box>
      )}
    </Box>
  );
}

/** เฉพาะตัวหัวข้อ (ใช้แทนหัวข้อเดิมในหน้าที่มี layout ปุ่มของตัวเอง) */
export function PageTitle({ title, accent }: { title: string; accent?: string }) {
  const G = makeG(useTheme());
  return (
    <Typography component="h1" sx={{
      fontFamily: '"Kanit", "Sarabun", sans-serif', fontWeight: 600,
      fontSize: "clamp(24px, 3.2vw, 34px)", lineHeight: 1.15, letterSpacing: "-.01em", color: G.text,
    }}>
      {title}
      {accent && <Box component="span" sx={{ color: G.brassLight, fontWeight: 700 }}>{accent}</Box>}
    </Typography>
  );
}
