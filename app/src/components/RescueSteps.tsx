import { TERMS } from "@/lib/terms";

import { Icon, IconTile, type IconName, type IconTone } from "./Icon";

const windowText = `${TERMS.sweepWindowHours} hour${TERMS.sweepWindowHours === 1 ? "" : "s"}`;

/** The five steps of a rescue, in order, as the program runs them. */
const STEPS: { icon: IconName; tone: IconTone; title: string; body: string }[] = [
  {
    icon: "eye",
    tone: "info",
    title: "A keeper spots the risk",
    body: `A keeper (anyone can run one) sees an account's Phoenix score reach your trigger, ${TERMS.defaultTrigger} by default.`,
  },
  {
    icon: "calculator",
    tone: "warn",
    title: "The program sizes the rescue",
    body: `In one transaction the Unliq program reads Phoenix's margin through Hawkeye, works out the amount that brings the score back to your target (${TERMS.defaultTarget} by default), and checks it against your limit and other positions' pins.`,
  },
  {
    icon: "coins",
    tone: "good",
    title: "Money goes in",
    body: "It takes money Unliq already put in your cross account first, then any idle cross USDC you allowed, then the instant tier, then Jupiter Lend. It wraps the USDC through Ember and deposits it into the endangered account with the permission you granted.",
  },
  {
    icon: "shield",
    tone: "good",
    title: "Phoenix is checked again",
    body: "It re-reads Phoenix and reverts everything unless the score landed where it calculated. The keeper is tipped from your escrow.",
  },
  {
    icon: "undo",
    tone: "info",
    title: "The money comes back",
    body: `When the account has stayed safe (score ${TERMS.safeScore} or less) for a full observation window (${windowText} by default), the money moves back to your cross account and that much of the limit frees up. A ${TERMS.rescueFee} fee is charged on rescue money only when it comes back: at this sweep, or when the position closes and its account is settled.`,
  },
];

/** How a rescue works, every step open as a timeline, with what it costs. */
export function RescueSteps() {
  return (
    <section className="panel" aria-labelledby="how-title">
      <div className="rescue-steps-head">
        <h2 id="how-title">How a rescue works</h2>
        <p>When a protected account nears liquidation, a keeper starts a rescue. Steps 2 to 4 run in one transaction, so they all happen or none does.</p>
      </div>
      <ol className="rescue-timeline">
        {STEPS.map((step, index) => (
          <li key={step.title}>
            <IconTile name={step.icon} tone={step.tone} size={20} />
            <div>
              <span className="rescue-step-number">Step {index + 1}</span>
              <h3>{step.title}</h3>
              <p>{step.body}</p>
            </div>
          </li>
        ))}
      </ol>
      <p className="rescue-fees">
        <Icon name="percent" size={20} weight="duotone" />
        <span>
          Fees: {TERMS.yieldFee} of the yield the reserve earns, and {TERMS.rescueFee} of rescue money that comes back, swept back after a
          safe window or when the position closes. Keeper tips come from your own escrow.
        </span>
      </p>
    </section>
  );
}
