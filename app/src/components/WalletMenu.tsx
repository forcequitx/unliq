"use client";

import {
  useConnect,
  useConnectedWallet,
  useDisconnect,
  useReconnectingAccount,
  useSelectAccount,
  useWallets,
  WalletReadyGate,
} from "@solana/kit-plugin-wallet/react";
import { useClient } from "@solana/react";
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";

import { publicConfig } from "@/lib/env";
import type { AppClient } from "@/lib/solanaClient";
import { errorMessage, isWalletDecline, shortAddress } from "@/lib/format";
import { useHydrated } from "@/lib/useHydrated";
import { newestTransactionVersion } from "@/lib/useUnliqActions";
import { KNOWN_WALLETS, isMobileDevice, type KnownWallet } from "@/lib/wallets";

import { ButtonLabel, RetryButton } from "./ButtonParts";
import { Dialog } from "./Dialog";
import { Icon } from "./Icon";

/** A wallet found through the Wallet Standard, as the wallet plugin lists it. */
type UiWallet = ReturnType<typeof useWallets>[number];

/** Remembers the last wallet that connected here, so the picker lists it first. */
const LAST_WALLET_KEY = "unliq:last-wallet";

/** The wallet the plugin reports as connected. */
type Connection = NonNullable<ReturnType<typeof useConnectedWallet>>;

/** How long the picker shows "Connected" before it closes itself. */
const SUCCESS_MS = 3_000;

function readLastWallet(): string | null {
  try {
    return localStorage.getItem(LAST_WALLET_KEY);
  } catch {
    return null;
  }
}

type ConnectFailure = { kind: "cancelled" | "error"; title: string; help: string };

/** What to tell the trader after a failed connect: nothing for a request replaced by a newer one, a calm note when they declined
in the wallet (EIP-1193 code 4001, which Solana wallets reuse), otherwise an error with the wallet's own message. */
function connectFailure(error: unknown, walletName: string): ConnectFailure | null {
  if (error instanceof DOMException && error.name === "AbortError") return null;
  if (isWalletDecline(error)) {
    return { kind: "cancelled", title: `You cancelled the request in ${walletName}`, help: "Pick it again whenever you are ready." };
  }
  const message = errorMessage(error);
  const reason = message ? `${message.replace(/\.?$/, ".")} ` : "";
  return { kind: "error", title: `${walletName} couldn't connect`, help: `${reason}Check ${walletName}, then try again.` };
}

/** The connected wallet's card: its icon with a green dot, its name, and one line of detail. */
function WalletStatus({ icon, name, detail }: { icon: string | undefined; name: string; detail: string }) {
  return (
    <div className="wallet-status">
      <span className="wallet-status-icon">
        {icon && <img src={icon} alt="" width={52} height={52} />}
        <span className="wallet-status-dot" aria-hidden="true" />
      </span>
      <span className="wallet-status-text">
        <strong>{name}</strong>
        <span>{detail}</span>
      </span>
    </div>
  );
}

/** The connected wallet's header button, mounted once per connection so its panel always starts closed after a reconnect. */
function ConnectedWallet() {
  const client = useClient<AppClient>();
  const connected = useConnectedWallet(client);
  return connected ? <WalletAccount key={connected.wallet.name} connected={connected} /> : null;
}

/** A button with the wallet's icon and short address that opens a panel with the full address (and Copy), the account switcher
when the wallet exposes several, any signing warning, and Disconnect. The panel opens only from this button. */
function WalletAccount({ connected }: { connected: Connection }) {
  const client = useClient<AppClient>();
  const selectAccount = useSelectAccount(client);
  const { dispatch: disconnect, isRunning } = useDisconnect(client);
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const copiedTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(copiedTimer.current), []);
  const accounts = connected.wallet.accounts;
  const address = connected.account.address;
  const warning = !connected.signer
    ? "This wallet is read-only here, so it can view but not sign. Connect a wallet that can sign to use Unliq."
    : newestTransactionVersion(connected.supportedTransactionVersions) === null
      ? `${connected.wallet.name} does not report any Solana transaction format it can sign. Connect another wallet to use Unliq.`
      : null;

  async function copyAddress() {
    try {
      await navigator.clipboard.writeText(address);
      setCopied(true);
      window.clearTimeout(copiedTimer.current);
      copiedTimer.current = window.setTimeout(() => setCopied(false), 1500);
    } catch {
      /** Clipboard access can be refused; the address stays visible to select by hand. */
    }
  }

  return (
    <>
      <button type="button" className="wallet-button" aria-haspopup="dialog" onClick={() => setOpen(true)}>
        {connected.wallet.icon && <img src={connected.wallet.icon} alt="" width={20} height={20} />}
        <span>{shortAddress(address)}</span>
        {warning && <span className="wallet-button-alert" role="img" aria-label="Needs attention" />}
        <span className="wallet-button-caret">
          <Icon name="caretDown" size={14} weight="bold" />
        </span>
      </button>
      <Dialog open={open} title="Your wallet" onClose={() => setOpen(false)} variant="glass">
        <div className="form">
          <WalletStatus icon={connected.wallet.icon} name={connected.wallet.name} detail="Connected · Solana mainnet" />
          <div className="wallet-address">
            <span>{address}</span>
            <button type="button" className="wallet-icon-button" onClick={() => void copyAddress()} aria-label={copied ? "Address copied" : "Copy address"} title={copied ? "Copied" : "Copy address"}>
              <Icon name={copied ? "check" : "copy"} size={18} />
            </button>
            <a className="wallet-icon-button" href={`${publicConfig.explorerUrl}/account/${address}`} target="_blank" rel="noreferrer" aria-label="View on Solscan" title="View on Solscan">
              <Icon name="external" size={18} />
            </a>
          </div>
          {accounts.length > 1 && (
            <label className="field wallet-account">
              Account
              <select
                value={address}
                onChange={(event) => {
                  const account = accounts.find((candidate) => candidate.address === event.currentTarget.value);
                  if (account) selectAccount(account);
                }}
              >
                {accounts.map((account) => (
                  <option key={account.address} value={account.address}>
                    {account.label ? `${account.label} (${shortAddress(account.address)})` : shortAddress(account.address)}
                  </option>
                ))}
              </select>
            </label>
          )}
          {warning && <p className="wallet-warning">{warning}</p>}
          <button type="button" className="wallet-disconnect" onClick={() => disconnect()} disabled={isRunning}>
            <Icon name="signOut" size={18} />
            Disconnect
          </button>
        </div>
      </Dialog>
    </>
  );
}

/** One wallet that is not installed here: its download page on a computer, or a link that opens Unliq inside the wallet app on a phone. */
function KnownWalletRow({ wallet, mobile }: { wallet: KnownWallet; mobile: boolean }) {
  const href = mobile ? wallet.browseLink(window.location.href, window.location.origin) : wallet.download;
  return (
    <li>
      <a className="wallet-option" href={href} target={mobile ? undefined : "_blank"} rel={mobile ? undefined : "noopener noreferrer"}>
        <img src={wallet.icon} alt="" width={32} height={32} />
        <span className="wallet-name">{wallet.name}</span>
        <span className="wallet-tag wallet-tag-muted">
          <Icon name={mobile ? "external" : "download"} size={13} weight="bold" />
          {mobile ? "Open in app" : "Install"}
        </span>
      </a>
    </li>
  );
}

/** The wallet list (four rows tall) with a gradient track beside it that shows how far it has scrolled; the track appears only when
the list is longer than four rows. A ResizeObserver catches the dialog opening, when the list first gets a size. */
function TrackedList({ children }: { children: ReactNode }) {
  const list = useRef<HTMLUListElement>(null);
  const [thumb, setThumb] = useState<{ top: number; size: number } | null>(null);
  const measure = useCallback(() => {
    const element = list.current;
    if (!element || element.scrollHeight <= element.clientHeight + 1) return setThumb(null);
    setThumb({ top: (element.scrollTop / element.scrollHeight) * 100, size: (element.clientHeight / element.scrollHeight) * 100 });
  }, []);

  useEffect(() => {
    const element = list.current;
    if (!element) return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [measure]);

  return (
    <div className="wallet-scroll">
      <ul ref={list} className="wallet-list" onScroll={measure}>
        {children}
      </ul>
      {thumb && (
        <span className="wallet-track" aria-hidden="true">
          <span style={{ top: `${thumb.top}%`, height: `${thumb.size}%` }} />
        </span>
      )}
    </div>
  );
}

function WalletIcon({ wallet, size }: { wallet: UiWallet; size: number }) {
  return wallet.icon ? (
    <img src={wallet.icon} alt="" width={size} height={size} />
  ) : (
    <span className="wallet-monogram" aria-hidden="true">
      {wallet.name.charAt(0)}
    </span>
  );
}

/** The wallet picker: one list of every Wallet Standard wallet found here (browser extensions, in-app wallet browsers and, on
Android, Mobile Wallet Adapter) with the icon it registers, then the popular wallets that are not installed. After the picked
wallet connects it shows "Connected" in the same dialog and closes itself after SUCCESS_MS. Remounted on every open. */
function WalletPicker({ open, onClose }: { open: boolean; onClose: () => void }) {
  const client = useClient<AppClient>();
  const wallets = useWallets(client);
  const connected = useConnectedWallet(client);
  const { dispatch: connect, isRunning, error, reset } = useConnect(client);
  const [mobile] = useState(isMobileDevice);
  const [lastWallet] = useState(readLastWallet);
  const [choice, setChoice] = useState<UiWallet | null>(null);
  /** True while the trader looks at the list again during a pending request (a new pick replaces that request). */
  const [browsing, setBrowsing] = useState(false);
  const connectedName = connected?.wallet.name;
  const succeeded = connectedName !== undefined && connectedName === choice?.name;

  useEffect(() => {
    if (!connectedName) return;
    try {
      localStorage.setItem(LAST_WALLET_KEY, connectedName);
    } catch {
      /** Storage can be blocked; the picker then keeps its usual order. */
    }
  }, [connectedName]);

  /** A wallet picked here gets its "Connected" view; one that connects some other way (a remembered wallet) just closes the picker. */
  useEffect(() => {
    if (!open || !connectedName) return;
    const timer = window.setTimeout(onClose, succeeded ? SUCCESS_MS : 0);
    return () => window.clearTimeout(timer);
  }, [open, connectedName, succeeded, onClose]);

  const detected = new Set(wallets.map((wallet) => wallet.name.toLowerCase()));
  const others = KNOWN_WALLETS.filter((wallet) => !detected.has(wallet.name.toLowerCase()));
  const installed = [...wallets].sort((a, b) => Number(b.name === lastWallet) - Number(a.name === lastWallet));
  const waiting = isRunning && choice !== null && !browsing;
  const failure = !isRunning && error && choice ? connectFailure(error, choice.name) : null;
  const pick = (wallet: UiWallet) => {
    setChoice(wallet);
    setBrowsing(false);
    connect(wallet);
  };
  return (
    <Dialog open={open} title={succeeded ? "Connected" : "Connect a wallet"} onClose={onClose} variant="glass">
      {succeeded && connected ? (
        <div className="form" role="status">
          <WalletStatus icon={connected.wallet.icon} name={connected.wallet.name} detail={`${shortAddress(connected.account.address)} is ready to use`} />
          <span className="wallet-countdown" aria-hidden="true">
            <span style={{ animationDuration: `${SUCCESS_MS}ms` }} />
          </span>
        </div>
      ) : waiting && choice ? (
        <div className="wallet-waiting" role="status" aria-live="polite">
          <span className="wallet-spinner">
            <WalletIcon wallet={choice} size={56} />
          </span>
          <p className="wallet-waiting-title">Approve the connection in {choice.name}</p>
          <p className="wallet-muted">Unliq only reads your address. Every action later asks {choice.name} to sign first.</p>
          <button type="button" className="btn btn-small wallet-glass-button" onClick={() => setBrowsing(true)}>
            <ButtonLabel>Choose another wallet</ButtonLabel>
          </button>
        </div>
      ) : failure && choice ? (
        <div className="wallet-failure" data-kind={failure.kind} role="alert">
          <span className="wallet-failure-icon">
            <Icon name={failure.kind === "cancelled" ? "restart" : "error"} size={30} weight="duotone" />
          </span>
          <p className="wallet-waiting-title">{failure.title}</p>
          <p className="wallet-muted">{failure.help}</p>
          <div className="toolbar">
            <RetryButton className="btn btn-small wallet-solid-button" onRetry={() => pick(choice)} />
            <button
              type="button"
              className="btn btn-small wallet-glass-button"
              onClick={() => {
                reset();
                setChoice(null);
              }}
            >
              <ButtonLabel>Choose another wallet</ButtonLabel>
            </button>
          </div>
        </div>
      ) : (
        <div className="form">
          {installed.length === 0 && (
            <p className="wallet-muted">
              {mobile
                ? "No wallet is available in this browser. Open Unliq inside your wallet app, or install one first."
                : "No Solana wallet extension is installed in this browser. Install one, then reload this page to connect it."}
            </p>
          )}
          <TrackedList>
            {installed.map((wallet) => (
              <li key={wallet.name}>
                <button type="button" className="wallet-option" onClick={() => pick(wallet)} aria-busy={isRunning && choice?.name === wallet.name}>
                  <WalletIcon wallet={wallet} size={32} />
                  <span className="wallet-name">{wallet.name}</span>
                  <span className="wallet-tag">{wallet.name === lastWallet ? "Last used" : "Detected"}</span>
                </button>
              </li>
            ))}
            {others.map((wallet) => (
              <KnownWalletRow key={wallet.name} wallet={wallet} mobile={mobile} />
            ))}
          </TrackedList>
        </div>
      )}
    </Dialog>
  );
}

/** While a remembered wallet reconnects, keep its address in view instead of flashing a connect button. */
function WalletWarmup() {
  const client = useClient<AppClient>();
  const reconnecting = useReconnectingAccount(client);
  return <span className="muted wallet-warmup">{reconnecting ? `Reconnecting ${shortAddress(reconnecting.address)}…` : "Looking for wallets…"}</span>;
}

/** Opens the page's one wallet picker. */
const WalletPickerContext = createContext<(() => void) | null>(null);

/** Renders the wallet picker once for every page under it, so it stays open through the connection even when the button that
opened it disappears, and lets any Connect wallet button open it. */
export function WalletPickerProvider({ children }: { children: ReactNode }) {
  const client = useClient<AppClient>();
  const hydrated = useHydrated();
  const [open, setOpen] = useState(false);
  /** Bumped on every open so the picker starts fresh: the list, no leftover failure, the current last-used wallet. */
  const [session, setSession] = useState(0);
  const openPicker = useCallback(() => {
    setSession((value) => value + 1);
    setOpen(true);
  }, []);
  const closePicker = useCallback(() => setOpen(false), []);
  return (
    <WalletPickerContext value={openPicker}>
      {children}
      {hydrated && (
        <WalletReadyGate client={client} fallback={null}>
          <WalletPicker key={session} open={open} onClose={closePicker} />
        </WalletReadyGate>
      )}
    </WalletPickerContext>
  );
}

/** A Connect wallet button that opens the wallet picker; it stays disabled until the browser's wallets have been found. */
export function ConnectWalletButton({ className }: { className: string }) {
  const client = useClient<AppClient>();
  const hydrated = useHydrated();
  const openPicker = useContext(WalletPickerContext);
  if (!openPicker) throw new Error("ConnectWalletButton must be rendered inside WalletPickerProvider.");
  const button = (ready: boolean) => (
    <button type="button" className={className} disabled={!ready} aria-haspopup="dialog" onClick={openPicker}>
      <Icon name="wallet" size={18} />
      <ButtonLabel>Connect wallet</ButtonLabel>
    </button>
  );
  if (!hydrated) return button(false);
  return (
    <WalletReadyGate client={client} fallback={button(false)}>
      {button(true)}
    </WalletReadyGate>
  );
}

/** The connected wallet in the page header, or its address while a remembered wallet reconnects; empty when disconnected. */
export function WalletMenu() {
  const client = useClient<AppClient>();
  const hydrated = useHydrated();
  return (
    <div className="wallet-menu">
      {hydrated && (
        <WalletReadyGate client={client} fallback={<WalletWarmup />}>
          <ConnectedWallet />
        </WalletReadyGate>
      )}
    </div>
  );
}
