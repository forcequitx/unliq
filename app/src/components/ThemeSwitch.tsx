"use client";

import { useLayoutEffect, useSyncExternalStore } from "react";

import { applyTheme, chooseTheme, currentTheme, preferredTheme, subscribeTheme } from "@/lib/theme";

import { Icon } from "./Icon";

/** Switches the dashboard between its light and dark theme; the choice is remembered on this device. */
export function ThemeSwitch() {
  const theme = useSyncExternalStore(subscribeTheme, currentTheme, () => "light" as const);
  /** React's development remount clears attributes it does not manage on <html>; this puts the theme back before paint. */
  useLayoutEffect(() => applyTheme(preferredTheme()), []);
  const next = theme === "dark" ? "light" : "dark";

  return (
    <button type="button" className="theme-switch" onClick={() => chooseTheme(next)} aria-label={`Use the ${next} theme`} title={`Use the ${next} theme`}>
      {/** Both icons are rendered and the theme attribute picks one in CSS, so the first paint already shows the right icon. */}
      <span className="theme-switch-icon" data-for="light">
        <Icon name="moon" size={18} />
      </span>
      <span className="theme-switch-icon" data-for="dark">
        <Icon name="sun" size={18} />
      </span>
    </button>
  );
}
