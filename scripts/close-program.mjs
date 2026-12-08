/** Closes the program and any leftover upload buffers, sending their rent to the upgrade authority; `-- --buffers` closes only
the buffers. The program close refuses while the config account exists, so run `npm run shutdown --workspace deployer` first;
a closed program address can never be deployed again. Usage: npm run close:program [-- --buffers] */

import { capture, confirm, deployerSettings, fail, programAddress, requireDocker, startStatus, startToolchain } from "./solana-toolchain.mjs";

const buffersOnly = process.argv.includes("--buffers");
const { rpcUrl, programIdSetting, authority: authorityKey } = deployerSettings();
requireDocker();

console.log("Starting the Solana toolchain in Docker.");
const toolchain = startToolchain({ authority: authorityKey, env: { SOLANA_RPC_URL: rpcUrl } });
const keyFile = toolchain.keyFile;
const authority = capture(toolchain, `solana address -k ${keyFile}`, "The authority key (AUTHORITY_KEYPAIR_PATH or AUTHORITY_PRIVATE_KEY) is not a valid Solana keypair.");
const status = startStatus();

/** Runs one closing `command` under the status line `stage`, then prints what the CLI answered; returns whether it succeeded. */
async function close(stage, command, finished) {
  status.set(stage);
  const result = await toolchain.runAsync(command);
  if (result.ok) status.done(finished);
  else status.clear();
  if (result.output) console.log(result.output);
  return result.ok;
}

/** Closes every upload buffer the authority owns, returning their rent to it. */
function closeBuffers() {
  return close(`Closing any upload buffers of ${authority}`, `solana program close --buffers --keypair ${keyFile} --recipient ${authority} --url "$SOLANA_RPC_URL"`, `Upload buffers closed; their rent went back to ${authority}`);
}

if (buffersOnly) {
  const closed = await closeBuffers();
  toolchain.stop();
  process.exit(closed ? 0 : 1);
}

const programId = programAddress(toolchain, programIdSetting);
const config = capture(toolchain, `solana find-program-derived-address ${programId} string:config | cut -d" " -f1`, "Could not derive the config address.");
status.set("Checking that the config account is closed");
/** Only the exact not-found answer counts as closed; a network error prints "AccountNotFound" too, with more text after it. */
const lookup = await toolchain.runAsync(`solana account ${config} --url "$SOLANA_RPC_URL"`);
status.clear();
if (lookup.ok) {
  toolchain.stop();
  fail(`The config account ${config} still exists; run npm run shutdown --workspace deployer first.`);
}
if (lookup.output !== `Error: AccountNotFound: pubkey=${config}`) {
  toolchain.stop();
  fail(`Could not confirm that the config account ${config} is closed; nothing was changed. Try again.\n${lookup.output}`);
}

console.log(`Program ${programId} will be closed for good; its rent goes to ${authority}.`);
if (!(await confirm("Close the program now?"))) {
  toolchain.stop();
  fail("Close cancelled; nothing was changed.");
}
/** The Solana CLI closes a program only with --bypass-warning, since a closed program address can never be reused. */
const closed = await close(`Closing program ${programId}`, `solana program close ${programId} --keypair ${keyFile} --recipient ${authority} --url "$SOLANA_RPC_URL" --bypass-warning`, `Program closed; its rent went to ${authority}`);
const buffersClosed = await closeBuffers();
toolchain.stop();
process.exit(closed && buffersClosed ? 0 : 1);
