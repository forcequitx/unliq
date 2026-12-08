"use client";

import { DEFAULT_POLICY } from "@unliq/client";
import { useLenis } from "lenis/react";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";

import { DEMO_DEFAULTS, dollars, pastUnprotectedLiquidation, type DemoState } from "@/lib/demo";
import { TERMS } from "@/lib/terms";

import { ButtonLabel } from "./ButtonParts";

/** Sides of the target the tip may sit on, tried in order. */
type Side = "below" | "above" | "right" | "left";
/** A side, or "free": the screen edge farther from the target when no side has room. */
type Placement = Side | "free";
const DEFAULT_SIDES: Side[] = ["below", "above", "left", "right"];

/** One tour step: the element it points at, what to do, and (for actions) when the trader has done it. */
type DemoTourStep = {
  target: (state: DemoState) => string;
  sides?: Side[];
  title: string;
  body: (state: DemoState) => string;
  waitingFor?: string;
  done?: (state: DemoState) => boolean;
};

const against = (state: DemoState) => (state.position?.side === "short" ? "up" : "down");
const back = (state: DemoState) => (state.position?.side === "short" ? "down" : "up");

const DEMO_TOUR: DemoTourStep[] = [
  {
    target: () => "demo-buy",
    title: "Open a trade",
    body: () => `This is a simulated BTC perpetual on Phoenix. Keep Long, ${DEMO_DEFAULTS.margin} USDC of margin and ${DEMO_DEFAULTS.leverage}x leverage, then click Buy / Long.`,
    waitingFor: "Click Buy / Long.",
    done: (state) => state.position !== null,
  },
  {
    target: () => "demo-position-panel",
    title: "Your open position",
    body: (state) =>
      state.position
        ? `Phoenix liquidates this ${state.position.side} at ${dollars(state.position.unprotectedLiquidation)}. The score is Phoenix's own risk number: ${TERMS.liquidationScore.toLocaleString("en-US")} means liquidation.`
        : "Your position appears here with its liquidation price and Phoenix's score.",
  },
  {
    target: () => "demo-protect-submit",
    title: "Protect it with Unliq",
    body: () => `Keep a ${DEMO_DEFAULTS.deposit} USDC reserve and a ${DEMO_DEFAULTS.limit} USDC limit for this position, then click Protect with Unliq. On mainnet, attaching the reserve is one signature and setting the limit is a second.`,
    waitingFor: "Click Protect with Unliq.",
    done: (state) => state.attached,
  },
  {
    target: (state) => `demo-move-${against(state)}-3`,
    title: "Push the price against you",
    body: (state) => `You are the market now. Click ${against(state) === "down" ? "−3%" : "+3%"} three times and watch the chart: a keeper prepares at score ${DEFAULT_POLICY.armScore} and rescues at ${DEFAULT_POLICY.triggerScore}, before Phoenix's ${TERMS.liquidationScore.toLocaleString("en-US")}.`,
    waitingFor: "Click it until the keeper rescues the position.",
    done: (state) => state.rescues > 0 || state.liquidations > 0,
  },
  {
    target: () => "demo-chart",
    sides: ["right", "left", "above", "below"],
    title: "Rescued",
    body: (state) =>
      state.rescues > 0
        ? `The blue dots are rescues. Green is your liquidation price now; red is where Phoenix would have closed you without Unliq${pastUnprotectedLiquidation(state) ? ", and the price has already gone past it" : ""}.`
        : "Phoenix liquidated the position before a rescue could help. Click Start over and protect the trade before moving the price.",
  },
  {
    target: (state) => `demo-move-${back(state)}-3`,
    title: "Let the market recover",
    body: (state) => `Click ${back(state) === "up" ? "+3%" : "−3%"} twice. Once the score is back at ${TERMS.safeScore} or less, the program starts its ${TERMS.sweepWindowAdjective} safe window.`,
    waitingFor: "Click it until the score is safe.",
    done: (state) => state.windowStart !== null || state.sweeps > 0 || state.position === null,
  },
  {
    target: () => "demo-wait",
    title: `Wait ${TERMS.sweepWindowSpan}`,
    body: () => `Click Wait ${TERMS.sweepWindowSpan}. After a full ${TERMS.sweepWindowNoun} at a safe score, the rescue money goes back to your account, and the ${TERMS.rescueFee} fee is charged only on the money that came back.`,
    waitingFor: `Click Wait ${TERMS.sweepWindowSpan}.`,
    done: (state) => state.sweeps > 0 || state.position === null,
  },
  {
    target: () => "demo-protect",
    title: "Now try anything",
    body: () =>
      "Set a weekly loss limit and crash the price: once it is spent, Unliq stops adding money. Open a short, or a trade without protection, and see Phoenix liquidate it.",
  },
];

type Box = { top: number; left: number; width: number; height: number; radius: number };
/** Space between the outline and its element, and between the outline and the tip. */
const OUTLINE_PAD = 6;
const TIP_GAP = 14;
const EDGE = 12;
/** How long "Done." shows before an action step moves on by itself. */
const ADVANCE_DELAY_MS = 400;
/** The scroll to each new target: a fixed half-second ease-out, so the page comes to rest at the target quickly. */
const SCROLL_SECS = 0.5;
const easeOutCubic = (t: number) => 1 - (1 - t) ** 3;

/** The outline's corner follows the element's own corner, so it stays parallel to cards and buttons alike. Inside a scrolling
area only the visible part is outlined. */
const boxOf = (element: Element): Box => {
  const rect = element.getBoundingClientRect();
  const area = element.closest(".scroll-area")?.getBoundingClientRect();
  const top = area ? Math.max(rect.top, area.top) : rect.top;
  const bottom = area ? Math.min(rect.bottom, area.bottom) : rect.bottom;
  const height = Math.max(0, bottom - top);
  const corner = Number.parseFloat(getComputedStyle(element).borderTopLeftRadius) || 0;
  const radius = Math.min(corner + OUTLINE_PAD, height / 2 + OUTLINE_PAD, rect.width / 2 + OUTLINE_PAD);
  return { top, left: rect.left, width: rect.width, height, radius };
};
const sameBox = (a: Box | null, b: Box | null) =>
  a !== null && b !== null && a.top === b.top && a.left === b.left && a.width === b.width && a.height === b.height && a.radius === b.radius;

/** The guided tour: a marching-ants outline around the element to use and a tip beside it that waits for each action. */
export function DemoTour({ state, open, onClose, onTarget }: { state: DemoState; open: boolean; onClose: () => void; onTarget: (id: string) => void }) {
  const lenis = useLenis();
  const titleId = useId();
  const [index, setIndex] = useState(0);
  /** Placement depends on the window, so the tour renders only in the browser, after hydration. */
  const [mounted, setMounted] = useState(false);
  const [target, setTarget] = useState<Box | null>(null);
  const [tip, setTip] = useState<{ width: number; height: number }>({ width: 0, height: 0 });
  const tipRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const step = DEMO_TOUR[Math.min(index, DEMO_TOUR.length - 1)]!;
  const targetId = step.target(state);
  const done = step.done ? step.done(state) : true;
  const last = index >= DEMO_TOUR.length - 1;

  useEffect(() => setMounted(true), []);

  useEffect(() => {
    if (open) setIndex(0);
  }, [open]);

  useEffect(() => {
    if (open) onTarget(targetId);
  }, [open, targetId, onTarget]);

  /** Keyboard focus moves to the tip while the tour is open and returns to where it was when the tour closes. */
  useEffect(() => {
    if (!open || !mounted) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    return () => opener?.focus({ preventScroll: true });
  }, [open, mounted]);

  useEffect(() => {
    if (open && mounted) titleRef.current?.focus({ preventScroll: true });
  }, [open, mounted, index]);

  /** Measures the tip before it is painted, so it never shows for a frame at a guessed size. */
  useLayoutEffect(() => {
    const bubble = tipRef.current;
    if (bubble) setTip({ width: bubble.offsetWidth, height: bubble.offsetHeight });
  }, [open, mounted, index, targetId]);

  /** Follows the target and the tip every frame while the tour is open, so the outline stays on it through scrolling,
  animated price moves and layout changes. */
  useEffect(() => {
    if (!open) return;
    let frame = 0;
    const follow = () => {
      const element = document.getElementById(targetId);
      const next = element ? boxOf(element) : null;
      setTarget((current) => (sameBox(current, next) ? current : next));
      const bubble = tipRef.current;
      if (bubble) setTip((current) => (current.width === bubble.offsetWidth && current.height === bubble.offsetHeight ? current : { width: bubble.offsetWidth, height: bubble.offsetHeight }));
      frame = window.requestAnimationFrame(follow);
    };
    follow();
    return () => window.cancelAnimationFrame(frame);
  }, [open, targetId]);

  /** Brings each new target into view, a little above the middle so the tip fits below it. */
  useEffect(() => {
    if (!open) return;
    const element = document.getElementById(targetId);
    if (!element) return;
    const rect = element.getBoundingClientRect();
    const visible = rect.top >= 96 && rect.bottom <= window.innerHeight - 220;
    if (visible) return;
    const top = Math.max(0, rect.top + window.scrollY - Math.max(96, window.innerHeight * 0.35 - rect.height / 2));
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (lenis) lenis.scrollTo(top, reducedMotion ? { immediate: true } : { duration: SCROLL_SECS, easing: easeOutCubic });
    else window.scrollTo({ top, behavior: reducedMotion ? "auto" : "smooth" });
  }, [open, targetId, lenis]);

  /** An action step moves on by itself a moment after the trader completes it (not when they return to a finished step). */
  const seen = useRef<{ index: number; done: boolean }>({ index, done });
  useEffect(() => {
    const previous = seen.current;
    seen.current = { index, done };
    const justDone = previous.index === index && !previous.done && done && step.done !== undefined;
    if (!open || !justDone || last) return;
    const timer = window.setTimeout(() => setIndex((current) => (current === index ? index + 1 : current)), ADVANCE_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [open, index, done, step, last]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open || !mounted) return null;

  const viewportWidth = window.innerWidth;
  const viewportHeight = window.innerHeight;
  const width = Math.min(368, viewportWidth - EDGE * 2);
  const clamp = (value: number, min: number, max: number) => Math.min(Math.max(min, value), max);
  let placement: Placement = "free";
  let top = Math.max(EDGE, viewportHeight - tip.height - EDGE);
  let left = (viewportWidth - width) / 2;
  let arrow = width / 2;
  if (target) {
    const offset = OUTLINE_PAD + TIP_GAP;
    const centerX = target.left + target.width / 2;
    const centerY = target.top + target.height / 2;
    /** With no side free, the tip takes the screen edge farther from the target so it does not cover it. */
    top = centerY > viewportHeight / 2 ? EDGE : Math.max(EDGE, viewportHeight - tip.height - EDGE);
    const spots: Record<Side, { top: number; left: number; fits: boolean }> = {
      below: { top: target.top + target.height + offset, left: centerX - width / 2, fits: target.top + target.height + offset + tip.height <= viewportHeight - EDGE },
      above: { top: target.top - offset - tip.height, left: centerX - width / 2, fits: target.top - offset - tip.height >= EDGE },
      right: { top: centerY - tip.height / 2, left: target.left + target.width + offset, fits: target.left + target.width + offset + width <= viewportWidth - EDGE },
      left: { top: centerY - tip.height / 2, left: target.left - offset - width, fits: target.left - offset - width >= EDGE },
    };
    const side = (step.sides ?? DEFAULT_SIDES).find((candidate) => spots[candidate].fits);
    if (side) {
      placement = side;
      const vertical = side === "below" || side === "above";
      top = vertical ? spots[side].top : clamp(spots[side].top, EDGE, viewportHeight - tip.height - EDGE);
      left = vertical ? clamp(spots[side].left, EDGE, viewportWidth - width - EDGE) : spots[side].left;
      arrow = vertical ? clamp(centerX - left, 20, width - 20) : clamp(centerY - top, 20, tip.height - 20);
    }
  }

  return (
    <>
      {target && (
        <svg
          className="demo-ants"
          aria-hidden="true"
          style={{ top: target.top - OUTLINE_PAD, left: target.left - OUTLINE_PAD }}
          width={target.width + OUTLINE_PAD * 2}
          height={target.height + OUTLINE_PAD * 2}
        >
          <rect x={1.5} y={1.5} width={target.width + OUTLINE_PAD * 2 - 3} height={target.height + OUTLINE_PAD * 2 - 3} rx={target.radius} />
        </svg>
      )}
      <div
        ref={tipRef}
        className="demo-tour-tip scroll-area"
        role="dialog"
        aria-labelledby={titleId}
        data-placement={placement}
        data-lenis-prevent
        style={{ top, left, width }}
      >
        {placement !== "free" && (
          <span className="demo-tour-arrow" style={placement === "below" || placement === "above" ? { left: arrow } : { top: arrow }} aria-hidden="true" />
        )}
        <h2 id={titleId} ref={titleRef} tabIndex={-1}>
          {step.title}
        </h2>
        <p>{step.body(state)}</p>
        {step.waitingFor && <p className={done ? "demo-tour-done" : "demo-tour-waiting"}>{done ? "Done." : step.waitingFor}</p>}
        <div className="tour-nav">
          <span className="tour-count">
            Step {index + 1} of {DEMO_TOUR.length}
          </span>
          <div className="toolbar">
            <button type="button" className="btn btn-small" onClick={() => setIndex(Math.max(0, index - 1))} disabled={index === 0}>
              <ButtonLabel>Back</ButtonLabel>
            </button>
            {last ? (
              <button type="button" className="btn btn-small btn-primary" onClick={onClose}>
                <ButtonLabel>Finish</ButtonLabel>
              </button>
            ) : (
              <button type="button" className="btn btn-small btn-primary" onClick={() => setIndex(index + 1)} disabled={!done}>
                <ButtonLabel>Next</ButtonLabel>
              </button>
            )}
            <button type="button" className="btn btn-small" onClick={onClose}>
              <ButtonLabel>Close tour</ButtonLabel>
            </button>
          </div>
        </div>
      </div>
    </>
  );
}
