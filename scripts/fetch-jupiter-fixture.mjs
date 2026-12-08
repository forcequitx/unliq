/** Snapshots Jupiter Lend's USDC market from mainnet for the program tests into tests/fixtures/jupiter-lend-usdc.json
and tests/fixtures/programs/*.so. Usage: npm run fetch:fixture (UNLIQ_FIXTURE_RPC_URL overrides the public mainnet endpoint). */

import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { BASE58_ALPHABET, REPOSITORY_DIR } from "./solana-toolchain.mjs";

const RPC_URL = process.env.UNLIQ_FIXTURE_RPC_URL || "https://api.mainnet-beta.solana.com";
const FIXTURES = join(REPOSITORY_DIR, "tests", "fixtures");

const LENDING_PROGRAM = "jup3YeL8QhtSx1e253b2FDvsMNC87fDrgQZivbrndc9";
const LIQUIDITY_PROGRAM = "jupeiUmn818Jg1ekPURTpr4mFo29p46vygyykFJ3wZC";

/** Jupiter Lend USDC accounts, in the order of Jupiter's Earn CPI guide (derived with @jup-ag/lend getWithdrawContext). */
const USDC_MARKET = {
  usdcMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  lendingAdmin: "5nmGjA4s7ATzpBQXC5RNceRpaJ7pYw2wKsNBWyuSAZV6",
  lending: "2vVYHYM8VYnvZqQWpTJSj8o8DBf1wM8pVs3bsTgYZiqJ",
  fTokenMint: "9BEcn9aPEmhSPbPQeFGjidRiEKki46fVQDyPpSQXPA2D",
  supplyTokenReserves: "94vK29npVbyRHXH63rRcTiSr26SFhrQTzbpNJuhQEDu",
  supplyPosition: "Hf9gtkM4dpVBahVSzEXSVCAPpKzBsBcns3s8As3z77oF",
  rateModel: "5pjzT5dFTsXcwixoab1QDLvZQvpYJxJeBphkyfHGn688",
  vault: "BmkUoKMFYBxNSzWXyUjyMJjMAaVz4d8ZnxwwmhDCUXFB",
  claimAccount: "HN1r4VfkDn53xQQfeGDYrNuDKFdemAhZsHYRwBrFhsW",
  liquidity: "7s1da8DduuBFqGra5bJBjpnvL5E9mGzCuMk1Qkh4or2Z",
  rewardsRateModel: "5xSPBiD3TibamAnwHDhZABdB4z4F9dcj5PnbteroBTTd",
};

async function rpc(method, params) {
  const response = await fetch(RPC_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) {
    throw new Error(`${method} failed with HTTP ${response.status}`);
  }
  const body = await response.json();
  if (body.error) {
    throw new Error(`${method} failed: ${body.error.message}`);
  }
  return body.result;
}

/** A ProgramData address in base58, encoded here since the repository root has no npm dependencies. */
function base58(bytes) {
  let value = 0n;
  for (const byte of bytes) value = value * 256n + BigInt(byte);
  let text = "";
  while (value > 0n) {
    text = BASE58_ALPHABET[Number(value % 58n)] + text;
    value /= 58n;
  }
  for (const byte of bytes) {
    if (byte !== 0) break;
    text = "1" + text;
  }
  return text;
}

/** Saves the market accounts and both programs' ELF. A program account holds a 4-byte tag then its ProgramData address;
ProgramData holds a 45-byte header then the ELF. */
async function main() {
  const marketAccounts = Object.values(USDC_MARKET);
  const programs = [LENDING_PROGRAM, LIQUIDITY_PROGRAM];
  const snapshot = await rpc("getMultipleAccounts", [[...marketAccounts, ...programs], { encoding: "base64" }]);
  const accounts = {};
  marketAccounts.forEach((key, index) => {
    const account = snapshot.value[index];
    if (!account) throw new Error(`missing account ${key}`);
    accounts[key] = { owner: account.owner, lamports: account.lamports, data: account.data[0] };
  });
  const programDataAddresses = programs.map((program, index) => {
    const account = snapshot.value[marketAccounts.length + index];
    if (!account?.executable) throw new Error(`missing program ${program}`);
    return base58(Buffer.from(account.data[0], "base64").subarray(4, 36));
  });
  const programDataAccounts = await rpc("getMultipleAccounts", [programDataAddresses, { encoding: "base64" }]);
  /** Every read is checked before anything is written, so a failed read leaves the saved fixture as it was. */
  const elfs = programs.map((program, index) => {
    const account = programDataAccounts.value[index];
    if (!account) throw new Error(`missing program data for ${program}`);
    return Buffer.from(account.data[0], "base64").subarray(45);
  });

  await mkdir(join(FIXTURES, "programs"), { recursive: true });
  for (const [index, program] of programs.entries()) await writeFile(join(FIXTURES, "programs", `${program}.so`), elfs[index]);
  const fixture = { slot: snapshot.context.slot, market: USDC_MARKET, programs: { lending: LENDING_PROGRAM, liquidity: LIQUIDITY_PROGRAM }, accounts };
  await writeFile(join(FIXTURES, "jupiter-lend-usdc.json"), JSON.stringify(fixture, null, 1));
  console.log(`Saved Jupiter Lend USDC snapshot at slot ${snapshot.context.slot}`);
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
