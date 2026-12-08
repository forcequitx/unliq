import {
  MARKETS_RELOAD_MS,
  MARKETS_RETRY_MS,
  LEDGER_ACCOUNTS,
  UNIT_ACCOUNTS,
  armInstruction,
  associatedTokenAddress,
  createAssociatedTokenAccountInstruction,
  createSender,
  decodeLedger,
  decodeUnit,
  effectiveTrigger,
  instantBalance,
  livePerpAssets,
  lockClosedPeriodInstruction,
  loadPhoenixVenue,
  marketLookups,
  multipleAccounts,
  observeInstruction,
  programAccounts,
  readSubaccountRisk,
  readTreasuryUsdc,
  rescueInstruction,
  sendInBatches,
  simulate,
  stormActive,
  sweepInstruction,
  tokenAccountAmount,
  ZERO_ADDRESS,
  type UnliqRpc,
  type KeeperTarget,
  type Ledger,
  type PhoenixVenue,
  type Send,
  type Unit,
} from "@unliq/client";
import { loadSigner, logLine as log, retryStartup } from "@unliq/client/node";
import type { Address, Instruction, KeyPairSigner } from "@solana/kit";
import { writeFileSync } from "node:fs";

import { loadKeeperConfig } from "./config";
import { candidateActions, changesNothing, highestWorkingTarget, sweepOutcome, type ActionKind, type HeldAsset } from "./decide";

/** The keeper's setup; the Phoenix venue part is replaced as a whole on each reload. */
type Context = PhoenixVenue & {
  rpc: UnliqRpc;
  keeper: KeyPairSigner;
  keeperUsdc: Address;
  treasuryUsdc: Address;
  priorityFeeLamports: bigint;
};

/** What one check cycle collects: samples to send together, and whether a unit read or a send failed, or a simulation failed for a
reason other than Unliq's own rules (such as Phoenix refusing an account); each calls for an early reload of the market setup. */
type Cycle = { samples: Instruction[]; venueSuspect: boolean };

/** The action sent and still confirming for a unit ("owner:subaccount"). A cycle sends that unit nothing more, so no cycle waits
on a confirmation and no action goes out twice; only a rescue still goes out while another kind of action confirms. */
const confirming = new Map<string, ActionKind>();
/** The sample batches still being sent; a cycle that ends meanwhile drops its samples, since they would repeat the same units. */
let sampling: Promise<unknown> | null = null;
/** A send failed since the last cycle ended, which the next cycle reports as a reason to reload the market setup. */
let sendFailed = false;

/** Samples sent together in one transaction, so they share one base fee. */
const SAMPLE_BATCH_SIZE = 8;

async function buildAction(context: Context, action: ActionKind, target: KeeperTarget, unit: Unit, assets: HeldAsset[], cycle: Cycle): Promise<Instruction | null> {
  const assetIds = assets.map((asset) => asset.assetId);
  switch (action) {
    case "lock":
      return lockClosedPeriodInstruction(context.markets, target, assetIds);
    case "rescue":
      return rescueInstruction(context.markets, target);
    case "arm":
      return armInstruction(context.markets, target);
    case "observe":
      return observeInstruction(context.markets, target, assetIds);
    case "sweep": {
      /** With no window keeper recorded only a closed-position settle can run, and that settle never reads this account. */
      const windowKeeperUsdc = unit.windowKeeperUsdc === ZERO_ADDRESS ? context.keeperUsdc : unit.windowKeeperUsdc;
      const sweepWith = (targetLeverageBps: bigint) =>
        sweepInstruction(context.markets, target, { treasuryUsdc: context.treasuryUsdc, pythFeed: unit.pythFeed, windowKeeperUsdc, targetLeverageBps });
      /** With no position left the sweep is a settle, which never reads the target leverage, so no search is needed. */
      if (assets.length === 0) return sweepWith(10_000n);
      const best = await highestWorkingTarget(async (targetBps) => {
        const result = await simulate(context.rpc, context.keeper, [await sweepWith(targetBps)], context.priorityFeeLamports, context.markets.programId);
        if (result.ok) return "ok";
        if (result.unliqError !== null) return sweepOutcome(result.unliqError);
        /** A failure outside Unliq's own rules gives the search no direction and may mean a stale market setup. */
        cycle.venueSuspect = true;
        return "fail";
      });
      return best === null ? null : sweepWith(best);
    }
  }
}

/** Whether the last heartbeat write failed, so a path that cannot be written is logged once, not at every write. */
let heartbeatFailing = false;

/** Rewrites the heartbeat file, when one is set, to show the keeper is still moving: once per startup attempt, per check cycle and
per unit checked. A supervisor restarts a keeper whose file goes stale (`deploy/vps/docker-compose.yml`); a failed write is only
logged, once until a write succeeds again. */
function beat(heartbeatPath: string | null) {
  if (!heartbeatPath) return;
  try {
    writeFileSync(heartbeatPath, new Date().toISOString());
    heartbeatFailing = false;
  } catch (error) {
    if (!heartbeatFailing) log(`Could not write the heartbeat file ${heartbeatPath}: ${(error as Error).message}`);
    heartbeatFailing = true;
  }
}

async function main() {
  const config = loadKeeperConfig();
  const alive = () => beat(config.heartbeatPath);
  alive();
  const keeper = await loadSigner(config.signer);
  const sender = createSender(config.rpcUrl, config.wsUrl);
  const venue = await retryStartup("load Phoenix's market setup", () => {
    alive();
    return loadPhoenixVenue(config.rpcUrl, config.programId);
  });
  const keeperUsdc = await associatedTokenAddress(keeper.address, venue.markets.jupiter.usdcMint);

  const treasuryUsdc = await retryStartup("read Unliq's treasury account", () => {
    alive();
    return readTreasuryUsdc(sender.rpc, config.programId);
  });
  await retryStartup("prepare the keeper's USDC account", async () => {
    alive();
    const keeperUsdcAccount = await sender.rpc.getAccountInfo(keeperUsdc, { encoding: "base64" }).send();
    if (keeperUsdcAccount.value) return;
    log(`Creating the keeper's USDC account ${keeperUsdc}`);
    await sender.send(keeper, [createAssociatedTokenAccountInstruction(keeper, keeperUsdc, keeper.address, venue.markets.jupiter.usdcMint)], config.priorityFeeLamports);
  });
  let context: Context = { ...venue, rpc: sender.rpc, keeper, keeperUsdc, treasuryUsdc, priorityFeeLamports: config.priorityFeeLamports };
  let loadedAt = Date.now();
  let loadTriedAt = loadedAt;
  /** The reload in progress; checks keep running on the last copy meanwhile, so a slow load never delays a rescue. */
  let reload: Promise<void> | null = null;
  log(`Keeper ${keeper.address} is watching program ${config.programId}`);

  const send: Send = (instructions, priorityFeeLamports) => sender.send(keeper, instructions, priorityFeeLamports);
  for (;;) {
    alive();
    let venueSuspect = true;
    try {
      venueSuspect = await checkUnits(context, send, alive);
    } catch (error) {
      log(`Check cycle failed and will run again: ${(error as Error).message}`);
    }
    /** A reload starts at most once per `MARKETS_RETRY_MS`: when the setup is due, or sooner after a failed cycle, unit read or
    send, or a simulation failing for a reason other than Unliq's rules. */
    const now = Date.now();
    if (!reload && now - loadTriedAt >= MARKETS_RETRY_MS && (venueSuspect || now - loadedAt >= MARKETS_RELOAD_MS)) {
      loadTriedAt = now;
      reload = loadPhoenixVenue(config.rpcUrl, config.programId)
        .then(
          (venue) => {
            context = { ...context, ...venue };
            loadedAt = Date.now();
          },
          (error: unknown) => log(`Reloading Phoenix's market setup failed; the last copy stays in use: ${(error as Error).message}`),
        )
        .finally(() => {
          reload = null;
        });
    }
    await new Promise((resolve) => setTimeout(resolve, config.intervalMs));
  }
}

/** One unit's reading for this cycle and the actions it may take, in the order `candidateActions` ranks them. */
type UnitPlan = { ledger: Ledger; unit: Unit; target: KeeperTarget; assets: HeldAsset[]; score: bigint | null; actions: ActionKind[] };

/** A lock or sweep that failed its simulation, and an arm for an armed unit that holds positions (sent, refused, or found to
change nothing), is not tried again for 5 minutes unless the unit's drawn money changes, so it does not cost a simulation or a
log line every cycle. Rescues and first arms never wait. */
const REFUSAL_BACKOFF_MS = 5 * 60_000;
const refusals = new Map<string, { until: number; drawn: bigint }>();

/** Tries `actions` for `plan`'s unit in order and sends the first that simulates successfully; a sample is queued in the cycle
instead. The send confirms in the background (`confirming`), so the scan never waits on it. Returns whether the unit's turn is
over: an action was sent or queued, or an earlier send is still confirming. */
async function runFirstAction(context: Context, plan: UnitPlan, actions: readonly ActionKind[], cycle: Cycle, send: Send): Promise<boolean> {
  const { ledger, unit, target, assets } = plan;
  const unitKey = `${ledger.owner}:${unit.subaccount}`;
  for (const action of actions) {
    const inFlight = confirming.get(unitKey);
    if (inFlight && (inFlight === "rescue" || action !== "rescue")) return true;
    const backedOff = action === "lock" || action === "sweep" || (action === "arm" && unit.armedNeed > 0n && assets.length > 0);
    const backoffKey = backedOff ? `${unitKey}:${action}` : null;
    const held = backoffKey ? refusals.get(backoffKey) : undefined;
    if (held && held.until > Date.now() && held.drawn === unit.drawn) continue;
    const refuse = () => backoffKey && refusals.set(backoffKey, { until: Date.now() + REFUSAL_BACKOFF_MS, drawn: unit.drawn });
    const instruction = await buildAction(context, action, target, unit, assets, cycle);
    if (!instruction) {
      if (action === "sweep") refuse();
      continue;
    }
    if (action === "observe") {
      cycle.samples.push(instruction);
      return true;
    }
    const simulation = await simulate(context.rpc, context.keeper, [instruction], context.priorityFeeLamports, context.markets.programId);
    if (!simulation.ok) {
      log(`Skipped ${action} for owner ${ledger.owner}, subaccount ${unit.subaccount}: ${simulation.reason}`);
      if (simulation.unliqError === null) cycle.venueSuspect = true;
      refuse();
      continue;
    }
    /** Only an armed unit's arm is judged this way: a first arm is always sent, so a cut-off simulation log can never hold one back. */
    if (unit.armedNeed > 0n && changesNothing(action, simulation.events)) {
      refuse();
      continue;
    }
    if (action === "arm") refuse();
    else if (backoffKey) refusals.delete(backoffKey);
    const what = `${action} for owner ${ledger.owner}, subaccount ${unit.subaccount} at score ${plan.score ?? "unknown"}`;
    confirming.set(unitKey, action);
    void send([instruction], context.priorityFeeLamports)
      .then(
        (signature) => log(`Sent ${what}: ${signature}`),
        (error: unknown) => {
          sendFailed = true;
          log(`Sending ${what} failed; a later cycle retries it if still needed: ${(error as Error).message}`);
        },
      )
      .finally(() => {
        if (confirming.get(unitKey) === action) confirming.delete(unitKey);
      });
    return true;
  }
  return false;
}

/** One check cycle, at most one action per unit. A unit that needs a rescue gets it as soon as it is read; every other action
waits until all units are read, so no rescue waits behind another unit's sweep search. `alive` is called before each unit's read
and each unit's actions, so a long cycle still shows progress. Returns whether to reload the market setup. */
async function checkUnits(context: Context, send: Send, alive: () => void): Promise<boolean> {
  const programId = context.markets.programId;
  const [live, ledgerAccounts, unitAccounts] = await Promise.all([
    livePerpAssets(context.rpc, context.markets.phoenix.perpAssetMap),
    programAccounts(context.rpc, programId, LEDGER_ACCOUNTS),
    programAccounts(context.rpc, programId, UNIT_ACCOUNTS),
  ]);
  const lookup = marketLookups(context.perps, live);
  const ledgers = new Map<string, Ledger>(ledgerAccounts.map((account) => [account.address, decodeLedger(account.data)]));
  const units = unitAccounts.map((account) => decodeUnit(account.data));
  /** One batched read gives each reserve's guard USDC (its instant tier, so armed units can be topped up) and each unit's trader. */
  const ledgerList = [...ledgers];
  const read = await multipleAccounts(context.rpc, [...ledgerList.map(([, ledger]) => ledger.guardUsdc), ...units.map((unit) => unit.trader)]);
  const instants = new Map(ledgerList.map(([address, ledger], index) => [address, instantBalance(ledger, read[index] ? tokenAccountAmount(read[index]!.data) : 0n)]));
  const cycle: Cycle = { samples: [], venueSuspect: sendFailed };
  sendFailed = false;
  for (const [key, refusal] of refusals) if (refusal.until <= Date.now()) refusals.delete(key);
  const deferred: UnitPlan[] = [];
  const failed = (plan: { ledger: Ledger; unit: Unit }, error: unknown) => {
    cycle.venueSuspect = true;
    log(`Check failed for owner ${plan.ledger.owner}, subaccount ${plan.unit.subaccount}; the next cycle retries it: ${(error as Error).message}`);
  };

  for (const [index, unit] of units.entries()) {
    const ledger = ledgers.get(unit.ledger);
    if (!ledger) continue;
    alive();
    try {
      /** The keeper needs the score and held assets, not liquidation prices, so it skips their simulations. */
      const risk = await readSubaccountRisk(context.phoenix, context.rpc, unit.trader, lookup, read[ledgerList.length + index]?.data ?? null, false);
      if (!risk.exists) continue;
      const assets: HeldAsset[] = risk.positions.map((position) => ({ assetId: position.assetId, afterHours: position.afterHours, reopen: position.reopen }));
      const target: KeeperTarget = { keeper: context.keeper, keeperUsdc: context.keeperUsdc, owner: ledger.owner, subaccount: unit.subaccount };
      const trigger = effectiveTrigger(ledger, risk.maintenance, risk.cancelMargin);
      /** Read per unit, after its risk read, so a long cycle never judges pacing or a window by its start time. */
      const nowSecs = Math.floor(Date.now() / 1000);
      const storm = stormActive(ledger, nowSecs);
      const plan: UnitPlan = { ledger, unit, target, assets, score: risk.score, actions: candidateActions({ ledger, unit, score: risk.score, trigger, storm, assets, nowSecs, instant: instants.get(unit.ledger) ?? 0n }) };
      if (plan.actions.includes("rescue") && (await runFirstAction(context, plan, ["rescue"], cycle, send))) continue;
      deferred.push({ ...plan, actions: plan.actions.filter((action) => action !== "rescue") });
    } catch (error) {
      failed({ ledger, unit }, error);
    }
  }
  for (const plan of deferred) {
    alive();
    try {
      await runFirstAction(context, plan, plan.actions, cycle, send);
    } catch (error) {
      failed(plan, error);
    }
  }
  /** A sample is never urgent, so samples go out with no priority fee, in the background; while a batch is still being sent, this
  cycle's samples are dropped, since they repeat it and the next cycle proposes any still due. */
  if (!sampling && cycle.samples.length > 0) {
    const options = { programId, batchSize: SAMPLE_BATCH_SIZE, priorityFeeLamports: 0n, label: "observe", log };
    sampling = sendInBatches(context.rpc, context.keeper, send, cycle.samples.map((sample) => [sample]), options)
      .catch((error: unknown) => log(`Sending samples failed; the next cycle retries them: ${(error as Error).message}`))
      .finally(() => {
        sampling = null;
      });
  }
  return cycle.venueSuspect;
}

main().catch((error) => {
  log(`Keeper stopped: ${(error as Error).message}`);
  process.exit(1);
});
