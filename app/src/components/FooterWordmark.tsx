"use client";

import { useRef } from "react";

import { useRevealOnView } from "@/lib/useRevealOnView";

/** The oversized gradient wordmark closing the footer; decorative, so screen readers skip it. It rises in on first view: as the
page's last element it cannot scroll past an inset, which on a phone is taller than the part of the word in view, so it has none. */
export function FooterWordmark() {
  const ref = useRef<HTMLParagraphElement>(null);
  const reveal = useRevealOnView(ref, true, "0px");
  return (
    <p ref={ref} className="footer-wordmark gradient-text" data-reveal={reveal} aria-hidden="true">
      unliq
    </p>
  );
}
