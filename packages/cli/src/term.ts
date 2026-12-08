import { homedir } from "node:os";
import { sep } from "node:path";
import { COMMAND, PACKAGE } from "./version";

/**
 * How text printed for a person looks: colour, the width to wrap at, a path as people write it, and
 * the words that start the command again. Nothing here touches what --json prints.
 */

type Env = Record<string, string | undefined>;

/**
 * Whether to colour what is printed. On a terminal, yes. Piped or sent to a file, no. NO_COLOR
 * (no-color.org) turns it off on a terminal too. FORCE_COLOR turns it on wherever the output goes,
 * for a pager that shows colour, and FORCE_COLOR=0 turns it off. With both set FORCE_COLOR decides,
 * as it does for Node.js itself.
 */
export function shouldColor(stream: { isTTY?: boolean } = process.stdout, env: Env = process.env): boolean {
  if (env.FORCE_COLOR !== undefined) return env.FORCE_COLOR !== "0" && env.FORCE_COLOR !== "false";
  if (env.NO_COLOR || env.TERM === "dumb") return false;
  return Boolean(stream.isTTY);
}

export interface Paint {
  bold: (s: string) => string;
  dim: (s: string) => string;
  green: (s: string) => string;
  amber: (s: string) => string;
  red: (s: string) => string;
  cyan: (s: string) => string;
}

/** The colours the command uses. With `on` false each one gives the text back unchanged. */
export function paint(on: boolean): Paint {
  const code = (open: number, close: number) => (s: string) => (on && s ? `\x1b[${open}m${s}\x1b[${close}m` : s);
  return { bold: code(1, 22), dim: code(2, 22), green: code(32, 39), amber: code(33, 39), red: code(31, 39), cyan: code(36, 39) };
}

/** The width to wrap at: the terminal's, kept between 60 and 100, and 80 where there is none. */
export function wrapWidth(stream: { isTTY?: boolean; columns?: number } = process.stdout): number {
  return stream.isTTY && stream.columns ? Math.max(60, Math.min(100, stream.columns)) : 80;
}

/**
 * Breaks text into lines of at most `room` characters. It breaks at `joiner` (a space unless given),
 * so a list given with ", " or " · " never breaks inside one of its entries. A piece longer than
 * `room` gets a line to itself.
 */
export function wrap(text: string, room: number, joiner = " "): string[] {
  const pieces = text.split(joiner);
  // What a line ends with when it breaks at the joiner: a comma stays, a space or a dot does not.
  const tail = joiner.trim() === "," ? "," : "";
  const lines: string[] = [];
  let line = "";
  for (const [i, piece] of pieces.entries()) {
    const last = i === pieces.length - 1;
    const next = line ? `${line}${joiner}${piece}` : piece;
    if (line && next.length + (last ? 0 : tail.length) > room) {
      lines.push(`${line}${tail}`);
      line = piece;
    } else line = next;
  }
  if (line) lines.push(line);
  // An entry of a list that is itself too long breaks at its spaces.
  return joiner === " " ? lines : lines.flatMap((l) => (l.length > room ? wrap(l, room) : [l]));
}

/** A path as people write it: ~ for the home folder. Windows has no ~, so there it is left whole. */
export function tidyPath(path: string, home: string = homedir(), platform: string = process.platform): string {
  return platform !== "win32" && home && (path === home || path.startsWith(`${home}${sep}`)) ? `~${path.slice(home.length)}` : path;
}

/** Whether npx started this command: npx runs a package from a folder named _npx. */
export function startedByNpx(script: string = process.argv[1] ?? ""): boolean {
  return script.includes(`${sep}_npx${sep}`);
}

/**
 * What to type to run the command again: `xerg` once it is installed, and npx with the package's
 * name when npx started this one, since then there may be no `xerg` to run.
 */
export function invocation(viaNpx: boolean = startedByNpx()): string {
  return viaNpx ? `npx ${PACKAGE}` : COMMAND;
}
