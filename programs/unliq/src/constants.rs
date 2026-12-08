use pinocchio::pubkey::Pubkey;
use pinocchio_pubkey::pubkey;

pub const PHOENIX_PROGRAM_ID: Pubkey = pubkey!("EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih");
pub const PHOENIX_LOG_AUTHORITY: Pubkey = pubkey!("GdxfTLSsdSY37G6fZoYtdGDSfgFnbT2EmRpuePZxWShS");
pub const PHOENIX_GLOBAL_CONFIG: Pubkey = pubkey!("2zskx2iyCvb6Stg7RBZkt1f6MrF4dpYtMG3yMvKwqtUZ");
pub const HAWKEYE_PROGRAM_ID: Pubkey = pubkey!("RiSeVw3ZjNfsaXPRb4mgaqYaEEt41pNNJoDvVh7pgQj");
pub const EMBER_PROGRAM_ID: Pubkey = pubkey!("EMBERpYNE6ehWmXymZZS2skiFmCa9V5dp14e1iduM5qy");
pub const EMBER_STATE: Pubkey = pubkey!("6ur7v6AXNpnHeEb6xuk7PyezvZ1i5GrgYyWZkNCpzbRz");
pub const EMBER_VAULT: Pubkey = pubkey!("FKcEb4TdPDTRuMnQDpSEPQBcrm15S73xiUD6Qf8ZLUkq");
pub const JUPITER_LEND_PROGRAM_ID: Pubkey = pubkey!("jup3YeL8QhtSx1e253b2FDvsMNC87fDrgQZivbrndc9");
pub const JUPITER_LIQUIDITY_PROGRAM_ID: Pubkey = pubkey!("jupeiUmn818Jg1ekPURTpr4mFo29p46vygyykFJ3wZC");
pub const PYTH_RECEIVER_PROGRAM_ID: Pubkey = pubkey!("rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ");
pub const TOKEN_PROGRAM_ID: Pubkey = pubkey!("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
pub const ASSOCIATED_TOKEN_PROGRAM_ID: Pubkey = pubkey!("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
pub const SYSTEM_PROGRAM_ID: Pubkey = pubkey!("11111111111111111111111111111111");
pub const BPF_LOADER_UPGRADEABLE_ID: Pubkey = pubkey!("BPFLoaderUpgradeab1e11111111111111111111111");

pub const CONFIG_SEED: &[u8] = b"config";
pub const LEDGER_SEED: &[u8] = b"ledger";
pub const GUARD_SEED: &[u8] = b"guard";
pub const UNIT_SEED: &[u8] = b"unit";
pub const PHOENIX_TRADER_SEED: &[u8] = b"trader";
pub const PHOENIX_PERMISSION_SEED: &[u8] = b"permission";
/** Seed of Jupiter's liquidity PDA, whose USDC associated token account is the vault Jupiter Lend pays out of. */
pub const JUPITER_LIQUIDITY_SEED: &[u8] = b"liquidity";

/** Layout version written into every Config, Ledger and Unit; loads reject any other version. */
pub const ACCOUNT_VERSION: u8 = 1;

/** One USDC in token atoms; Ember's canonical token and Phoenix quote lots use the same unit. */
pub const USDC: u64 = 1_000_000;
/** Jupiter Lend exchange prices are scaled by 10^12. */
pub const JUPITER_EXCHANGE_PRICE_PRECISION: u128 = 1_000_000_000_000;

/** Scores are maintenance margin / effective collateral x 1000. */
pub const SCORE_SCALE: u64 = 1000;
/** Basis points per score point, used to turn a margin tolerance in basis points into score points. */
pub const BPS_PER_SCORE_POINT: u64 = BPS / SCORE_SCALE;
/** A rescue is refused when the money available would still leave the score at or above this. */
pub const USEFUL_SCORE_LIMIT: u64 = 950;
/** At or above this score a rescue or lock ignores the pacing gap. */
pub const PACING_BYPASS_SCORE: u64 = 900;
/** A sample at or below this score, with no held market closed or reopening, counts toward the safe window. */
pub const SWEEP_PASS_SCORE: u64 = 400;
/** Highest score a sweep may leave; `math::sweep_limits` lowers it to stay below a low trigger. */
pub const SWEEP_POST_SCORE: u64 = 500;
/** With `SWEEP_POST_SCORE`, sets the 50-point band below the post limit that a partial sweep must reach, unless Phoenix lets
less than 1 USDC more move. */
pub const SWEEP_FULL_SCORE: u64 = 450;
/** A sweep must leave the score at least this far below the owner's effective rescue trigger. */
pub const SWEEP_TRIGGER_MARGIN: u64 = 50;
/** Highest a sweep may move beyond what was drawn, absorbing Phoenix's rounding. */
pub const SWEEP_MOVE_TOLERANCE: u64 = USDC;
/** Phoenix must still allow at least this much more to move for a partial sweep to be refused. */
pub const SWEEP_MORE_WITHDRAWABLE: u64 = USDC;
/** When a ledger closes, Phoenix tokens or Jupiter shares worth less than this many USDC atoms are burned, not converted: Ember
and Jupiter refuse amounts that small, and anyone can send such dust to block the close. */
pub const CLOSE_DUST_LIMIT: u64 = 100;
/** Target score of a closed-period lock before the market's liquidation tolerance is taken off. */
pub const LOCK_TARGET_SCORE: u64 = 950;
/** Score the cross account must stay at or below after money moves out of it into a child. */
pub const CROSS_POST_SCORE: u64 = 500;
/** Score points of rounding a rescue post-check allows above its projection. */
pub const POST_CHECK_SLACK: u64 = 5;

/** Least time after a unit's rescue or lock that reached its full amount before its next one, below `PACING_BYPASS_SCORE`. */
pub const RESCUE_PACING_SECS: i64 = 600;
/** Samples further apart than this restart the safe window; keepers sample every 15 minutes and at once when the score crosses
`SWEEP_PASS_SCORE`. */
pub const SAMPLE_GAP_LIMIT_SECS: i64 = 1_200;
/** Score points below Phoenix's cancel tier at which the early trigger starts a rescue. */
pub const EARLY_TRIGGER_GAP: u64 = 25;
/** Extra price band a closed-period lock adds to each leg. */
pub const LOCK_EXTRA_BAND_BPS: u64 = 50;
/** A Pyth price older than this never vetoes a sweep. */
pub const PYTH_MAX_AGE_SECS: i64 = 90;
/** Phoenix's mark must be this much kinder to the position than Pyth for Pyth to veto a sweep. */
pub const PYTH_VETO_BPS: u128 = 100;

/** An armed unit stays armed until its score is more than this far below the arm score, so a score hovering at the arm score
cannot move the money back and forth. */
pub const ARM_RELEASE_BAND: u64 = 50;
/** Arming prepares 0.825 x maintenance margin (1.1 x a rescue from 800 to 500). */
pub const ARM_RESERVE_PER_MILLE: u64 = 825;
/** Parts per thousand, the scale of `ARM_RESERVE_PER_MILLE`. */
pub const PER_MILLE: u64 = 1000;

/** Base keeper tip for an arm, rescue, sweep or lock; a window sweep pays it to the keeper that started the safe window. */
pub const TIP_BASE: u64 = 20_000;
/** A rescue tip adds this share of the amount saved. */
pub const TIP_SAVE_SHARE_BPS: u64 = 25;
/** Cap on the rescue tip's share. */
pub const TIP_SAVE_SHARE_CAP: u64 = USDC;

/** Unliq's share of reserve gains, charged on withdrawal. */
pub const YIELD_FEE_BPS: u64 = 1_000;
/** Unliq's fee on rescued money that comes back. */
pub const SAVE_FEE_BPS: u64 = 50;
pub const BPS: u64 = 10_000;

pub const MAX_ASSETS_PER_UNIT: usize = 8;
pub const MAX_ARENA_ACCOUNTS: usize = 16;

pub const DEFAULT_ARM_SCORE: u16 = 600;
pub const DEFAULT_TRIGGER_SCORE: u16 = 800;
pub const DEFAULT_TARGET_SCORE: u16 = 500;
pub const DEFAULT_LEND_SHARE_BPS: u16 = 8_000;
pub const DEFAULT_SWEEP_WINDOW_SECS: u32 = 3_600;

pub const MIN_ARM_SCORE: u16 = 300;
pub const MIN_TRIGGER_SCORE: u16 = 400;
pub const MAX_TRIGGER_SCORE: u16 = 950;
pub const MIN_TARGET_SCORE: u16 = 200;
pub const MIN_TARGET_GAP: u16 = 100;
pub const MIN_SWEEP_WINDOW_SECS: u32 = 300;
pub const MAX_SWEEP_WINDOW_SECS: u32 = 86_400;
/** Hourly funding intervals a closed-period lock prepares for until the owner sets another number. */
pub const DEFAULT_LOCK_HOURS: u8 = 72;
/** Fewest hourly funding intervals the owner may set for a closed-period lock. */
pub const MIN_LOCK_HOURS: u8 = 24;
/** Most hourly funding intervals the owner may set for a closed-period lock. */
pub const MAX_LOCK_HOURS: u8 = 96;
/** The weekly loss limit counts money that did not come back over this many UTC days, today included. */
pub const LOSS_WINDOW_DAYS: usize = 7;
pub const SECS_PER_DAY: i64 = 86_400;
/** Storm Mode starts pre-arming this long before the owner's event begins. */
pub const STORM_ARM_LEAD_SECS: i64 = 1_800;
pub const MAX_STORM_SECS: i64 = 7 * SECS_PER_DAY;

const _: () = assert!(DEFAULT_TRIGGER_SCORE >= MIN_TRIGGER_SCORE && DEFAULT_TRIGGER_SCORE <= MAX_TRIGGER_SCORE);
const _: () = assert!(DEFAULT_ARM_SCORE >= MIN_ARM_SCORE && DEFAULT_ARM_SCORE <= DEFAULT_TRIGGER_SCORE);
const _: () = assert!(DEFAULT_TARGET_SCORE >= MIN_TARGET_SCORE && DEFAULT_TARGET_SCORE + MIN_TARGET_GAP <= DEFAULT_TRIGGER_SCORE);
const _: () = assert!(DEFAULT_LEND_SHARE_BPS as u64 <= BPS);
const _: () = assert!(DEFAULT_SWEEP_WINDOW_SECS >= MIN_SWEEP_WINDOW_SECS && DEFAULT_SWEEP_WINDOW_SECS <= MAX_SWEEP_WINDOW_SECS);
const _: () = assert!(DEFAULT_LOCK_HOURS >= MIN_LOCK_HOURS && DEFAULT_LOCK_HOURS <= MAX_LOCK_HOURS);

/** Phoenix `GlobalConfig` canonical mint, after its 8-byte discriminant, 32-byte account key and 256-byte authority set. */
pub const PHOENIX_GLOBAL_CANONICAL_MINT_OFFSET: usize = 296;
/** Phoenix `GlobalConfig` global vault address. */
pub const PHOENIX_GLOBAL_VAULT_OFFSET: usize = 328;
/** Phoenix `GlobalConfig` PerpAssetMap address. */
pub const PHOENIX_GLOBAL_PERP_ASSET_MAP_OFFSET: usize = 360;
/** Ember state: USDC (input) mint. */
pub const EMBER_USDC_MINT_OFFSET: usize = 40;
/** Ember state: canonical (output) mint. */
pub const EMBER_CANONICAL_MINT_OFFSET: usize = 72;
/** Account discriminator of Jupiter Lend's `Lending` account. */
pub const LENDING_DISCRIMINATOR: [u8; 8] = [0x87, 0xc7, 0x52, 0x10, 0xf9, 0x83, 0xb6, 0xf1];
/** Smallest `Lending` account Unliq reads. */
pub const LENDING_MIN_LEN: usize = 196;
/** Jupiter Lend `Lending`: asset mint. */
pub const LENDING_MINT_OFFSET: usize = 8;
/** Jupiter Lend `Lending`: jlUSDC mint. */
pub const LENDING_F_TOKEN_MINT_OFFSET: usize = 40;
/** Jupiter Lend `Lending`: u64 token exchange price. */
pub const LENDING_EXCHANGE_PRICE_OFFSET: usize = 115;
/** Jupiter Liquidity: its lockdown status byte (non-zero stops every withdrawal). */
pub const LIQUIDITY_STATUS_OFFSET: usize = 72;
/** Size of a Jupiter Liquidity `UserSupplyPosition` account. */
pub const SUPPLY_POSITION_LEN: usize = 124;
/** `UserSupplyPosition`: the protocol (the `Lending` account) it belongs to. */
pub const SUPPLY_POSITION_PROTOCOL_OFFSET: usize = 8;
/** `UserSupplyPosition`: mint. */
pub const SUPPLY_POSITION_MINT_OFFSET: usize = 40;
/** `UserSupplyPosition`: raw supply. */
pub const SUPPLY_POSITION_AMOUNT_OFFSET: usize = 73;
/** `UserSupplyPosition`: withdrawal limit, the raw supply that must remain. */
pub const SUPPLY_POSITION_LIMIT_OFFSET: usize = 81;
/** `UserSupplyPosition`: the protocol's pause status, its last byte. */
pub const SUPPLY_POSITION_STATUS_OFFSET: usize = 123;
/** Account discriminator of a Pyth receiver `PriceUpdateV2` account. */
pub const PRICE_UPDATE_V2_DISCRIMINATOR: [u8; 8] = [34, 241, 35, 99, 157, 126, 244, 205];
/** `PriceUpdateV2`: the verification level after the discriminator and write authority; it sets the message offset. */
pub const PYTH_LEVEL_OFFSET: usize = 40;
/** Distance from the price to its exponent; the price follows the message's 32-byte feed id. */
pub const PYTH_EXPONENT_FROM_PRICE: usize = 16;
/** Distance from the price to its publish time. */
pub const PYTH_PUBLISH_TIME_FROM_PRICE: usize = 20;
/** Upgradeable loader enum tag of a `ProgramData` account. */
pub const PROGRAM_DATA_TAG: u32 = 3;
/** Smallest `ProgramData` Unliq reads: u32 tag, u64 slot, option flag and upgrade authority. */
pub const PROGRAM_DATA_MIN_LEN: usize = 45;
/** `ProgramData`: the flag that says whether an upgrade authority is set. */
pub const PROGRAM_DATA_AUTHORITY_FLAG_OFFSET: usize = 12;
/** `ProgramData`: the upgrade authority. */
pub const PROGRAM_DATA_AUTHORITY_OFFSET: usize = 13;
/** SPL token account: state byte (1 initialised, 2 frozen). */
pub const TOKEN_ACCOUNT_STATE_OFFSET: usize = 108;
/** State byte of an initialised, unfrozen SPL token account. */
pub const TOKEN_ACCOUNT_INITIALIZED: u8 = 1;
/** Phoenix's quote token uses 6 decimals, the unit Pyth prices are aligned to. */
pub const PHOENIX_QUOTE_DECIMALS: i32 = 6;
