/** Browser-side settings, inlined at build time. */
export const publicConfig = {
  programId: process.env.NEXT_PUBLIC_UNLIQ_PROGRAM_ID ?? "",
  rpcUrl: process.env.NEXT_PUBLIC_SOLANA_RPC_URL ?? "",
  /** Unliq's address lookup table; wallets that sign v0 but not v1 need it to fit each action in one transaction. */
  lookupTable: process.env.NEXT_PUBLIC_UNLIQ_LOOKUP_TABLE ?? "",
  /** The site's public address, used as the base for absolute page and preview URLs. */
  siteUrl: "https://unliq.xyz",
  explorerUrl: "https://solscan.io",
  /** Phoenix's public REST and WebSocket API, read from the browser for display only (never for a transaction). */
  phoenixApiUrl: "https://perp-api.phoenix.trade",
  phoenixWsUrl: "wss://perp-api.phoenix.trade/v1/ws",
  /** Username of Unliq's Telegram alert bot (without @); the alerts link is hidden when empty. */
  telegramBot: process.env.NEXT_PUBLIC_TELEGRAM_BOT ?? "",
};
