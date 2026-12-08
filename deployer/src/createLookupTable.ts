/** Deployer command, run once after `init-config`: creates Unliq's address lookup table, owned by the upgrade authority (see
`loadAuthority`), and writes its address to UNLIQ_LOOKUP_TABLE and the app's NEXT_PUBLIC_UNLIQ_LOOKUP_TABLE (scripts/sync-env.mjs). */

import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { fetchMaybeAddressLookupTable, getCreateLookupTableInstructionAsync, getExtendLookupTableInstruction } from "@solana-program/address-lookup-table";
import type { Address, Instruction, TransactionSigner } from "@solana/kit";
import { createSender, loadPhoenixVenue, lookupTableAddresses, readTreasuryUsdc } from "@unliq/client";
import { loadAuthority, loadDeployerConfig } from "./config";

const SYNC_ENV_SCRIPT = fileURLToPath(new URL("../../scripts/sync-env.mjs", import.meta.url));

/** Creates and fills Unliq's lookup table in one transaction, so it is never half-filled. The authority keeps control of the
table, so it can deactivate and close it at shutdown and recover its rent. */
async function lookupTableInstructions(authority: TransactionSigner, recentSlot: bigint, addresses: Address[]): Promise<{ table: Address; instructions: Instruction[] }> {
  const create = await getCreateLookupTableInstructionAsync({ authority, payer: authority, recentSlot });
  const table = create.accounts[0].address;
  return { table, instructions: [create, getExtendLookupTableInstruction({ address: table, authority, payer: authority, addresses })] };
}

async function main() {
  const config = loadDeployerConfig();
  const authority = await loadAuthority(config);
  const sender = createSender(config.rpcUrl, config.wsUrl);
  /** Shutdown closes only the table in UNLIQ_LOOKUP_TABLE, so a second table's rent would have no close path. */
  if (config.lookupTable && (await fetchMaybeAddressLookupTable(sender.rpc, config.lookupTable)).exists) {
    throw new Error(`UNLIQ_LOOKUP_TABLE in deployer/.env already holds lookup table ${config.lookupTable}; the program needs only one.`);
  }
  const { markets } = await loadPhoenixVenue(config.rpcUrl, config.programId);
  const addresses = await lookupTableAddresses(markets, await readTreasuryUsdc(sender.rpc, config.programId));
  const recentSlot = await sender.rpc.getSlot({ commitment: "finalized" }).send();
  const { table, instructions } = await lookupTableInstructions(authority, recentSlot, addresses);
  /** Printed before sending, so a confirmation timeout never hides the address of a table that did land. */
  console.log(`Creating lookup table ${table}`);
  const signature = await sender.send(authority, instructions, config.priorityFeeLamports);
  console.log(`Lookup table ${table} holds ${addresses.length} addresses (${signature}).`);
  /** The root script writes it into deployer/.env and copies it to the app, so the env-file logic lives in one place. */
  const synced = spawnSync(process.execPath, [SYNC_ENV_SCRIPT, `UNLIQ_LOOKUP_TABLE=${table}`], { stdio: "inherit" });
  if (synced.status !== 0) {
    console.error(`The table was created, but the settings files were not updated. Set UNLIQ_LOOKUP_TABLE=${table} in deployer/.env, then run npm run sync-env.`);
    process.exit(1);
  }
  process.exit(0);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
