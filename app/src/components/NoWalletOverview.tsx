import Link from "next/link";

import { SAFETY_POINTS } from "@/lib/safety";
import { TERMS } from "@/lib/terms";

import { ButtonLabel } from "./ButtonParts";
import { Icon, IconTile } from "./Icon";
import { RescueSteps } from "./RescueSteps";
import { ConnectWalletButton } from "./WalletMenu";

const FACTS = [
  { value: String(TERMS.defaultTrigger), label: "score that starts a rescue" },
  { value: String(TERMS.defaultTarget), label: "score a rescue restores" },
  { value: TERMS.rescueFee, label: "fee, only after it worked" },
  { value: `${TERMS.permissionDays} days`, label: "longest the permission lasts" },
];

/** The dashboard before a wallet is connected: a centred connect prompt, the key figures, how a rescue works and the safety limits. */
export function NoWalletOverview() {
  return (
    <div className="welcome">
      <section className="welcome-hero" aria-labelledby="welcome-title">
        <span className="orb">
          <Icon name="wallet" size={26} />
        </span>
        <h2 id="welcome-title">Connect a wallet to begin</h2>
        <p>
          Connect the wallet you trade Phoenix with to see your positions and attach a reserve. You can also paste any wallet address above to look
          around read-only.
        </p>
        <div className="welcome-actions">
          <ConnectWalletButton className="btn btn-primary" />
          <Link href="/demo" className="btn">
            <Icon name="play" size={16} weight="fill" />
            <ButtonLabel>Try the demo</ButtonLabel>
          </Link>
        </div>
      </section>

      <dl className="welcome-facts">
        {FACTS.map((fact) => (
          <div key={fact.label}>
            <dt>{fact.label}</dt>
            <dd>{fact.value}</dd>
          </div>
        ))}
      </dl>

      <RescueSteps />

      <section className="panel" aria-labelledby="welcome-safety-title">
        <h2 id="welcome-safety-title">Your money stays yours</h2>
        <ul className="welcome-safety">
          {SAFETY_POINTS.map((point) => (
            <li key={point.title}>
              <IconTile name={point.icon} tone={point.tone} size={20} />
              <h3>{point.title}</h3>
              <p>{point.body}</p>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
