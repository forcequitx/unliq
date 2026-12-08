"use client";

import { useEffect, useState, type RefObject } from "react";

type RevealState = "static" | "pending" | "shown";

/** "static" until mounted, for content already on screen and under reduced motion, so server-rendered content is never hidden;
otherwise "pending" until the element first scrolls into view, then "shown". `rootMargin` insets the area that counts as in view. */
export function useRevealOnView(ref: RefObject<Element | null>, enabled = true, rootMargin = "0px 0px -10% 0px"): RevealState {
  const [state, setState] = useState<RevealState>("static");

  useEffect(() => {
    const element = ref.current;
    if (!enabled || !element || !matchMedia("(prefers-reduced-motion: no-preference)").matches) return;
    const bounds = element.getBoundingClientRect();
    if (bounds.top < innerHeight && bounds.bottom > 0) return;
    setState("pending");
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setState("shown");
          observer.disconnect();
        }
      },
      { rootMargin },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref, enabled, rootMargin]);

  return state;
}
