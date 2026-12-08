import type { Metadata } from "next";
import { headers } from "next/headers";

/** Link-preview copy: a title under 60 characters and a description whose point fits the first 100, which WhatsApp's two lines show. */
const SHARE_TITLE = "Unliq: one reserve for every isolated Phoenix position";
export const SHARE_HEADLINE = "One reserve for every isolated Phoenix position";
const SHARE_DESCRIPTION =
  "Unliq tops up your isolated Phoenix positions before they are liquidated, up to your limit, from one USDC reserve earning Jupiter Lend yield.";
const SHARE_IMAGE_ALT = "Unliq logo with the line: one reserve for every isolated Phoenix position. unliq.xyz";

/** The generated preview images, served by `app/share/[image]/route.tsx`: the Open Graph size most apps use, X's 2:1 large card,
and a square for WhatsApp, whose small preview crops a wide image to its centre. */
export const SHARE_IMAGES = {
  "og.png": { width: 1200, height: 630 },
  "x.png": { width: 1200, height: 600 },
  "square.png": { width: 600, height: 600 },
} as const;
export type ShareImageName = keyof typeof SHARE_IMAGES;

/** `?v=` is a hash of the files that draw the images (`next.config.ts`), so apps that cache previews fetch a changed image again. */
const image = (name: ShareImageName) => ({
  url: `/share/${name}?v=${process.env.SHARE_IMAGE_VERSION}`,
  ...SHARE_IMAGES[name],
  type: "image/png",
  alt: SHARE_IMAGE_ALT,
});

/** A page's title and description with its Open Graph and X card tags (the home page's text by default). Next.js replaces a parent's
`openGraph` and `twitter` whole, so each page sets all of them. WhatsApp's link reader gets the square image so its small preview
shows the whole design; every other reader gets the 1200×630 image, and X its 1200×600 one. */
export async function shareMetadata({ pageTitle = SHARE_TITLE, title = SHARE_TITLE, description = SHARE_DESCRIPTION } = {}): Promise<Metadata> {
  const userAgent = (await headers()).get("user-agent") ?? "";
  return {
    title: pageTitle,
    description,
    openGraph: {
      type: "website",
      siteName: "Unliq",
      locale: "en_US",
      title,
      description,
      images: [image(/WhatsApp\//i.test(userAgent) ? "square.png" : "og.png")],
    },
    twitter: { card: "summary_large_image", title, description, images: [image("x.png")] },
  };
}
