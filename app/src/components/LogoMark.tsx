"use client";

import { useId } from "react";

import { LogoGlyph } from "./LogoGlyph";

/** The Unliq mark: a cup holding a gradient drop, the reserve catching a position before it falls. It draws the
glyph alone for a dark container; the framed icon is the static `app/src/app/icon.svg`. */
export function LogoMark({ size }: { size: number }) {
  return <LogoGlyph size={size} gradientId={`unliq-drop-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`} />;
}
