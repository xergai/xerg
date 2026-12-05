import { existsSync, lstatSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { gitRoot } from "@/lib/scanner/local";

/**
 * Which checkouts a list of folders means. For each folder, in order:
 * 1. it's a repo's top folder: that repo;
 * 2. it holds repos (to `depth` folders down): those, without looking inside a repo already found
 *    (so submodules and vendored clones aren't repos of their own);
 * 3. it's inside a repo: that whole repo (a home folder that's a dotfiles repo doesn't swallow the
 *    repos inside it, since 2 comes first);
 * 4. otherwise: the folder itself, read without git.
 */

export interface Found {
  roots: string[];
  /** Things worth saying: a path inside a repo, a folder read without git. */
  notes: string[];
}

export class DiscoverError extends Error {}

const SKIP = new Set(["node_modules", "vendor", "dist", "build", "target", ".venv", "venv", "__pycache__"]);

function reposBelow(dir: string, depth: number, out: string[]) {
  if (depth < 0) return;
  let entries: string[];
  try {
    entries = readdirSync(dir).sort();
  } catch {
    return;
  }
  for (const name of entries) {
    if (SKIP.has(name) || name.startsWith(".")) continue;
    const full = join(dir, name);
    try {
      if (lstatSync(full).isSymbolicLink() || !statSync(full).isDirectory()) continue;
    } catch {
      continue;
    }
    if (existsSync(join(full, ".git"))) out.push(full);
    else reposBelow(full, depth - 1, out);
  }
}

export function discover(paths: string[], depth = 4): Found {
  const roots: string[] = [];
  const notes: string[] = [];
  for (const p of paths) {
    const dir = resolve(p);
    if (!existsSync(dir)) throw new DiscoverError(`There's no folder at ${p}.`);
    if (!statSync(dir).isDirectory()) throw new DiscoverError(`${p} is a file. Give a folder: a checkout, or a folder of them.`);
    if (existsSync(join(dir, ".git"))) {
      roots.push(dir);
      continue;
    }
    const below: string[] = [];
    reposBelow(dir, depth - 1, below);
    if (below.length) {
      roots.push(...below);
      continue;
    }
    const top = gitRoot(dir);
    if (top && top !== dir) {
      notes.push(`${p} is inside the repo at ${top}, so the whole repo is scanned.`);
      roots.push(top);
      continue;
    }
    notes.push(`${p} isn't a git repo and has none inside it, so it's scanned as one folder, honouring .gitignore.`);
    roots.push(dir);
  }
  return { roots: [...new Set(roots)], notes };
}
