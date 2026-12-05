/**
 * A workspace's setup: what Xerg scans from its GitHub install. Owners and admins choose it after
 * installing (the quick setup is the defaults) and can run it again from Settings; every later scan
 * follows it, and the scan route enforces "read source files" and left-out apps on the server. Saved per workspace
 * (`workspaces.setup`); null until someone runs setup, which means the defaults.
 */

export interface SetupChoices {
  /** null: every repo the install can see. Otherwise only these (owner/name). */
  repos: string[] | null;
  /** Read source files for imports and API hostnames. Off: config files and env names only. */
  readSource: boolean;
  /** Mark services found in manifests, env names or connected accounts that no source file imports or calls. */
  findUnused: boolean;
  /** Scan forks and archived repos too. */
  forksAndArchived: boolean;
  /** Apps (folders) left out, as "owner/name:path/to/app": their files are never read. */
  skip: string[];
}

/** The quick setup: every repo the install can see (but forks and archived ones), source files read. */
export const QUICK_SETUP: SetupChoices = { repos: null, readSource: true, findUnused: false, forksAndArchived: false, skip: [] };

const MAX_CHOSEN = 1000;
/** owner/name as GitHub allows them (no "." or ".." for a name). */
const REPO_NAME = /^[A-Za-z0-9-]+\/(?!\.\.?$)[\w.-]+$/;
/** A folder inside a repo: relative, no "." or ".." parts, no backslashes or control characters. */
const FOLDER = /^(?!\.\.?(\/|$))[^/\\:\x00-\x1f]+(\/(?!\.\.?(\/|$))[^/\\:\x00-\x1f]+)*$/;

/** "owner/name:path" for an app left out. */
export const appKey = (repo: string, dir: string) => `${repo}:${dir}`;
const splitKey = (key: string) => {
  const at = key.indexOf(":");
  return { repo: key.slice(0, at), dir: key.slice(at + 1) };
};
const isAppKey = (v: unknown): v is string => {
  if (typeof v !== "string" || !v.includes(":")) return false;
  const { repo, dir } = splitKey(v);
  return REPO_NAME.test(repo) && FOLDER.test(dir);
};

/** Saved or sent choices, checked, with defaults for anything missing. */
export function parseSetup(raw: unknown): SetupChoices {
  const x = raw && typeof raw === "object" ? (raw as Partial<Record<keyof SetupChoices, unknown>>) : {};
  const repos = Array.isArray(x.repos)
    ? [...new Set(x.repos.filter((r): r is string => typeof r === "string" && REPO_NAME.test(r)))].slice(0, MAX_CHOSEN)
    : null;
  const readSource = typeof x.readSource === "boolean" ? x.readSource : QUICK_SETUP.readSource;
  return {
    repos,
    readSource,
    // Without source files there's nothing to tell used from unused.
    findUnused: readSource && (typeof x.findUnused === "boolean" ? x.findUnused : QUICK_SETUP.findUnused),
    forksAndArchived: typeof x.forksAndArchived === "boolean" ? x.forksAndArchived : QUICK_SETUP.forksAndArchived,
    skip: Array.isArray(x.skip) ? [...new Set(x.skip.filter(isAppKey))].slice(0, MAX_CHOSEN) : [],
  };
}

export const isQuickSetup = (c: SetupChoices) =>
  c.repos === null &&
  c.readSource === QUICK_SETUP.readSource &&
  c.findUnused === QUICK_SETUP.findUnused &&
  c.forksAndArchived === QUICK_SETUP.forksAndArchived &&
  c.skip.length === 0;

/** The folders setup leaves out of one repo. */
export const leftOutDirs = (c: SetupChoices, repo: string): string[] =>
  c.skip.map(splitKey).filter((k) => k.repo.toLowerCase() === repo.toLowerCase()).map((k) => k.dir);

/** Whether a file is in a folder that's left out. */
export const inLeftOut = (path: string, dirs: readonly string[]) => dirs.some((d) => path === d || path.startsWith(`${d}/`));

/** A repo as the install lists it. */
export interface ListedRepo {
  fullName: string;
  archived: boolean;
  fork?: boolean;
}

/** Whether forks and archived repos are left out leaves this one out. */
export const leftOutAsForkOrArchived = (r: ListedRepo, c: SetupChoices) => !c.forksAndArchived && (r.archived || Boolean(r.fork));

/** The repos setup scans, from what the install can see. GitHub's own install scope still applies. */
export function reposToScan<R extends ListedRepo>(all: R[], c: SetupChoices): R[] {
  const chosen = c.repos ? new Set(c.repos.map((r) => r.toLowerCase())) : null;
  return all.filter((r) => !leftOutAsForkOrArchived(r, c) && (!chosen || chosen.has(r.fullName.toLowerCase())));
}
