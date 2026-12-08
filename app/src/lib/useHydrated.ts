import { useSyncExternalStore } from "react";

/** A store that never changes, for telling hydration (server snapshot) from the browser afterwards (client snapshot). */
const subscribeToNothing = () => () => {};

/** False on the server and during hydration, true afterwards, so markup that depends on the browser (a remembered wallet,
installed wallets) cannot differ from the server's HTML. */
export const useHydrated = () => useSyncExternalStore(subscribeToNothing, () => true, () => false);
