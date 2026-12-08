import type { ReactNode } from "react";

import { WalletProviders } from "@/components/WalletProviders";

export default function DashboardLayout({ children }: { children: ReactNode }) {
  return <WalletProviders>{children}</WalletProviders>;
}
