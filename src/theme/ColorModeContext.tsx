// ColorMode provider — สลับโหมด dark/light + บันทึกใน localStorage
import React, { createContext, useContext, useMemo, useState, useCallback } from "react";
import { ThemeProvider, CssBaseline } from "@mui/material";
import { buildTheme, ThemeMode } from "./buildTheme";

type ColorModeCtx = {
  mode: ThemeMode;
  toggle: () => void;
  // คง alias เผื่อ legacy
  toggleColorMode: () => void;
};

const STORAGE_KEY = "goldTheme";

function readInitial(): ThemeMode {
  if (typeof window === "undefined") return "dark";
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    if (v === "light" || v === "dark") return v;
    // legacy key
    const legacy = localStorage.getItem("themeMode");
    if (legacy === "light" || legacy === "dark") return legacy;
  } catch {}
  return "dark";
}

export const ColorModeContext = createContext<ColorModeCtx>({
  mode: "dark",
  toggle: () => {},
  toggleColorMode: () => {},
});

export function ColorModeProvider({ children }: { children: React.ReactNode }) {
  const [mode, setMode] = useState<ThemeMode>(readInitial);

  const toggle = useCallback(() => {
    setMode(prev => {
      const next: ThemeMode = prev === "dark" ? "light" : "dark";
      try { localStorage.setItem(STORAGE_KEY, next); } catch {}
      return next;
    });
  }, []);

  const value = useMemo<ColorModeCtx>(
    () => ({ mode, toggle, toggleColorMode: toggle }),
    [mode, toggle]
  );

  const theme = useMemo(() => buildTheme(mode), [mode]);

  return (
    <ColorModeContext.Provider value={value}>
      <ThemeProvider theme={theme}>
        <CssBaseline />
        {children}
      </ThemeProvider>
    </ColorModeContext.Provider>
  );
}

export function useColorMode() {
  return useContext(ColorModeContext);
}
