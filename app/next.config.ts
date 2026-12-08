import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { NextConfig } from "next";

/** The files that draw the link-preview images; their hash is the images' `?v=` (`src/lib/share.ts`), so a changed image gets a new
URL and apps that cache previews (X, WhatsApp) fetch it again. */
const SHARE_IMAGE_SOURCES = ["src/lib/share.ts", "src/components/ShareCard.tsx", "src/components/LogoGlyph.tsx", "src/app/share/[image]/route.tsx"];
const shareImageVersion = createHash("sha256")
  .update(SHARE_IMAGE_SOURCES.map((file) => readFileSync(join(process.cwd(), file))).join("\0"))
  .digest("hex")
  .slice(0, 10);

/** Sent with every response: no framing by any site (clickjacking), no MIME sniffing, the origin only as referrer to other sites,
no camera, microphone, location or ad topics, and HTTPS only once a browser has seen the site over HTTPS. Pages also get a
Content Security Policy with a per-request nonce from `src/proxy.ts`. */
const SECURITY_HEADERS = [
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), browsing-topics=()" },
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
];

const nextConfig: NextConfig = {
  transpilePackages: ["@unliq/client"],
  poweredByHeader: false,
  env: { SHARE_IMAGE_VERSION: shareImageVersion },
  productionBrowserSourceMaps: false,
  async headers() {
    return [{ source: "/:path*", headers: SECURITY_HEADERS }];
  },
};

export default nextConfig;
