import { createClient } from "@solana/kit";
import { solanaRpc } from "@solana/kit-plugin-rpc";
import { walletSigner } from "@solana/kit-plugin-wallet";

import { publicConfig } from "@/lib/env";

if (!publicConfig.rpcUrl) {
  throw new Error("Set NEXT_PUBLIC_SOLANA_RPC_URL in app/.env.local; app/.env.example describes every setting.");
}

/** One client for the dashboard: the connected wallet is payer and identity; `planAction` builds each message it sends. */
export const client = createClient()
  .use(walletSigner({ chain: "solana:mainnet" }))
  .use(solanaRpc({ rpcUrl: publicConfig.rpcUrl, transactionConfig: { version: 1 } }));

export type AppClient = Awaited<typeof client>;
