"use client";

import { Fragment, useRef, type CSSProperties } from "react";

import { useRevealOnView } from "@/lib/useRevealOnView";

/** Text whose words fade and rise in one after another: on page load, or the first time it scrolls into view.
Screen readers get the sentence once from a hidden copy; the animated words are hidden from them. */
export function WordReveal({ as: Tag, text, trigger, id }: { as: "h2" | "p"; text: string; trigger: "load" | "view"; id?: string }) {
  const ref = useRef<HTMLHeadingElement & HTMLParagraphElement>(null);
  const state = useRevealOnView(ref, trigger === "view");

  return (
    <Tag ref={ref} id={id} className={`words words-${trigger}`} data-reveal={state} style={{ "--word-count": text.split(" ").length } as CSSProperties}>
      <span className="visually-hidden">{text}</span>
      <span aria-hidden="true">
        {text.split(" ").map((word, index) => (
          <Fragment key={index}>
            {index > 0 && " "}
            <span className="word" style={{ "--word-index": index } as CSSProperties}>
              {word}
            </span>
          </Fragment>
        ))}
      </span>
    </Tag>
  );
}
