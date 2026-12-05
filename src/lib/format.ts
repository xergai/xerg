/**
 * How times, durations and ids read in the app: "3 min ago", "15 min", "33c780c". The exact value
 * stays one hover away (RelativeTime, ShortId in src/components/ui). Shared with the CLI viewer:
 * nothing here may import the hosted app.
 */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** How long ago `at` was, as people say it: just now, 3 min ago, 2 h ago, 13 d ago, then the date. */
export function timeAgo(at: string | number | Date | null | undefined, now: number = Date.now()): string {
  const then = at == null ? NaN : new Date(at).getTime();
  if (Number.isNaN(then)) return "";
  const gone = now - then;
  if (gone < MINUTE) return "just now"; // and anything a slow clock puts in the future
  if (gone < HOUR) return `${Math.floor(gone / MINUTE)} min ago`;
  if (gone < DAY) return `${Math.floor(gone / HOUR)} h ago`;
  if (gone < 60 * DAY) return `${Math.floor(gone / DAY)} d ago`;
  return shortDate(then, now);
}

/** How far off `at` is, for something still to come (an expiry): in 3 min, in 2 h, in 6 d, then on its date. Once it has passed, how long ago. */
export function timeUntil(at: string | number | Date | null | undefined, now: number = Date.now()): string {
  const then = at == null ? NaN : new Date(at).getTime();
  if (Number.isNaN(then)) return "";
  const left = then - now;
  if (left <= 0) return timeAgo(at, now);
  if (left < MINUTE) return "in under a minute";
  if (left < HOUR) return `in ${Math.floor(left / MINUTE)} min`;
  if (left < DAY) return `in ${Math.floor(left / HOUR)} h`;
  if (left < 60 * DAY) return `in ${Math.floor(left / DAY)} d`;
  return `on ${shortDate(then, now)}`;
}

/** A date without its time: 12 Nov, with the year when it isn't this one. */
export function shortDate(at: string | number | Date, now: number = Date.now()): string {
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return "";
  const sameYear = d.getUTCFullYear() === new Date(now).getUTCFullYear();
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "short", ...(sameYear ? {} : { year: "numeric" }), timeZone: "UTC" });
}

/** The exact time, said one way everywhere: 12 Nov 2026, 22:50:44 UTC. */
export function exactTime(at: string | number | Date | null | undefined): string {
  const d = at == null ? null : new Date(at);
  if (!d || Number.isNaN(d.getTime())) return "";
  const date = d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
  const time = d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false, timeZone: "UTC" });
  return `${date}, ${time} UTC`;
}

/** A length of time in its largest whole unit: 45 s, 15 min, 1 h, 2 d. Uneven lengths keep one decimal (1.5 h). */
export function duration(seconds: number | null | undefined): string {
  if (seconds == null || !Number.isFinite(seconds) || seconds < 0) return "";
  const units: [number, string][] = [
    [86_400, "d"],
    [3_600, "h"],
    [60, "min"],
  ];
  for (const [size, unit] of units) {
    if (seconds < size) continue;
    const n = seconds / size;
    return `${Number.isInteger(n) ? n : Math.round(n * 10) / 10} ${unit}`;
  }
  return `${Math.round(seconds)} s`;
}

/** The short form of a commit, digest or id: its first 7 characters (8 for a UUID's first group), after any "sha256:". */
export function shortId(value: string | null | undefined): string {
  if (!value) return "";
  const bare = value.replace(/^[a-z0-9]+:/i, (prefix) => (/^sha\d+:$/i.test(prefix) ? "" : prefix));
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(bare)) return bare.slice(0, 8);
  return bare.length > 12 ? bare.slice(0, 7) : bare;
}
