"use client";

import { useEffect, useState } from "react";
import { exactTime, shortId, timeAgo, timeUntil } from "@/lib/format";
import { Tooltip } from "./tooltip";

/**
 * A time as people say it ("3 min ago"), with the exact time one hover or focus away. Stays current
 * while it's on screen. `until` is for a time still to come, such as an expiry: "in 6 d".
 */
export function RelativeTime({ at, until = false, className = "" }: { at: string | number | Date | null | undefined; until?: boolean; className?: string }) {
  // The clock is the browser's: nothing is shown until it has one, so the server's page and the browser's agree.
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    const tick = () => setNow(Date.now());
    tick();
    const timer = window.setInterval(tick, 30_000);
    return () => window.clearInterval(timer);
  }, []);
  const exact = exactTime(at);
  if (!exact) return null;
  return (
    <Tooltip text={exact} focusable className={className}>
      <time dateTime={new Date(at as string | number | Date).toISOString()}>{now === null ? "" : (until ? timeUntil : timeAgo)(at, now)}</time>
    </Tooltip>
  );
}

/** A commit, digest or id by its first characters, with the whole of it one hover away and a press to copy it. */
export function ShortId({ value, label = "id", className = "" }: { value: string | null | undefined; /** What it is, for the button's name: "Copy {label}". */ label?: string; className?: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1500);
    return () => window.clearTimeout(timer);
  }, [copied]);
  if (!value) return null;
  return (
    <Tooltip text={copied ? "Copied" : value} className={className}>
      <button
        type="button"
        aria-label={`Copy ${label} ${value}`}
        onClick={() => void navigator.clipboard?.writeText(value).then(() => setCopied(true), () => undefined)}
        className="rounded-[2px] font-mono text-[12px] text-ink-2 underline decoration-line decoration-dotted underline-offset-[3px] transition-colors duration-150 hover:text-ink"
      >
        {shortId(value)}
      </button>
    </Tooltip>
  );
}
