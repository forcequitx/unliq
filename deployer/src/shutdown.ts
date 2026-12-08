/** Deployer command, run before closing the program: closes every unit and ledger, sending each owner's money and rent back to
that owner, then the lookup table and the config, whose rent goes to the upgrade authority (see `loadAuthority`). Re-running
continues where it stopped; `--force` closes the table and config even when some ledger could not close. */

import {
  LEDGER_ACCOUNTS,
  UNIT_ACCOUNTS,
  associatedTokenAddress,
  closeConfigInstruction,
  closeLedgerInstruction,
  closeUnitInstruction,
  configAddress,
  createSender,
  decodeLedger,
  decodeUnit,
  loadPhoenixVenue,
  programAccounts,
  readTreasuryUsdc,
  sendInBatches,
  simulate,
  type Send,
  type UnliqMarkets,
  type UnliqRpc,
} from "@unliq/client";
import { fetchMaybeAddressLookupTable, getCloseLookupTableInstruction, getDeactivateLookupTableInstruction } from "@solana-program/address-lookup-table";
import type { Address, Instruction, KeyPairSigner } from "@solana/kit";
import { logLine as log } from "@unliq/client/node";

import { loadAuthority, loadDeployerConfig, type DeployerConfig } from "./config";

/** Closes sent together in one transaction: unit closes are small, and each ledger close carries the 15-account Jupiter block. */
const UNIT_BATCH_SIZE = 8;
const LEDGER_BATCH_SIZE = 2;
/** A deactivated lookup table closes about 513 slots (a few minutes) later; the command retries the close until then. */
const TABLE_CLOSE_POLL_MS = 30_000;
const TABLE_CLOSE_LIMIT_MS = 15 * 60_000;
/** `deactivationSlot` of a lookup table that has not been deactivated (`u64::MAX`). */
const ACTIVE_TABLE_SLOT = 2n ** 64n - 1n;

async function main() {
  const force = process.argv.includes("--force");
  const config = loadDeployerConfig();
  const authority = await loadAuthority(config);
  const sender = createSender(config.rpcUrl, config.wsUrl);
  const rpc = sender.rpc;
  const send: Send = (instructions, priorityFeeLamports) => sender.send(authority, instructions, priorityFeeLamports);
  const { markets } = await loadPhoenixVenue(config.rpcUrl, config.programId);
  /** A ledger close needs the config, so after a forced config close only units and the lookup table can still close. */
  const configOpen = (await rpc.getAccountInfo(await configAddress(config.programId), { encoding: "base64" }).send()).value !== null;
  await closeUnits(rpc, authority, send, markets, config);
  if (configOpen) await closeLedgers(rpc, authority, send, markets, config, force);
  else log("The config is already closed, so no ledger can close any more");

  if (config.lookupTable) await closeLookupTable(rpc, authority, send, config.lookupTable, config);
  else log("UNLIQ_LOOKUP_TABLE is not set in deployer/.env, so the lookup table stays open");

  if (configOpen) log(`Closed the config: ${await send([await closeConfigInstruction(markets, authority, force)], config.priorityFeeLamports)}`);
  log(`Shutdown finished: the config ${config.lookupTable ? "and the lookup table are" : "is"} closed. Next, run npm run close:program`);
  process.exit(0);
}

const batchOptions = (config: DeployerConfig, label: string, batchSize: number) => ({ programId: config.programId, batchSize, priorityFeeLamports: config.priorityFeeLamports, label, log });

/** Closes every unit, with its rent going to its owner. */
async function closeUnits(rpc: UnliqRpc, authority: KeyPairSigner, send: Send, markets: UnliqMarkets, config: DeployerConfig) {
  const units = (await programAccounts(rpc, config.programId, UNIT_ACCOUNTS)).map((account) => decodeUnit(account.data));
  const unitCloses = await Promise.all(units.map(async (unit) => [await closeUnitInstruction(markets, unit.owner, unit.subaccount, authority)]));
  log(`Protected accounts (units) to close: ${units.length}`);
  await sendInBatches(rpc, authority, send, unitCloses, batchOptions(config, "close_unit", UNIT_BATCH_SIZE));
}

/** Closes every ledger with its owner's money and rent going to that owner; exits unless everything closed or `force` is set. */
async function closeLedgers(rpc: UnliqRpc, authority: KeyPairSigner, send: Send, markets: UnliqMarkets, config: DeployerConfig, force: boolean) {
  const treasuryUsdc = await readTreasuryUsdc(rpc, config.programId);
  const ledgers = (await programAccounts(rpc, config.programId, LEDGER_ACCOUNTS)).map((account) => decodeLedger(account.data));
  const ledgerCloses: Instruction[][] = [];
  for (const ledger of ledgers) {
    /** A missing owner USDC account is created by `close_ledger` itself and repaid from the ledger's rent. */
    const ownerUsdc = await associatedTokenAddress(ledger.owner, ledger.usdcMint);
    ledgerCloses.push([await closeLedgerInstruction(markets, { authority, owner: ledger.owner, ownerUsdc, treasuryUsdc })]);
  }
  log(`Reserves (ledgers) to close, each returning its money and rent to its owner: ${ledgers.length}`);
  await sendInBatches(rpc, authority, send, ledgerCloses, batchOptions(config, "close_ledger", LEDGER_BATCH_SIZE));

  const unitsLeft = (await programAccounts(rpc, config.programId, UNIT_ACCOUNTS)).length;
  const ledgersLeft = (await programAccounts(rpc, config.programId, LEDGER_ACCOUNTS)).length;
  if (unitsLeft + ledgersLeft > 0 && !force) {
    log(`Still open: ${unitsLeft} units and ${ledgersLeft} ledgers. Run shutdown again, or add -- --force to recover your rent anyway`);
    process.exit(1);
  }
  if (unitsLeft + ledgersLeft > 0) {
    log(`Continuing because of --force: ${unitsLeft} units and ${ledgersLeft} ledgers stay open, and their owners' accounts stay locked once the program closes`);
  }
}

/** Deactivates the lookup table, then retries closing it until its cooldown has passed, with the rent going to the authority. */
async function closeLookupTable(rpc: UnliqRpc, authority: KeyPairSigner, send: Send, table: Address, config: DeployerConfig) {
  const { priorityFeeLamports, programId } = config;
  const account = await fetchMaybeAddressLookupTable(rpc, table);
  if (!account.exists) {
    log("The lookup table is already closed");
    return;
  }
  if (account.data.deactivationSlot === ACTIVE_TABLE_SLOT) {
    log(`Deactivated the lookup table: ${await send([getDeactivateLookupTableInstruction({ address: table, authority })], priorityFeeLamports)}`);
  }
  const close = getCloseLookupTableInstruction({ address: table, authority, recipient: authority.address });
  const deadline = Date.now() + TABLE_CLOSE_LIMIT_MS;
  for (;;) {
    const simulation = await simulate(rpc, authority, [close], priorityFeeLamports, programId);
    if (simulation.ok) {
      log(`Closed the lookup table: ${await send([close], priorityFeeLamports)}`);
      return;
    }
    if (Date.now() > deadline) throw new Error(`The lookup table ${table} could not be closed: ${simulation.reason}`);
    log("Waiting for the lookup table's deactivation cooldown (a few minutes)");
    await new Promise((resolve) => setTimeout(resolve, TABLE_CLOSE_POLL_MS));
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
