// legacy shim — อุปกรณ์เก่าชี้มาที่นี่ ชี้ต่อไปที่ theme/ColorModeContext
import React from "react";
import {
  ColorModeContext,
  ColorModeProvider,
  useColorMode,
} from "../theme/ColorModeContext";

export { ColorModeContext, useColorMode };

export default function ThemeContextProvider({ children }: { children: React.ReactNode }) {
  return <ColorModeProvider>{children}</ColorModeProvider>;
}
