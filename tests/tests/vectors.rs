/*! Writes tests/fixtures/instruction-vectors.json: every instruction's accounts and data, the lookup-table address order, and sample Ledger, Unit and Event bytes, for the TypeScript parity test. */

use unliq::constants::USDC;
use unliq::instructions::tag;
use unliq_tests::client::{JupiterMarket, KeeperTarget, PhoenixMarket, Policy, Unliq, asset_payload, policy};
use serde_json::{Value, json};
use solana_instruction::{AccountMeta, Instruction};
use solana_pubkey::Pubkey;

fn fixed(seed: u8) -> Pubkey {
    Pubkey::new_from_array([seed; 32])
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn encode(name: &str, instruction: &Instruction) -> Value {
    json!({
        "name": name,
        "programId": instruction.program_id.to_string(),
        "data": hex(&instruction.data),
        "accounts": instruction.accounts.iter().map(|meta| json!({
            "pubkey": meta.pubkey.to_string(),
            "isSigner": meta.is_signer,
            "isWritable": meta.is_writable,
        })).collect::<Vec<_>>(),
    })
}

#[test]
fn writes_instruction_vectors_for_the_typescript_parity_test() {
    let unliq = Unliq {
        program_id: fixed(1),
        jupiter: JupiterMarket {
            usdc_mint: fixed(2),
            lending_admin: fixed(3),
            lending: fixed(4),
            f_token_mint: fixed(5),
            supply_token_reserves: fixed(6),
            supply_position: fixed(7),
            rate_model: fixed(8),
            vault: fixed(9),
            claim_account: fixed(10),
            liquidity: fixed(11),
            rewards_rate_model: fixed(12),
        },
        phoenix: PhoenixMarket {
            canonical_mint: fixed(13),
            global_vault: fixed(14),
            perp_asset_map: fixed(15),
            withdraw_queue: fixed(19),
            global_trader_index: vec![fixed(16), fixed(17)],
            active_trader_buffer: vec![fixed(18)],
        },
    };
    let owner = fixed(20);
    let owner_usdc = fixed(21);
    let treasury = fixed(22);
    let keeper = fixed(23);
    let keeper_usdc = fixed(24);
    let target = KeeperTarget { keeper, keeper_usdc, owner, subaccount: 1 };
    let pyth = fixed(25);
    let sweep_extras = vec![
        AccountMeta::new_readonly(unliq.config(), false),
        AccountMeta::new(treasury, false),
        AccountMeta::new_readonly(pyth, false),
        AccountMeta::new(fixed(26), false),
        unliq.cross_unit_meta(&owner),
    ];
    let sweep_payload = 140_000u64.to_le_bytes().to_vec();

    let vectors = vec![
        encode("initConfig", &unliq.init_config(&owner, &treasury)),
        encode("initLedger", &unliq.init_ledger(&owner)),
        encode("deposit", &unliq.deposit(&owner, &owner_usdc, &treasury, 600 * USDC, USDC)),
        encode("relend", &unliq.relend_instruction(&owner, 10 * USDC)),
        encode("createPhoenixTokenAccount", &unliq.relend_instructions(&owner, 10 * USDC)[0]),
        encode("withdraw", &unliq.withdraw(&owner, &owner_usdc, &treasury, 90 * USDC, 5 * USDC)),
        encode("setUnit", &unliq.set_unit(&owner, 1, 450 * USDC, 100 * USDC, Some((pyth, 7)))),
        encode(
            "setPolicy",
            &unliq.set_policy(
                &owner,
                &Policy {
                    early_trigger: 1,
                    lock_hours: 48,
                    cross_allowance: 250 * USDC,
                    weekly_limit: 400 * USDC,
                    storm_start_ts: 1_900_000_000,
                    storm_end_ts: 1_900_007_200,
                    ..policy(600, 800, 500, 8_000, 3_600)
                },
            ),
        ),
        encode("closeUnit", &unliq.close_unit(&owner, 1)),
        encode("closeUnitByAuthority", &unliq.close_unit_by(&keeper, &owner, 1)),
        encode("closeLedger", &unliq.close_ledger(&keeper, &owner, &owner_usdc, &treasury)),
        encode("closeConfig", &unliq.close_config(&owner, true)),
        encode("arm", &unliq.keeper_instruction(tag::ARM, &target, vec![], vec![])),
        encode("rescue", &unliq.keeper_instruction(tag::RESCUE, &target, vec![unliq.cross_unit_meta(&owner)], vec![])),
        encode("observe", &unliq.observe(&keeper, &keeper_usdc, &owner, 1, &[0, 7])),
        encode("sweep", &unliq.keeper_instruction(tag::SWEEP, &target, sweep_extras, sweep_payload)),
        encode("lockClosedPeriod", &unliq.keeper_instruction(tag::LOCK_CLOSED_PERIOD, &target, vec![unliq.cross_unit_meta(&owner)], asset_payload(&[0]))),
        encode("createPermission", &unliq.create_permission(&owner)),
        encode("grantPermission", &unliq.set_permission(&owner, unliq_tests::PHOENIX_DEPOSIT_PERMISSION | unliq_tests::PHOENIX_POSITION_AUTHORITY_PERMISSION, 1_900_000_000, Some(500))),
        encode("revokePermission", &unliq.set_permission(&owner, 0, 1_800_000_000, None)),
    ];
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("fixtures/instruction-vectors.json");
    let layouts = json!({
        "ledger": hex(bytemuck::bytes_of(&sample_ledger())),
        "unit": hex(bytemuck::bytes_of(&sample_unit())),
        "event": hex(bytemuck::bytes_of(&sample_event())),
    });
    let lookup_table: Vec<String> = unliq.lookup_table_addresses(&treasury).iter().map(Pubkey::to_string).collect();
    let fixture = json!({ "vectors": vectors, "lookupTable": lookup_table, "layouts": layouts });
    std::fs::write(&path, serde_json::to_string_pretty(&fixture).unwrap()).unwrap();
}

fn sample_ledger() -> unliq::state::Ledger {
    use unliq::state::AccountType;
    let mut ledger: unliq::state::Ledger = bytemuck::Zeroable::zeroed();
    ledger.stamp();
    ledger.owner = [20; 32];
    ledger.guard = [21; 32];
    ledger.permission = [22; 32];
    ledger.cross_trader = [23; 32];
    ledger.usdc_mint = [2; 32];
    ledger.f_token_mint = [5; 32];
    ledger.canonical_mint = [13; 32];
    ledger.lending = [4; 32];
    ledger.guard_usdc = [24; 32];
    ledger.guard_jl = [25; 32];
    ledger.guard_canonical = [26; 32];
    (ledger.principal, ledger.escrow, ledger.on_venue, ledger.drawn_total) = (1, 2, 3, 4);
    (ledger.unused_pins_total, ledger.armed_need_total, ledger.fees_owed, ledger.rescues, ledger.saved_total) = (6, 7, 8, 9, 10);
    (ledger.arm_score, ledger.trigger_score, ledger.target_score) = (600, 800, 500);
    (ledger.lend_share_bps, ledger.sweep_window_secs, ledger.guard_bump) = (8_000, 3_600, 253);
    (ledger.cross_allowance, ledger.cross_in_use, ledger.early_trigger, ledger.lock_hours) = (11, 12, 1, 48);
    (ledger.weekly_limit, ledger.storm_start_ts, ledger.storm_end_ts, ledger.loss_last_day) = (13, 14, 15, 16);
    ledger.loss_by_day = [17, 18, 19, 20, 21, 22, 23];
    ledger.unit_count = 3;
    ledger
}

fn sample_unit() -> unliq::state::Unit {
    use unliq::state::AccountType;
    let mut unit: unliq::state::Unit = bytemuck::Zeroable::zeroed();
    unit.stamp();
    unit.owner = [20; 32];
    unit.ledger = [27; 32];
    unit.trader = [28; 32];
    unit.pyth_feed = [29; 32];
    unit.window_keeper_usdc = [30; 32];
    (unit.cap, unit.pin, unit.drawn, unit.armed_need, unit.allowance_in_use) = (450, 100, 155, 12, 30);
    (unit.last_rescue_ts, unit.window_start_ts, unit.last_sample_ts) = (1_000, 2_000, 3_000);
    unit.pyth_asset_id = 7;
    unit.subaccount = 1;
    unit.collateral_before = 640;
    unit
}

fn sample_event() -> unliq::events::Event {
    unliq::events::Event {
        owner: [20; 32],
        amount: 155,
        secondary: 1,
        tertiary: 2,
        tip: 3,
        score_before: 824,
        score_after: 499,
        subaccount: 1,
        kind: unliq::events::EVENT_RESCUE,
        _padding: [0; 6],
    }
}
