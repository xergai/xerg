"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { FLOATING, PLAIN, placeBy } from "./floating";

/**
 * A few words about what's under the pointer or has focus: an icon's name, an exact time, a full
 * id. Never anything needed to finish a task (that's Info, or a line on the page): tooltips don't
 * exist on touch. It stays while the pointer is on it or its trigger, and Escape puts it away.
 */
export function Tooltip({ text, children, focusable = false, className = "" }: { text: ReactNode; children: ReactNode; /** Give the trigger a place in the tab order (when it isn't a control already). */ focusable?: boolean; className?: string }) {
  const id = useId();
  const anchor = useRef<HTMLSpanElement>(null);
  const tip = useRef<HTMLSpanElement>(null);
  const hiding = useRef<number | undefined>(undefined);
  const [open, setOpen] = useState(false);
  const show = () => {
    window.clearTimeout(hiding.current);
    setOpen(true);
  };
  const hideSoon = () => {
    window.clearTimeout(hiding.current);
    hiding.current = window.setTimeout(() => setOpen(false), 120); // time to move from the trigger onto the tooltip
  };
  useEffect(() => {
    const el = tip.current;
    if (!el || !anchor.current || !open) return;
    el.showPopover();
    placeBy(anchor.current, el, "center");
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation(); // the tooltip goes, not the sheet it's in
      setOpen(false);
    };
    const away = () => setOpen(false);
    document.addEventListener("keydown", onKey, true);
    window.addEventListener("scroll", away, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      window.removeEventListener("scroll", away, true);
      if (el.matches(":popover-open")) el.hidePopover();
    };
  }, [open]);
  return (
    <span ref={anchor} tabIndex={focusable ? 0 : undefined} aria-describedby={open ? id : undefined} onPointerEnter={show} onPointerLeave={hideSoon} onFocus={show} onBlur={hideSoon} className={`inline-flex ${className}`}>
      {children}
      <span
        ref={tip}
        id={id}
        role="tooltip"
        popover="manual"
        onPointerEnter={show}
        onPointerLeave={hideSoon}
        style={FLOATING}
        className={`max-w-[min(320px,calc(100vw-16px))] rounded-[2px] border border-line-strong bg-ink px-2 py-1 font-prose text-[12px] leading-snug text-surface shadow-menu ${PLAIN}`}
      >
        {text}
      </span>
    </span>
  );
}
