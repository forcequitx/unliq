import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";

import { ImageResponse } from "next/og";

import { ShareCard } from "@/components/ShareCard";
import { SHARE_IMAGES, type ShareImageName } from "@/lib/share";

/** Plus Jakarta Sans in the weights the card uses, as static WOFF files, since the image renderer reads no WOFF2 or variable fonts. */
const resolve = createRequire(import.meta.url).resolve;
const fonts = Promise.all(
  ([600, 700, 800] as const).map(async (weight) => ({
    name: "Plus Jakarta Sans",
    weight,
    style: "normal" as const,
    data: await readFile(resolve(/* turbopackIgnore: true */ `@fontsource/plus-jakarta-sans/files/plus-jakarta-sans-latin-${weight}-normal.woff`)),
  })),
);

/** Each image is drawn once at build time; other names are not found. */
export const dynamicParams = false;
export function generateStaticParams() {
  return Object.keys(SHARE_IMAGES).map((image) => ({ image }));
}

export async function GET(_request: Request, { params }: RouteContext<"/share/[image]">) {
  const { width, height } = SHARE_IMAGES[(await params).image as ShareImageName];
  return new ImageResponse(<ShareCard square={width === height} />, { width, height, fonts: await fonts });
}
