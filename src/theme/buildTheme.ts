// theme หลัก — สร้าง MUI theme ตามโหมด (dark/light)
import { createTheme, Theme } from "@mui/material/styles";

const FONT_BODY   = '"Sarabun", system-ui, sans-serif';
const FONT_HEAD   = '"Kanit", "Sarabun", system-ui, sans-serif';

// --- ค่าพาเลตต์ตามโหมด ---
const DARK = {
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
  brassContrast: "#15110d",
  success: "#8ea888",
  successBg: "rgba(142,168,136,.07)",
  warning: "#c9a05a",
  warningBg: "rgba(201,160,90,.07)",
  danger: "#b56c53",
  dangerBg: "rgba(181,108,83,.07)",
};

const LIGHT = {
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
  brassContrast: "#fbf7ec",
  success: "#5c7e52",
  successBg: "rgba(92,126,82,.10)",
  warning: "#9a6e28",
  warningBg: "rgba(154,110,40,.10)",
  danger: "#8c4530",
  dangerBg: "rgba(140,69,48,.10)",
};

export function buildTheme(mode: "dark" | "light"): Theme {
  const P = mode === "dark" ? DARK : LIGHT;

  return createTheme({
    palette: {
      mode,
      primary:   { main: P.brass, light: P.brassLight, dark: P.brassDark, contrastText: P.brassContrast },
      secondary: { main: P.brass, contrastText: P.brassContrast },
      success:   { main: P.success },
      warning:   { main: P.warning },
      error:     { main: P.danger },
      background:{ default: P.bg, paper: P.paper },
      text:      { primary: P.text, secondary: P.textMuted, disabled: P.textDim },
      divider:   P.border,
    },
    shape: { borderRadius: 12 },
    typography: {
      fontFamily: FONT_BODY,
      h1: { fontFamily: FONT_HEAD, fontWeight: 600 },
      h2: { fontFamily: FONT_HEAD, fontWeight: 600 },
      h3: { fontFamily: FONT_HEAD, fontWeight: 600 },
      h4: { fontFamily: FONT_HEAD, fontWeight: 600 },
      h5: { fontFamily: FONT_HEAD, fontWeight: 600 },
      h6: { fontFamily: FONT_HEAD, fontWeight: 600 },
      button: { fontFamily: FONT_HEAD, fontWeight: 500, textTransform: "none" },
    },
    components: {
      MuiPaper: {
        defaultProps: { elevation: 0 },
        styleOverrides: {
          root: {
            backgroundImage: "none",
            border: `1px solid ${P.border}`,
          },
        },
      },
      // ซ่อนลูกศร spinner ของ input type=number
      MuiTextField: {
        styleOverrides: {
          root: {
            "& input[type=number]::-webkit-outer-spin-button": {
              WebkitAppearance: "none", margin: 0,
            },
            "& input[type=number]::-webkit-inner-spin-button": {
              WebkitAppearance: "none", margin: 0,
            },
            "& input[type=number]": { MozAppearance: "textfield" },
          },
        },
      },
    },
  });
}

export type ThemeMode = "dark" | "light";
