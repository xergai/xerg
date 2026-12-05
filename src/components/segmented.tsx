"use client";

/** Two or three options in a hairline box; the chosen one is inverted. */
export function Segmented<T extends string>({
  label,
  options,
  value,
  onChange,
  className = "",
  dashed = false,
  large = false,
}: {
  label: string;
  options: readonly (readonly [T, string, string?])[];
  value: T;
  onChange: (v: T) => void;
  className?: string;
  dashed?: boolean;
  /** The graph's controls: 32px tall, 12px type (more compact on phones). */
  large?: boolean;
}) {
  return (
    <div
      role="group"
      aria-label={label}
      className={`flex shrink-0 rounded-[2px] border ${dashed ? "border-dashed" : ""} border-line bg-surface p-0.5 ${large ? "gap-0.5 text-[11px] md:text-[12px]" : "text-[11px]"} ${className}`}
    >
      {options.map(([v, text, aria]) => (
        <button
          key={v}
          type="button"
          aria-pressed={value === v}
          aria-label={aria}
          onClick={() => onChange(v)}
          className={`rounded-[2px] transition-colors duration-150 ${large ? "h-[24px] px-1 md:h-[26px] md:px-[9px]" : "px-2 py-1"} ${
            value === v ? "bg-ink text-surface" : "text-ink-2 hover:text-ink"
          }`}
        >
          {text}
        </button>
      ))}
    </div>
  );
}
