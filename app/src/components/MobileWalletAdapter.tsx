"use client";

import { useEffect } from "react";

let registered = false;

/** Registers Solana Mobile Wallet Adapter as a Wallet Standard wallet, so Android browsers can connect to installed wallet apps.
The package supports Android over HTTPS only, so it is downloaded and registered there alone; every other device skips its code. */
export function MobileWalletAdapter() {
  useEffect(() => {
    if (registered || !window.isSecureContext || !/Android/i.test(navigator.userAgent)) return;
    registered = true;
    void import("@solana-mobile/wallet-standard-mobile").then((mobile) =>
      mobile.registerMwa({
        appIdentity: { name: "Unliq", uri: window.location.origin, icon: "icon.svg" },
        authorizationCache: mobile.createDefaultAuthorizationCache(),
        chains: ["solana:mainnet"],
        chainSelector: mobile.createDefaultChainSelector(),
        onWalletNotFound: mobile.createDefaultWalletNotFoundHandler(),
      }),
    );
  }, []);
  return null;
}
