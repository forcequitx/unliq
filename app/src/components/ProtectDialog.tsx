"use client";

import type { FormEvent } from "react";

import { MAX_USDC_AMOUNT, accountName, atomsToUsdc, usdcToAtoms } from "@/lib/format";
import type { SubaccountView } from "@/lib/types";
import type { useUnliqActions } from "@/lib/useUnliqActions";

import { ActionFailure } from "./ActionFailure";
import { ActionButtonLabel, ButtonLabel } from "./ButtonParts";
import { Dialog } from "./Dialog";
import { AmountField } from "./FormFields";

/** `opening` counts the dialog's openings; the form remounts on each, so a cancelled entry never carries over. */
type Props = { open: boolean; opening: number; view: SubaccountView; actions: ReturnType<typeof useUnliqActions>; onClose: () => void };

/** Sets or changes one Phoenix account's limit and the reserve pinned to it. */
export function ProtectDialog({ open, opening, view, actions, onClose }: Props) {
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const ok = await actions.protect(view.index, usdcToAtoms(String(fields.get("cap"))), usdcToAtoms(String(fields.get("pin"))));
    if (ok) onClose();
  }

  return (
    <Dialog open={open} title={`Protect ${accountName(view.index).toLowerCase()}`} onClose={onClose}>
      <form key={`${view.index}-${opening}`} className="form" onSubmit={submit}>
        <AmountField
          name="cap"
          label="Limit (USDC)"
          hint="The most the reserve will ever put into this account. Your worst-case loss is its margin plus this limit."
          max={MAX_USDC_AMOUNT}
          defaultValue={view.unit ? atomsToUsdc(view.unit.cap).toString() : ""}
          error="Enter a limit of 0 or more."
        />
        <AmountField
          name="pin"
          label="Reserved for this account only (USDC)"
          hint="Optional. Pinned money is never used for other accounts, and all pins together must fit in the reserve."
          max={MAX_USDC_AMOUNT}
          defaultValue={view.unit ? atomsToUsdc(view.unit.pin).toString() : "0"}
          error="Enter 0 or more."
        />
        <div className="toolbar">
          <button type="submit" className="btn btn-primary" disabled={actions.status.state === "pending"}>
            <ActionButtonLabel status={actions.status} idle="Confirm in wallet" />
          </button>
          <button type="button" className="btn" onClick={onClose}>
            <ButtonLabel>Cancel</ButtonLabel>
          </button>
        </div>
        <ActionFailure status={actions.status} />
      </form>
    </Dialog>
  );
}
