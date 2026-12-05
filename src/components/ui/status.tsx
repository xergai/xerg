import type { ReactNode } from "react";

export type Tone = "neutral" | "ok" | "warn" | "danger";

const TEXT: Record<Tone, string> = { neutral: "text-ink-2", ok: "text-ok", warn: "text-warn", danger: "text-danger" };

/** The mark beside a status: a different shape for each tone, so it reads without its colour. */
export function ToneMark({ tone }: { tone: Tone }) {
  return (
    <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="shrink-0">
      {tone === "ok" && <path d="M1.5 5.2 4 7.6 8.5 2.4" />}
      {tone === "warn" && <path d="M5 1.2 9.2 8.8H.8L5 1.2Z" />}
      {tone === "danger" && <path d="M2 2l6 6M8 2 2 8" />}
      {tone === "neutral" && <circle cx="5" cy="5" r="3.2" />}
    </svg>
  );
}

/**
 * One state, in a word or two: Current, Limited, Paused, Open. For a state that's true only
 * sometimes (stale, failed, not verified), show the chip only when it is, in place of a sentence
 * that's always there.
 */
export function StatusChip({ tone = "neutral", children, className = "" }: { tone?: Tone; children: ReactNode; className?: string }) {
  return (
    <span className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-[2px] border border-line px-1.5 py-0.5 text-[12px] leading-none ${TEXT[tone]} ${className}`}>
      <ToneMark tone={tone} />
      {children}
    </span>
  );
}

const NOTICE: Record<Tone, string> = {
  neutral: "border-line bg-surface-2 text-ink-2",
  ok: "border-line bg-surface-2 text-ink-2",
  warn: "border-warn bg-warn-soft text-ink-2",
  danger: "border-danger bg-danger-soft text-ink-2",
};

/**
 * What just happened, next to what caused it: an error, a warning or "Saved". An error or a warning
 * is announced at once (role="alert"); the rest when the reader is free (role="status").
 */
export function Notice({ tone = "neutral", children, className = "" }: { tone?: Tone; children: ReactNode; className?: string }) {
  const urgent = tone === "danger" || tone === "warn";
  return (
    <p role={urgent ? "alert" : "status"} className={`flex items-start gap-2 rounded-[2px] border px-3 py-2 font-prose text-[13px] leading-snug ${NOTICE[tone]} ${className}`}>
      <span className={`mt-[3px] ${TEXT[tone]}`}>
        <ToneMark tone={tone} />
      </span>
      <span className="min-w-0">{children}</span>
    </p>
  );
}
