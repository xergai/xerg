"use client";

import { useId, useRef, useState } from "react";
import { FLOATING, PLAIN, placeBy } from "./floating";

export interface MenuItem {
  label: string;
  onSelect: () => void;
  /** Removes or revokes something: drawn in red, and best followed by a ConfirmDialog. */
  danger?: boolean;
  disabled?: boolean;
}

/**
 * The actions for one row, behind a "…" button, so a table isn't a wall of buttons. The arrow keys
 * move between actions; Escape closes it and focus goes back to the button.
 */
export function RowMenu({ label, items, className = "" }: { /** What the actions are for: "Actions for {label}". */ label: string; items: MenuItem[]; className?: string }) {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const options = () => [...(menu.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') ?? [])];
  return (
    <>
      <button
        ref={button}
        type="button"
        popoverTarget={id}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Actions for ${label}`}
        className={`grid h-8 w-8 shrink-0 place-items-center rounded-[2px] text-ink-2 transition-colors duration-150 hover:bg-surface-hover hover:text-ink aria-expanded:bg-surface-hover aria-expanded:text-ink ${className}`}
      >
        <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
          <circle cx="3" cy="8" r="1.4" />
          <circle cx="8" cy="8" r="1.4" />
          <circle cx="13" cy="8" r="1.4" />
        </svg>
      </button>
      <div
        ref={menu}
        id={id}
        popover="auto"
        role="menu"
        aria-label={`Actions for ${label}`}
        // As in Info: the button's state follows "beforetoggle", which comes at once; the menu is placed on "toggle".
        onBeforeToggle={(e) => {
          const opening = e.newState === "open";
          setOpen(opening);
          if (opening && menu.current) menu.current.style.visibility = "hidden"; // not drawn until it's in place
        }}
        onToggle={(e) => {
          if (e.newState !== "open" || !button.current || !menu.current) return;
          placeBy(button.current, menu.current, "end");
          menu.current.style.visibility = "";
          options()[0]?.focus();
        }}
        onKeyDown={(e) => {
          const all = options();
          const at = all.indexOf(document.activeElement as HTMLButtonElement);
          const to = e.key === "ArrowDown" ? all[(at + 1) % all.length] : e.key === "ArrowUp" ? all[(at - 1 + all.length) % all.length] : e.key === "Home" ? all[0] : e.key === "End" ? all[all.length - 1] : null;
          if (to) {
            e.preventDefault();
            to.focus();
          } else if (e.key === "Tab") menu.current?.hidePopover();
        }}
        style={FLOATING}
        className={`min-w-[180px] max-w-[min(280px,calc(100vw-16px))] rounded-[4px] border border-line-strong bg-surface-raised p-1 text-[13px] shadow-menu ${PLAIN}`}
      >
        {items.map((item) => (
          <button
            key={item.label}
            type="button"
            role="menuitem"
            disabled={item.disabled}
            onClick={() => {
              menu.current?.hidePopover();
              button.current?.focus();
              item.onSelect();
            }}
            className={`block w-full rounded-[2px] px-2.5 py-1.5 text-left transition-colors duration-150 hover:bg-surface-hover focus-visible:bg-surface-hover disabled:opacity-50 ${item.danger ? "text-danger" : "text-ink"}`}
          >
            {item.label}
          </button>
        ))}
      </div>
    </>
  );
}
