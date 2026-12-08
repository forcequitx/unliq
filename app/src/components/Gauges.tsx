import type { CSSProperties } from "react";

import { SCORE_LEVEL_TEXT, type ScoreLevel } from "@/lib/format";

const SEGMENTS = 20;

/** An account score as a half ring of 20 segments lit up to the score, each coloured by the band its middle falls in (below `arm`,
up to `trigger`, then the rescue zone). The figure sits inside the ring, so nothing draws over it; null means unbounded. */
export function ScoreSegments({ score, arm, trigger, max, level }: { score: bigint | null; arm: number; trigger: number; max: number; level: ScoreLevel }) {
  const value = score === null ? max : Math.min(Number(score), max);
  const point = (fraction: number) => {
    const angle = (-90 + fraction * 180) * (Math.PI / 180);
    return `${(70 + Math.sin(angle) * 56).toFixed(2)} ${(74 - Math.cos(angle) * 56).toFixed(2)}`;
  };
  const figure = score === null ? "∞" : score.toString();
  return (
    <span className="score-segments">
      <svg viewBox="0 0 140 84" role="img" aria-label={`Account score ${figure} of ${max}, ${SCORE_LEVEL_TEXT[level]}`}>
        {Array.from({ length: SEGMENTS }, (_, index) => {
          const middle = ((index + 0.5) / SEGMENTS) * max;
          const band = middle >= trigger ? "danger" : middle >= arm ? "armed" : "safe";
          const gap = 0.009;
          return <path key={index} d={`M${point(index / SEGMENTS + gap)} A56 56 0 0 1 ${point((index + 1) / SEGMENTS - gap)}`} className="score-segment" data-band={value >= middle ? band : "off"} />;
        })}
        <text x="70" y="62" className="score-segments-figure" data-level={level}>
          {figure}
        </text>
        <text x="70" y="75" className="score-segments-scale">
          of {max}
        </text>
      </svg>
      <span className="score-level" data-level={level}>
        {SCORE_LEVEL_TEXT[level]}
      </span>
    </span>
  );
}

/** A ring filled to `fraction` (0 to 1) with a figure and a caption inside; the hole shows the surface the ring sits on. `good`
fills it green, for a share where more is safer. */
export function Ring({ fraction, figure, caption, tone }: { fraction: number; figure: string; caption: string; tone?: "good" }) {
  const fill = Math.round(Math.max(0, Math.min(1, fraction)) * 100);
  return (
    <span className="ring" data-tone={tone} style={{ "--fill": fill } as CSSProperties} role="img" aria-label={`${figure} ${caption}`}>
      <span aria-hidden="true">
        <strong>{figure}</strong>
        <small>{caption}</small>
      </span>
    </span>
  );
}
