import { address, type Address, type KeyPairSigner } from "@solana/kit";
import { loadNetworkSettings, loadSigner, signerSource, type NetworkSettings, type SignerSource } from "@unliq/client/node";

const ENV_FILE = "deployer/.env";

export type DeployerConfig = NetworkSettings & {
  /** The upgrade authority's key: AUTHORITY_KEYPAIR_PATH (a keypair file) or AUTHORITY_PRIVATE_KEY (the key itself). */
  authority: SignerSource;
  lookupTable: Address | null;
};

/** Settings for `init-config`, `lookup-table` and `shutdown`, all signed by the program's upgrade authority. */
export function loadDeployerConfig(): DeployerConfig {
  const lookupTable = process.env.UNLIQ_LOOKUP_TABLE;
  return {
    ...loadNetworkSettings(ENV_FILE, "DEPLOYER_PRIORITY_FEE_LAMPORTS"),
    authority: signerSource("AUTHORITY_KEYPAIR_PATH", "AUTHORITY_PRIVATE_KEY", ENV_FILE),
    lookupTable: lookupTable ? address(lookupTable) : null,
  };
}

/** The upgrade authority's signer, from whichever source the settings name. */
export function loadAuthority(config: DeployerConfig): Promise<KeyPairSigner> {
  return loadSigner(config.authority);
}
