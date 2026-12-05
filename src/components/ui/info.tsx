"use client";

import { useId, useRef, useState, type ReactNode } from "react";
import { FLOATING, PLAIN, placeBy } from "./floating";

/**
 * What something means, one press away: an "i" beside a heading, a status or a column, opening a
 * short note with a link to the docs page that says the rest. Opens on a click or a tap (not on
 * hover, so it works on touch); Escape, a click outside or the "i" again closes it.
 */
export function Info({ about, children, href, onOpen, className = "" }: { /** What the note is about, for the button's name: "About {about}". */ about: string; children: ReactNode; /** The docs page that says more. */ href?: string; /** The note was opened. */ onOpen?: () => void; className?: string }) {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const note = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        ref={button}
        type="button"
        popoverTarget={id}
        aria-label={`About ${about}`}
        aria-expanded={open}
        className={`inline-grid h-[18px] w-[18px] shrink-0 place-items-center rounded-full border border-line-strong font-prose text-[11px] italic leading-none text-ink-2 transition-colors duration-150 hover:border-ink hover:text-ink aria-expanded:border-ink aria-expanded:bg-ink aria-expanded:text-surface ${className}`}
      >
        i
      </button>
      {/* A span, so an Info can sit inside a heading or a sentence. */}
      <span
        ref={note}
        id={id}
        popover="auto"
        role="note"
        // "beforetoggle" comes at once, each time. "toggle" comes a moment later, and an open followed
        // straight away by a close arrives as one event that says nothing opened. So the button's state
        // follows the first, and the note is placed (it can be measured by then) on the second.
        onBeforeToggle={(e) => {
          const opening = e.newState === "open";
          setOpen(opening);
          if (opening && note.current) note.current.style.visibility = "hidden"; // not drawn until it's in place
          if (opening) onOpen?.();
        }}
        onToggle={(e) => {
          if (e.newState !== "open" || !button.current || !note.current) return;
          placeBy(button.current, note.current);
          note.current.style.visibility = "";
        }}
        style={FLOATING}
        className={`w-[min(280px,calc(100vw-16px))] rounded-[4px] border border-line-strong bg-surface-raised p-3 font-prose text-[13px] leading-snug text-ink-2 shadow-menu ${PLAIN}`}
      >
        {children}
        {href && (
          <a href={href} target="_blank" rel="noreferrer" className="link mt-2 block w-fit text-[12px]">
            Read more in the docs
          </a>
        )}
      </span>
    </>
  );
}
