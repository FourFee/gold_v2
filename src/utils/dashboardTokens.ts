import { Theme } from "@mui/material/styles";

// Tokens ส่วนกลาง — เปลี่ยนค่าตามโหมด ไม่เปลี่ยนชื่อ key
// (pages/components อ่านจาก G.brass, G.border, G.paper, ฯลฯ)
export function makeG(theme: Theme) {
  const dark = theme.palette.mode === "dark";

  // พาเลตต์หลัก ตามเอกสาร theme spec
  const P = dark
    ? {
        bg: "#0c0a09",
        bg2: "#141210",
        paper: "#1a1715",
        paper2: "#221e1b",
        border: "#2a2521",
        borderStrong: "#3d352e",
        text: "#e4dccc",
        textMuted: "#857d6e",
        textDim: "#5a5248",
        brass: "#c9a961",
        brassLight: "#e4cd92",
        brassDark: "#8a743e",
        brassBg: "rgba(201,169,97,.055)",
        success: "#8ea888",
        successBg: "rgba(142,168,136,.07)",
        warning: "#c9a05a",
        warningBg: "rgba(201,160,90,.07)",
        danger: "#b56c53",
        dangerBg: "rgba(181,108,83,.07)",
      }
    : {
        bg: "#f5efe2",
        bg2: "#efe8d6",
        paper: "#fbf7ec",
        paper2: "#f3ecd9",
        border: "#ddd1b4",
        borderStrong: "#b8a988",
        text: "#2a241d",
        textMuted: "#726956",
        textDim: "#a3977c",
        brass: "#9a7a35",
        brassLight: "#6f5720",
        brassDark: "#4a3a18",
        brassBg: "rgba(154,122,53,.09)",
        success: "#5c7e52",
        successBg: "rgba(92,126,82,.10)",
        warning: "#9a6e28",
        warningBg: "rgba(154,110,40,.10)",
        danger: "#8c4530",
        dangerBg: "rgba(140,69,48,.10)",
      };

  return {
    // --- Backgrounds ---
    bg:        P.bg,
    bg2:       P.bg2,
    paper:     P.paper,
    paper2:    P.paper2,
    surface:   P.paper,   // alias เดิม

    // --- Borders ---
    border:    P.border,
    borderStr: P.borderStrong,       // ชื่อเดิมที่โค้ดใช้งาน
    borderStrong: P.borderStrong,    // ชื่อใหม่ตาม spec

    // --- Text ---
    text:      P.text,
    textSub:   P.text,               // ใช้ text เดียวกัน (ลด contrast ไม่จำเป็น)
    textMuted: P.textMuted,
    textFaint: P.textDim,
    textDim:   P.textDim,

    // --- Accent (ใช้ brass เป็น accent หลักตาม mockup) ---
    accent:    P.brass,
    accent2:   P.brassLight,
    accent3:   P.brassBg,

    // --- Semantic ---
    success:   P.success,
    successBg: P.successBg,
    danger:    P.danger,
    dangerBg:  P.dangerBg,
    warning:   P.warning,
    warningBg: P.warningBg,

    // --- Gold / brass ---
    brass:       P.brass,
    brassLight:  P.brassLight,
    brassDark:   P.brassDark,
    brassBg:     P.brassBg,
    brassBorder: P.borderStrong,

    // --- Legacy alias ---
    cream: P.bg,
  };
}

export type GTokens = ReturnType<typeof makeG>;
