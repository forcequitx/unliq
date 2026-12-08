/** Deployer command, run once right after deploying: creates the treasury USDC account (owned by the upgrade authority, see
`loadAuthority`) if it is missing, then `init_config`, which records it as the treasury. */

import { associatedTokenAddress, configAddress, createAssociatedTokenAccountInstruction, createSender, initConfigInstruction, loadPhoenixVenue } from "@unliq/client";
import { loadAuthority, loadDeployerConfig } from "./config";

async function main() {
  const config = loadDeployerConfig();
  const authority = await loadAuthority(config);
  const sender = createSender(config.rpcUrl, config.wsUrl);
  const { markets } = await loadPhoenixVenue(config.rpcUrl, config.programId);
  const usdcMint = markets.jupiter.usdcMint;
  const treasuryUsdc = await associatedTokenAddress(authority.address, usdcMint);
  const instructions = [createAssociatedTokenAccountInstruction(authority, treasuryUsdc, authority.address, usdcMint), await initConfigInstruction(markets, authority, treasuryUsdc)];
  const signature = await sender.send(authority, instructions, config.priorityFeeLamports);
  console.log(`Config ${await configAddress(config.programId)} created with treasury ${treasuryUsdc} (${signature}).`);
  process.exit(0);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
