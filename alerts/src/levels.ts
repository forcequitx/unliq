/** Alert levels by Phoenix score (liquidation at 1000), with hysteresis so a score hovering at a threshold alerts once. */

export const ALERT_LEVELS = [
  { score: 700n, name: "Watch" },
  { score: 850n, name: "Danger" },
  { score: 950n, name: "Critical" },
] as const;

/** A level is kept until the score falls this far below its threshold. */
const LEVEL_HYSTERESIS = 50n;

/** The level for `score` given the level already reported; null score (no positive collateral) is the highest level. */
export function nextLevel(previous: number, score: bigint | null): number {
  if (score === null) return ALERT_LEVELS.length;
  const reached = ALERT_LEVELS.filter((level) => score >= level.score).length;
  let level = Math.min(previous, ALERT_LEVELS.length);
  while (level > reached && score < ALERT_LEVELS[level - 1]!.score - LEVEL_HYSTERESIS) level -= 1;
  return Math.max(level, reached);
}
