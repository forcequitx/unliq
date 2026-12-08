import type { Viewport } from "next";
import Link from "next/link";

import { ButtonArrow, ButtonLabel } from "@/components/ButtonParts";
import { FaqCarousel, type FaqItem } from "@/components/FaqCarousel";
import { FooterWordmark } from "@/components/FooterWordmark";
import { Icon, IconTile, type IconName } from "@/components/Icon";
import { LiveMarketList } from "@/components/LiveMarkets";
import { LogoMark } from "@/components/LogoMark";
import { ProcessSteps } from "@/components/ProcessSteps";
import { SiteNav } from "@/components/SiteNav";
import { WordReveal } from "@/components/WordReveal";
import { publicConfig } from "@/lib/env";
import { SAFETY_POINTS } from "@/lib/safety";
import { KEEPER_TIPS, TERMS } from "@/lib/terms";

/** The phone browser bar takes the navy of the nav and hero at the top of this page. */
export const viewport: Viewport = {
  colorScheme: "light",
  themeColor: "#091723",
};

const PROBLEMS: { icon: IconName; title: string; body: string }[] = [
  {
    icon: "layers",
    title: "Margin is stuck per position",
    body: "Each isolated Phoenix position has its own collateral. Spare USDC in one position cannot save another, so you either over-fund every position or watch one get liquidated.",
  },
  {
    icon: "bolt",
    title: "Topping up by hand is too slow",
    body: "A fast move can take a position from safe to liquidated while you sleep. Unliq watches Phoenix's own score and tops up the position in a single transaction.",
  },
  {
    icon: "coins",
    title: "Idle safety money earns nothing",
    body: "Your reserve sits in Jupiter Lend and earns yield until a position needs it. A small instant tier stays as plain USDC for the fastest rescues.",
  },
];

const STEPS = [
  {
    title: "Attach once",
    body: "One signature opens your reserve, sends your first USDC to Jupiter Lend and lets Unliq's guard deposit into your Phoenix accounts.",
  },
  { title: "Set a limit per position", body: "Choose the most the reserve may ever put into each isolated position. Your worst case is that position's margin plus its limit." },
  {
    title: "A keeper sees danger",
    body: `When a position's Phoenix score reaches your trigger (${TERMS.defaultTrigger} by default; Phoenix liquidates at ${TERMS.liquidationScore}), any keeper can start a rescue.`,
  },
  { title: "Rescue in one transaction", body: "The program withdraws from Jupiter Lend, wraps through Ember, deposits into the position, and re-reads Phoenix. If the score is not where it calculated, everything reverts." },
  { title: "Money comes back", body: "After the position stays safe for a full window, the money moves back to your cross account and the limit frees up again." },
];

const FAQ: FaqItem[] = [
  {
    topic: "Basics",
    question: "What does Unliq do?",
    answer: "It is a safety net you set once. You choose a limit for each position. When one nears liquidation, a keeper moves just enough reserve USDC into it to bring its score back to your target, and the program checks the result in the same transaction. Once the position stays safe for a full window, the money goes back.",
  },
  {
    topic: "Safety",
    question: "Can Unliq take my money?",
    answer: `No. The permission you grant on Phoenix lets Unliq's guard deposit into your Phoenix accounts and move collateral between them, never withdraw to a wallet. It ends after ${TERMS.permissionDays} days or ${TERMS.permissionActions} actions, and you can revoke it at any time.`,
  },
  {
    topic: "Safety",
    question: "What is the most a position can cost me?",
    answer: `Its margin plus the limit you set for it. You can also set a weekly loss limit that caps how much rescue money Unliq may lose across all your positions in ${TERMS.lossWindowDays} days.`,
  },
  {
    topic: "Rescues",
    question: "When does a rescue happen?",
    answer: `When Phoenix's score for a position reaches your trigger: ${TERMS.defaultTrigger} by default, where Phoenix liquidates at ${TERMS.liquidationScore.toLocaleString("en-US")}. Unliq prepares money at ${TERMS.defaultArmScore} and tops the position up to a score of ${TERMS.defaultTarget}.`,
  },
  {
    topic: "Rescues",
    question: "When does the money come back?",
    answer: `Once the position stays at a score of ${TERMS.safeScore} or better for a full window (by default, a full ${TERMS.sweepWindowNoun}), the money moves back to your cross account and that much of the limit frees up again.`,
  },
  {
    topic: "Rescues",
    question: "Can every liquidation be stopped?",
    answer: `No. Keepers check on an interval, not every block, so a price that jumps past liquidation between two checks cannot be rescued. Once a position's limit or your weekly loss limit is spent, Unliq adds no more money, so Phoenix can still liquidate that position.`,
  },
  {
    topic: "Costs",
    question: "What does it cost?",
    answer: `${TERMS.yieldFee} of the yield your reserve earns, and ${TERMS.rescueFee} of rescue money that comes back to you, swept back after a safe window or when the position closes. Keepers are tipped from an escrow you fund: ${KEEPER_TIPS}`,
  },
  {
    topic: "Basics",
    question: "Can I try it without a wallet?",
    answer: "Yes. The demo simulates a BTC position, the price, the keepers and every rescue, with no wallet and no real money.",
  },
];

const FOOTER_LINKS: { label: string; href: string; external?: boolean }[] = [
  { label: "Open the app", href: "/app" },
  { label: "Try the demo", href: "/demo" },
  { label: "How it works", href: "#how" },
  { label: "Safety", href: "#safety" },
  { label: "Fees", href: "#fees" },
  { label: "FAQ", href: "#faq" },
  ...(publicConfig.telegramBot ? [{ label: "Alerts on Telegram", href: `https://t.me/${publicConfig.telegramBot}`, external: true }] : []),
];

export default function Home() {
  return (
    <>
      <SiteNav
        current="home"
        action={
          <Link href="/app" className="btn btn-light btn-small">
            <ButtonLabel>Open app</ButtonLabel>
          </Link>
        }
      />
      <main>
        <section className="hero" aria-labelledby="hero-title">
          <div className="hero-inner">
            <span className="chip chip-dark hero-eyebrow">
              <LogoMark size={14} />
              Built on Phoenix perps
            </span>
            <h1 id="hero-title" className="gradient-text hero-headline">
              Every isolated position, unliquidated
            </h1>
            <WordReveal
              as="p"
              trigger="load"
              text="Keep spare USDC in one reserve that earns Jupiter Lend yield. When any of your isolated Phoenix positions is about to be liquidated, Unliq tops it up, up to the limit you set."
            />
            <div className="hero-actions">
              <Link href="/app" className="btn btn-primary">
                <ButtonLabel>Open the app</ButtonLabel>
                <ButtonArrow />
              </Link>
              <Link href="/demo" className="btn btn-glass">
                <Icon name="play" size={16} weight="fill" />
                <ButtonLabel>Try the demo</ButtonLabel>
              </Link>
            </div>
          </div>
        </section>

        <section className="section" aria-labelledby="problem-title">
          <div className="shell">
            <div className="section-head">
              <span className="chip">
                <span className="chip-number">001</span>
                <span className="chip-dot" aria-hidden="true" />
                The problem
              </span>
              <WordReveal as="h2" trigger="view" id="problem-title" text="Why isolated positions get liquidated early" />
              <p>Isolated margin protects your other positions, but it leaves each one to defend itself.</p>
            </div>
            <ul className="cards card-list">
              {PROBLEMS.map((item, index) => (
                <li key={item.title} className="panel">
                  <div className="tile">
                    <span className="orb">
                      <Icon name={item.icon} size={28} />
                    </span>
                  </div>
                  <span className="step-number">0{index + 1}</span>
                  <h3>{item.title}</h3>
                  <p>{item.body}</p>
                </li>
              ))}
            </ul>
          </div>
        </section>

        <section className="section section-soft" id="how" aria-labelledby="how-title">
          <div className="shell">
            <div className="section-head">
              <span className="chip">
                <span className="chip-number">002</span>
                <span className="chip-dot" aria-hidden="true" />
                Process
              </span>
              <WordReveal as="h2" trigger="view" id="how-title" text="How Unliq works" />
              <p>Five steps, all on Solana mainnet, all visible in your activity log.</p>
            </div>
            <ProcessSteps steps={STEPS} />
          </div>
        </section>

        <section className="section" id="safety" aria-labelledby="safety-title">
          <div className="shell split">
            <div className="iridescent-card">
              <span className="orb">
                <Icon name="lock" size={26} />
              </span>
              <h2>Not sure how much to set aside?</h2>
              <p>
                Explore any wallet read-only first. You will see Phoenix&apos;s own score and liquidation price for each position, and where
                that price would move with Unliq behind it.
              </p>
              <Link href="/app" className="btn btn-primary">
                <ButtonLabel>Explore a wallet</ButtonLabel>
                <ButtonArrow />
              </Link>
            </div>
            <div className="panel safety-panel">
              <span className="chip">
                <span className="chip-number">003</span>
                <span className="chip-dot" aria-hidden="true" />
                Safety
              </span>
              <h2 id="safety-title">Your money. Bounded. Always.</h2>
              <ul className="safety-grid">
                {SAFETY_POINTS.map((item) => (
                  <li key={item.title} className="safety-tile">
                    <span className="orb orb-small">
                      <Icon name={item.icon} size={22} />
                    </span>
                    <strong>{item.title}</strong>
                    <span>{item.body}</span>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </section>

        <section className="section section-soft" aria-labelledby="markets-title">
          <div className="shell">
            <div className="section-head">
              <span className="chip">
                <span className="chip-number">004</span>
                <span className="chip-dot" aria-hidden="true" />
                Markets
              </span>
              <WordReveal as="h2" trigger="view" id="markets-title" text="Every Phoenix market, live" />
              <p>Unliq protects isolated positions on any of these markets. The list is read from Phoenix on Solana mainnet.</p>
            </div>
          </div>
          <LiveMarketList />
        </section>

        <section className="section" id="fees" aria-labelledby="fees-title">
          <div className="shell">
            <div className="section-head">
              <span className="chip">
                <span className="chip-number">005</span>
                <span className="chip-dot" aria-hidden="true" />
                Fees
              </span>
              <WordReveal as="h2" trigger="view" id="fees-title" text="You pay only when it works" />
            </div>
            <dl className="cards fee-list">
              <div className="panel">
                <dt className="with-icon">
                  <IconTile name="percent" tone="info" size={22} />
                  Yield fee
                </dt>
                <dd className="fee-figure">{TERMS.yieldFee}</dd>
                <dd>of the interest your reserve earns in Jupiter Lend, taken when you withdraw.</dd>
              </div>
              <div className="panel">
                <dt className="with-icon">
                  <IconTile name="lifebuoy" tone="good" size={22} />
                  Rescue fee
                </dt>
                <dd className="fee-figure">{TERMS.rescueFee}</dd>
                <dd>of rescue money that comes back to you, after a safe window or when the position closes.</dd>
              </div>
              <div className="panel">
                <dt className="with-icon">
                  <IconTile name="handCoins" tone="info" size={22} />
                  Keeper tips
                </dt>
                <dd className="fee-figure">{TERMS.keeperTip}</dd>
                <dd>{KEEPER_TIPS} Tips are paid from the escrow you fund.</dd>
              </div>
            </dl>
          </div>
        </section>

        <section className="section section-soft" id="faq" aria-labelledby="faq-title">
          <div className="shell">
            <div className="section-head">
              <span className="chip">
                <span className="chip-number">006</span>
                <span className="chip-dot" aria-hidden="true" />
                FAQ
              </span>
              <WordReveal as="h2" trigger="view" id="faq-title" text="Questions, answered" />
              <p>Straight answers about safety, rescues and what Unliq costs.</p>
            </div>
            <FaqCarousel items={FAQ} />
          </div>
        </section>

        <section className="section section-tight" aria-labelledby="cta-title">
          <div className="shell">
            <div className="iridescent-card cta-card">
              <WordReveal as="h2" trigger="view" id="cta-title" text="Keep your positions unliquidated" />
              <p>Connect the wallet you trade Phoenix with, or try the demo first: it simulates every step without a wallet or real money.</p>
              <div className="hero-actions">
                <Link href="/app" className="btn btn-primary">
                  <ButtonLabel>Open the app</ButtonLabel>
                  <ButtonArrow />
                </Link>
                <Link href="/demo" className="btn btn-light">
                  <Icon name="play" size={16} weight="fill" />
                  <ButtonLabel>Try the demo</ButtonLabel>
                </Link>
              </div>
            </div>
          </div>
        </section>
      </main>
      <footer className="footer">
        <div className="shell footer-top">
          <Link href="/" className="footer-logo">
            <span className="footer-mark">
              <LogoMark size={20} />
            </span>
            Unliq
          </Link>
          <nav aria-label="Footer">
            <ul className="footer-links">
              {FOOTER_LINKS.map((link) => (
                <li key={link.label}>
                  {link.external ? (
                    <a href={link.href} target="_blank" rel="noreferrer">
                      {link.label}
                      <Icon name="external" size={14} />
                    </a>
                  ) : (
                    <Link href={link.href}>{link.label}</Link>
                  )}
                </li>
              ))}
            </ul>
          </nav>
        </div>
        <FooterWordmark />
      </footer>
    </>
  );
}
