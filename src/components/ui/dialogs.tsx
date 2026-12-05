"use client";

import { useEffect, useId, useRef, type ReactNode } from "react";

const CLOSE = (
  <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
    <path d="M3 3l10 10M13 3L3 13" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
  </svg>
);

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])';

/**
 * A native modal dialog that follows `open`: the page behind can't be reached, Escape closes it, and
 * focus returns to what opened it. Tab goes round inside it (left alone, a browser lets it out to
 * its own toolbar).
 */
function useDialog(open: boolean) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      // Escape closes this dialog, not a sheet it was opened from, which listens for it too.
      if (e.key === "Escape") e.stopPropagation();
      if (e.key !== "Tab") return;
      const stops = [...d.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.getClientRects().length > 0);
      if (!stops.length) return;
      const at = document.activeElement;
      const outside = !d.contains(at) || at === d;
      if (e.shiftKey && (outside || at === stops[0])) {
        e.preventDefault();
        stops[stops.length - 1].focus();
      } else if (!e.shiftKey && (outside || at === stops[stops.length - 1])) {
        e.preventDefault();
        stops[0].focus();
      }
    };
    d.addEventListener("keydown", onKey);
    return () => {
      d.removeEventListener("keydown", onKey);
      // The app keeps a page it has left, hidden. A dialog still open on it would go on blocking
      // the page that replaced it (a link inside a drawer leads away): leaving closes it.
      if (d.open) d.close();
    };
  }, [open]);
  return ref;
}

/**
 * The details of one row, beside the list it came from: a panel at the right (the whole screen on
 * a phone). The list stays where it was, so closing it puts you back at the same row.
 */
export function Drawer({ open, title, onClose, children, footer }: { open: boolean; title: string; onClose: () => void; children: ReactNode; /** Actions, kept in view under the content. */ footer?: ReactNode }) {
  const ref = useDialog(open);
  const id = useId();
  return (
    <dialog
      ref={ref}
      aria-labelledby={id}
      onClose={onClose}
      // The backdrop is the dialog element itself; its contents fill the box.
      onClick={(e) => e.target === e.currentTarget && ref.current?.close()}
      className="m-0 h-dvh max-h-none w-screen max-w-none overflow-hidden border-0 bg-surface p-0 text-ink backdrop:bg-scrim md:ml-auto md:w-[min(520px,92vw)] md:border-l md:border-line-strong md:shadow-float"
    >
      {open && (
        <div className="flex h-full flex-col">
          <div className="flex shrink-0 items-start justify-between gap-3 border-b border-line py-3 pl-5 pr-3 pt-[max(0.75rem,env(safe-area-inset-top))]">
            <h2 id={id} className="min-w-0 break-words text-[18px] font-medium tracking-[-0.04em]">
              {title}
            </h2>
            <button type="button" onClick={() => ref.current?.close()} aria-label="Close" className="shrink-0 rounded-[2px] p-2 text-ink-2 hover:text-ink">
              {CLOSE}
            </button>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">{children}</div>
          {footer && <div className="flex shrink-0 flex-wrap justify-end gap-2 border-t border-line px-5 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">{footer}</div>}
        </div>
      )}
    </dialog>
  );
}

/**
 * Asked before anything that removes, revokes or can't be undone: what will happen, in a sentence,
 * and two buttons. Focus starts on Cancel, so Enter never confirms by accident.
 */
export function ConfirmDialog({ open, title, children, confirmLabel, danger = false, busy = false, onConfirm, onCancel }: { open: boolean; title: string; /** What will happen, and what can't be got back. */ children: ReactNode; /** The action, as a verb: "Disconnect", "Rotate secret". */ confirmLabel: string; danger?: boolean; busy?: boolean; onConfirm: () => void; onCancel: () => void }) {
  const ref = useDialog(open);
  const cancel = useRef<HTMLButtonElement>(null);
  const id = useId();
  useEffect(() => {
    if (open) cancel.current?.focus();
  }, [open]);
  return (
    <dialog
      ref={ref}
      role="alertdialog"
      aria-labelledby={id}
      aria-describedby={`${id}-what`}
      onClose={onCancel}
      onClick={(e) => e.target === e.currentTarget && !busy && ref.current?.close()}
      className="m-auto w-[min(420px,calc(100vw-24px))] rounded-[4px] border border-line-strong bg-surface-raised p-0 text-ink shadow-float backdrop:bg-scrim"
    >
      {open && (
        <div className="p-5">
          <h2 id={id} className="text-[16px] font-medium tracking-[-0.03em]">
            {title}
          </h2>
          <div id={`${id}-what`} className="mt-2 font-prose text-[13px] leading-snug text-ink-2">
            {children}
          </div>
          <div className="mt-5 flex flex-wrap justify-end gap-2">
            <button ref={cancel} type="button" disabled={busy} onClick={() => ref.current?.close()} className="h-9 rounded-[2px] border border-line-strong px-3 text-[13px] text-ink transition-colors duration-150 hover:bg-surface-hover disabled:opacity-50">
              Cancel
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={onConfirm}
              className={`h-9 rounded-[2px] px-3 text-[13px] transition-opacity duration-150 hover:opacity-90 disabled:opacity-50 ${danger ? "bg-danger text-surface" : "bg-ink text-surface"}`}
            >
              {confirmLabel}
            </button>
          </div>
        </div>
      )}
    </dialog>
  );
}
