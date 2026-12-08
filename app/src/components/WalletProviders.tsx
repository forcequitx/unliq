"use client";

import { ClientProvider } from "@solana/react";
import type { ReactNode } from "react";

import { client } from "@/lib/solanaClient";

import { MobileWalletAdapter } from "./MobileWalletAdapter";
import { WalletPickerProvider } from "./WalletMenu";

/** Wallet and RPC context for the pages that use a wallet; the landing page does without it and its code. */
export function WalletProviders({ children }: { children: ReactNode }) {
  return (
    <ClientProvider client={client}>
      <MobileWalletAdapter />
      <WalletPickerProvider>{children}</WalletPickerProvider>
    </ClientProvider>
  );
}
