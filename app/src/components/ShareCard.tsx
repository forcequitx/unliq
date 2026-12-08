import { LogoGlyph } from "./LogoGlyph";
import { SHARE_HEADLINE } from "@/lib/share";

/** The site's navy hero surface with its amber, blue and teal glows. */
const NAVY =
  "radial-gradient(60% 45% at 50% 38%, rgba(255,255,255,0.08), transparent 70%), radial-gradient(40% 60% at 15% 85%, rgba(247,165,1,0.16), transparent 70%), radial-gradient(45% 55% at 88% 18%, rgba(29,74,255,0.28), transparent 70%), radial-gradient(35% 45% at 80% 90%, rgba(41,196,166,0.14), transparent 70%), linear-gradient(180deg, #10263c, #091723 55%, #0c1e30)";
const BRAND_GRADIENT = "linear-gradient(100deg, #ffb21a, #ff6a1f 28%, #ff5f8f 52%, #5b84ff 76%, #2ed3b0)";

/** The link-preview image drawn for `next/og` (flexbox only): the centred logo lockup on wide sizes, and on a square the logo,
headline and domain stacked so a small square preview shows all of it. */
export function ShareCard({ square }: { square: boolean }) {
  const surface = { display: "flex", flexDirection: "column", width: "100%", height: "100%", background: NAVY, color: "#fff", fontFamily: "Plus Jakarta Sans" } as const;
  if (square) {
    return (
      <div style={{ ...surface, justifyContent: "space-between", padding: 56 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 14, fontSize: 34, fontWeight: 800, letterSpacing: -0.7 }}>
          <LogoGlyph size={52} gradientId="drop" />
          Unliq
        </div>
        <div style={{ display: "flex", fontSize: 56, fontWeight: 800, letterSpacing: -2.2, lineHeight: 1.05 }}>{SHARE_HEADLINE}</div>
        <div style={{ display: "flex", fontSize: 24, fontWeight: 600, opacity: 0.75 }}>unliq.xyz</div>
      </div>
    );
  }
  return (
    <div style={{ ...surface, alignItems: "center", justifyContent: "center", gap: 26, textAlign: "center" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 26, fontSize: 120, fontWeight: 800, letterSpacing: -6 }}>
        <LogoGlyph size={140} gradientId="drop" />
        Unliq
      </div>
      <div style={{ display: "flex", fontSize: 40, fontWeight: 600, opacity: 0.85 }}>{SHARE_HEADLINE}</div>
      <div style={{ display: "flex", fontSize: 26, fontWeight: 700, backgroundImage: BRAND_GRADIENT, backgroundClip: "text", color: "transparent" }}>unliq.xyz</div>
    </div>
  );
}
