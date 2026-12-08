import { NextResponse, type NextRequest } from "next/server";

import { publicConfig } from "@/lib/env";

/** Where the browser may connect: this site, Phoenix's API and live feed, the browser RPC (HTTP and its WebSocket for transaction
confirmations), and local WebSockets, which Android's Mobile Wallet Adapter uses to reach the wallet app. */
function connectSources(): string {
  const sources = ["'self'", new URL(publicConfig.phoenixApiUrl).origin, new URL(publicConfig.phoenixWsUrl).origin, "ws://localhost:*"];
  if (publicConfig.rpcUrl) {
    const rpc = new URL(publicConfig.rpcUrl);
    sources.push(rpc.origin, `wss://${rpc.host}`);
  }
  return sources.join(" ");
}

/** The page's Content Security Policy: scripts run only with this request's nonce, inline styles are allowed for `style` attributes,
images come from any HTTPS host, and nothing may frame the page. No `upgrade-insecure-requests`, which would turn the Mobile Wallet
Adapter's `ws://localhost` into `wss://`; HSTS covers HTTPS. Development adds `'unsafe-eval'` for React's error overlay. */
function contentSecurityPolicy(nonce: string): string {
  const development = process.env.NODE_ENV === "development";
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${development ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https:",
    "font-src 'self'",
    `connect-src ${connectSources()}`,
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
}

/** Header carrying `UNLIQ_API_SECRET` to the server that answers `/api`, which refuses requests without it (`deploy/vps/Caddyfile`). */
const API_SECRET_HEADER = "x-unliq-api-secret";

/** Sends an `/api` request to the server at `UNLIQ_API_ORIGIN` with the shared secret, replacing any value the caller sent; with
no origin set, this deployment's own route handlers answer it. An origin that is no HTTP(S) URL, or one set without
`UNLIQ_API_SECRET`, is logged and answered with a 500, since that server would refuse every request. */
function forwardApi(request: NextRequest): NextResponse {
  const origin = process.env.UNLIQ_API_ORIGIN;
  if (!origin) return NextResponse.next();
  const secret = process.env.UNLIQ_API_SECRET;
  if (!secret || !URL.canParse(origin) || !/^https?:$/.test(new URL(origin).protocol)) {
    console.error("Forwarding an /api request failed: UNLIQ_API_ORIGIN must be an http(s) URL and UNLIQ_API_SECRET must be set.");
    return NextResponse.json({ error: "This site's data server is not set up correctly, so nothing can be read right now." }, { status: 500, headers: { "cache-control": "no-store" } });
  }
  const headers = new Headers(request.headers);
  headers.set(API_SECRET_HEADER, secret);
  return NextResponse.rewrite(new URL(`${request.nextUrl.pathname}${request.nextUrl.search}`, origin), { request: { headers } });
}

/** Forwards API requests (`forwardApi`) and gives every page request a fresh nonce: Next.js reads it from the request's policy for
its own scripts, and the root layout reads `x-nonce` for the inline theme script. */
export function proxy(request: NextRequest): NextResponse {
  if (request.nextUrl.pathname.startsWith("/api/")) return forwardApi(request);
  const nonce = Buffer.from(crypto.randomUUID()).toString("base64");
  const policy = contentSecurityPolicy(nonce);
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-nonce", nonce);
  requestHeaders.set("Content-Security-Policy", policy);
  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set("Content-Security-Policy", policy);
  return response;
}

/** API routes, for forwarding, and pages, for the policy: build assets, the icon, link-preview images and public images need
neither, and link prefetches get their policy on navigation. */
export const config = {
  matcher: [
    "/api/:path*",
    {
      source: "/((?!api|_next/static|_next/image|icon.svg|share/|wallets/).*)",
      missing: [
        { type: "header", key: "next-router-prefetch" },
        { type: "header", key: "purpose", value: "prefetch" },
      ],
    },
  ],
};
