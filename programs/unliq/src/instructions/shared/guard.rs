/*! Signer seeds of the owner's guard PDA, which holds the reserve and acts on Phoenix through the owner's permission. */

use pinocchio::instruction::Seed;
use pinocchio::pubkey::Pubkey;

use crate::constants::GUARD_SEED;

pub fn guard_seeds<'a>(owner: &'a Pubkey, bump: &'a [u8; 1]) -> [Seed<'a>; 3] {
    [Seed::from(GUARD_SEED), Seed::from(owner.as_ref()), Seed::from(bump.as_ref())]
}

/** Binds `$signer` to the guard PDA's signer for `$ledger`, valid for the rest of the enclosing block. */
macro_rules! guard_signer {
    ($ledger:expr, $signer:ident) => {
        let guard_bump = [$ledger.guard_bump];
        let guard_owner = $ledger.owner;
        let guard_seeds = $crate::instructions::shared::guard::guard_seeds(&guard_owner, &guard_bump);
        let $signer = [pinocchio::instruction::Signer::from(&guard_seeds)];
    };
}
pub(crate) use guard_signer;
