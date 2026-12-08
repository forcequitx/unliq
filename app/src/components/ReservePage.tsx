"use client";

import { withdrawQuote } from "@unliq/client";
import { useState, type CSSProperties, type FormEvent } from "react";

import { atomsToUsdc, formatUsdc, usdcToAtoms } from "@/lib/format";
import { KEEPER_TIPS, TERMS } from "@/lib/terms";
import type { AppState } from "@/lib/types";
import type { useUnliqActions } from "@/lib/useUnliqActions";

import { ActionButtonLabel, ButtonArrow, ButtonLabel } from "./ButtonParts";
import { ActionFailure } from "./ActionFailure";
import { Dialog } from "./Dialog";
import { AmountField } from "./FormFields";
import { Ring } from "./Gauges";
import { Icon, IconTile } from "./Icon";
import { Notice } from "./Notice";
import { PageHero, StatTile, StatTiles } from "./PageHero";

type Actions = ReturnType<typeof useUnliqActions>;
type Mode = "attach" | "deposit" | "withdraw" | "relend" | null;

const atomsOf = (form: HTMLFormElement, name: string) => usdcToAtoms(String(new FormData(form).get(name) ?? "0"));
/** An amount rounded down to the cent, so a hint never quotes more than the field's maximum accepts. */
const centsDown = (atoms: bigint) => formatUsdc(atoms - (atoms % 10_000n));

const TITLES: Record<Exclude<Mode, null>, string> = {
  attach: "Attach Unliq",
  deposit: "Deposit",
  withdraw: "Withdraw",
  relend: "Re-lend cross money",
};

type Props = {
  state: AppState;
  actions: Actions;
  /** The connected wallet is the wallet on screen. */
  isOwner: boolean;
  /** Why reserve actions are turned off on this site, such as Unliq not being deployed on its network; null when they work. */
  offReason: string | null;
};

/** The reserve: the total with its Jupiter Lend and instant split, deposit and withdraw, and its figures as colour tiles; before a
reserve exists, the step that attaches one. */
export function ReservePage({ state, actions, isOwner, offReason }: Props) {
  /** The last form opened; it stays set while the dialog fades out, so the dialog keeps its content until it is gone. */
  const [mode, setMode] = useState<Mode>(null);
  const [open, setOpen] = useState(false);
  const [openings, setOpenings] = useState(0);
  /** The amount and escrow as typed: for a withdrawal, the summary of how the money is taken and what arrives; for a deposit, the
  escrow's limit, so the two together never exceed the wallet. */
  const [amountText, setAmountText] = useState("");
  const [escrowText, setEscrowText] = useState("");
  /** Why the open form was not sent; cleared when a form opens or is sent. */
  const [formError, setFormError] = useState<string | null>(null);
  const ledger = state.ledger;
  const canAct = isOwner && offReason === null;

  /** Opens one form fresh: each opening remounts it, so an amount typed for one action never carries into the next. */
  function openForm(next: Exclude<Mode, null>) {
    setOpenings((count) => count + 1);
    setAmountText("");
    setEscrowText("");
    setFormError(null);
    setMode(next);
    setOpen(true);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const amount = atomsOf(form, "amount");
    const escrow = atomsOf(form, "escrow");
    if (amount === 0n && escrow === 0n) {
      setFormError(mode === "relend" ? "Enter an amount above 0." : "Enter an amount or a keeper tip escrow above 0.");
      return;
    }
    setFormError(null);
    const ok =
      mode === "attach"
        ? await actions.attach(amount, escrow)
        : mode === "deposit"
          ? await actions.deposit(amount, escrow)
          : mode === "relend"
            ? await actions.relend(amount)
            : await actions.withdraw(amount, escrow);
    if (ok) setOpen(false);
  }

  const walletUsdc = atomsToUsdc(state.walletUsdc);
  const onVenue = atomsToUsdc(ledger?.onVenue ?? 0n);
  /** Share of the reserve earning in Jupiter Lend; the rest is instant. */
  const lendShare = state.reserve.value > 0n ? Number(state.reserve.lend) / Number(state.reserve.value) : 0;
  /** A typed amount in atoms; empty or invalid input counts as 0 instead of throwing. */
  const typedAtoms = (text: string) => (Number.isFinite(Number(text)) && Number(text) > 0 ? usdcToAtoms(text) : 0n);
  const typedAmount = typedAtoms(amountText);
  const quote = ledger ? withdrawQuote(ledger, state.reserve, typedAmount) : null;
  const escrowOut = typedAtoms(escrowText);
  const withdrawing = mode === "withdraw" && ledger !== null && quote !== null;
  /** What the wallet holds beyond the typed deposit, the most a deposit's escrow can add. */
  const walletLeft = atomsToUsdc(state.walletUsdc > typedAmount ? state.walletUsdc - typedAmount : 0n);

  const withdrawBand = withdrawing ? (
    <div className="withdraw-band">
      <div>
        <h2>You can withdraw now</h2>
        <b>{centsDown(quote.available)}</b>
        <p>
          {formatUsdc(state.reserve.instant)} instant · {formatUsdc(state.reserve.lend)} in Jupiter Lend
          {ledger.unusedPinsTotal > 0n ? ` · ${formatUsdc(ledger.unusedPinsTotal)} held for your limits` : ""}
        </p>
      </div>
      <Ring fraction={lendShare} figure={`${Math.round(lendShare * 100)}%`} caption="in Jupiter Lend" />
    </div>
  ) : undefined;

  const dialog = (
    <Dialog open={open} title={mode ? TITLES[mode] : ""} onClose={() => setOpen(false)} header={withdrawBand} className={withdrawing ? "withdraw-dialog" : undefined}>
      <form key={openings} className="form" onSubmit={submit}>
        {mode === "relend" && (
          <p>
            Unliq moves this money from your Phoenix cross account back into your reserve in one transaction. It counts as returned money,
            not new principal. If Phoenix is queueing withdrawals right now, nothing moves and you can try again later.
          </p>
        )}
        <AmountField
          name="amount"
          label={mode === "withdraw" ? "Amount to withdraw (USDC)" : mode === "relend" ? "Amount to re-lend (USDC)" : "Amount to deposit (USDC)"}
          hint={
            mode === "withdraw"
              ? "Instant money goes first, then Jupiter Lend."
              : mode === "relend"
                ? `Up to ${centsDown(ledger?.onVenue ?? 0n)} that Unliq put back in your cross account.`
                : `Your wallet holds ${centsDown(state.walletUsdc)}.`
          }
          max={withdrawing ? atomsToUsdc(quote.available) : mode === "relend" ? onVenue : walletUsdc}
          min={0}
          maxLabel={withdrawing ? "Max" : undefined}
          onValue={setAmountText}
          error={mode === "withdraw" ? "Enter an amount up to what you can withdraw now." : mode === "relend" ? "Enter an amount up to the money in your cross account." : "Enter an amount up to your wallet balance."}
        />
        {mode !== "relend" && (
          <AmountField
            name="escrow"
            label="Keeper tip escrow (USDC)"
            hint={withdrawing ? `${formatUsdc(ledger.escrow)} is set aside to pay keepers. Keep some while Unliq protects you.` : `Pays keepers ${KEEPER_TIPS}`}
            defaultValue={mode === "attach" ? "1" : "0"}
            max={withdrawing ? atomsToUsdc(ledger.escrow) : walletLeft}
            maxLabel={withdrawing ? "Max" : undefined}
            onValue={withdrawing ? setEscrowText : undefined}
            error={withdrawing ? "Enter an amount up to your tip escrow." : "Enter a tip amount that fits in your wallet together with the deposit."}
          />
        )}
        {withdrawing && quote.fromInstant + quote.fromLend + escrowOut > 0n && (
          <dl className="withdraw-summary">
            <div>
              <dt>From instant</dt>
              <dd>{formatUsdc(quote.fromInstant)}</dd>
            </div>
            <div>
              <dt>From Jupiter Lend</dt>
              <dd>{formatUsdc(quote.fromLend)}</dd>
            </div>
            <div>
              <dt>Yield fee ({TERMS.yieldFee} of the gains in it)</dt>
              <dd>{formatUsdc(quote.fee)}</dd>
            </div>
            {escrowOut > 0n && (
              <div>
                <dt>From the tip escrow</dt>
                <dd>{formatUsdc(escrowOut)}</dd>
              </div>
            )}
            <div className="withdraw-total">
              <dt>You receive</dt>
              <dd>{formatUsdc(quote.receive + escrowOut)}</dd>
            </div>
          </dl>
        )}
        <div className="toolbar">
          <button type="submit" className="btn btn-primary" disabled={actions.status.state === "pending"}>
            <ActionButtonLabel status={actions.status} idle="Confirm in wallet" />
          </button>
          <button type="button" className="btn" onClick={() => setOpen(false)}>
            <ButtonLabel>Cancel</ButtonLabel>
          </button>
        </div>
        {formError && (
          <Notice tone="error" role="alert">
            {formError}
          </Notice>
        )}
        <ActionFailure status={actions.status} />
      </form>
    </Dialog>
  );

  if (!ledger) {
    return (
      <section className="panel" aria-labelledby="reserve-title">
        <h2 id="reserve-title" className="visually-hidden">
          Reserve
        </h2>
        <div className="state">
          <span className="orb">
            <Icon name="coins" size={26} />
          </span>
          <h3>No reserve yet</h3>
          <p>
            Attaching takes one signature. It lets Unliq&apos;s guard deposit into your Phoenix accounts (never withdraw) for{" "}
            {TERMS.permissionDays} days or {TERMS.permissionActions} actions, opens your reserve, and puts your first USDC to work in Jupiter
            Lend.
          </p>
          {canAct ? (
            <>
              <button type="button" className="btn btn-primary" onClick={() => openForm("attach")} disabled={!actions.canSign}>
                <Icon name="shield" size={18} />
                <ButtonLabel>Attach Unliq</ButtonLabel>
                <ButtonArrow />
              </button>
              {!actions.canSign && <p className="muted">This wallet is read-only here. Connect a wallet that can sign to attach a reserve.</p>}
            </>
          ) : (
            <p className="muted">
              {isOwner ? offReason : actions.canSign ? "You are viewing this wallet read-only. Connect it to attach a reserve." : "Connect this wallet to attach a reserve."}
            </p>
          )}
        </div>
        {dialog}
      </section>
    );
  }

  return (
    <div className="dash-section">
      <PageHero
        titleId="reserve-title"
        label="Total protection money"
        value={formatUsdc(state.reserve.value)}
        aside={<Ring fraction={lendShare} figure={`${Math.round(lendShare * 100)}%`} caption="in Jupiter Lend" />}
      >
        <div className="reserve-split" role="img" aria-label={`${formatUsdc(state.reserve.lend)} earning in Jupiter Lend and ${formatUsdc(state.reserve.instant)} instant`}>
          <span style={{ "--share": `${lendShare * 100}%` } as CSSProperties} />
        </div>
        <ul className="reserve-legend">
          <li data-part="lend">
            Earning in Jupiter Lend <b>{formatUsdc(state.reserve.lend)}</b>
          </li>
          <li data-part="instant">
            Instant, ready now <b>{formatUsdc(state.reserve.instant)}</b>
          </li>
        </ul>
        {canAct && (
          <div className="page-hero-actions">
            <button type="button" className="btn btn-primary" onClick={() => openForm("deposit")}>
              <Icon name="arrowDown" size={18} />
              <ButtonLabel>Deposit</ButtonLabel>
            </button>
            <button type="button" className="btn" onClick={() => openForm("withdraw")}>
              <Icon name="arrowUp" size={18} />
              <ButtonLabel>Withdraw</ButtonLabel>
            </button>
            {ledger.onVenue > 0n && (
              <button type="button" className="btn" onClick={() => openForm("relend")}>
                <Icon name="plant" size={18} />
                <ButtonLabel>Re-lend cross money</ButtonLabel>
              </button>
            )}
          </div>
        )}
      </PageHero>
      <StatTiles label="Reserve figures">
        <StatTile hue="orange" icon="plant" label="Earning in Jupiter Lend" value={formatUsdc(state.reserve.lend)} note="Counted at Jupiter's stored exchange price" />
        <StatTile hue="blue" icon="bolt" label="Instant (ready now)" value={formatUsdc(state.reserve.instant)} note="A rescue uses this before Jupiter Lend" />
        <StatTile hue="amber" icon="handCoins" label="Keeper tip escrow" value={formatUsdc(ledger.escrow)} note="Pays the keepers' tips; safety samples are free" />
        <StatTile hue="teal" icon="undo" label="Back in your cross account" value={formatUsdc(ledger.onVenue)} note={ledger.onVenue > 0n ? "You can re-lend it" : "Nothing waiting"} />
        <StatTile hue="orange" icon="lifebuoy" label="Rescues so far" value={ledger.rescues.toString()} note={`${formatUsdc(ledger.savedTotal)} moved in by rescues`} />
        <StatTile hue="blue" icon="arrowUp" label="Jupiter Lend can pay out now" value={formatUsdc(state.reserve.lendWithdrawable)} note="Shared by every Jupiter lender" />
        {ledger.crossAllowance > 0n && <StatTile hue="amber" icon="swap" label="Your cross USDC in positions" value={`${formatUsdc(ledger.crossInUse)} of ${formatUsdc(ledger.crossAllowance)}`} />}
      </StatTiles>
      <section className="panel reserve-note" aria-label="How Jupiter Lend money is counted">
        <IconTile name="info" tone="info" size={18} />
        <p>
          Jupiter Lend money is counted at Jupiter&apos;s stored exchange price, and a rescue uses it only up to what Jupiter&apos;s vault
          can pay out at that moment. That amount is shared by every Jupiter lender, so in a liquidity crunch a rescue can draw less.
          Jupiter&apos;s own withdrawal limit can be lower still.
        </p>
      </section>
      {dialog}
    </div>
  );
}
