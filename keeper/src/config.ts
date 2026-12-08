import { loadNetworkSettings, signerSource, wholeNumberSetting, type NetworkSettings, type SignerSource } from "@unliq/client/node";

const ENV_FILE = "keeper/.env";

type KeeperConfig = NetworkSettings & {
  /** The keeper wallet's key: KEEPER_KEYPAIR_PATH (a keypair file) or KEEPER_PRIVATE_KEY (the key itself). */
  signer: SignerSource;
  intervalMs: number;
  /** KEEPER_HEARTBEAT_PATH: a file the keeper rewrites every cycle so a supervisor can tell it is still running; null when unset. */
  heartbeatPath: string | null;
};

/** The keeper's settings: its own wallet's key, how often it checks every unit, and its heartbeat file. */
export function loadKeeperConfig(): KeeperConfig {
  return {
    ...loadNetworkSettings(ENV_FILE, "KEEPER_PRIORITY_FEE_LAMPORTS"),
    signer: signerSource("KEEPER_KEYPAIR_PATH", "KEEPER_PRIVATE_KEY", ENV_FILE),
    intervalMs: wholeNumberSetting("KEEPER_INTERVAL_MS", 15_000, 1_000, ENV_FILE),
    heartbeatPath: process.env.KEEPER_HEARTBEAT_PATH?.trim() || null,
  };
}
