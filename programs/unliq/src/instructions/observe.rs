/*! Takes one program-read sample of a unit's margin and keeps the safe window that gates sweeps. Samples are unpaid; the keeper
whose sample opens a window earns its sweep tip. The armed need is left to `arm`, which lends the armed money back as it clears it. */

use pinocchio::account_info::AccountInfo;
use pinocchio::program_error::ProgramError;
use pinocchio::pubkey::Pubkey;
use pinocchio::sysvars::Sysvar;
use pinocchio::sysvars::clock::Clock;

use super::shared::keeper_context::{ObserveContext, margin_score};
use crate::constants::{SAMPLE_GAP_LIMIT_SECS, SWEEP_PASS_SCORE};
use crate::error::UnliqError;
use crate::events::{EVENT_OBSERVE, Event, emit};
use crate::parse::Reader;

/** Accounts: keeper (signer), keeper_usdc (the keeper's USDC account, recorded when its sample starts a window), ledger, unit,
trader, Hawkeye, Phoenix, log authority, global config, PerpAssetMap, then the arenas. Data: arena counts (u8, u8), asset
count u8, asset ids u32 x count. */
pub fn process(program_id: &Pubkey, accounts: &[AccountInfo], reader: &mut Reader) -> Result<(), ProgramError> {
    let context = ObserveContext::parse(program_id, accounts, reader)?;
    let asset_ids = reader.asset_ids()?;
    reader.finish()?;
    let ledger = context.ledger(program_id)?;
    let mut unit = context.unit(program_id)?;
    let now = Clock::get()?.unix_timestamp;

    let margin = context.venue.view_margin(context.trader)?;
    let score = margin_score(&margin);
    let closed_session = if margin.position_count > 0 {
        context.held_assets(margin.position_count, &asset_ids)?.iter().any(|held| held.params.after_hours || held.params.reopen)
    } else if asset_ids.is_empty() {
        false
    } else {
        return Err(UnliqError::AssetsIncomplete.into());
    };
    let passing = score <= SWEEP_PASS_SCORE && !closed_session;
    if passing {
        let gap_broken = unit.last_sample_ts == 0 || now - unit.last_sample_ts > SAMPLE_GAP_LIMIT_SECS;
        if unit.window_start_ts == 0 || gap_broken {
            unit.window_start_ts = now;
            unit.window_keeper_usdc = *context.keeper_usdc.key();
        }
    } else {
        unit.reset_window();
    }

    unit.last_sample_ts = now;
    emit(&Event {
        owner: ledger.owner,
        amount: unit.window_start_ts as u64,
        score_before: score,
        subaccount: unit.subaccount,
        kind: EVENT_OBSERVE,
        ..Event::default()
    });
    Ok(())
}
