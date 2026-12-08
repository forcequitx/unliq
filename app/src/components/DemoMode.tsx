"use client";

import { DEFAULT_POLICY, SECS_PER_DAY } from "@unliq/client";
import Link from "next/link";
import { Fragment, useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";

import {
  DEMO_DEFAULTS,
  DEMO_MARKET,
  applyDemoEvent,
  demoMargin,
  demoTrigger,
  dollars,
  initialDemo,
  liquidationPrice,
  pastUnprotectedLiquidation,
  usdToAtoms,
  weeklyInUse,
  type DemoEvent,
  type DemoLogEntry,
  type DemoSide,
  type DemoState,
  type DemoTone,
} from "@/lib/demo";
import { MISSING_VALUE, SCORE_LEVEL_TEXT, atomsToUsdc, formatUsd, formatUsdc, scoreLevel } from "@/lib/format";
import { TERMS } from "@/lib/terms";

import { ButtonArrow, ButtonLabel } from "./ButtonParts";
import { DemoTour } from "./DemoTour";
import { Icon, IconTile, type IconName } from "./Icon";
import { Notice } from "./Notice";
import { SideTag } from "./SideTag";
import { SiteNav } from "./SiteNav";

const EVENT_ICON: Record<DemoTone, IconName> = { good: "shield", warn: "gauge", bad: "bolt", info: "pulse" };
const signedUsdc = (atoms: bigint) => `${atoms >= 0n ? "+" : "−"}${formatUsdc(atoms >= 0n ? atoms : -atoms)}`;
const WEEKLY_LIMIT_CHOICES = [0, 30, 60, 150] as const;
const LEND_PERCENT = DEFAULT_POLICY.lendShareBps / 100;
const PRICE_MOVES = [-5, -3, -1, 1, 3, 5] as const;
/** One animated price move plays as this many chart points, about 30 ms apart. */
const MOVE_FRAMES = 16;
const FRAME_MS = 30;

const BOTTOM_TABS = [
  { id: "position", label: "Position", icon: "chart" },
  { id: "history", label: "Trade history", icon: "history" },
  { id: "reserve", label: "Unliq reserve", icon: "coins" },
  { id: "activity", label: "Activity", icon: "list" },
] as const satisfies readonly { id: string; label: string; icon: IconName }[];
type BottomTab = (typeof BOTTOM_TABS)[number]["id"];

function simulatedTime(clock: number): string {
  const days = Math.floor(clock / SECS_PER_DAY);
  const hours = Math.floor((clock % SECS_PER_DAY) / 3600);
  const minutes = Math.floor((clock % 3600) / 60);
  return `${days > 0 ? `${days} d ` : ""}${hours} h ${String(minutes).padStart(2, "0")} m`;
}

/** The demo's empty state: an icon, what is missing, and how to fill it. */
function DemoEmptyState({ icon, title, children }: { icon: IconName; title: string; children: string }) {
  return (
    <div className="state demo-empty">
      <span className="orb orb-small">
        <Icon name={icon} size={22} />
      </span>
      <h3>{title}</h3>
      <p className="muted">{children}</p>
    </div>
  );
}

/** The chart is drawn at its on-screen width, one unit per pixel, so labels and lines keep their size on phones. */
function PriceChart({ state }: { state: DemoState }) {
  const gradient = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const svg = useRef<SVGSVGElement>(null);
  const [width, setWidth] = useState(800);
  useLayoutEffect(() => {
    const element = svg.current;
    if (!element) return;
    const measure = () => setWidth(Math.max(240, element.clientWidth));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const height = Math.round(Math.min(320, Math.max(200, width * 0.4)));
  const left = 8;
  const right = 104;
  const top = 18;
  const bottom = 18;
  const points = state.chart;
  const position = state.position;
  const levels: { price: number; label: string; kind: "entry" | "now" | "bare" }[] = [];
  if (position) {
    levels.push({ price: position.entry, label: `Entry ${dollars(position.entry)}`, kind: "entry" });
    const now = liquidationPrice(position, state.collateral);
    if (now !== null) levels.push({ price: now, label: `${state.attached ? "Liquidation now" : "Liquidation"} ${dollars(now)}`, kind: "now" });
    if (state.attached && now !== null && Math.abs(now - position.unprotectedLiquidation) >= 1) {
      levels.push({ price: position.unprotectedLiquidation, label: `Without Unliq ${dollars(position.unprotectedLiquidation)}`, kind: "bare" });
    }
  }
  const values = [...points.map((point) => point.price), ...levels.map((level) => level.price)];
  const span = Math.max(...values) - Math.min(...values) || 1_000;
  const high = Math.max(...values) + span * 0.08;
  const low = Math.min(...values) - span * 0.08;
  const x = (index: number) => left + (index / Math.max(points.length - 1, 1)) * (width - left - right);
  const y = (price: number) => top + ((high - price) / (high - low)) * (height - top - bottom);
  const line = points.map((point, index) => `${x(index).toFixed(1)},${y(point.price).toFixed(1)}`).join(" ");
  const lastX = x(points.length - 1);
  const area = `${left},${height - bottom} ${line} ${lastX.toFixed(1)},${height - bottom}`;
  const indexOfTick = (tick: number) => {
    const index = points.findIndex((point) => point.tick >= tick);
    return index === -1 ? points.length - 1 : index;
  };
  return (
    <svg ref={svg} className="demo-chart" viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`Simulated BTC price, now ${dollars(state.price)}`}>
      <defs>
        <linearGradient id={gradient} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" style={{ stopColor: "var(--blue)" }} stopOpacity="0.28" />
          <stop offset="1" style={{ stopColor: "var(--blue)" }} stopOpacity="0" />
        </linearGradient>
      </defs>
      {levels.map((level) => (
        <line key={level.kind} className={`demo-level demo-level-${level.kind}`} x1={left} x2={width - right} y1={y(level.price)} y2={y(level.price)} />
      ))}
      <polygon points={area} fill={`url(#${gradient})`} />
      <polyline points={line} className="demo-price-line" />
      {/** Labels come after the price line so it never draws across them. */}
      {levels.map((level) => (
        <text key={level.kind} className={`demo-level demo-level-${level.kind}`} x={left + 6} y={y(level.price) - 5}>
          {level.label}
        </text>
      ))}
      {state.markers.map((marker, index) => {
        const at = indexOfTick(marker.tick);
        const point = points[at]!;
        return (
          <g key={`${marker.tick}-${index}`} className={`demo-marker demo-marker-${marker.kind}`}>
            <circle cx={x(at)} cy={y(point.price)} r={6} />
            <text x={x(at)} y={y(point.price) - 11} textAnchor="middle">
              {marker.label}
            </text>
          </g>
        );
      })}
      <g className="demo-last-price">
        <rect x={width - right + 2} y={y(state.price) - 11} width={right - 4} height={22} rx={6} />
        <text x={width - right / 2} y={y(state.price) + 4} textAnchor="middle">
          {dollars(state.price)}
        </text>
      </g>
    </svg>
  );
}

function EventList({ entries }: { entries: DemoLogEntry[] }) {
  if (entries.length === 0) {
    return (
      <DemoEmptyState icon="eye" title="Nothing has happened yet">
        Every trade, price move and Unliq action appears here, with the Solana instruction it stands for.
      </DemoEmptyState>
    );
  }
  return (
    <ol className="demo-events">
      {entries.map((entry) => (
        <li key={entry.id} className="demo-event" data-tone={entry.tone}>
          <IconTile name={EVENT_ICON[entry.tone]} tone={entry.tone} size={20} />
          <div className="demo-event-body">
            <p className="demo-event-head">
              <strong>{entry.title}</strong>
              <span className="demo-event-time">{simulatedTime(entry.clock)}</span>
            </p>
            <p className="demo-event-detail">{entry.detail}</p>
            <p className="demo-event-chain">
              <span className="demo-event-tag">{entry.onChain ? "On Solana" : "Simulation"}</span>
              {entry.onChain}
            </p>
          </div>
        </li>
      ))}
    </ol>
  );
}

function OrderForm({ state, run, onReset }: { state: DemoState; run: (event: DemoEvent) => void; onReset: () => void }) {
  const [side, setSide] = useState<DemoSide>("long");
  /** Number fields keep the typed text, so a field can be cleared and retyped; the order reads its value. */
  const [marginText, setMarginText] = useState(String(DEMO_DEFAULTS.margin));
  const margin = Number(marginText) || 0;
  const [leverage, setLeverage] = useState<number>(DEMO_DEFAULTS.leverage);
  const size = Math.floor((margin * leverage) / state.price / DEMO_MARKET.lotSize) * DEMO_MARKET.lotSize;
  const preview = size > 0 ? liquidationPrice({ side, size, entry: state.price }, usdToAtoms(margin)) : null;
  const balance = atomsToUsdc(state.balance);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    run({ kind: "open", side, marginUsd: margin, leverage });
  }

  return (
    <section className="panel" id="demo-order" aria-labelledby="demo-order-title">
      <div className="panel-head">
        <h2 id="demo-order-title">Place a trade</h2>
        <button type="button" className="demo-start-over" onClick={onReset}>
          <Icon name="restart" size={16} />
          Start over
        </button>
      </div>
      <p className="demo-balance">Balance {formatUsdc(state.balance)}</p>
      <form className="form" onSubmit={submit}>
        <fieldset className="choice-group demo-order-fields" disabled={state.position !== null}>
          <legend className="visually-hidden">Order</legend>
          <div className="demo-side">
            {(["long", "short"] as const).map((option) => (
              <label key={option} className="demo-side-option" data-side={option}>
                <input type="radio" name="demo-side" value={option} checked={side === option} onChange={() => setSide(option)} />
                <span>
                  <Icon name={option === "long" ? "trendUp" : "trendDown"} size={16} weight="bold" />
                  {option === "long" ? "Long" : "Short"}
                </span>
              </label>
            ))}
          </div>
          <label className="field">
            Margin (USDC)
            <span className="hint">Between {DEMO_MARKET.minMargin} USDC and your balance.</span>
            <input type="number" inputMode="decimal" min={DEMO_MARKET.minMargin} max={balance} step="1" value={marginText} onChange={(event) => setMarginText(event.currentTarget.value)} required />
          </label>
          <label className="field">
            Leverage: {leverage}x
            <input type="range" min={1} max={DEMO_MARKET.maxLeverage} step={0.5} value={leverage} onChange={(event) => setLeverage(Number(event.currentTarget.value))} />
          </label>
        </fieldset>
        <dl className="demo-order-preview">
          <div>
            <dt>Size</dt>
            <dd>{size > 0 ? `${size.toFixed(4)} BTC` : "below one lot"}</dd>
          </div>
          <div>
            <dt>Position value</dt>
            <dd>{formatUsd(size * state.price)}</dd>
          </div>
          {preview !== null && (
            <div>
              <dt>Phoenix liquidation</dt>
              <dd>{dollars(preview)}</dd>
            </div>
          )}
        </dl>
        <button type="submit" id="demo-buy" className="btn btn-primary" disabled={state.position !== null || size <= 0}>
          <ButtonLabel>{state.position ? "Close your position first" : side === "long" ? "Buy / Long" : "Sell / Short"}</ButtonLabel>
        </button>
      </form>
    </section>
  );
}

function ProtectPanel({ state, run }: { state: DemoState; run: (event: DemoEvent) => void }) {
  const [depositText, setDepositText] = useState(String(DEMO_DEFAULTS.deposit));
  const [limitText, setLimitText] = useState(String(DEMO_DEFAULTS.limit));
  /** The deposit also funds the keeper tip escrow, so it may use the balance less the escrow. */
  const maxDeposit = atomsToUsdc(state.balance) - DEMO_DEFAULTS.escrow;

  if (!state.attached) {
    return (
      <section className="panel" id="demo-protect" aria-labelledby="demo-protect-title">
        <h2 id="demo-protect-title">Unliq protection</h2>
        <p className="muted">
          A reserve that earns in Jupiter Lend and tops this position up when Phoenix&apos;s score reaches {DEFAULT_POLICY.triggerScore}, before
          liquidation at {TERMS.liquidationScore}. It can add money, never withdraw your margin.
        </p>
        <form
          className="form"
          onSubmit={(event) => {
            event.preventDefault();
            run({ kind: "attach", depositUsd: Number(depositText), limitUsd: Number(limitText) });
          }}
        >
          <label className="field">
            Reserve deposit (USDC)
            <span className="hint">
              {LEND_PERCENT}% earns in Jupiter Lend, {100 - LEND_PERCENT}% stays instant, plus a {DEMO_DEFAULTS.escrow} USDC keeper tip escrow.
            </span>
            <input type="number" inputMode="decimal" min={DEMO_DEFAULTS.minDeposit} max={maxDeposit} step="1" value={depositText} onChange={(event) => setDepositText(event.currentTarget.value)} required />
          </label>
          <label className="field">
            Limit for this position (USDC)
            <span className="hint">The most the reserve may ever put into it. Your worst case is its margin plus this limit.</span>
            <input type="number" inputMode="decimal" min={0} step="1" value={limitText} onChange={(event) => setLimitText(event.currentTarget.value)} required />
          </label>
          <button type="submit" id="demo-protect-submit" className="btn btn-primary">
            <Icon name="shield" size={18} />
            <ButtonLabel>Protect with Unliq</ButtonLabel>
          </button>
        </form>
      </section>
    );
  }

  return (
    <section className="panel" id="demo-protect" aria-labelledby="demo-protect-title">
      <div className="panel-head">
        <h2 id="demo-protect-title">Unliq protection</h2>
        <span className="score-pill" data-level="safe">
          On
        </span>
      </div>
      <dl className="stat-grid">
        <div className="stat stat-hero">
          <dt>Reserve (instant + Jupiter Lend)</dt>
          <dd>{formatUsdc(state.instant + state.lend)}</dd>
        </div>
        <div className="stat">
          <dt>Rescue money in the position</dt>
          <dd>
            {formatUsdc(state.drawn)} of {formatUsdc(state.limit)}
          </dd>
        </div>
        <div className="stat">
          <dt>Weekly loss limit</dt>
          <dd>{state.weeklyLimit === 0n ? "Off" : `${formatUsdc(weeklyInUse(state))} of ${formatUsdc(state.weeklyLimit)}`}</dd>
        </div>
      </dl>
      <label className="field field-check">
        <input className="field-check-box" type="checkbox" checked={state.earlyTrigger} onChange={(event) => run({ kind: "earlyTrigger", on: event.currentTarget.checked })} />
        <span>
          Early trigger
          <span className="hint"> Rescue just below Phoenix&apos;s order-cancel tier ({TERMS.cancelTierScore}) instead of at {DEFAULT_POLICY.triggerScore}.</span>
        </span>
      </label>
      <label className="field field-check">
        <input className="field-check-box" type="checkbox" checked={state.storm} onChange={(event) => run({ kind: "storm", on: event.currentTarget.checked })} />
        <span>
          Storm Mode
          <span className="hint"> A scheduled event is coming: keep the next rescue ready whatever the score.</span>
        </span>
      </label>
      <fieldset className="choice-group">
        <legend>Weekly loss limit</legend>
        <div className="choice-pills">
          {WEEKLY_LIMIT_CHOICES.map((usd) => (
            <label key={usd} className="choice-pill">
              <input type="radio" name="demo-weekly-limit" value={usd} checked={state.weeklyLimit === usdToAtoms(usd)} onChange={() => run({ kind: "weeklyLimit", usd })} />
              <span>{usd === 0 ? "Off" : `${usd} USDC`}</span>
            </label>
          ))}
        </div>
      </fieldset>
    </section>
  );
}

/** `touring` disables Close position, so a stray click during the guided tour cannot end the trade every later step uses. */
function PositionPanel({ state, run, touring }: { state: DemoState; run: (event: DemoEvent) => void; touring: boolean }) {
  const position = state.position;
  if (!position) {
    return (
      <DemoEmptyState icon="pulse" title="No open position">
        Choose Long or Short under Place a trade and click the buy or sell button. Your position, its liquidation price and Phoenix&apos;s score
        appear here.
      </DemoEmptyState>
    );
  }
  const margin = demoMargin(state);
  const trigger = Number(demoTrigger(state));
  const level = scoreLevel(margin.score, DEFAULT_POLICY.armScore, trigger);
  const liquidation = liquidationPrice(position, state.collateral);
  /** Closing is simulated on a copy, so the button shows exactly how the money would split. */
  const settled = applyDemoEvent(state, { kind: "close" });
  return (
    <div className="demo-position" id="demo-position-panel">
      <dl className="demo-position-grid">
        <div>
          <dt>Market</dt>
          <dd>
            BTC-PERP <SideTag side={position.side} className="demo-side-tag">{` ${position.leverage}x`}</SideTag>
          </dd>
        </div>
        <div>
          <dt>Size</dt>
          <dd>{position.size.toFixed(4)} BTC</dd>
        </div>
        <div>
          <dt>Entry / mark</dt>
          <dd>
            {dollars(position.entry)} / {dollars(state.price)}
          </dd>
        </div>
        <div>
          <dt>Unrealized PnL</dt>
          <dd data-tone={margin.unrealized >= 0n ? "good" : "bad"}>{signedUsdc(margin.unrealized)}</dd>
        </div>
        <div>
          <dt>Margin left</dt>
          <dd>{formatUsdc(margin.effective)}</dd>
        </div>
        <div>
          <dt>Liquidation now</dt>
          <dd>{liquidation === null ? MISSING_VALUE : dollars(liquidation)}</dd>
        </div>
        <div>
          <dt>Without Unliq</dt>
          <dd className={pastUnprotectedLiquidation(state) ? "demo-crossed" : undefined}>{dollars(position.unprotectedLiquidation)}</dd>
        </div>
        <div>
          <dt>Phoenix score</dt>
          <dd>
            <span className="score-pill" data-level={level}>
              {margin.score?.toString() ?? MISSING_VALUE}
              <span className="visually-hidden"> ({SCORE_LEVEL_TEXT[level]})</span>
            </span>
          </dd>
        </div>
      </dl>
      {margin.score !== null && <NextSteps state={state} score={Number(margin.score)} trigger={trigger} />}
      {pastUnprotectedLiquidation(state) && (
        <Notice tone="info">The price has been past {dollars(position.unprotectedLiquidation)}: without Unliq, Phoenix would have liquidated this position.</Notice>
      )}
      <button
        type="button"
        className="btn btn-primary demo-close"
        onClick={() => run({ kind: "close" })}
        disabled={touring}
        title={touring ? "Close the tour to close this position." : undefined}
      >
        <span>Close position</span>
        <span className="demo-close-detail">
          Market close at {dollars(state.price)} · you get back {formatUsdc(settled.balance - state.balance)}
          {settled.returned > state.returned ? ` · ${formatUsdc(settled.returned - state.returned)} repays Unliq` : ""}
        </span>
      </button>
    </div>
  );
}

/** What each score threshold does, in order, with "You are here" at the position's score. */
function NextSteps({ state, score, trigger }: { state: DemoState; score: number; trigger: number }) {
  const steps = [
    { at: DEFAULT_POLICY.armScore, text: "Unliq prepares a rescue", unliq: true },
    { at: trigger, text: "Unliq adds margin", unliq: true },
    { at: TERMS.liquidationScore, text: "Phoenix liquidates", unliq: false },
  ].sort((a, b) => a.at - b.at);
  const next = steps.findIndex((step) => step.at > score && (state.attached || !step.unliq));
  const here = steps.findIndex((step) => step.at > score);
  const status = (step: (typeof steps)[number], index: number) =>
    step.unliq && !state.attached ? "Off" : step.at <= score ? "Passed" : index === next ? "Next" : null;
  return (
    <section className="demo-steps" aria-labelledby="demo-steps-title">
      <h3 id="demo-steps-title" className="demo-steps-title">
        What happens next <span className="muted">score {score.toLocaleString("en-US")}</span>
      </h3>
      <ol>
        {steps.map((step, index) => (
          <Fragment key={step.at}>
            {index === here && (
              <li className="demo-step demo-step-here">
                <span className="demo-step-mark">
                  <Icon name="pulse" size={18} weight="bold" />
                </span>
                <span className="demo-step-at">{score.toLocaleString("en-US")}</span>
                <span>You are here</span>
              </li>
            )}
            <li className="demo-step" data-status={status(step, index) ?? undefined}>
              <span className="demo-step-mark">
                <Icon name={status(step, index) === "Passed" ? "checkCircle" : status(step, index) === "Off" ? "prohibit" : "circle"} size={18} weight={status(step, index) === "Passed" ? "fill" : "regular"} />
              </span>
              <span className="demo-step-at">{step.at.toLocaleString("en-US")}</span>
              <span>{step.text}</span>
              {status(step, index) && <span className="demo-step-status">{status(step, index)}</span>}
            </li>
          </Fragment>
        ))}
      </ol>
    </section>
  );
}

function HistoryPanel({ state }: { state: DemoState }) {
  if (state.trades.length === 0) {
    return (
      <DemoEmptyState icon="layers" title="No closed trades yet">
        Trades you close, and any that Phoenix liquidates, are listed here with their result.
      </DemoEmptyState>
    );
  }
  return (
    <ol className="demo-log">
      {[...state.trades].reverse().map((trade) => (
        <li key={trade.id} className="list-row demo-log-row" data-tone={trade.outcome === "liquidated" ? "bad" : trade.pnl >= 0n ? "good" : "info"}>
          <span className="demo-log-title">
            {trade.side === "long" ? "Long" : "Short"} {trade.size.toFixed(4)} BTC · {trade.outcome === "liquidated" ? "liquidated by Phoenix" : "closed by you"}
          </span>
          <span>
            Entry {dollars(trade.entry)}, exit {dollars(trade.exit)}. Your result {signedUsdc(trade.pnl)} (Unliq&apos;s rescue money is not counted as yours).
          </span>
        </li>
      ))}
    </ol>
  );
}

function ReservePanel({ state }: { state: DemoState }) {
  if (!state.attached) {
    return (
      <DemoEmptyState icon="coins" title="Unliq is off">
        Turn on protection in the Unliq panel. The reserve&apos;s balances, rescues, sweeps and fees appear here.
      </DemoEmptyState>
    );
  }
  return (
    <>
      <dl className="stat-grid">
        <div className="stat">
          <dt>Earning in Jupiter Lend</dt>
          <dd>{formatUsdc(state.lend)}</dd>
        </div>
        <div className="stat">
          <dt>Instant (ready now)</dt>
          <dd>{formatUsdc(state.instant)}</dd>
        </div>
        <div className="stat">
          <dt>Keeper tip escrow</dt>
          <dd>{formatUsdc(state.escrow)}</dd>
        </div>
        <div className="stat">
          <dt>Unliq money back in your cross account</dt>
          <dd>{formatUsdc(state.onVenue)}</dd>
        </div>
        <div className="stat">
          <dt>Rescues and sweeps</dt>
          <dd>
            {state.rescues} rescued ({formatUsdc(state.rescued)}), {state.sweeps} swept back
          </dd>
        </div>
        <div className="stat">
          <dt>Fees and keeper tips paid</dt>
          <dd>
            {formatUsdc(state.fees)} fees, {formatUsdc(state.tips)} tips
          </dd>
        </div>
      </dl>
      <p className="muted">
        Where the {formatUsdc(state.instant + state.lend + state.escrow + state.drawn + state.onVenue + state.fees - state.feesOwed + state.tips + state.losses.reduce((sum, loss) => sum + loss.amount, 0n))} of
        Unliq money is: {formatUsdc(state.instant + state.lend)} in the reserve, {formatUsdc(state.escrow)} in the tip escrow, {formatUsdc(state.drawn)} inside the
        position, {formatUsdc(state.onVenue)} in your cross account (the next rescue uses it first), and{" "}
        {formatUsdc(state.fees - state.feesOwed + state.tips + state.losses.reduce((sum, loss) => sum + loss.amount, 0n))} paid out in fees, tips and money that
        did not come back.
      </p>
    </>
  );
}

export function DemoMode() {
  const [state, setState] = useState<DemoState>(initialDemo);
  const [moving, setMoving] = useState(false);
  const [bottom, setBottom] = useState<BottomTab>("position");
  const [touring, setTouring] = useState(true);
  /** Counts the Start over clicks; the tour remounts on each, so it begins again at its first step. */
  const [resets, setResets] = useState(0);
  /** How many activity entries the trader has seen; the Activity tab counts the rest as new. */
  const [seenEntries, setSeenEntries] = useState(0);
  const tabRefs = useRef<Record<BottomTab, HTMLButtonElement | null>>({ position: null, history: null, reserve: null, activity: null });
  const timers = useRef<number[]>([]);
  const run = (event: DemoEvent) => setState((previous) => applyDemoEvent(previous, event));
  const latest = [...state.log].reverse().find((entry) => !entry.title.startsWith("You pushed")) ?? null;
  const closeTour = useCallback(() => setTouring(false), []);
  /** The tour shows the Position tab whenever it points at the position. */
  const showTourTarget = useCallback((id: string) => {
    if (id === "demo-position-panel") setBottom("position");
  }, []);

  useEffect(() => () => timers.current.forEach((timer) => window.clearTimeout(timer)), []);

  useEffect(() => {
    if (bottom === "activity") setSeenEntries(state.log.length);
  }, [bottom, state.log.length]);
  const unseenEntries = bottom === "activity" ? 0 : Math.max(0, state.log.length - seenEntries);

  /** Plays a price move as a short animation, so the chart and the keeper's reactions unfold step by step. */
  function movePrice(percent: number) {
    if (moving) return;
    const from = state.price;
    const to = Math.round(from * (1 + percent / 100));
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const frames = reduced ? 1 : MOVE_FRAMES;
    setMoving(true);
    run({ kind: "announce", from, to });
    for (let frame = 1; frame <= frames; frame += 1) {
      const timer = window.setTimeout(() => {
        run({ kind: "price", to: Math.round(from + ((to - from) * frame) / frames), quiet: true });
        if (frame === frames) setMoving(false);
      }, frame * FRAME_MS);
      timers.current.push(timer);
    }
  }

  function reset() {
    timers.current.forEach((timer) => window.clearTimeout(timer));
    timers.current = [];
    setMoving(false);
    setState(initialDemo());
    setResets((count) => count + 1);
    setSeenEntries(0);
    setBottom("position");
  }

  function onTabKey(event: KeyboardEvent<HTMLButtonElement>) {
    const index = BOTTOM_TABS.findIndex((item) => item.id === bottom);
    const next = event.key === "ArrowRight" ? index + 1 : event.key === "ArrowLeft" ? index - 1 : event.key === "Home" ? 0 : event.key === "End" ? BOTTOM_TABS.length - 1 : null;
    if (next === null) return;
    event.preventDefault();
    const id = BOTTOM_TABS[(next + BOTTOM_TABS.length) % BOTTOM_TABS.length]!.id;
    setBottom(id);
    tabRefs.current[id]?.focus();
  }

  const change = ((state.price - DEMO_DEFAULTS.price) / DEMO_DEFAULTS.price) * 100;
  const changeText = `${change >= 0 ? "+" : ""}${change.toFixed(2)}%`;

  return (
    <>
      <SiteNav
        current="demo"
        action={
          <button type="button" className="btn btn-light btn-small" onClick={() => setTouring(true)}>
            <ButtonLabel>Take the tour</ButtonLabel>
          </button>
        }
      />
      <main className="shell app-main">
        <header className="demo-market">
          <div className="demo-market-name">
            <span className="chip">
              <span className="chip-dot" aria-hidden="true" />
              Simulated
            </span>
            <h1>BTC-PERP</h1>
            <span className="muted">Phoenix · isolated margin</span>
          </div>
          <dl className="demo-market-stats">
            <div>
              <dt>Price</dt>
              <dd className="demo-market-price">{formatUsd(state.price)}</dd>
            </div>
            <div>
              <dt>Change</dt>
              <dd data-tone={change >= 0 ? "good" : "bad"}>{changeText}</dd>
            </div>
            <div>
              <dt>Max leverage</dt>
              <dd>{DEMO_MARKET.maxLeverage}x</dd>
            </div>
            <div>
              <dt>Simulated time</dt>
              <dd>{simulatedTime(state.clock)}</dd>
            </div>
          </dl>
        </header>

        <div className="demo-terminal">
          <section className="panel demo-chart-panel" aria-labelledby="demo-chart-title">
            <div className="demo-price-head">
              <h2 id="demo-chart-title">Price</h2>
              <span className="demo-price-now">{formatUsd(state.price)}</span>
              <span className="demo-price-change" data-tone={change >= 0 ? "good" : "bad"}>
                {changeText}
              </span>
            </div>
            <div id="demo-chart">
              <PriceChart state={state} />
            </div>
            <div className="demo-controls" id="demo-controls" role="group" aria-label="Move the simulated BTC price">
              <span className="demo-controls-label">Move BTC</span>
              {PRICE_MOVES.map((percent) => (
                <button
                  key={percent}
                  type="button"
                  id={`demo-move-${percent < 0 ? "down" : "up"}-${Math.abs(percent)}`}
                  className="btn btn-small demo-move"
                  data-direction={percent < 0 ? "down" : "up"}
                  onClick={() => movePrice(percent)}
                  disabled={moving}
                >
                  <Icon name={percent < 0 ? "arrowDown" : "arrowUp"} size={14} weight="bold" />
                  {percent > 0 ? "+" : "−"}
                  {Math.abs(percent)}%
                </button>
              ))}
              <button type="button" id="demo-wait" className="btn btn-small" onClick={() => run({ kind: "wait", seconds: DEFAULT_POLICY.sweepWindowSecs })} disabled={moving}>
                <Icon name="hourglass" size={16} />
                <ButtonLabel>{`Wait ${TERMS.sweepWindowSpan}`}</ButtonLabel>
              </button>
            </div>
            <p className="visually-hidden" role="status" aria-live="polite">
              {latest ? `${latest.title}. ${latest.detail}` : ""}
            </p>
          </section>

          <div className="demo-side-column">
            <OrderForm state={state} run={run} onReset={reset} />
            <ProtectPanel state={state} run={run} />
          </div>

          <section className="panel demo-account" id="demo-bottom" aria-label="Your account">
            <div className="demo-tabs" role="tablist" aria-label="Account sections">
              {BOTTOM_TABS.map((item) => (
                <button
                  key={item.id}
                  ref={(element) => {
                    tabRefs.current[item.id] = element;
                  }}
                  type="button"
                  role="tab"
                  id={`demo-tab-${item.id}`}
                  aria-selected={bottom === item.id}
                  aria-controls="demo-bottom-panel"
                  tabIndex={bottom === item.id ? 0 : -1}
                  className="demo-tab"
                  onClick={() => setBottom(item.id)}
                  onKeyDown={onTabKey}
                >
                  <Icon name={item.icon} size={16} weight={bottom === item.id ? "fill" : "regular"} />
                  {item.label}
                  {item.id === "position" && state.position ? " (1)" : ""}
                  {item.id === "activity" && unseenEntries > 0 && (
                    <span className="demo-tab-count">
                      {unseenEntries}
                      <span className="visually-hidden"> new</span>
                    </span>
                  )}
                </button>
              ))}
            </div>
            <div role="tabpanel" id="demo-bottom-panel" className="scroll-area" tabIndex={0} aria-labelledby={`demo-tab-${bottom}`}>
              {bottom === "position" && <PositionPanel state={state} run={run} touring={touring} />}
              {bottom === "history" && <HistoryPanel state={state} />}
              {bottom === "reserve" && <ReservePanel state={state} />}
              {bottom === "activity" && <EventList entries={[...state.log].reverse()} />}
            </div>
          </section>
        </div>

        <section className="panel" aria-labelledby="demo-real-title">
          <h2 id="demo-real-title">What is simulated and what is real</h2>
          <ul className="demo-facts">
            <li>
              <IconTile name="flask" tone="warn" size={18} />
              <span>
                <strong>Simulated:</strong> your balance, the BTC price (you move it), time, and keepers, which act the moment a rule allows. On
                mainnet keepers check on an interval, not every block, so a price that jumps past liquidation between two checks cannot be rescued.
              </span>
            </li>
            <li>
              <IconTile name="checkCircle" tone="good" size={18} />
              <span>
                <strong>Real rules, same code:</strong> Phoenix&apos;s score (maintenance margin ÷ effective collateral × {TERMS.liquidationScore.toLocaleString("en-US")}), the rescue trigger
                ({DEFAULT_POLICY.triggerScore}, or the early trigger), the top-up target ({DEFAULT_POLICY.targetScore}), whole-USDC rescues, the
                funding order (cross money, then instant, then Jupiter Lend), preparation at {DEFAULT_POLICY.armScore}, the {TERMS.sweepWindowAdjective} safe window at {TERMS.safeScore} or better, the weekly loss limit, the {TERMS.rescueFee} save fee and the keeper tips.
              </span>
            </li>
            <li>
              <IconTile name="chart" tone="info" size={18} />
              <span>
                <strong>Market settings:</strong> Phoenix&apos;s mainnet BTC figures, {DEMO_MARKET.maintenanceRate * 100}% maintenance margin and{" "}
                {DEMO_MARKET.maxLeverage}x maximum leverage.
              </span>
            </li>
            <li>
              <IconTile name="prohibit" tone="bad" size={18} />
              <span>
                <strong>Left out:</strong> Jupiter Lend yield and the {TERMS.yieldFee} yield fee, trading fees and slippage, Phoenix funding
                payments and Solana network fees.
              </span>
            </li>
          </ul>
          <Link href="/app" className="btn btn-primary">
            <ButtonLabel>Open the real app</ButtonLabel>
            <ButtonArrow />
          </Link>
        </section>
      </main>

      <DemoTour key={resets} state={state} open={touring} onClose={closeTour} onTarget={showTourTarget} />
    </>
  );
}
