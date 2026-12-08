import { Dashboard } from "@/components/Dashboard";
import { shareMetadata } from "@/lib/share";

export function generateMetadata() {
  return shareMetadata({
    pageTitle: "Dashboard · Unliq",
    title: "Unliq dashboard: protect your isolated Phoenix positions",
    description: "Connect a wallet to see your Phoenix positions and their scores, set a limit per position, and fund the reserve that tops them up.",
  });
}

export default function AppPage() {
  return <Dashboard />;
}
