"use client";

import type { LenisOptions } from "lenis";
import { ReactLenis } from "lenis/react";
import type { ReactNode } from "react";

import { SmoothAnchors } from "@/components/SmoothAnchors";

/** Page-level smooth scrolling; route changes drop leftover momentum. Any element that scrolls inside itself (lists, dropdowns, the
sidebar) gets the wheel natively while it can still move that way, and at its end the page scrolls on (`allowNestedScroll`).
Dialogs, the menu and the tour opt out with data-lenis-prevent; same-page anchors are handled by SmoothAnchors. */
const LENIS_OPTIONS: LenisOptions = {
  autoRaf: true,
  stopInertiaOnNavigate: true,
  allowNestedScroll: true,
};

export function Providers({ children }: { children: ReactNode }) {
  return (
    <ReactLenis root options={LENIS_OPTIONS}>
      <SmoothAnchors />
      {children}
    </ReactLenis>
  );
}
