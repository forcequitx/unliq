"use client";

import { useRef, useState, type KeyboardEvent } from "react";

import { Icon } from "./Icon";

export type FaqItem = { topic: string; question: string; answer: string };

/** Questions one at a time: previous and next buttons, and a dot per question that works as a tab with arrow keys.
Every answer is laid out in the same cell, so the card keeps the height of the longest and never jumps. */
export function FaqCarousel({ items }: { items: FaqItem[] }) {
  const [current, setCurrent] = useState(0);
  const dots = useRef<(HTMLButtonElement | null)[]>([]);
  const go = (index: number) => setCurrent((index + items.length) % items.length);

  function onDotKey(event: KeyboardEvent<HTMLButtonElement>) {
    const next = event.key === "ArrowRight" ? current + 1 : event.key === "ArrowLeft" ? current - 1 : event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 : null;
    if (next === null) return;
    event.preventDefault();
    const index = (next + items.length) % items.length;
    setCurrent(index);
    dots.current[index]?.focus();
  }

  return (
    <div className="faq">
      <div className="faq-card" role="tabpanel" id="faq-panel" aria-labelledby={`faq-tab-${current}`}>
        {items.map((entry, index) => (
          <div key={entry.question} className="faq-slide" data-active={index === current} aria-hidden={index !== current} inert={index !== current}>
            <span className="faq-topic">
              {entry.topic} · {index + 1} of {items.length}
            </span>
            <h3>{entry.question}</h3>
            <p>{entry.answer}</p>
          </div>
        ))}
      </div>
      <div className="faq-nav">
        <button type="button" className="btn faq-step" onClick={() => go(current - 1)} aria-label="Previous question">
          <Icon name="arrowLeft" size={20} />
        </button>
        <div className="faq-dots" role="tablist" aria-label="Questions">
          {items.map((entry, index) => (
            <button
              key={entry.question}
              ref={(element) => {
                dots.current[index] = element;
              }}
              type="button"
              role="tab"
              id={`faq-tab-${index}`}
              aria-selected={index === current}
              aria-controls="faq-panel"
              aria-label={entry.question}
              tabIndex={index === current ? 0 : -1}
              className="faq-dot"
              onClick={() => setCurrent(index)}
              onKeyDown={onDotKey}
            />
          ))}
        </div>
        <button type="button" className="btn faq-step" onClick={() => go(current + 1)} aria-label="Next question">
          <Icon name="arrow" size={20} />
        </button>
      </div>
    </div>
  );
}
