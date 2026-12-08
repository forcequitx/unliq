/** A popular Solana wallet offered in the connect dialog when it is not installed: its icon (the app icon its own website serves,
saved in public/wallets), its download page, and the documented link that opens a page inside the wallet app's own browser. */
export type KnownWallet = { name: string; icon: string; download: string; browseLink: (pageUrl: string, appUrl: string) => string };

/** Phantom, Solflare and Backpack share one "browse" universal link format; the page and the referring app are URL-encoded. */
const browseUniversalLink = (base: string) => (pageUrl: string, appUrl: string) => `${base}${encodeURIComponent(pageUrl)}?ref=${encodeURIComponent(appUrl)}`;

export const KNOWN_WALLETS: readonly KnownWallet[] = [
  { name: "Phantom", icon: "/wallets/phantom.png", download: "https://phantom.com/download", browseLink: browseUniversalLink("https://phantom.com/ul/browse/") },
  { name: "Solflare", icon: "/wallets/solflare.png", download: "https://solflare.com/download", browseLink: browseUniversalLink("https://solflare.com/ul/v1/browse/") },
  { name: "Backpack", icon: "/wallets/backpack.png", download: "https://backpack.app/download", browseLink: browseUniversalLink("https://backpack.app/ul/v1/browse/") },
  {
    name: "OKX Wallet",
    icon: "/wallets/okx.png",
    download: "https://web3.okx.com/download",
    /** OKX wraps its okx://wallet/dapp/url deep link (page URL encoded) in its download page, which hands off to the app. */
    browseLink: (pageUrl) => `https://web3.okx.com/download?deeplink=${encodeURIComponent(`okx://wallet/dapp/url?dappUrl=${encodeURIComponent(pageUrl)}`)}`,
  },
];

/** Phones and tablets, where wallets are apps rather than browser extensions. */
export function isMobileDevice(): boolean {
  const hints = (navigator as Navigator & { userAgentData?: { mobile: boolean } }).userAgentData;
  return hints?.mobile ?? /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
}
