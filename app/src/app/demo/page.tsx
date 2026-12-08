import { DemoMode } from "@/components/DemoMode";
import { shareMetadata } from "@/lib/share";

export function generateMetadata() {
  return shareMetadata({
    pageTitle: "Demo · Unliq",
    title: "Unliq demo: watch a Phoenix position get rescued",
    description: "Open a simulated BTC trade, protect it, then push the price toward liquidation and watch Unliq's reserve top it up. No wallet, no real money.",
  });
}

export default function DemoPage() {
  return <DemoMode />;
}
