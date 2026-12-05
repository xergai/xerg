/**
 * CODEOWNERS: who owns which paths in a repo. GitHub reads the first of .github/CODEOWNERS,
 * CODEOWNERS and docs/CODEOWNERS; GitLab the first of CODEOWNERS, docs/CODEOWNERS and
 * .gitlab/CODEOWNERS. The last rule that matches a path wins. GitLab files can have sections
 * ([Name], ^[Optional], [Name][2], with default owners after the header): there the last match wins
 * within each section, and every section's owners count.
 * Patterns follow gitignore rules: a pattern with a slash (other than a trailing one) is anchored
 * to the repo root, one without matches at any depth, and a directory covers everything inside it,
 * except that "dir/*" covers only the files directly in dir (as GitHub documents).
 *
 * Matching runs as a small state machine over the path (no regular expressions), so a hostile
 * pattern like "**a**a**a**b" can't make it backtrack: the work is at most pattern × path length.
 */

export interface OwnerRule {
  pattern: string;
  owners: string[];
  /** The GitLab section the rule is in (lowercase), if any. */
  section?: string;
}

/** Where CODEOWNERS can be, in the order GitHub looks (and then GitLab's own folder). */
export const CODEOWNERS_PATHS = [".github/CODEOWNERS", "CODEOWNERS", "docs/CODEOWNERS", ".gitlab/CODEOWNERS"];
const GITLAB_ORDER = ["CODEOWNERS", "docs/CODEOWNERS", ".gitlab/CODEOWNERS", ".github/CODEOWNERS"];

/** The locations in the order the repo's host reads them. */
export function codeownersPaths(hostKind?: string): string[] {
  return hostKind === "gitlab" ? GITLAB_ORDER : CODEOWNERS_PATHS;
}

const MAX_PATTERN = 200;
const MAX_PATH = 400;

export function isCodeownersPath(path: string): boolean {
  return CODEOWNERS_PATHS.includes(path);
}

const isOwner = (o: string) => /^@[\w.-]+(\/[\w.-]+)*$|^[^@\s]+@[^@\s]+\.[a-z]+$/i.test(o);
// A GitLab section header: [Name], ^[Optional name], [Name][2], then optional default owners.
const SECTION = /^\^?\[([^\]]{1,200})\](?:\[\d+\])?(?:\s+(.*))?$/;

/** Rules in file order. Comments and blank lines are skipped; GitLab section headers start a section. */
export function parseCodeowners(text: string): OwnerRule[] {
  const rules: OwnerRule[] = [];
  let section: string | undefined;
  let sectionOwners: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/(^|\s)#.*$/, "").trim();
    if (!line) continue;
    const header = SECTION.exec(line);
    if (header) {
      section = header[1].trim().toLowerCase();
      sectionOwners = (header[2] ?? "").split(/\s+/).filter(isOwner).slice(0, 20);
      continue;
    }
    const [pattern, ...owners] = line.split(/\s+/);
    if (!pattern || pattern.startsWith("!") || pattern.length > MAX_PATTERN) continue;
    const own = owners.filter(isOwner).slice(0, 20);
    rules.push({
      pattern,
      // In a GitLab section, a rule with no owners of its own takes the section's.
      owners: own.length || section === undefined ? own : sectionOwners,
      ...(section !== undefined ? { section } : {}),
    });
    if (rules.length >= 500) break;
  }
  return rules;
}

type Token = { t: "lit"; c: string } | { t: "any1" } | { t: "star" } | { t: "dstar" };

interface Compiled {
  all: boolean;
  anchored: boolean;
  dirOnly: boolean;
  /** "dir/*": only direct children, no "and everything below". */
  noTail: boolean;
  tokens: Token[];
}

function compile(pattern: string): Compiled | null {
  if (pattern.length > MAX_PATTERN) return null;
  let p = pattern;
  const dirOnly = p.endsWith("/");
  if (dirOnly) p = p.slice(0, -1);
  const anchored = p.startsWith("/") || p.includes("/");
  p = p.replace(/^\//, "");
  if (p === "" || /^\*+$/.test(p)) return { all: true, anchored, dirOnly, noTail: false, tokens: [] };
  const tokens: Token[] = [];
  for (let i = 0; i < p.length; i++) {
    const c = p[i];
    if (c === "*") {
      let n = 1;
      while (p[i + n] === "*") n++;
      i += n - 1;
      const t: Token = n >= 2 ? { t: "dstar" } : { t: "star" };
      // A run of wildcards behaves like its widest member.
      const last = tokens[tokens.length - 1];
      if (last && (last.t === "star" || last.t === "dstar")) {
        if (t.t === "dstar") tokens[tokens.length - 1] = t;
      } else tokens.push(t);
      // "**/" also matches no directories at all: make the slash optional by folding it in.
      if (n >= 2 && p[i + 1] === "/") i++;
    } else if (c === "?") tokens.push({ t: "any1" });
    else tokens.push({ t: "lit", c });
  }
  const noTail = !dirOnly && p.endsWith("/*") && !p.endsWith("**");
  return { all: false, anchored, dirOnly, noTail, tokens };
}

const compiled = new Map<string, Compiled | null>();

/** Advances the set of pattern positions over epsilon moves (wildcards can match nothing). */
function closure(tokens: Token[], states: Set<number>): Set<number> {
  const out = new Set(states);
  for (const s of [...out].sort((a, b) => a - b)) {
    let i = s;
    while (i < tokens.length && (tokens[i].t === "star" || tokens[i].t === "dstar")) {
      i++;
      out.add(i);
    }
  }
  return out;
}

export function matchesPattern(pattern: string, path: string): boolean {
  if (path.length > MAX_PATH) return false;
  let c = compiled.get(pattern);
  if (c === undefined) {
    c = compile(pattern);
    if (compiled.size > 2000) compiled.clear();
    compiled.set(pattern, c);
  }
  if (!c) return false;
  if (c.all) return c.dirOnly ? path.includes("/") : true;
  const { tokens } = c;
  const end = tokens.length;
  let states = new Set<number>();
  for (let j = 0; j <= path.length; j++) {
    // A fresh start at the beginning, and (unanchored) at every directory boundary.
    if (j === 0 || (!c.anchored && path[j - 1] === "/")) {
      states.add(0);
      states = closure(tokens, states);
    }
    if (states.has(end)) {
      const atEnd = j === path.length;
      const atDir = path[j] === "/";
      if (c.dirOnly ? atDir && j < path.length - 1 : atEnd || (atDir && !c.noTail)) return true;
    }
    if (j === path.length) break;
    const ch = path[j];
    const next = new Set<number>();
    for (const s of states) {
      if (s >= end) continue;
      const tok = tokens[s];
      if (tok.t === "lit") {
        if (tok.c === ch) next.add(s + 1);
      } else if (tok.t === "any1") {
        if (ch !== "/") next.add(s + 1);
      } else if (tok.t === "star") {
        if (ch !== "/") next.add(s);
      } else next.add(s);
    }
    if (!next.size && c.anchored) return false;
    states = closure(tokens, next);
  }
  return false;
}

/** Rules by section, in file order (one group for a file without sections). */
function bySection(rules: OwnerRule[]): OwnerRule[][] {
  const groups = new Map<string, OwnerRule[]>();
  for (const r of rules) {
    const key = r.section ?? "";
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(r);
  }
  return [...groups.values()];
}

const union = (lists: string[][]) => [...new Set(lists.flat())];

/**
 * The owners of one path: the last matching rule's owners (an empty list means explicitly unowned),
 * or with GitLab sections, every section's last match together. Null when no rule matches.
 */
export function ownersFor(rules: OwnerRule[] | undefined, path: string): string[] | null {
  if (!rules) return null;
  const found: string[][] = [];
  for (const group of bySection(rules)) {
    let last: string[] | null = null;
    for (const r of group) if (matchesPattern(r.pattern, path)) last = r.owners;
    if (last) found.push(last);
  }
  return found.length ? union(found) : null;
}

/** Owners of the whole repo: the catch-all rule, if there is one (each section's, with GitLab sections). */
export function defaultOwners(rules: OwnerRule[] | undefined): string[] {
  if (!rules) return [];
  const all = (x: OwnerRule) => x.pattern === "*" || x.pattern === "/*" || x.pattern === "**" || x.pattern === "/**";
  return union(bySection(rules).map((g) => [...g].reverse().find(all)?.owners ?? []));
}
