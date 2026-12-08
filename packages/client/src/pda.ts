import { getAddressEncoder, getProgramDerivedAddress, type Address } from "@solana/kit";

import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  BPF_LOADER_UPGRADEABLE_ID,
  PHOENIX_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
} from "./constants";

const addressBytes = getAddressEncoder();
const text = new TextEncoder();

type Seeds = Parameters<typeof getProgramDerivedAddress>[0]["seeds"];

async function pda(programAddress: Address, seeds: Seeds): Promise<Address> {
  const [derived] = await getProgramDerivedAddress({ programAddress, seeds });
  return derived;
}

export const configAddress = (programId: Address) => pda(programId, [text.encode("config")]);

export const programDataAddress = (programId: Address) => pda(BPF_LOADER_UPGRADEABLE_ID, [addressBytes.encode(programId)]);

export const ledgerAddress = (programId: Address, owner: Address) =>
  pda(programId, [text.encode("ledger"), addressBytes.encode(owner)]);

export const guardAddress = (programId: Address, owner: Address) =>
  pda(programId, [text.encode("guard"), addressBytes.encode(owner)]);

export const unitAddress = (programId: Address, owner: Address, subaccount: number) =>
  pda(programId, [text.encode("unit"), addressBytes.encode(owner), Uint8Array.of(subaccount)]);

export const associatedTokenAddress = (wallet: Address, mint: Address) =>
  pda(ASSOCIATED_TOKEN_PROGRAM_ID, [addressBytes.encode(wallet), addressBytes.encode(TOKEN_PROGRAM_ID), addressBytes.encode(mint)]);

/** Phoenix trader account for `owner`'s subaccount (0 is the cross account). The last seed is two `u8`s, the PDA index 0 and
then the subaccount, as in the program's `external.rs`. */
export const phoenixTraderAddress = (owner: Address, subaccount: number) =>
  pda(PHOENIX_PROGRAM_ID, [text.encode("trader"), addressBytes.encode(owner), Uint8Array.of(0, subaccount)]);

export const phoenixPermissionAddress = (authority: Address, delegate: Address) =>
  pda(PHOENIX_PROGRAM_ID, [text.encode("permission"), addressBytes.encode(authority), addressBytes.encode(delegate)]);
