"use client";

import { useRef, type CSSProperties } from "react";

import { useRevealOnView } from "@/lib/useRevealOnView";

/** The process as a zigzag: numbered cards alternating either side of a centre line, rising in one after another on first view. */
export function ProcessSteps({ steps }: { steps: { title: string; body: string }[] }) {
  const ref = useRef<HTMLOListElement>(null);
  const reveal = useRevealOnView(ref);
  return (
    <ol ref={ref} className="process" data-reveal={reveal}>
      {steps.map((step, index) => (
        <li key={step.title} className="process-step" style={{ "--step-index": index } as CSSProperties}>
          <span className="process-number" aria-hidden="true">
            {index + 1}
          </span>
          <h3>{step.title}</h3>
          <p>{step.body}</p>
        </li>
      ))}
    </ol>
  );
}
