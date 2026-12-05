"use client";

import { useSyncExternalStore } from "react";
import { currentTheme, onTheme, setTheme, type Theme } from "@/lib/theme";

/** Light or dark, as on xerg.ai: the same sun and moon, the one showing pressed. */
export function ThemeSwitch({ className = "" }: { className?: string }) {
  // On the server nothing is pressed; the browser knows (data-theme is set before the first paint).
  const theme = useSyncExternalStore(onTheme, currentTheme, () => null);
  return (
    <div role="group" aria-label="Color theme" className={`flex shrink-0 gap-0.5 rounded-[8px] border border-line p-0.5 ${className}`}>
      {(["light", "dark"] as const).map((t: Theme) => (
        <button
          key={t}
          type="button"
          aria-label={t === "light" ? "Light mode" : "Dark mode"}
          title={t === "light" ? "Light mode" : "Dark mode"}
          aria-pressed={theme === t}
          onClick={() => setTheme(t)}
          className="grid h-7 w-8 place-items-center rounded-[6px] text-ink-2 transition-colors duration-150 hover:text-ink aria-pressed:bg-ink aria-pressed:text-surface"
        >
          {t === "light" ? (
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" aria-hidden="true">
              <circle cx="12" cy="12" r="4" />
              <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
            </svg>
          ) : (
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z" />
            </svg>
          )}
        </button>
      ))}
    </div>
  );
}
