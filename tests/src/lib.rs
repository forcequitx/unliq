/*! Test harness: Phoenix's published LiteSVM fixture running Phoenix, Ember and Hawkeye mainnet binaries, plus
Jupiter Lend's mainnet programs and USDC market snapshot. Ember is re-pointed at real USDC so the whole
Lend -> Ember -> Phoenix path runs on one mint. */

pub mod client;

use std::borrow::Cow;
use std::collections::HashMap;
use std::path::PathBuf;

use unliq::constants::{EMBER_STATE, EMBER_USDC_MINT_OFFSET, EMBER_VAULT, MIN_SWEEP_WINDOW_SECS, TOKEN_PROGRAM_ID, USDC};
use unliq::instructions::tag;
use unliq::state::{Ledger, Unit};
use base64::Engine;
use phoenix_rise_accounts::perp_asset_map::{PerpAssetMap, PerpAssetMetadata};
use litesvm::types::{FailedTransactionMetadata, TransactionMetadata};
use phoenix_rise_ix::hawkeye::{
    HawkeyeReturnData, HawkeyeTraderViewAccounts, ViewLiquidationPriceReturn, ViewMarginReturn,
    create_hawkeye_view_liquidation_price_ix, create_hawkeye_view_margin_ix, decode_hawkeye_return_data,
};
use phoenix_rise_litesvm_test::{
    SdkLocalnetContext, default_sdk_localnet_fixture, find_sdk_localnet_program_paths, parse_pubkey,
    parse_pubkeys, sdk_localnet_seed_bytes,
};
use serde::Deserialize;
use solana_instruction::{AccountMeta, Instruction};
use solana_keypair::Keypair;
use solana_address_lookup_table_interface::state::{AddressLookupTable, LookupTableMeta};
use solana_message::v0::Message as MessageV0;
use solana_message::v1::{Message as MessageV1, TransactionConfig};
use solana_message::{AddressLookupTableAccount, VersionedMessage};
use solana_pubkey::Pubkey;
use solana_signer::Signer;
use solana_transaction::versioned::VersionedTransaction;

pub use client::{KeeperTarget, Unliq, JupiterMarket, PhoenixMarket, associated_token_address, discriminant, phoenix_trader};

/** Phoenix permission bit that lets the guard deposit into the owner's trader accounts. */
pub const PHOENIX_DEPOSIT_PERMISSION: u64 = 1 << 12;
/** Phoenix position-authority permission bit; `TransferCollateral` and `WithdrawToTargetLeverage` require it. */
pub const PHOENIX_POSITION_AUTHORITY_PERMISSION: u64 = 1 << 13;
pub const BTC_ASSET_ID: u32 = 0;
/** Phoenix subaccount of the isolated BTC long that `Env::protected_position` protects. */
pub const PROTECTED_SUBACCOUNT: u8 = 1;
/** Sweep window of the sweep tests: the 5-minute minimum a policy allows. */
pub const SWEEP_WINDOW_SECS: u32 = MIN_SWEEP_WINDOW_SECS;
/** Sweep target leverage: 14x keeps the 15x-opened position under the 500 post-sweep score; a keeper picks this by simulation. */
pub const SWEEP_TARGET_BPS: u64 = 140_000;
const ADDRESS_LOOKUP_TABLE_PROGRAM_ID: Pubkey = Pubkey::from_str_const("AddressLookupTab1e1111111111111111111111111");
const COMPUTE_BUDGET_PROGRAM_ID: Pubkey = Pubkey::from_str_const("ComputeBudget111111111111111111111111111111");
/** Jupiter's last-update timestamp (Lending offset 123); the clock must not start before it. */
const LENDING_LAST_UPDATE_OFFSET: usize = 123;

/** A sent transaction's result; the failure is boxed because LiteSVM's failure metadata is large. */
pub type SendResult = Result<TransactionMetadata, Box<FailedTransactionMetadata>>;

#[derive(Deserialize)]
struct FixtureAccount {
    owner: String,
    lamports: u64,
    data: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct FixtureMarket {
    usdc_mint: String,
    lending_admin: String,
    lending: String,
    f_token_mint: String,
    supply_token_reserves: String,
    supply_position: String,
    rate_model: String,
    vault: String,
    claim_account: String,
    liquidity: String,
    rewards_rate_model: String,
}

#[derive(Deserialize)]
struct FixturePrograms {
    lending: String,
    liquidity: String,
}

#[derive(Deserialize)]
struct JupiterFixture {
    market: FixtureMarket,
    programs: FixturePrograms,
    accounts: HashMap<String, FixtureAccount>,
}

fn crate_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
}

fn parse_fixture_pubkey(text: &str) -> Pubkey {
    text.parse().unwrap_or_else(|_| panic!("invalid pubkey {text}"))
}

fn b64_decode(text: &str) -> Vec<u8> {
    base64::engine::general_purpose::STANDARD.decode(text).expect("base64 account data")
}

/** An initialised SPL token account's 165 bytes: mint, owner, amount, and state 1 at offset 108. */
fn token_account_bytes(mint: &Pubkey, owner: &Pubkey, amount: u64) -> Vec<u8> {
    let mut data = vec![0u8; 165];
    data[..32].copy_from_slice(mint.as_ref());
    data[32..64].copy_from_slice(owner.as_ref());
    data[64..72].copy_from_slice(&amount.to_le_bytes());
    data[108] = 1;
    data
}

/** The LiteSVM environment with the Unliq program deployed; `admin` is the upgrade authority, `user` the reserve owner, `keeper` any keeper, each with a USDC account. */
pub struct Env {
    pub ctx: SdkLocalnetContext,
    pub unliq: Unliq,
    pub admin: Keypair,
    pub keeper: Keypair,
    pub user: Keypair,
    pub treasury_usdc: Pubkey,
    pub keeper_usdc: Pubkey,
    pub user_usdc: Pubkey,
    /** Last BTC price posted to Phoenix's oracle, re-posted by `warp` (not by `warp_clock`). */
    pub btc_price: f64,
}

impl Default for Env {
    fn default() -> Self {
        Self::new()
    }
}

impl Env {
    /** Builds the full local environment; the Unliq program is deployed but not yet configured. Test-only: the fixture payer
    becomes the USDC mint authority and Ember's input and vault mints become Jupiter Lend's USDC, so Phoenix's fixture and Jupiter Lend's market share one mint. */
    pub fn new() -> Self {
        let fixture = default_sdk_localnet_fixture().expect("Phoenix fixture");
        let base_seed = fixture.keypair_base_seed.clone();
        let paths = find_sdk_localnet_program_paths().expect("set PHOENIX_MAINNET_BPF_PROGRAMS=1 to load Phoenix mainnet programs");
        let mut ctx = SdkLocalnetContext::new(fixture, paths);
        let jupiter_text = std::fs::read_to_string(crate_dir().join("fixtures/jupiter-lend-usdc.json")).expect("tests/fixtures/jupiter-lend-usdc.json");
        let jupiter: JupiterFixture = serde_json::from_str(&jupiter_text).expect("Jupiter fixture JSON");
        let jupiter_last_update = {
            let lending = b64_decode(&jupiter.accounts[&jupiter.market.lending].data);
            u64::from_le_bytes(lending[LENDING_LAST_UPDATE_OFFSET..LENDING_LAST_UPDATE_OFFSET + 8].try_into().unwrap()) as i64
        };
        let mut clock = ctx.svm.get_sysvar::<solana_clock::Clock>();
        if clock.unix_timestamp < jupiter_last_update {
            clock.unix_timestamp = jupiter_last_update + 60;
            ctx.svm.set_sysvar(&clock);
        }
        ctx.execute_setup();

        for program in [&jupiter.programs.lending, &jupiter.programs.liquidity] {
            let path = crate_dir().join(format!("fixtures/programs/{program}.so"));
            let bytes = std::fs::read(&path).unwrap_or_else(|_| panic!("{} is missing: run npm run fetch:fixture", path.display()));
            ctx.svm.add_program(parse_fixture_pubkey(program), &bytes).expect("load Jupiter program");
        }
        for (address, account) in &jupiter.accounts {
            ctx.svm
                .set_account(
                    parse_fixture_pubkey(address),
                    solana_account::Account {
                        lamports: account.lamports,
                        data: b64_decode(&account.data),
                        owner: parse_fixture_pubkey(&account.owner),
                        executable: false,
                        rent_epoch: 0,
                    },
                )
                .unwrap();
        }
        let market = &jupiter.market;
        let usdc = parse_fixture_pubkey(&market.usdc_mint);
        let payer = ctx.signer_pubkey("payer");
        patch(&mut ctx, &usdc, |data| {
            data[0..4].copy_from_slice(&1u32.to_le_bytes());
            data[4..36].copy_from_slice(payer.as_ref());
        });
        patch(&mut ctx, &Pubkey::new_from_array(EMBER_STATE), |data| {
            data[EMBER_USDC_MINT_OFFSET..EMBER_USDC_MINT_OFFSET + 32].copy_from_slice(usdc.as_ref())
        });
        patch(&mut ctx, &Pubkey::new_from_array(EMBER_VAULT), |data| data[0..32].copy_from_slice(usdc.as_ref()));

        let program_id = Pubkey::new_unique();
        let program_bytes = std::fs::read(crate_dir().join("../target/deploy/unliq.so")).expect("target/deploy/unliq.so: build the program first");
        ctx.svm.add_program(program_id, &program_bytes).expect("load Unliq");
        let admin = Keypair::new();
        let unliq = Unliq {
            program_id,
            jupiter: JupiterMarket {
                usdc_mint: usdc,
                lending_admin: parse_fixture_pubkey(&market.lending_admin),
                lending: parse_fixture_pubkey(&market.lending),
                f_token_mint: parse_fixture_pubkey(&market.f_token_mint),
                supply_token_reserves: parse_fixture_pubkey(&market.supply_token_reserves),
                supply_position: parse_fixture_pubkey(&market.supply_position),
                rate_model: parse_fixture_pubkey(&market.rate_model),
                vault: parse_fixture_pubkey(&market.vault),
                claim_account: parse_fixture_pubkey(&market.claim_account),
                liquidity: parse_fixture_pubkey(&market.liquidity),
                rewards_rate_model: parse_fixture_pubkey(&market.rewards_rate_model),
            },
            phoenix: PhoenixMarket {
                canonical_mint: ctx.phoenix_collateral_mint(),
                global_vault: parse_pubkey(&ctx.fixture.addresses.global_vault).unwrap(),
                perp_asset_map: parse_pubkey(&ctx.fixture.addresses.perp_asset_map).unwrap(),
                withdraw_queue: parse_pubkey(&ctx.fixture.addresses.withdraw_queue).unwrap(),
                global_trader_index: parse_pubkeys(&ctx.fixture.addresses.global_trader_index),
                active_trader_buffer: parse_pubkeys(&ctx.fixture.addresses.active_trader_buffer),
            },
        };
        set_upgrade_authority(&mut ctx, &unliq.program_data(), &admin.pubkey());

        let keeper = Keypair::new();
        let user = Keypair::new_from_array(sdk_localnet_seed_bytes(&base_seed, &ctx.actor("taker0").seed));
        assert_eq!(user.pubkey(), ctx.actor_pubkey("taker0"));
        for wallet in [&admin, &keeper, &user] {
            ctx.svm.airdrop(&wallet.pubkey(), 100_000_000_000).unwrap();
        }
        let mut env = Self {
            ctx,
            unliq,
            treasury_usdc: Pubkey::default(),
            keeper_usdc: Pubkey::default(),
            user_usdc: Pubkey::default(),
            admin,
            keeper,
            user,
            btc_price: 100_000.0,
        };
        env.treasury_usdc = env.create_usdc_account(&env.admin.pubkey());
        env.keeper_usdc = env.create_usdc_account(&env.keeper.pubkey());
        env.user_usdc = env.create_usdc_account(&env.user.pubkey());
        env.mint_usdc(&env.user_usdc.clone(), 10_000 * USDC);
        env
    }

    /** `new()` plus config, the user's ledger, and the Phoenix permission for the guard. */
    pub fn with_ledger() -> Self {
        let mut env = Self::new();
        let admin_key = env.admin.pubkey();
        let init = env.unliq.init_config(&admin_key, &env.treasury_usdc);
        env.send_as_admin(vec![init]).expect("init config");
        let user_key = env.user.pubkey();
        let init_ledger = env.unliq.init_ledger(&user_key);
        env.send_as_user(vec![init_ledger]).expect("init ledger");
        env.grant_permission(90 * 86_400, 500);
        env
    }

    /** Ledger with 600 USDC (`lend_share_bps` of it in Jupiter Lend) and a 1 USDC tip escrow, plus a 0.015 BTC isolated
    long on $100 in subaccount 1 protected up to `cap`. */
    pub fn protected_position(cap: u64, lend_share_bps: u16, sweep_window_secs: u32) -> Self {
        let mut env = Self::with_ledger();
        let user = env.user.pubkey();
        let ix = env.unliq.set_policy(&user, &client::policy(600, 800, 500, lend_share_bps, sweep_window_secs));
        env.send_as_user(vec![ix]).expect("policy");
        env.send_as_user(vec![env.deposit_ix(600 * USDC, USDC)]).expect("deposit");
        env.open_isolated_btc_long(PROTECTED_SUBACCOUNT, 100 * USDC, 150);
        let ix = env.unliq.set_unit(&user, PROTECTED_SUBACCOUNT, cap, 0, None);
        env.send_as_user(vec![ix]).expect("protect subaccount 1");
        env
    }

    /** `protected_position` with all reserve money in Jupiter Lend, so every rescue exercises the Lend -> Ember -> Phoenix path. */
    pub fn lend_only_position(cap: u64) -> Self {
        Self::protected_position(cap, 10_000, 3_600)
    }

    /** `protected_position` with a 450 USDC cap after one rescue at a score in [800, 950). */
    pub fn rescued_position(lend_share_bps: u16, sweep_window_secs: u32) -> Self {
        let mut env = Self::protected_position(450 * USDC, lend_share_bps, sweep_window_secs);
        env.move_score_into(800, 950);
        env.send_as_keeper(vec![env.rescue_ix()]).expect("rescue");
        env
    }

    /** A rescued position whose price has recovered to $100,000. */
    pub fn rescued_then_recovered() -> Self {
        let mut env = Self::rescued_position(5_000, SWEEP_WINDOW_SECS);
        env.set_btc_price(100_000.0);
        assert!(env.score(PROTECTED_SUBACCOUNT) <= 400, "recovered position passes the sweep score");
        env
    }

    /** A completed sweep: the rescued money is back in the cross account and recorded as on-venue; returns that amount. */
    pub fn swept() -> (Self, u64) {
        let mut env = Self::rescued_then_recovered();
        env.observe_for(SWEEP_WINDOW_SECS as i64);
        env.send_as_keeper(vec![env.observe_btc_ix()]).expect("fresh sample");
        env.send_as_keeper(vec![env.sweep_ix(SWEEP_TARGET_BPS, Pubkey::default())]).expect("sweep");
        let on_venue = env.ledger().on_venue;
        assert!(on_venue > 0, "the sweep returned money to cross");
        (env, on_venue)
    }

    /** Lowers the BTC price from above the current liquidation price until the protected score lands in [low, high). */
    pub fn move_score_into(&mut self, low: u64, high: u64) {
        let liquidation = self.liquidation_price_usd(PROTECTED_SUBACCOUNT);
        for step in 0..80 {
            self.set_btc_price(liquidation + (100_000.0 - liquidation) * (0.40 - step as f64 * 0.005));
            if (low..high).contains(&self.score(PROTECTED_SUBACCOUNT)) {
                return;
            }
        }
        panic!("no price put the score in [{low}, {high})");
    }

    pub fn rescue_ix(&self) -> Instruction {
        self.subaccount_rescue_ix(PROTECTED_SUBACCOUNT)
    }

    pub fn subaccount_rescue_ix(&self, subaccount: u8) -> Instruction {
        self.keeper_ix(tag::RESCUE, subaccount, vec![self.unliq.cross_unit_meta(&self.user.pubkey())], vec![])
    }

    /** `observe` of the protected subaccount naming its BTC position. */
    pub fn observe_btc_ix(&self) -> Instruction {
        self.observe_ix(PROTECTED_SUBACCOUNT, &[BTC_ASSET_ID])
    }

    /** Observes the protected subaccount every 60 seconds for `seconds`. */
    pub fn observe_for(&mut self, seconds: i64) {
        self.observe_every(60, seconds);
    }

    /** Observes the protected subaccount every `spacing` seconds for `seconds`. */
    pub fn observe_every(&mut self, spacing: i64, seconds: i64) {
        let mut elapsed = 0;
        while elapsed <= seconds {
            self.send_as_keeper(vec![self.observe_btc_ix()]).expect("observe");
            self.warp(spacing);
            elapsed += spacing;
        }
    }

    /** `sweep` of the protected subaccount by the environment keeper. */
    pub fn sweep_ix(&self, target_leverage_bps: u64, pyth: Pubkey) -> Instruction {
        self.subaccount_sweep_ix(PROTECTED_SUBACCOUNT, target_leverage_bps, pyth)
    }

    pub fn subaccount_sweep_ix(&self, subaccount: u8, target_leverage_bps: u64, pyth: Pubkey) -> Instruction {
        self.keeper_ix(tag::SWEEP, subaccount, self.sweep_extras(subaccount, pyth), target_leverage_bps.to_le_bytes().to_vec())
    }

    /** Sweep extras with the unit's recorded window keeper, or the environment keeper's USDC account when no window is open. */
    pub fn sweep_extras(&self, subaccount: u8, pyth: Pubkey) -> Vec<AccountMeta> {
        let recorded = Pubkey::new_from_array(self.unit(subaccount).window_keeper_usdc);
        let window_keeper_usdc = if recorded == Pubkey::default() { self.keeper_usdc } else { recorded };
        vec![
            AccountMeta::new_readonly(self.unliq.config(), false),
            AccountMeta::new(self.treasury_usdc, false),
            AccountMeta::new_readonly(pyth, false),
            AccountMeta::new(window_keeper_usdc, false),
            self.unliq.cross_unit_meta(&self.user.pubkey()),
        ]
    }

    pub fn create_usdc_account(&mut self, owner: &Pubkey) -> Pubkey {
        let address = associated_token_address(owner, &self.unliq.jupiter.usdc_mint);
        self.create_usdc_token_account(&address, owner, 0);
        address
    }

    /** Mints USDC into a token account (SPL Token `MintTo`, tag 7), signed by the fixture payer that `Env::new` makes the USDC mint authority. */
    pub fn mint_usdc(&mut self, account: &Pubkey, amount: u64) {
        let mut data = vec![7u8];
        data.extend(amount.to_le_bytes());
        let payer = self.ctx.signer_pubkey("payer");
        self.ctx.send_instructions(
            vec![Instruction {
                program_id: Pubkey::new_from_array(TOKEN_PROGRAM_ID),
                accounts: vec![
                    AccountMeta::new(self.unliq.jupiter.usdc_mint, false),
                    AccountMeta::new(*account, false),
                    AccountMeta::new_readonly(payer, true),
                ],
                data,
            }],
            "payer",
            "mint-usdc",
        );
    }

    /** A v1 message with a 1.4M compute limit and a 64 MiB loaded-accounts limit. */
    fn v1_message(&self, instructions: &[Instruction], payer: &Pubkey) -> MessageV1 {
        let config = TransactionConfig::empty().with_compute_unit_limit(1_400_000).with_loaded_accounts_data_size_limit(64 * 1024 * 1024);
        MessageV1::try_compile_with_config(payer, instructions, self.ctx.svm.latest_blockhash(), config).expect("compile v1 message")
    }

    /** Sends a v1 transaction signed by `signers` (the first pays). */
    pub fn send(&mut self, instructions: Vec<Instruction>, signers: &[&Keypair]) -> SendResult {
        self.ctx.svm.expire_blockhash();
        let message = self.v1_message(&instructions, &signers[0].pubkey());
        let transaction = VersionedTransaction::try_new(VersionedMessage::V1(message), signers).expect("sign v1 transaction");
        self.ctx.svm.send_transaction(transaction).map_err(Box::new)
    }

    /** Serialized size in bytes of the v1 transaction `send` would send, with one signature (the v1 limit is 4,096). */
    pub fn v1_transaction_size(&self, instructions: &[Instruction], payer: &Pubkey) -> usize {
        1 + 64 + self.v1_message(instructions, payer).serialize().len()
    }

    /** Writes a test lookup table account directly (no authority) holding `addresses`, all active in the current slot. */
    pub fn create_lookup_table(&mut self, addresses: Vec<Pubkey>) -> AddressLookupTableAccount {
        let key = Pubkey::new_unique();
        let slot = self.ctx.svm.get_sysvar::<solana_clock::Clock>().slot;
        let active = u8::try_from(addresses.len()).expect("at most 255 addresses");
        let meta = LookupTableMeta { last_extended_slot: slot, last_extended_slot_start_index: active, ..LookupTableMeta::default() };
        let table = AddressLookupTable { meta, addresses: Cow::Owned(addresses.clone()) };
        let data = table.serialize_for_tests().expect("serialize lookup table");
        let account = solana_account::Account { lamports: 1_000_000_000, data, owner: ADDRESS_LOOKUP_TABLE_PROGRAM_ID, executable: false, rent_epoch: 0 };
        self.ctx.svm.set_account(key, account).unwrap();
        AddressLookupTableAccount { key, addresses }
    }

    /** A v0 message as wallets get it: a compute-limit instruction first, accounts compressed through `tables`. */
    fn v0_message(&self, instructions: &[Instruction], payer: &Pubkey, tables: &[AddressLookupTableAccount]) -> VersionedMessage {
        let mut data = vec![2u8];
        data.extend(1_400_000u32.to_le_bytes());
        let mut all = vec![Instruction { program_id: COMPUTE_BUDGET_PROGRAM_ID, accounts: vec![], data }];
        all.extend_from_slice(instructions);
        VersionedMessage::V0(MessageV0::try_compile(payer, &all, tables, self.ctx.svm.latest_blockhash()).expect("compile v0 message"))
    }

    /** Sends a v0 transaction signed by `signers` (the first pays), resolving accounts through `tables`. */
    pub fn send_v0(&mut self, instructions: Vec<Instruction>, signers: &[&Keypair], tables: &[AddressLookupTableAccount]) -> SendResult {
        self.ctx.svm.expire_blockhash();
        let message = self.v0_message(&instructions, &signers[0].pubkey(), tables);
        let transaction = VersionedTransaction::try_new(message, signers).expect("sign v0 transaction");
        self.ctx.svm.send_transaction(transaction).map_err(Box::new)
    }

    /** Serialized size in bytes of the v0 transaction `send_v0` would send, with one signature (the v0 limit is 1,232). */
    pub fn v0_transaction_size(&self, instructions: &[Instruction], payer: &Pubkey, tables: &[AddressLookupTableAccount]) -> usize {
        1 + 64 + self.v0_message(instructions, payer, tables).serialize().len()
    }

    pub fn send_as_user(&mut self, instructions: Vec<Instruction>) -> SendResult {
        let user = self.user.insecure_clone();
        self.send(instructions, &[&user])
    }

    pub fn send_as_admin(&mut self, instructions: Vec<Instruction>) -> SendResult {
        let admin = self.admin.insecure_clone();
        self.send(instructions, &[&admin])
    }

    pub fn send_as_keeper(&mut self, instructions: Vec<Instruction>) -> SendResult {
        let keeper = self.keeper.insecure_clone();
        self.send(instructions, &[&keeper])
    }

    /** Phoenix `SetPermission` on the existing grant, signed by the user; zero bits revokes. */
    pub fn set_permission(&mut self, bits: u64, expires_at: i64, actions: Option<i64>) -> SendResult {
        let set = self.unliq.set_permission(&self.user.pubkey(), bits, expires_at, actions);
        self.send_as_user(vec![set])
    }

    /** Phoenix `CreatePermission` + `SetPermission` giving the guard the deposit and position-authority bits. */
    pub fn grant_permission_ixs(&self, lifetime_secs: i64, actions: i64) -> Vec<Instruction> {
        let user = self.user.pubkey();
        vec![
            self.unliq.create_permission(&user),
            self.unliq.set_permission(&user, PHOENIX_DEPOSIT_PERMISSION | PHOENIX_POSITION_AUTHORITY_PERMISSION, self.now() + lifetime_secs, Some(actions)),
        ]
    }

    /** The user grants the guard Phoenix's deposit and position-authority bits. */
    pub fn grant_permission(&mut self, lifetime_secs: i64, actions: i64) {
        let grant = self.grant_permission_ixs(lifetime_secs, actions);
        self.send_as_user(grant).expect("grant Phoenix permission");
    }

    pub fn now(&self) -> i64 {
        self.ctx.svm.get_sysvar::<solana_clock::Clock>().unix_timestamp
    }

    /** Advances the clock by `seconds` and re-posts the BTC oracle, as Phoenix's crank does every slot, since Phoenix rejects a stale mark. */
    pub fn warp(&mut self, seconds: i64) {
        self.warp_clock(seconds);
        self.set_btc_price(self.btc_price);
    }

    /** Advances only the clock and the slot (2.5 slots per second, at least one), for long jumps that touch Jupiter Lend but not Phoenix. */
    pub fn warp_clock(&mut self, seconds: i64) {
        let mut clock = self.ctx.svm.get_sysvar::<solana_clock::Clock>();
        clock.unix_timestamp += seconds;
        clock.slot += (seconds.unsigned_abs() * 5).div_ceil(2).max(1);
        self.ctx.svm.set_sysvar(&clock);
        self.ctx.svm.warp_to_slot(clock.slot);
    }

    pub fn token_amount(&self, account: &Pubkey) -> u64 {
        self.ctx.svm.get_account(account).map(|account| u64::from_le_bytes(account.data[64..72].try_into().unwrap())).unwrap_or(0)
    }

    pub fn ledger(&self) -> Ledger {
        let address = self.unliq.owner_accounts(&self.user.pubkey()).ledger;
        *bytemuck::from_bytes::<Ledger>(&self.ctx.svm.get_account(&address).expect("ledger").data)
    }

    pub fn unit(&self, subaccount: u8) -> Unit {
        let address = self.unliq.unit(&self.user.pubkey(), subaccount);
        *bytemuck::from_bytes::<Unit>(&self.ctx.svm.get_account(&address).expect("unit").data)
    }

    /** Overwrites a unit account's state, to stage conditions no instruction sequence reaches quickly. */
    pub fn write_unit(&mut self, subaccount: u8, unit: &Unit) {
        let address = self.unliq.unit(&self.user.pubkey(), subaccount);
        patch(&mut self.ctx, &address, |data| data.copy_from_slice(bytemuck::bytes_of(unit)));
    }

    /** Overwrites the ledger's state, to stage conditions no instruction sequence reaches quickly. */
    pub fn write_ledger(&mut self, ledger: &Ledger) {
        let address = self.unliq.owner_accounts(&self.user.pubkey()).ledger;
        patch(&mut self.ctx, &address, |data| data.copy_from_slice(bytemuck::bytes_of(ledger)));
    }

    /** Overwrites `bytes` at `offset` in an existing account's data. */
    pub fn write_account_bytes(&mut self, address: &Pubkey, offset: usize, bytes: &[u8]) {
        patch(&mut self.ctx, address, |data| data[offset..offset + bytes.len()].copy_from_slice(bytes));
    }

    /** Accounts of a Hawkeye view of `trader`. */
    pub fn hawkeye_accounts(&self, trader: Pubkey) -> HawkeyeTraderViewAccounts {
        HawkeyeTraderViewAccounts {
            phoenix_program_id: Pubkey::new_from_array(unliq::constants::PHOENIX_PROGRAM_ID),
            global_config: Pubkey::new_from_array(unliq::constants::PHOENIX_GLOBAL_CONFIG),
            global_trader_index: self.unliq.phoenix.global_trader_index.clone(),
            active_trader_buffer: self.unliq.phoenix.active_trader_buffer.clone(),
            perp_asset_map: self.unliq.phoenix.perp_asset_map,
            trader,
        }
    }

    pub fn margin(&mut self, subaccount: u8) -> ViewMarginReturn {
        let trader = phoenix_trader(&self.user.pubkey(), subaccount);
        let meta = self.send_as_keeper(vec![create_hawkeye_view_margin_ix(self.hawkeye_accounts(trader)).into()]).expect("view margin");
        match decode_hawkeye_return_data(&meta.return_data.data).expect("hawkeye return") {
            HawkeyeReturnData::Margin(margin) => margin,
            other => panic!("unexpected {other:?}"),
        }
    }

    pub fn liquidation_price_usd(&mut self, subaccount: u8) -> f64 {
        let trader = phoenix_trader(&self.user.pubkey(), subaccount);
        let meta = self
            .send_as_keeper(vec![create_hawkeye_view_liquidation_price_ix(self.hawkeye_accounts(trader), BTC_ASSET_ID).into()])
            .expect("view liquidation price");
        let view: ViewLiquidationPriceReturn = match decode_hawkeye_return_data(&meta.return_data.data).expect("hawkeye return") {
            HawkeyeReturnData::LiquidationPrice(value) => value,
            other => panic!("unexpected {other:?}"),
        };
        self.btc_ticks_to_usd(view.liquidation_price_ticks)
    }

    pub fn btc_ticks_to_usd(&self, ticks: u64) -> f64 {
        let market = self.ctx.market("BTC");
        let decimals = self.ctx.fixture_mint("fakeUsdc").decimals;
        ticks as f64 / (market.price_usd_to_ticks(1_000.0, decimals) as f64 / 1_000.0)
    }

    pub fn score(&mut self, subaccount: u8) -> u64 {
        let margin = self.margin(subaccount);
        unliq::math::score(margin.maintenance_margin_quote_lots, margin.effective_collateral_quote_lots)
    }

    /** Opens an isolated BTC long for the user in `subaccount` with `collateral` USDC and `lots` base lots ($10 each at $100k). */
    pub fn open_isolated_btc_long(&mut self, subaccount: u8, collateral: u64, lots: u64) {
        use phoenix_rise_ix::register_trader::{RegisterTraderParams, create_register_trader_ix};
        use phoenix_rise_ix::sync_parent_to_child::{SyncParentToChildParams, create_sync_parent_to_child_ix};
        use phoenix_rise_ix::transfer_collateral::{TransferCollateralParams, create_transfer_collateral_ix};
        let user = self.user.pubkey();
        let parent = phoenix_trader(&user, 0);
        let child = phoenix_trader(&user, subaccount);
        let payer = self.ctx.signer_pubkey("payer");
        let global_trader_index = self.unliq.phoenix.global_trader_index.clone();
        let active_trader_buffer = self.unliq.phoenix.active_trader_buffer.clone();
        let perp_asset_map = self.unliq.phoenix.perp_asset_map;
        let setup: Vec<Instruction> = vec![
            create_register_trader_ix(
                RegisterTraderParams::builder().payer(payer).trader(user).trader_account(child).max_positions(1).trader_pda_index(0).subaccount_index(subaccount).build().unwrap(),
            )
            .unwrap()
            .into(),
            create_sync_parent_to_child_ix(
                SyncParentToChildParams::builder().trader_wallet(user).parent_trader_account(parent).child_trader_account(child).global_trader_index(global_trader_index.clone()).build().unwrap(),
            )
            .unwrap()
            .into(),
            create_transfer_collateral_ix(
                TransferCollateralParams::builder()
                    .trader(user)
                    .src_trader_account(parent)
                    .dst_trader_account(child)
                    .perp_asset_map(perp_asset_map)
                    .global_trader_index(global_trader_index)
                    .active_trader_buffer(active_trader_buffer)
                    .amount(collateral)
                    .build()
                    .unwrap(),
            )
            .unwrap()
            .into(),
        ];
        let actor_seed = self.ctx.actor("taker0").seed;
        self.ctx.send_instructions(setup, &actor_seed, "open-isolated-child");
        self.buy_btc(subaccount, lots);
    }

    /** The user buys `lots` BTC base lots at market in `subaccount`, whose trader account must already exist. */
    pub fn buy_btc(&mut self, subaccount: u8, lots: u64) {
        use phoenix_rise_ix::market_order::{MarketOrderParams, create_place_market_order_ix};
        use phoenix_rise_ix::types::{OrderFlags, SelfTradeBehavior, Side};
        let user = self.user.pubkey();
        let btc = self.ctx.market("BTC");
        let quote_decimals = self.ctx.fixture_mint("fakeUsdc").decimals;
        let order = MarketOrderParams::builder()
            .trader(user)
            .trader_account(phoenix_trader(&user, subaccount))
            .perp_asset_map(self.unliq.phoenix.perp_asset_map)
            .orderbook(parse_pubkey(&btc.orderbook).unwrap())
            .spline_collection(parse_pubkey(&btc.spline).unwrap())
            .global_trader_index(self.unliq.phoenix.global_trader_index.clone())
            .active_trader_buffer(self.unliq.phoenix.active_trader_buffer.clone())
            .side(Side::Bid)
            .price_in_ticks(btc.price_usd_to_ticks(self.btc_price * 1.01, quote_decimals))
            .num_base_lots(lots)
            .self_trade_behavior(SelfTradeBehavior::CancelProvide)
            .order_flags(OrderFlags::None)
            .symbol("BTC")
            .subaccount_index(subaccount)
            .build()
            .unwrap();
        let actor_seed = self.ctx.actor("taker0").seed;
        self.ctx.send_instructions(vec![create_place_market_order_ix(order).unwrap().into()], &actor_seed, "buy-btc");
    }

    /** The user closes (or reduces) the BTC long in `subaccount` with a reduce-only market sell. */
    pub fn sell_btc_reduce_only(&mut self, subaccount: u8, lots: u64) {
        use phoenix_rise_ix::market_order::{MarketOrderParams, create_place_market_order_ix};
        use phoenix_rise_ix::types::{OrderFlags, SelfTradeBehavior, Side};
        let user = self.user.pubkey();
        let btc = self.ctx.market("BTC");
        let quote_decimals = self.ctx.fixture_mint("fakeUsdc").decimals;
        let order = MarketOrderParams::builder()
            .trader(user)
            .trader_account(phoenix_trader(&user, subaccount))
            .perp_asset_map(self.unliq.phoenix.perp_asset_map)
            .orderbook(parse_pubkey(&btc.orderbook).unwrap())
            .spline_collection(parse_pubkey(&btc.spline).unwrap())
            .global_trader_index(self.unliq.phoenix.global_trader_index.clone())
            .active_trader_buffer(self.unliq.phoenix.active_trader_buffer.clone())
            .side(Side::Ask)
            .price_in_ticks(btc.price_usd_to_ticks(self.btc_price * 0.9, quote_decimals))
            .num_base_lots(lots)
            .self_trade_behavior(SelfTradeBehavior::CancelProvide)
            .order_flags(OrderFlags::ReduceOnly)
            .symbol("BTC")
            .subaccount_index(subaccount)
            .build()
            .unwrap();
        let actor_seed = self.ctx.actor("taker0").seed;
        self.ctx.send_instructions(vec![create_place_market_order_ix(order).unwrap().into()], &actor_seed, "close-long");
    }

    /** Rests a BTC bid of `lots` in `subaccount` at half the current price, so it never fills. */
    pub fn rest_btc_bid(&mut self, subaccount: u8, lots: u64) {
        use phoenix_rise_ix::limit_order::{LimitOrderParams, create_place_limit_order_ix};
        use phoenix_rise_ix::types::{SelfTradeBehavior, Side};
        let user = self.user.pubkey();
        let btc = self.ctx.market("BTC");
        let quote_decimals = self.ctx.fixture_mint("fakeUsdc").decimals;
        let order = LimitOrderParams::builder()
            .trader(user)
            .trader_account(phoenix_trader(&user, subaccount))
            .perp_asset_map(self.unliq.phoenix.perp_asset_map)
            .orderbook(parse_pubkey(&btc.orderbook).unwrap())
            .spline_collection(parse_pubkey(&btc.spline).unwrap())
            .global_trader_index(self.unliq.phoenix.global_trader_index.clone())
            .active_trader_buffer(self.unliq.phoenix.active_trader_buffer.clone())
            .side(Side::Bid)
            .price_in_ticks(btc.price_usd_to_ticks(self.btc_price * 0.5, quote_decimals))
            .num_base_lots(lots)
            .self_trade_behavior(SelfTradeBehavior::CancelProvide)
            .symbol("BTC")
            .subaccount_index(subaccount)
            .build()
            .unwrap();
        let actor_seed = self.ctx.actor("taker0").seed;
        self.ctx.send_instructions(vec![create_place_limit_order_ix(order).unwrap().into()], &actor_seed, "rest-bid");
    }

    /** The user moves `amount` of collateral from `subaccount` back to their cross account with Phoenix's own transfer. */
    pub fn move_collateral_to_cross(&mut self, subaccount: u8, amount: u64) {
        use phoenix_rise_ix::transfer_collateral::{TransferCollateralParams, create_transfer_collateral_ix};
        let user = self.user.pubkey();
        let params = TransferCollateralParams::builder()
            .trader(user)
            .src_trader_account(phoenix_trader(&user, subaccount))
            .dst_trader_account(phoenix_trader(&user, 0))
            .perp_asset_map(self.unliq.phoenix.perp_asset_map)
            .global_trader_index(self.unliq.phoenix.global_trader_index.clone())
            .active_trader_buffer(self.unliq.phoenix.active_trader_buffer.clone())
            .amount(amount)
            .build()
            .unwrap();
        let actor_seed = self.ctx.actor("taker0").seed;
        self.ctx.send_instructions(vec![create_transfer_collateral_ix(params).unwrap().into()], &actor_seed, "move-collateral-to-cross");
    }

    /** Sets Phoenix's remaining withdraw budget (refill paused) and its withdrawal fee, both in quote lots. Withdraw queue header
    offsets: throttle max 24, remaining 32, refill per slot 40, last slot 48; queued 56; withdrawal fee 64. */
    pub fn set_withdraw_limits(&mut self, remaining_budget: u64, withdrawal_fee: u64) {
        let slot = self.ctx.svm.get_sysvar::<solana_clock::Clock>().slot;
        let queue = self.unliq.phoenix.withdraw_queue;
        patch(&mut self.ctx, &queue, |data| {
            data[32..40].copy_from_slice(&remaining_budget.to_le_bytes());
            data[40..48].copy_from_slice(&0u64.to_le_bytes());
            data[48..56].copy_from_slice(&slot.to_le_bytes());
            data[64..72].copy_from_slice(&withdrawal_fee.to_le_bytes());
        });
    }

    /** Sets BTC's maintenance and cancel-order risk factors, in basis points of initial margin; the fixture has 6,700 and 7,000, and
    tests of the early trigger set 5,000 and 7,500, the factors of SOL and most mainnet markets. */
    pub fn set_btc_risk_factors(&mut self, maintenance_bps: u16, cancel_bps: u16) {
        let address = self.unliq.phoenix.perp_asset_map;
        let mut account = self.ctx.svm.get_account(&address).unwrap();
        let maintenance = field_offset(&account.data, 2, 0x0bcd, |metadata| metadata.risk_params().risk_factors[0] as u64);
        let cancel = field_offset(&account.data, 2, 0x0bcd, |metadata| metadata.risk_params().cancel_order_risk_factor as u64);
        account.data[maintenance..maintenance + 2].copy_from_slice(&maintenance_bps.to_le_bytes());
        account.data[cancel..cancel + 2].copy_from_slice(&cancel_bps.to_le_bytes());
        self.ctx.svm.set_account(address, account).unwrap();
    }

    /** Overwrites a token account's balance. */
    pub fn set_token_amount(&mut self, account: &Pubkey, amount: u64) {
        patch(&mut self.ctx, account, |data| data[64..72].copy_from_slice(&amount.to_le_bytes()));
    }

    /** Writes a USDC token account at `address` owned by `owner` holding `amount`. */
    pub fn create_usdc_token_account(&mut self, address: &Pubkey, owner: &Pubkey, amount: u64) {
        let account = solana_account::Account {
            lamports: 2_039_280,
            data: token_account_bytes(&self.unliq.jupiter.usdc_mint, owner, amount),
            owner: Pubkey::new_from_array(TOKEN_PROGRAM_ID),
            executable: false,
            rent_epoch: 0,
        };
        self.ctx.svm.set_account(*address, account).unwrap();
    }

    /** Sets the treasury token account's state byte: 1 initialised, 2 frozen (as USDC's freeze authority would). */
    pub fn set_treasury_state(&mut self, state: u8) {
        let treasury = self.treasury_usdc;
        patch(&mut self.ctx, &treasury, |data| data[108] = state);
    }

    /** Replaces the treasury token account with an empty system account, as if its owner had closed it. */
    pub fn close_treasury(&mut self) {
        let account = solana_account::Account { lamports: 0, data: vec![], owner: Pubkey::default(), executable: false, rent_epoch: 0 };
        self.ctx.svm.set_account(self.treasury_usdc, account).unwrap();
    }

    pub fn set_btc_price(&mut self, price_usd: f64) {
        self.btc_price = price_usd;
        self.ctx.move_market_price_usd("BTC", price_usd);
    }

    pub fn keeper_ix(&self, tag_byte: u8, subaccount: u8, extras: Vec<AccountMeta>, payload: Vec<u8>) -> Instruction {
        let target = KeeperTarget { keeper: self.keeper.pubkey(), keeper_usdc: self.keeper_usdc, owner: self.user.pubkey(), subaccount };
        self.unliq.keeper_instruction(tag_byte, &target, extras, payload)
    }

    pub fn observe_ix(&self, subaccount: u8, asset_ids: &[u32]) -> Instruction {
        self.unliq.observe(&self.keeper.pubkey(), &self.keeper_usdc, &self.user.pubkey(), subaccount, asset_ids)
    }

    pub fn deposit_ix(&self, amount: u64, escrow: u64) -> Instruction {
        self.unliq.deposit(&self.user.pubkey(), &self.user_usdc, &self.treasury_usdc, amount, escrow)
    }

    pub fn withdraw_ix(&self, amount: u64, escrow: u64) -> Instruction {
        self.unliq.withdraw(&self.user.pubkey(), &self.user_usdc, &self.treasury_usdc, amount, escrow)
    }
}

fn find_btc_metadata(data: &[u8]) -> Option<PerpAssetMetadata> {
    let map = PerpAssetMap::try_from_account_bytes(data).ok()?;
    map.iter()
        .filter_map(Result::ok)
        .map(|entry| entry.metadata)
        .find(|metadata| metadata.static_market_params().asset_id() == BTC_ASSET_ID)
}

/** BTC's entry in a PerpAssetMap account. */
pub fn btc_metadata(data: &[u8]) -> PerpAssetMetadata {
    find_btc_metadata(data).expect("BTC entry")
}

/** Finds the byte offset of a BTC metadata field by writing probes and reading them back with Phoenix's decoder. */
pub fn field_offset(data: &[u8], width: usize, probe: u64, read: impl Fn(&PerpAssetMetadata) -> u64) -> usize {
    let entry = btc_metadata(data);
    let base = data
        .windows(entry.as_bytes().len())
        .position(|window| window == entry.as_bytes())
        .expect("BTC metadata bytes inside the account");
    for offset in base..base + entry.as_bytes().len() - width {
        let mut copy = data.to_vec();
        copy[offset..offset + width].copy_from_slice(&probe.to_le_bytes()[..width]);
        if find_btc_metadata(&copy).is_some_and(|metadata| read(&metadata) == probe) {
            return offset;
        }
    }
    panic!("field not found");
}

fn patch(ctx: &mut SdkLocalnetContext, address: &Pubkey, edit: impl FnOnce(&mut Vec<u8>)) {
    let mut account = ctx.svm.get_account(address).unwrap_or_else(|| panic!("missing account {address}"));
    edit(&mut account.data);
    ctx.svm.set_account(*address, account).unwrap();
}

/** Makes `authority` the program's upgrade authority in ProgramData. */
fn set_upgrade_authority(ctx: &mut SdkLocalnetContext, program_data: &Pubkey, authority: &Pubkey) {
    patch(ctx, program_data, |data| {
        data[12] = 1;
        data[13..45].copy_from_slice(authority.as_ref());
    });
}

/** Program error code carried by a failed transaction, if it is `Custom(code)` on any instruction. */
pub fn custom_error(result: &SendResult) -> Option<u32> {
    match result {
        Err(failure) => match &failure.err {
            solana_transaction_error::TransactionError::InstructionError(_, solana_instruction::error::InstructionError::Custom(code)) => Some(*code),
            _ => None,
        },
        Ok(_) => None,
    }
}

/** The transaction's metadata, or a panic naming `context` with the error and program logs of the failure. */
pub fn expect_success(result: SendResult, context: &str) -> TransactionMetadata {
    result.unwrap_or_else(|failure| panic!("{context}: {:?}\n{}", failure.err, failure.meta.logs.join("\n")))
}

/** The program that refused a failed transaction: the first `Program <id> failed` line, which is the innermost call. */
pub fn failing_program(result: &SendResult) -> Option<Pubkey> {
    let Err(failure) = result else { return None };
    failure.meta.logs.iter().find_map(|line| line.strip_prefix("Program ")?.split_once(" failed").and_then(|(id, _)| id.parse().ok()))
}

/** The error and program logs of a transaction result, for assertion messages. */
pub fn failure_logs(result: &SendResult) -> String {
    match result {
        Err(failure) => format!("{:?}\n{}", failure.err, failure.meta.logs.join("\n")),
        Ok(meta) => meta.logs.join("\n"),
    }
}
