import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, readFileSync, readdirSync, statSync } from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
import ignore, { type Ignore } from "ignore";
import type { RepoFile, RepoMeta } from "../graph/types";
import { HOSTED_LIMITS, selectFiles, type ReadLimits } from "./paths";
import { repoIdentity, withoutCredentials } from "./repo-id";

/**
 * Reads a checkout on disk the way fetchRepoSnapshot (github.ts) reads a repo through GitHub's API:
 * the file list, then only the files selectFiles() picks, so the CLI scans exactly what the app would.
 * Used by the CLI and by scripts. It only reads:
 * - git is asked for the file list, the commit, the remote and whether there are changes, with
 *   optional locks off (so not even the index is refreshed) and the repo's fsmonitor off;
 * - without git, or in a folder that isn't a repo's top folder, the folder is walked, honouring
 *   .gitignore files (the CLI's discover() turns a path inside a repo into the repo first);
 * - sizes come from lstat, and nothing is opened unless it's picked: never a real .env file;
 * - symlinks, submodules and anything outside the checkout are skipped.
 */

export interface Checkout {
  /** The folder read. */
  root: string;
  meta: RepoMeta;
  files: RepoFile[];
  paths: string[];
  /** The remote the name came from, without credentials, or null. Kept by the CLI, never put on the graph. */
  remote: string | null;
  /** Read without git (not installed, or not a repo). */
  withoutGit: boolean;
}

const GIT_ENV = { GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" };

/** Runs a read-only git command; null if git is missing or the command fails. */
function git(cwd: string, args: string[]): string | null {
  try {
    return execFileSync("git", ["-c", "core.fsmonitor=false", "-c", "core.untrackedCache=false", "-c", "core.quotePath=false", "--no-optional-locks", ...args], {
      cwd,
      encoding: "utf8",
      env: { ...process.env, ...GIT_ENV },
      stdio: ["ignore", "pipe", "ignore"],
      maxBuffer: 256 * 1024 * 1024,
      windowsHide: true,
    });
  } catch {
    return null;
  }
}

/** The top folder of the git repo holding `dir`, or null. */
export function gitRoot(dir: string): string | null {
  const top = git(dir, ["rev-parse", "--show-toplevel"])?.trim();
  if (top) return resolve(top);
  // No git installed: look for a .git folder (or file, for worktrees and submodules) upwards.
  for (let d = resolve(dir); ; d = dirname(d)) {
    if (existsSync(join(d, ".git"))) return d;
    if (dirname(d) === d) return null;
  }
}

/** The remote a repo's name comes from: origin, else upstream, else the first. */
function pickRemote(names: string[]): string | undefined {
  return names.find((n) => n === "origin") ?? names.find((n) => n === "upstream") ?? [...names].sort()[0];
}

/** A .git folder read by hand, for when git isn't installed: the remote URL and the commit. */
function readDotGit(root: string): { remote: string | null; commit?: string; branch?: string } {
  let gitDir = join(root, ".git");
  try {
    if (statSync(gitDir).isFile()) {
      const m = /^gitdir:\s*(.+)$/m.exec(readFileSync(gitDir, "utf8"));
      if (m) gitDir = resolve(root, m[1].trim());
    }
    const config = readFileSync(join(gitDir, "config"), "utf8");
    const remotes = new Map<string, string>();
    let current: string | null = null;
    for (const line of config.split(/\r?\n/)) {
      const section = /^\s*\[remote\s+"([^"]+)"\]/.exec(line);
      if (section) current = section[1];
      else if (/^\s*\[/.test(line)) current = null;
      else if (current) {
        const url = /^\s*url\s*=\s*(.+)$/.exec(line);
        if (url) remotes.set(current, url[1].trim());
      }
    }
    const name = pickRemote([...remotes.keys()]);
    const head = readFileSync(join(gitDir, "HEAD"), "utf8").trim();
    let commit: string | undefined;
    let branch: string | undefined;
    const ref = /^ref:\s*(.+)$/.exec(head)?.[1];
    if (ref) {
      branch = ref.replace(/^refs\/heads\//, "");
      try {
        commit = readFileSync(join(gitDir, ref), "utf8").trim();
      } catch {
        const packed = existsSync(join(gitDir, "packed-refs")) ? readFileSync(join(gitDir, "packed-refs"), "utf8") : "";
        commit = new RegExp(`^([0-9a-f]{40}) ${ref.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "m").exec(packed)?.[1];
      }
    } else if (/^[0-9a-f]{40}$/.test(head)) commit = head;
    return { remote: name ? remotes.get(name)! : null, commit, branch };
  } catch {
    return { remote: null };
  }
}

/** Every file under `root`, by .gitignore rules (each folder's own file applies below it). */
function walk(root: string): string[] {
  const out: string[] = [];
  const visit = (dir: string, rel: string, rules: { base: string; ig: Ignore }[]) => {
    let entries: string[];
    try {
      entries = readdirSync(dir).sort();
    } catch {
      return;
    }
    let here = rules;
    if (entries.includes(".gitignore")) {
      try {
        here = [...rules, { base: rel, ig: ignore().add(readFileSync(join(dir, ".gitignore"), "utf8")) }];
      } catch {
        // unreadable .gitignore: carry on with the rules above
      }
    }
    for (const name of entries) {
      if (name === ".git" || name === "node_modules") continue;
      const path = rel ? `${rel}/${name}` : name;
      const full = join(dir, name);
      let st;
      try {
        st = lstatSync(full);
      } catch {
        continue;
      }
      if (st.isSymbolicLink()) continue;
      const isDir = st.isDirectory();
      const ignored = here.some(({ base, ig }) => {
        const inside = base ? path.slice(base.length + 1) : path;
        return ig.ignores(isDir ? `${inside}/` : inside);
      });
      if (ignored) continue;
      if (isDir) visit(full, path, here);
      else if (st.isFile()) out.push(path);
    }
  };
  visit(root, "", []);
  return out;
}

/**
 * Reads one checkout. `name` overrides the name from its remote (the CLI's --name); `source: false`
 * reads config files only; `limits` raises the hosted app's (the default).
 */
export function readCheckout(
  dir: string,
  opts: { name?: string; source?: boolean; limits?: ReadLimits } = {},
): Checkout {
  const root = resolve(dir);
  // A repo's top folder is read through git; anything else (a plain folder, or a folder inside a
  // repo) is walked, so a subfolder never picks up its repo's name or files from elsewhere.
  const top = existsSync(join(root, ".git")) ? root : null;
  const listed = top ? git(root, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"]) : null;
  const withoutGit = listed === null;
  const rawPaths = withoutGit ? walk(root) : [...new Set(listed.split("\0").filter(Boolean))];

  // Sizes from lstat, nothing opened: symlinks, submodules (folders), deleted files and anything that
  // would land outside the checkout are dropped.
  const entries: { path: string; size: number }[] = [];
  for (const path of rawPaths) {
    if (path.split("/").some((s) => s === ".." || s === "") || path.startsWith("/")) continue;
    const full = join(root, ...path.split("/"));
    if (!resolve(full).startsWith(root + sep) && resolve(full) !== root) continue;
    try {
      const st = lstatSync(full);
      if (st.isFile()) entries.push({ path, size: st.size });
    } catch {
      // in git's index, gone from the folder
    }
  }

  const limits = opts.limits ?? HOSTED_LIMITS;
  const chosen = selectFiles(entries, { source: opts.source !== false, limits });
  const read = (path: string): RepoFile | null => {
    try {
      return { path, content: readFileSync(join(root, ...path.split("/")), "utf8").replace(/\r\n/g, "\n") };
    } catch {
      return null;
    }
  };
  const config = chosen.config.map(read).filter((f): f is RepoFile => f !== null);
  const source = chosen.source.map(read).filter((f): f is RepoFile => f !== null);

  let remote: string | null = null;
  let commit: string | undefined;
  let branch: string | undefined;
  let dirty: boolean | undefined;
  if (!withoutGit) {
    const names = (git(root, ["remote"]) ?? "").split(/\r?\n/).filter(Boolean);
    const name = pickRemote(names);
    remote = name ? (git(root, ["remote", "get-url", name])?.trim() ?? null) : null;
    commit = git(root, ["rev-parse", "--verify", "-q", "HEAD"])?.trim() || undefined;
    branch = git(root, ["symbolic-ref", "--short", "-q", "HEAD"])?.trim() || undefined;
    const status = git(root, ["status", "--porcelain", "--ignore-submodules"]);
    dirty = status === null ? undefined : status.trim().length > 0;
  } else if (top) {
    ({ remote, commit, branch } = readDotGit(root));
  }
  if (remote) remote = withoutCredentials(remote);

  const id = repoIdentity({ remote, folder: root, name: opts.name, gitlabCi: chosen.paths.includes(".gitlab-ci.yml") });
  const hosted = JSON.stringify(limits) === JSON.stringify(HOSTED_LIMITS);
  const meta: RepoMeta = {
    fullName: id.fullName,
    defaultBranch: branch ?? "HEAD",
    url: id.url,
    private: true,
    filesScanned: config.length,
    truncated: chosen.truncated,
    sourceFiles: chosen.sourceTotal,
    filesSelected: chosen.config.length + chosen.source.length,
    sourceFilesRead: source.length,
    ...(opts.source === false ? { sourceSkipped: true } : {}),
    ...(chosen.chartFilesLeftOut ? { chartFilesLeftOut: chosen.chartFilesLeftOut } : {}),
    checkout: true,
    ...(id.host ? { host: id.host } : {}),
    ...(id.hostKind ? { hostKind: id.hostKind } : {}),
    ...(commit ? { commit } : {}),
    ...(branch ? { branch } : {}),
    ...(dirty !== undefined ? { dirty } : {}),
    ...(hosted ? {} : { limits: `${limits.maxFiles} config files, ${limits.maxSourceFiles} source files, ${Math.round(limits.maxSourceBytes / 1000)} KB each` }),
  };
  return { root, meta, files: [...config, ...source], paths: chosen.paths, remote, withoutGit };
}

/** A folder's name, for graphs and messages. */
export const folderName = (dir: string) => basename(resolve(dir));
