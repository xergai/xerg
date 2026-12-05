/**
 * Where a floating box goes: under its anchor (above it when there's no room below), kept inside
 * the window. For a box in the top layer (a popover), which is placed by the window's coordinates.
 */
export function placeBy(anchor: HTMLElement, box: HTMLElement, align: "start" | "end" | "center" = "start", gap = 6) {
  const a = anchor.getBoundingClientRect();
  const w = box.offsetWidth;
  const h = box.offsetHeight;
  const vw = document.documentElement.clientWidth;
  const left = align === "end" ? a.right - w : align === "center" ? a.left + a.width / 2 - w / 2 : a.left;
  const below = a.bottom + gap;
  const top = below + h > window.innerHeight - 8 && a.top - gap - h >= 8 ? a.top - gap - h : below;
  box.style.left = `${Math.round(Math.max(8, Math.min(left, vw - w - 8)))}px`;
  box.style.top = `${Math.round(top)}px`;
}

/** A popover's own box, without the browser's centring: placeBy sets where it goes. */
export const FLOATING = { inset: "auto", margin: 0 } as const;

/** A floating box is drawn above the page but inherits its type from where it's written: a heading's capitals, a chip's single line. This puts it back to plain text. */
export const PLAIN = "text-left font-normal normal-case not-italic tracking-normal whitespace-normal";
