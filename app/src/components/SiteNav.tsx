"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { ButtonLabel } from "./ButtonParts";
import { Icon, type IconName } from "./Icon";
import { LogoMark } from "./LogoMark";

const LINKS = [
  { href: "/", label: "Home", page: "home", icon: "home" },
  { href: "/#how", label: "How it works", page: null, icon: "info" },
  { href: "/#safety", label: "Safety", page: null, icon: "shield" },
  { href: "/app", label: "Dashboard", page: null, icon: "dashboard" },
] as const satisfies readonly { href: string; label: string; page: string | null; icon: IconName }[];

/** Floating navigation bar of the landing page and the demo: a Menu button opens the links in a panel under the bar and dims and
blurs the page behind it. */
export function SiteNav({ current, action }: { current: "home" | "demo"; action?: ReactNode }) {
  const menu = useRef<HTMLUListElement>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!Object.hasOwn(HTMLElement.prototype, "popover")) {
      void import("@oddbird/popover-polyfill");
    }
    const list = menu.current;
    if (!list) return;
    const sync = (event: Event) => setOpen((event as ToggleEvent).newState === "open");
    list.addEventListener("toggle", sync);
    return () => list.removeEventListener("toggle", sync);
  }, []);

  return (
    <header className="nav" data-menu-open={open}>
      <div className="nav-scrim" aria-hidden="true" />
      <nav className="nav-inner" aria-label="Main">
        <Link href="/" className="nav-mark" aria-label="Unliq home">
          <LogoMark size={30} />
        </Link>
        <div className="nav-bar">
          <button type="button" className="nav-link nav-menu-button" popoverTarget="site-menu" aria-controls="site-menu">
            <span className="menu-icon" aria-hidden="true">
              <span />
              <span />
            </span>
            Menu
          </button>
          <ul id="site-menu" ref={menu} popover="auto" className="nav-menu scroll-area" data-lenis-prevent>
            {LINKS.map((link) => (
              <li key={link.href}>
                <Link href={link.href} className="nav-menu-link" aria-current={link.page === current ? "page" : undefined} onClick={() => menu.current?.hidePopover()}>
                  <Icon name={link.icon} size={18} />
                  <ButtonLabel>{link.label}</ButtonLabel>
                </Link>
              </li>
            ))}
          </ul>
          {action}
        </div>
      </nav>
    </header>
  );
}
