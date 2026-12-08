/*! Instruction builders for the Unliq program, mirroring the account lists documented in the program source, and for the
Phoenix permission the owner grants the guard. */

use unliq::constants::{
    ASSOCIATED_TOKEN_PROGRAM_ID, BPF_LOADER_UPGRADEABLE_ID, CONFIG_SEED, DEFAULT_LOCK_HOURS, EMBER_PROGRAM_ID, EMBER_STATE, EMBER_VAULT,
    GUARD_SEED, HAWKEYE_PROGRAM_ID, JUPITER_LEND_PROGRAM_ID, JUPITER_LIQUIDITY_PROGRAM_ID, LEDGER_SEED,
    PHOENIX_GLOBAL_CONFIG, PHOENIX_LOG_AUTHORITY, PHOENIX_PERMISSION_SEED, PHOENIX_PROGRAM_ID, PHOENIX_TRADER_SEED,
    SYSTEM_PROGRAM_ID, TOKEN_PROGRAM_ID, UNIT_SEED,
};
pub use unliq::instructions::set_policy::Policy;
use unliq::instructions::tag;
use solana_instruction::{AccountMeta, Instruction};
use solana_pubkey::Pubkey;

fn key(bytes: [u8; 32]) -> Pubkey {
    Pubkey::new_from_array(bytes)
}

pub fn associated_token_address(wallet: &Pubkey, mint: &Pubkey) -> Pubkey {
    Pubkey::find_program_address(&[wallet.as_ref(), &TOKEN_PROGRAM_ID, mint.as_ref()], &key(ASSOCIATED_TOKEN_PROGRAM_ID)).0
}

/** Jupiter Lend USDC market accounts used by Unliq's Lend leg. */
#[derive(Clone, Debug)]
pub struct JupiterMarket {
    pub usdc_mint: Pubkey,
    pub lending_admin: Pubkey,
    pub lending: Pubkey,
    pub f_token_mint: Pubkey,
    pub supply_token_reserves: Pubkey,
    pub supply_position: Pubkey,
    pub rate_model: Pubkey,
    pub vault: Pubkey,
    pub claim_account: Pubkey,
    pub liquidity: Pubkey,
    pub rewards_rate_model: Pubkey,
}

/** Phoenix accounts that do not depend on the owner. */
#[derive(Clone, Debug)]
pub struct PhoenixMarket {
    pub canonical_mint: Pubkey,
    pub global_vault: Pubkey,
    pub perp_asset_map: Pubkey,
    pub withdraw_queue: Pubkey,
    pub global_trader_index: Vec<Pubkey>,
    pub active_trader_buffer: Vec<Pubkey>,
}

#[derive(Clone, Debug)]
pub struct Unliq {
    pub program_id: Pubkey,
    pub jupiter: JupiterMarket,
    pub phoenix: PhoenixMarket,
}

/** The keeper sending a keeper instruction, its USDC account for tips, and the unit it acts on. */
#[derive(Clone, Copy, Debug)]
pub struct KeeperTarget {
    pub keeper: Pubkey,
    pub keeper_usdc: Pubkey,
    pub owner: Pubkey,
    pub subaccount: u8,
}

pub struct OwnerAccounts {
    pub ledger: Pubkey,
    pub guard: Pubkey,
    pub guard_usdc: Pubkey,
    pub guard_jl: Pubkey,
    pub guard_canonical: Pubkey,
    pub permission: Pubkey,
    pub cross_trader: Pubkey,
}

/** A policy with these scores, lend share and window, and the defaults for the rest: early trigger off, the default lock
hours, no cross allowance, no weekly limit, no Storm Mode event. */
pub fn policy(arm_score: u16, trigger_score: u16, target_score: u16, lend_share_bps: u16, sweep_window_secs: u32) -> Policy {
    Policy {
        arm_score,
        trigger_score,
        target_score,
        lend_share_bps,
        sweep_window_secs,
        early_trigger: 0,
        lock_hours: DEFAULT_LOCK_HOURS,
        cross_allowance: 0,
        weekly_limit: 0,
        storm_start_ts: 0,
        storm_end_ts: 0,
    }
}

pub fn phoenix_trader(owner: &Pubkey, subaccount: u8) -> Pubkey {
    Pubkey::find_program_address(&[PHOENIX_TRADER_SEED, owner.as_ref(), &[0u8, subaccount]], &key(PHOENIX_PROGRAM_ID)).0
}

impl Unliq {
    pub fn config(&self) -> Pubkey {
        Pubkey::find_program_address(&[CONFIG_SEED], &self.program_id).0
    }

    pub fn program_data(&self) -> Pubkey {
        Pubkey::find_program_address(&[self.program_id.as_ref()], &key(BPF_LOADER_UPGRADEABLE_ID)).0
    }

    pub fn unit(&self, owner: &Pubkey, subaccount: u8) -> Pubkey {
        Pubkey::find_program_address(&[UNIT_SEED, owner.as_ref(), &[subaccount]], &self.program_id).0
    }

    /** The owner's cross-account unit (subaccount 0), writable, as rescue, lock, sweep and relend pass it whether or not it exists. */
    pub fn cross_unit_meta(&self, owner: &Pubkey) -> AccountMeta {
        AccountMeta::new(self.unit(owner, 0), false)
    }

    pub fn owner_accounts(&self, owner: &Pubkey) -> OwnerAccounts {
        let ledger = Pubkey::find_program_address(&[LEDGER_SEED, owner.as_ref()], &self.program_id).0;
        let guard = Pubkey::find_program_address(&[GUARD_SEED, owner.as_ref()], &self.program_id).0;
        OwnerAccounts {
            ledger,
            guard,
            guard_usdc: associated_token_address(&guard, &self.jupiter.usdc_mint),
            guard_jl: associated_token_address(&guard, &self.jupiter.f_token_mint),
            guard_canonical: associated_token_address(&guard, &self.phoenix.canonical_mint),
            permission: Pubkey::find_program_address(&[PHOENIX_PERMISSION_SEED, owner.as_ref(), guard.as_ref()], &key(PHOENIX_PROGRAM_ID)).0,
            cross_trader: phoenix_trader(owner, 0),
        }
    }

    fn jupiter_metas(&self, guard_jl: Pubkey) -> Vec<AccountMeta> {
        let jupiter = &self.jupiter;
        vec![
            AccountMeta::new_readonly(key(JUPITER_LEND_PROGRAM_ID), false),
            AccountMeta::new(guard_jl, false),
            AccountMeta::new_readonly(jupiter.lending_admin, false),
            AccountMeta::new(jupiter.lending, false),
            AccountMeta::new(jupiter.f_token_mint, false),
            AccountMeta::new(jupiter.supply_token_reserves, false),
            AccountMeta::new(jupiter.supply_position, false),
            AccountMeta::new_readonly(jupiter.rate_model, false),
            AccountMeta::new(jupiter.vault, false),
            AccountMeta::new(jupiter.claim_account, false),
            AccountMeta::new(jupiter.liquidity, false),
            AccountMeta::new_readonly(key(JUPITER_LIQUIDITY_PROGRAM_ID), false),
            AccountMeta::new_readonly(jupiter.rewards_rate_model, false),
            AccountMeta::new_readonly(key(ASSOCIATED_TOKEN_PROGRAM_ID), false),
            AccountMeta::new_readonly(key(SYSTEM_PROGRAM_ID), false),
        ]
    }

    pub fn init_config(&self, authority: &Pubkey, treasury_usdc: &Pubkey) -> Instruction {
        Instruction {
            program_id: self.program_id,
            accounts: vec![
                AccountMeta::new(*authority, true),
                AccountMeta::new(self.config(), false),
                AccountMeta::new_readonly(self.program_data(), false),
                AccountMeta::new_readonly(*treasury_usdc, false),
                AccountMeta::new_readonly(key(SYSTEM_PROGRAM_ID), false),
            ],
            data: vec![tag::INIT_CONFIG],
        }
    }

    pub fn init_ledger(&self, owner: &Pubkey) -> Instruction {
        let accounts = self.owner_accounts(owner);
        Instruction {
            program_id: self.program_id,
            accounts: vec![
                AccountMeta::new(*owner, true),
                AccountMeta::new(self.config(), false),
                AccountMeta::new(accounts.ledger, false),
                AccountMeta::new_readonly(accounts.guard, false),
                AccountMeta::new(accounts.guard_usdc, false),
                AccountMeta::new(accounts.guard_jl, false),
                AccountMeta::new(accounts.guard_canonical, false),
                AccountMeta::new_readonly(self.jupiter.usdc_mint, false),
                AccountMeta::new_readonly(self.jupiter.f_token_mint, false),
                AccountMeta::new_readonly(self.phoenix.canonical_mint, false),
                AccountMeta::new_readonly(key(EMBER_STATE), false),
                AccountMeta::new_readonly(key(PHOENIX_GLOBAL_CONFIG), false),
                AccountMeta::new_readonly(self.jupiter.lending, false),
                AccountMeta::new_readonly(key(SYSTEM_PROGRAM_ID), false),
                AccountMeta::new_readonly(key(TOKEN_PROGRAM_ID), false),
                AccountMeta::new_readonly(key(ASSOCIATED_TOKEN_PROGRAM_ID), false),
            ],
            data: vec![tag::INIT_LEDGER],
        }
    }

    fn reserve_transfer(&self, tag_byte: u8, owner: &Pubkey, owner_usdc: &Pubkey, treasury_usdc: &Pubkey, payload: Vec<u8>) -> Instruction {
        let accounts = self.owner_accounts(owner);
        let mut metas = vec![
            AccountMeta::new_readonly(*owner, true),
            AccountMeta::new(accounts.ledger, false),
            AccountMeta::new(*owner_usdc, false),
            AccountMeta::new_readonly(self.config(), false),
            AccountMeta::new(*treasury_usdc, false),
            AccountMeta::new(accounts.guard, false),
            AccountMeta::new(accounts.guard_usdc, false),
            AccountMeta::new_readonly(self.jupiter.usdc_mint, false),
            AccountMeta::new_readonly(key(TOKEN_PROGRAM_ID), false),
        ];
        metas.extend(self.jupiter_metas(accounts.guard_jl));
        let mut data = vec![tag_byte];
        data.extend(payload);
        Instruction { program_id: self.program_id, accounts: metas, data }
    }

    pub fn deposit(&self, owner: &Pubkey, owner_usdc: &Pubkey, treasury_usdc: &Pubkey, amount: u64, escrow: u64) -> Instruction {
        let mut payload = amount.to_le_bytes().to_vec();
        payload.extend(escrow.to_le_bytes());
        self.reserve_transfer(tag::DEPOSIT, owner, owner_usdc, treasury_usdc, payload)
    }

    pub fn withdraw(&self, owner: &Pubkey, owner_usdc: &Pubkey, treasury_usdc: &Pubkey, amount: u64, escrow: u64) -> Instruction {
        let mut payload = amount.to_le_bytes().to_vec();
        payload.extend(escrow.to_le_bytes());
        self.reserve_transfer(tag::WITHDRAW, owner, owner_usdc, treasury_usdc, payload)
    }

    /** `relend`: the program withdraws `amount` from the owner's cross account, unwraps it through Ember and deposits what
    arrived. Account order matches `instructions/relend.rs`. */
    pub fn relend_instruction(&self, owner: &Pubkey, amount: u64) -> Instruction {
        let accounts = self.owner_accounts(owner);
        let phoenix = &self.phoenix;
        let mut metas = vec![
            AccountMeta::new_readonly(*owner, true),
            AccountMeta::new(accounts.ledger, false),
            AccountMeta::new(associated_token_address(owner, &self.jupiter.usdc_mint), false),
            AccountMeta::new(associated_token_address(owner, &phoenix.canonical_mint), false),
            AccountMeta::new(accounts.guard, false),
            AccountMeta::new(accounts.guard_usdc, false),
            AccountMeta::new_readonly(self.jupiter.usdc_mint, false),
            AccountMeta::new(phoenix.canonical_mint, false),
            AccountMeta::new_readonly(key(TOKEN_PROGRAM_ID), false),
            AccountMeta::new(accounts.cross_trader, false),
            self.cross_unit_meta(owner),
            AccountMeta::new_readonly(key(PHOENIX_PROGRAM_ID), false),
            AccountMeta::new_readonly(key(PHOENIX_LOG_AUTHORITY), false),
            AccountMeta::new(key(PHOENIX_GLOBAL_CONFIG), false),
            AccountMeta::new(phoenix.perp_asset_map, false),
            AccountMeta::new(phoenix.global_vault, false),
            AccountMeta::new(phoenix.withdraw_queue, false),
            AccountMeta::new_readonly(key(EMBER_PROGRAM_ID), false),
            AccountMeta::new_readonly(key(EMBER_STATE), false),
            AccountMeta::new(key(EMBER_VAULT), false),
        ];
        metas.extend(self.jupiter_metas(accounts.guard_jl));
        metas.extend(phoenix.global_trader_index.iter().map(|arena| AccountMeta::new(*arena, false)));
        metas.extend(phoenix.active_trader_buffer.iter().map(|arena| AccountMeta::new(*arena, false)));
        let mut data = vec![tag::RELEND, phoenix.global_trader_index.len() as u8, phoenix.active_trader_buffer.len() as u8];
        data.extend(amount.to_le_bytes());
        Instruction { program_id: self.program_id, accounts: metas, data }
    }

    /** Re-lend as a wallet sends it: create the owner's Phoenix-token and USDC accounts if missing, then `relend`. */
    pub fn relend_instructions(&self, owner: &Pubkey, amount: u64) -> Vec<Instruction> {
        use phoenix_rise_ix::create_ata::create_associated_token_account_idempotent_ix;
        vec![
            create_associated_token_account_idempotent_ix(*owner, *owner, self.phoenix.canonical_mint).expect("Phoenix token ATA").into(),
            create_associated_token_account_idempotent_ix(*owner, *owner, self.jupiter.usdc_mint).expect("USDC ATA").into(),
            self.relend_instruction(owner, amount),
        ]
    }

    /** Accounts every owner's transactions share, none of them signers, for one address lookup table: programs, Phoenix
    globals and arenas, Ember, the Jupiter Lend USDC market, and Unliq's config and treasury. */
    pub fn lookup_table_addresses(&self, treasury_usdc: &Pubkey) -> Vec<Pubkey> {
        let jupiter = &self.jupiter;
        let phoenix = &self.phoenix;
        let mut addresses = vec![
            self.program_id,
            self.config(),
            *treasury_usdc,
            key(PHOENIX_PROGRAM_ID),
            key(PHOENIX_LOG_AUTHORITY),
            key(PHOENIX_GLOBAL_CONFIG),
            phoenix.canonical_mint,
            phoenix.global_vault,
            phoenix.perp_asset_map,
            phoenix.withdraw_queue,
            key(EMBER_PROGRAM_ID),
            key(EMBER_STATE),
            key(EMBER_VAULT),
            key(HAWKEYE_PROGRAM_ID),
            key(JUPITER_LEND_PROGRAM_ID),
            key(JUPITER_LIQUIDITY_PROGRAM_ID),
            jupiter.usdc_mint,
            jupiter.lending_admin,
            jupiter.lending,
            jupiter.f_token_mint,
            jupiter.supply_token_reserves,
            jupiter.supply_position,
            jupiter.rate_model,
            jupiter.vault,
            jupiter.claim_account,
            jupiter.liquidity,
            jupiter.rewards_rate_model,
            key(TOKEN_PROGRAM_ID),
            key(ASSOCIATED_TOKEN_PROGRAM_ID),
            key(SYSTEM_PROGRAM_ID),
        ];
        addresses.extend(phoenix.global_trader_index.iter().chain(&phoenix.active_trader_buffer));
        addresses
    }

    /** `set_unit` with the unit's cap and pin; `pyth` is the sweep-veto feed and the Phoenix asset id it prices, None disables the veto. */
    pub fn set_unit(&self, owner: &Pubkey, subaccount: u8, cap: u64, pin: u64, pyth: Option<(Pubkey, u32)>) -> Instruction {
        let accounts = self.owner_accounts(owner);
        let (pyth_feed, pyth_asset_id) = pyth.unwrap_or_default();
        let mut data = vec![tag::SET_UNIT, subaccount];
        data.extend(cap.to_le_bytes());
        data.extend(pin.to_le_bytes());
        data.extend(pyth_feed.to_bytes());
        data.extend(pyth_asset_id.to_le_bytes());
        Instruction {
            program_id: self.program_id,
            accounts: vec![
                AccountMeta::new(*owner, true),
                AccountMeta::new(accounts.ledger, false),
                AccountMeta::new(self.unit(owner, subaccount), false),
                AccountMeta::new_readonly(accounts.guard_usdc, false),
                AccountMeta::new_readonly(accounts.guard_jl, false),
                AccountMeta::new_readonly(self.jupiter.lending, false),
                AccountMeta::new_readonly(key(SYSTEM_PROGRAM_ID), false),
            ],
            data,
        }
    }

    pub fn set_policy(&self, owner: &Pubkey, policy: &Policy) -> Instruction {
        let accounts = self.owner_accounts(owner);
        let mut data = vec![tag::SET_POLICY];
        for value in [policy.arm_score, policy.trigger_score, policy.target_score, policy.lend_share_bps] {
            data.extend(value.to_le_bytes());
        }
        data.extend(policy.sweep_window_secs.to_le_bytes());
        data.push(policy.early_trigger);
        data.push(policy.lock_hours);
        data.extend(policy.cross_allowance.to_le_bytes());
        data.extend(policy.weekly_limit.to_le_bytes());
        data.extend(policy.storm_start_ts.to_le_bytes());
        data.extend(policy.storm_end_ts.to_le_bytes());
        Instruction {
            program_id: self.program_id,
            accounts: vec![AccountMeta::new_readonly(*owner, true), AccountMeta::new(accounts.ledger, false)],
            data,
        }
    }

    /** `close_unit` signed by the owner. */
    pub fn close_unit(&self, owner: &Pubkey, subaccount: u8) -> Instruction {
        self.close_unit_by(owner, owner, subaccount)
    }

    /** `close_unit` signed by `authority`: the owner, or the upgrade authority at shutdown. The rent goes to the owner. */
    pub fn close_unit_by(&self, authority: &Pubkey, owner: &Pubkey, subaccount: u8) -> Instruction {
        let accounts = self.owner_accounts(owner);
        Instruction {
            program_id: self.program_id,
            accounts: vec![
                AccountMeta::new(*authority, true),
                AccountMeta::new(*owner, false),
                AccountMeta::new(accounts.ledger, false),
                AccountMeta::new(self.unit(owner, subaccount), false),
                AccountMeta::new_readonly(self.program_data(), false),
            ],
            data: vec![tag::CLOSE_UNIT],
        }
    }

    /** `close_ledger` signed by `authority`: the owner, or the upgrade authority at shutdown. Money and rent go to the owner. */
    pub fn close_ledger(&self, authority: &Pubkey, owner: &Pubkey, owner_usdc: &Pubkey, treasury_usdc: &Pubkey) -> Instruction {
        let accounts = self.owner_accounts(owner);
        let mut metas = vec![
            AccountMeta::new(*authority, true),
            AccountMeta::new(*owner, false),
            AccountMeta::new(*owner_usdc, false),
            AccountMeta::new(self.config(), false),
            AccountMeta::new(*treasury_usdc, false),
            AccountMeta::new_readonly(self.program_data(), false),
            AccountMeta::new(accounts.ledger, false),
            AccountMeta::new(accounts.guard, false),
            AccountMeta::new(accounts.guard_usdc, false),
            AccountMeta::new(accounts.guard_canonical, false),
            AccountMeta::new_readonly(self.jupiter.usdc_mint, false),
            AccountMeta::new(self.phoenix.canonical_mint, false),
            AccountMeta::new_readonly(key(TOKEN_PROGRAM_ID), false),
            AccountMeta::new_readonly(key(EMBER_PROGRAM_ID), false),
            AccountMeta::new_readonly(key(EMBER_STATE), false),
            AccountMeta::new(key(EMBER_VAULT), false),
        ];
        metas.extend(self.jupiter_metas(accounts.guard_jl));
        Instruction { program_id: self.program_id, accounts: metas, data: vec![tag::CLOSE_LEDGER] }
    }

    /** `close_config`, signed by the upgrade authority, which receives the rent; `force` closes it even while ledgers are open. */
    pub fn close_config(&self, authority: &Pubkey, force: bool) -> Instruction {
        Instruction {
            program_id: self.program_id,
            accounts: vec![
                AccountMeta::new(*authority, true),
                AccountMeta::new(self.config(), false),
                AccountMeta::new_readonly(self.program_data(), false),
            ],
            data: vec![tag::CLOSE_CONFIG, u8::from(force)],
        }
    }

    /** `observe`: a margin sample that moves no money; account order follows `ObserveContext::parse`. */
    pub fn observe(&self, keeper: &Pubkey, keeper_usdc: &Pubkey, owner: &Pubkey, subaccount: u8, asset_ids: &[u32]) -> Instruction {
        let accounts = self.owner_accounts(owner);
        let phoenix = &self.phoenix;
        let mut metas = vec![
            AccountMeta::new(*keeper, true),
            AccountMeta::new_readonly(*keeper_usdc, false),
            AccountMeta::new(accounts.ledger, false),
            AccountMeta::new(self.unit(owner, subaccount), false),
            AccountMeta::new_readonly(phoenix_trader(owner, subaccount), false),
            AccountMeta::new_readonly(key(HAWKEYE_PROGRAM_ID), false),
            AccountMeta::new_readonly(key(PHOENIX_PROGRAM_ID), false),
            AccountMeta::new_readonly(key(PHOENIX_LOG_AUTHORITY), false),
            AccountMeta::new_readonly(key(PHOENIX_GLOBAL_CONFIG), false),
            AccountMeta::new_readonly(phoenix.perp_asset_map, false),
        ];
        metas.extend(phoenix.global_trader_index.iter().map(|arena| AccountMeta::new_readonly(*arena, false)));
        metas.extend(phoenix.active_trader_buffer.iter().map(|arena| AccountMeta::new_readonly(*arena, false)));
        let mut data = vec![tag::OBSERVE, phoenix.global_trader_index.len() as u8, phoenix.active_trader_buffer.len() as u8];
        data.extend(asset_payload(asset_ids));
        Instruction { program_id: self.program_id, accounts: metas, data }
    }

    /** Keeper instruction: the fixed accounts, the Jupiter block, `extras`, then the Phoenix arenas; data is the tag, the two arena counts, then `payload`. */
    pub fn keeper_instruction(&self, tag_byte: u8, target: &KeeperTarget, extras: Vec<AccountMeta>, payload: Vec<u8>) -> Instruction {
        let KeeperTarget { keeper, keeper_usdc, owner, subaccount } = *target;
        let accounts = self.owner_accounts(&owner);
        let phoenix = &self.phoenix;
        let mut metas = vec![
            AccountMeta::new(keeper, true),
            AccountMeta::new(keeper_usdc, false),
            AccountMeta::new(accounts.ledger, false),
            AccountMeta::new(self.unit(&owner, subaccount), false),
            AccountMeta::new(accounts.guard, false),
            AccountMeta::new(accounts.guard_usdc, false),
            AccountMeta::new(accounts.guard_canonical, false),
            AccountMeta::new(phoenix_trader(&owner, subaccount), false),
            AccountMeta::new(accounts.cross_trader, false),
            AccountMeta::new(accounts.permission, false),
            AccountMeta::new(phoenix.global_vault, false),
            AccountMeta::new_readonly(self.jupiter.usdc_mint, false),
            AccountMeta::new(phoenix.canonical_mint, false),
            AccountMeta::new_readonly(key(TOKEN_PROGRAM_ID), false),
            AccountMeta::new_readonly(key(EMBER_PROGRAM_ID), false),
            AccountMeta::new_readonly(key(EMBER_STATE), false),
            AccountMeta::new(key(EMBER_VAULT), false),
            AccountMeta::new_readonly(key(HAWKEYE_PROGRAM_ID), false),
            AccountMeta::new_readonly(key(PHOENIX_PROGRAM_ID), false),
            AccountMeta::new_readonly(key(PHOENIX_LOG_AUTHORITY), false),
            AccountMeta::new(key(PHOENIX_GLOBAL_CONFIG), false),
            AccountMeta::new(phoenix.perp_asset_map, false),
        ];
        metas.extend(self.jupiter_metas(accounts.guard_jl));
        metas.extend(extras);
        metas.extend(phoenix.global_trader_index.iter().map(|arena| AccountMeta::new(*arena, false)));
        metas.extend(phoenix.active_trader_buffer.iter().map(|arena| AccountMeta::new(*arena, false)));
        let mut data = vec![tag_byte, phoenix.global_trader_index.len() as u8, phoenix.active_trader_buffer.len() as u8];
        data.extend(payload);
        Instruction { program_id: self.program_id, accounts: metas, data }
    }
}

impl Unliq {
    /** Phoenix `CreatePermission` for the owner's guard, paid by the owner. */
    pub fn create_permission(&self, owner: &Pubkey) -> Instruction {
        let accounts = self.owner_accounts(owner);
        Instruction {
            program_id: key(PHOENIX_PROGRAM_ID),
            accounts: vec![
                AccountMeta::new_readonly(key(PHOENIX_PROGRAM_ID), false),
                AccountMeta::new_readonly(key(PHOENIX_LOG_AUTHORITY), false),
                AccountMeta::new(*owner, true),
                AccountMeta::new(accounts.permission, false),
                AccountMeta::new_readonly(*owner, false),
                AccountMeta::new_readonly(accounts.guard, false),
                AccountMeta::new_readonly(key(SYSTEM_PROGRAM_ID), false),
            ],
            data: discriminant("global:create_permission").to_vec(),
        }
    }

    /** Phoenix `SetPermission` on the owner's grant to the guard; `actions` is Borsh `Option<i64>`, and zero bits revokes. */
    pub fn set_permission(&self, owner: &Pubkey, bits: u64, expires_at: i64, actions: Option<i64>) -> Instruction {
        let accounts = self.owner_accounts(owner);
        let mut data = discriminant("global:set_permission").to_vec();
        data.extend(bits.to_le_bytes());
        data.push(1);
        data.extend(expires_at.to_le_bytes());
        match actions {
            Some(count) => {
                data.push(1);
                data.extend(count.to_le_bytes());
            }
            None => data.push(0),
        }
        Instruction {
            program_id: key(PHOENIX_PROGRAM_ID),
            accounts: vec![
                AccountMeta::new_readonly(key(PHOENIX_PROGRAM_ID), false),
                AccountMeta::new_readonly(key(PHOENIX_LOG_AUTHORITY), false),
                AccountMeta::new(accounts.permission, false),
                AccountMeta::new_readonly(*owner, true),
                AccountMeta::new_readonly(accounts.guard, false),
            ],
            data,
        }
    }
}

/** First 8 bytes of SHA-256 of `preimage`: the Anchor-style discriminant, such as `global:set_permission` or `account:PriceUpdateV2`. */
pub fn discriminant(preimage: &str) -> [u8; 8] {
    use sha2::{Digest, Sha256};
    Sha256::digest(preimage.as_bytes())[..8].try_into().unwrap()
}

pub fn asset_payload(asset_ids: &[u32]) -> Vec<u8> {
    let mut payload = vec![asset_ids.len() as u8];
    for id in asset_ids {
        payload.extend(id.to_le_bytes());
    }
    payload
}
