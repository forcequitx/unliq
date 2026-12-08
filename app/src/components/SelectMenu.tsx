"use client";

import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";

import { Icon } from "./Icon";

export type SelectOption<T extends string> = { value: T; label: string };

type Props<T extends string> = {
  label: string;
  value: T;
  options: readonly SelectOption<T>[];
  onChange: (value: T) => void;
  /** Which edge of the button the list lines up with; "end" keeps a list near the right edge on screen. */
  align?: "start" | "end";
};

/** Lists longer than this get a search box above the options. */
const SEARCH_FROM = 10;

/** A button that opens a list of options (the listbox pattern), drawn the same in every browser unlike a native select.
A long list opens with a search box; typing narrows it, Arrow Down moves into the options and Enter picks the first match. */
export function SelectMenu<T extends string>({ label, value, options, onChange, align = "start" }: Props<T>) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const id = useId();
  const current = options.find((option) => option.value === value) ?? options[0];
  const searchable = options.length > SEARCH_FROM;
  const needle = query.trim().toLowerCase();
  const shown = needle ? options.filter((option) => option.label.toLowerCase().includes(needle)) : options;

  useEffect(() => {
    if (!open) return;
    if (searchable) search.current?.focus();
    else list.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus();
    const outside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open, searchable]);

  function toggle(next: boolean) {
    setQuery("");
    setOpen(next);
  }

  function close() {
    toggle(false);
    button.current?.focus();
  }

  function choose(next: T) {
    onChange(next);
    close();
  }

  function onPopupKey(event: KeyboardEvent<HTMLDivElement>) {
    const inSearch = event.target === search.current;
    const items = [...(list.current?.querySelectorAll<HTMLElement>('[role="option"]') ?? [])];
    const at = items.indexOf(document.activeElement as HTMLElement);
    const move = { ArrowDown: at + 1, ArrowUp: at - 1, ...(inSearch ? {} : { Home: 0, End: items.length - 1 }) }[event.key];
    if (move !== undefined) {
      event.preventDefault();
      if (move < 0 && searchable) search.current?.focus();
      else items[Math.max(0, Math.min(items.length - 1, move))]?.focus();
    } else if (event.key === "Enter" && inSearch && shown[0]) {
      event.preventDefault();
      choose(shown[0].value);
    } else if (event.key === "Escape") {
      event.preventDefault();
      close();
    } else if (event.key === "Tab") {
      toggle(false);
    }
  }

  return (
    <div ref={root} className="select-menu">
      <button
        ref={button}
        type="button"
        className="select-menu-button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => toggle(!open)}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            toggle(true);
          }
        }}
      >
        <span className="select-menu-label">{label}</span>
        <span className="select-menu-value">{current?.label}</span>
        <span className="select-menu-caret">
          <Icon name="caretDown" size={14} weight="bold" />
        </span>
      </button>
      {open && (
        <div className="select-menu-list" data-align={align} onKeyDown={onPopupKey}>
          {searchable && (
            <label className="select-menu-search">
              <Icon name="search" size={16} />
              <input
                ref={search}
                type="search"
                value={query}
                onChange={(event) => setQuery(event.currentTarget.value)}
                placeholder="Search"
                aria-label={`Search ${label.toLowerCase()}`}
                aria-controls={id}
                autoComplete="off"
                spellCheck={false}
              />
            </label>
          )}
          <div ref={list} id={id} className="select-menu-options scroll-area" role="listbox" aria-label={label}>
            {shown.map((option) => (
              <button key={option.value} type="button" role="option" aria-selected={option.value === value} tabIndex={-1} onClick={() => choose(option.value)}>
                <span className="select-menu-check">{option.value === value && <Icon name="check" size={16} weight="bold" />}</span>
                <span>{option.label}</span>
              </button>
            ))}
            {shown.length === 0 && <p className="select-menu-empty">Nothing matches “{query.trim()}”.</p>}
          </div>
        </div>
      )}
    </div>
  );
}
