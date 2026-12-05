import { parseArgs, type ParseArgsConfig } from "node:util";

/** A wrong command line: said on stderr with where to get help, exit code 2. */
export class UsageError extends Error {}

/** Something that went wrong doing the work: said on stderr, exit code 1. */
export class CliError extends Error {}

export const COMMON = {
  "data-dir": { type: "string" },
  json: { type: "boolean" },
  help: { type: "boolean", short: "h" },
} as const;

/** Parses a command's flags strictly: an unknown flag or a missing value is a UsageError. */
export function parse<T extends NonNullable<ParseArgsConfig["options"]>>(argv: string[], options: T, command: string) {
  try {
    return parseArgs({ args: argv, options: { ...COMMON, ...options }, allowPositionals: true, strict: true });
  } catch (err) {
    const msg = (err as Error).message.replace(/^.*?: /, "").replace(/\. To specify a positional argument.*$/, ".");
    throw new UsageError(`${msg} Try xerg ${command} --help.`);
  }
}

/** A whole number flag at least `min`, or the default. */
export function int(value: string | undefined, name: string, def: number, min = 1): number {
  if (value === undefined) return def;
  const n = Number(value);
  if (!Number.isInteger(n) || n < min) throw new UsageError(`--${name} takes a whole number of at least ${min}.`);
  return n;
}
