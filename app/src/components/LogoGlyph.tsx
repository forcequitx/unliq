/** The logo's own pastel gradient (lilac, yellow, pink, sky, blue), kept apart from the site's `--iridescent` brand gradient. */
const STOPS = [
  ["0", "#c9aaff"],
  ["0.28", "#fdffbc"],
  ["0.52", "#ffccfd"],
  ["0.76", "#b3e1ff"],
  ["1", "#8399ff"],
] as const;

/** The Unliq glyph for a dark container: a white cup holding a gradient drop. `gradientId` must be unique on the page; it is a
prop so this renders without hooks, in the share-image generator as well as in `LogoMark`. */
export function LogoGlyph({ size, gradientId }: { size: number; gradientId: string }) {
  return (
    <svg width={size} height={size} viewBox="12 12 40 40" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id={gradientId} gradientUnits="userSpaceOnUse" x1="8" y1="8" x2="56" y2="56">
          {STOPS.map(([offset, color]) => (
            <stop key={offset} offset={offset} stopColor={color} />
          ))}
        </linearGradient>
      </defs>
      <path d="M19 19v14a13 13 0 0 0 26 0V19" fill="none" stroke="#fff" strokeWidth="6.5" strokeLinecap="round" />
      <circle cx="32" cy="34" r="6.5" fill={`url(#${gradientId})`} />
    </svg>
  );
}
