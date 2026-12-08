import {
  compressTransactionMessageUsingAddressLookupTables,
  createTransactionMessage,
  createTransactionPlanner,
  fillTransactionMessageProvisoryResourceLimits,
  SOLANA_ERROR__INSTRUCTION_PLANS__MESSAGE_CANNOT_ACCOMMODATE_PLAN,
  flattenTransactionPlan,
  isSolanaError,
  nonDivisibleSequentialInstructionPlan,
  pipe,
  setTransactionMessageFeePayerSigner,
  type Address,
  type AddressesByLookupTableAddress,
  type Instruction,
  type TransactionPlanner,
  type TransactionSigner,
} from "@solana/kit";

import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  EMBER_PROGRAM_ID,
  EMBER_STATE,
  EMBER_VAULT,
  HAWKEYE_PROGRAM_ID,
  JUPITER_LEND_PROGRAM_ID,
  JUPITER_LIQUIDITY_PROGRAM_ID,
  PHOENIX_GLOBAL_CONFIG,
  PHOENIX_LOG_AUTHORITY,
  PHOENIX_PROGRAM_ID,
  SYSTEM_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
} from "./constants";
import type { UnliqMarkets } from "./markets";
import { configAddress } from "./pda";

/** A transaction format a wallet signs: v1 (up to 4,096 bytes, no lookup tables), or v0 (up to 1,232 bytes, with lookup tables). */
export type TransactionFormat = 1 | 0;

/** Accounts every owner's transactions share, none of them signers, for one address lookup table: programs, Phoenix
globals and arenas, Ember, the Jupiter Lend USDC market, and Unliq's config and treasury. Same order as the Rust client. */
export async function lookupTableAddresses(markets: UnliqMarkets, treasuryUsdc: Address): Promise<Address[]> {
  const jupiter = markets.jupiter;
  const phoenix = markets.phoenix;
  return [
    markets.programId,
    await configAddress(markets.programId),
    treasuryUsdc,
    PHOENIX_PROGRAM_ID,
    PHOENIX_LOG_AUTHORITY,
    PHOENIX_GLOBAL_CONFIG,
    phoenix.canonicalMint,
    phoenix.globalVault,
    phoenix.perpAssetMap,
    phoenix.withdrawQueue,
    EMBER_PROGRAM_ID,
    EMBER_STATE,
    EMBER_VAULT,
    HAWKEYE_PROGRAM_ID,
    JUPITER_LEND_PROGRAM_ID,
    JUPITER_LIQUIDITY_PROGRAM_ID,
    jupiter.usdcMint,
    jupiter.lendingAdmin,
    jupiter.lending,
    jupiter.fTokenMint,
    jupiter.supplyTokenReserves,
    jupiter.supplyPosition,
    jupiter.rateModel,
    jupiter.vault,
    jupiter.claimAccount,
    jupiter.liquidity,
    jupiter.rewardsRateModel,
    TOKEN_PROGRAM_ID,
    ASSOCIATED_TOKEN_PROGRAM_ID,
    SYSTEM_PROGRAM_ID,
    ...phoenix.globalTraderIndex,
    ...phoenix.activeTraderBuffer,
  ];
}

const TOO_LARGE = "This action does not fit one transaction in your wallet's format. Connect a wallet that supports Solana's newest transactions.";

/** Plans an action into the one message to sign, so it lands whole or not at all. Kit splits instructions that cannot fit one
transaction into several, and rejects a single instruction that fits none; both are refused with one message. */
export async function planAction(planner: TransactionPlanner, instructions: readonly Instruction[]) {
  const plan = await planner(nonDivisibleSequentialInstructionPlan([...instructions])).catch((error: unknown) => {
    throw isSolanaError(error, SOLANA_ERROR__INSTRUCTION_PLANS__MESSAGE_CANNOT_ACCOMMODATE_PLAN) ? new Error(TOO_LARGE) : error;
  });
  const messages = flattenTransactionPlan(plan).map((single) => single.message);
  if (messages.length !== 1) throw new Error(TOO_LARGE);
  return messages[0]!;
}

/** Plans actions for `payer` in `format` with a provisory compute limit for the executor to estimate. v0 messages are
compressed through `lookupTables` before the size check, so the table's savings count. */
export function createUnliqTransactionPlanner(payer: TransactionSigner, format: TransactionFormat, lookupTables: AddressesByLookupTableAddress = {}): TransactionPlanner {
  return createTransactionPlanner({
    createTransactionMessage: () =>
      pipe(
        createTransactionMessage({ version: format }),
        (message) => setTransactionMessageFeePayerSigner(payer, message),
        (message) => fillTransactionMessageProvisoryResourceLimits(message),
      ),
    onTransactionMessageUpdated: (message) =>
      message.version === 0 && Object.keys(lookupTables).length > 0 ? compressTransactionMessageUsingAddressLookupTables(message, lookupTables) : message,
  });
}
