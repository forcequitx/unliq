import type { Metadata, Viewport } from "next";
import { Plus_Jakarta_Sans } from "next/font/google";
import { headers } from "next/headers";
import type { ReactNode } from "react";

import { publicConfig } from "@/lib/env";
import { shareMetadata } from "@/lib/share";
import { THEME_SCRIPT } from "@/lib/theme";
import { Providers } from "./providers";
import "lenis/dist/lenis.css";
import "./globals.css";

const sans = Plus_Jakarta_Sans({ subsets: ["latin"], variable: "--font-sans", display: "swap" });

/** The site's title, description and link-preview tags, which `/demo` and `/app` replace with their own. */
export async function generateMetadata(): Promise<Metadata> {
  return { metadataBase: new URL(publicConfig.siteUrl), applicationName: "Unliq", ...(await shareMetadata()) };
}

export const viewport: Viewport = {
  colorScheme: "light",
  themeColor: "#eeefe9",
  width: "device-width",
  initialScale: 1,
};

/** Reads the request's nonce (set by `src/proxy.ts`) so the inline theme script may run under the Content Security Policy; reading a
request header makes every page render per request. */
export default async function RootLayout({ children }: { children: ReactNode }) {
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  return (
    <html lang="en" className={sans.variable} suppressHydrationWarning>
      <head>
        <script nonce={nonce} dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
      </head>
      <body>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
