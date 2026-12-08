"use client";

import { useId, useRef, useState, type ReactNode } from "react";

import { Icon, type IconName } from "./Icon";

type RailSection = { title: string; icon: IconName; content: ReactNode };

/** A rail of section buttons beside one scrolling column of every section (a row of tabs on a phone). A button scrolls its section
into view and the rail follows the scrolling, so every field stays in the form and the browser's own checks still reach it. */
export function SectionRail({ sections, label }: { sections: RailSection[]; label: string }) {
  const id = useId();
  const column = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState(0);
  /** The section a button is scrolling to; until the scroll arrives (or a second passes), scrolling does not move the highlight. */
  const jumping = useRef<{ index: number; until: number } | null>(null);

  function show(index: number) {
    setActive(index);
    jumping.current = { index, until: Date.now() + 1_000 };
    const smooth = !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    document.getElementById(`${id}-${index}`)?.scrollIntoView({ block: "start", behavior: smooth ? "smooth" : "auto" });
    document.getElementById(`${id}-${index}-title`)?.focus({ preventScroll: true });
  }

  /** The active section is the last one whose top has scrolled past the column's top, or the last one once the end is reached. */
  function follow() {
    const box = column.current;
    if (!box) return;
    const atEnd = box.scrollTop + box.clientHeight >= box.scrollHeight - 2;
    const tops = sections.map((_, index) => document.getElementById(`${id}-${index}`)?.offsetTop ?? 0);
    const jump = jumping.current;
    if (jump) {
      const arrived = atEnd || Math.abs(box.scrollTop - (tops[jump.index] ?? 0)) <= 24;
      if (arrived || Date.now() > jump.until) jumping.current = null;
      return;
    }
    const passed = tops.filter((top) => top <= box.scrollTop + 24).length - 1;
    setActive(atEnd ? sections.length - 1 : Math.max(0, passed));
  }

  return (
    <>
      <nav className="section-rail" aria-label={label}>
        {sections.map((section, index) => (
          <button key={section.title} type="button" aria-current={index === active ? "true" : undefined} onClick={() => show(index)}>
            <Icon name={section.icon} size={20} weight="duotone" />
            <span>{section.title}</span>
          </button>
        ))}
      </nav>
      <div ref={column} className="section-rail-column scroll-area" onScroll={follow}>
        {sections.map((section, index) => (
          <section key={section.title} id={`${id}-${index}`} className="section-rail-section" aria-labelledby={`${id}-${index}-title`}>
            <h3 id={`${id}-${index}-title`} tabIndex={-1}>
              {section.title}
            </h3>
            {section.content}
          </section>
        ))}
      </div>
    </>
  );
}
