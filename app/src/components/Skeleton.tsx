/** A pulsing bar standing in for content that is on its way, inside the same markup the content will use: `value` for a figure,
`text` for a line of text and `tile` for an icon tile. Hidden from screen readers; the loading container announces itself. */
export function SkeletonBar({ shape = "value" }: { shape?: "value" | "text" | "tile" }) {
  return <span className={`skeleton skeleton-${shape}`} aria-hidden="true" />;
}

/** A single figure still loading, with "Loading" for screen readers in place of the figure. */
export function SkeletonValue() {
  return (
    <>
      <SkeletonBar />
      <span className="visually-hidden">Loading</span>
    </>
  );
}
