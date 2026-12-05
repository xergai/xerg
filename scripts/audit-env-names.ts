// Checks Xerg's answers about env variable names against a plain text search of the same checkout.
// For each variable name Xerg knows there: the apps and files Xerg names, beside every app and file
// a text search finds the name in. No model and no network: it reads the checkout, as the CLI does
// (src/lib/scanner/local.ts), and then every file in it.
//
//   npx tsx scripts/audit-env-names.ts ../some-repo                      # every name, and the totals
//   npx tsx scripts/audit-env-names.ts ../some-repo --name STRIPE_KEY    # one name, with what's missing
//   npx tsx scripts/audit-env-names.ts ../some-repo --json               # the same, for a script
//
// How the text search counts:
// - A file names a variable when the name stands alone in it: RESEND_API_KEY, not STAGING_RESEND_API_KEY.
// - Files are source (code), env (.env files of any kind, never read by Xerg unless they are
//   examples), docs (Markdown and the like) or deploy config (every other text file: Dockerfiles,
//   YAML, JSON, TOML, lock files, CI workflows).
// - An app names a variable when a source, env or deploy config file in its folder does. Docs alone
//   don't count. The apps are the ones Xerg found: a file belongs to the nearest app's folder above it.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { envNameUses } from "../src/lib/graph/env-names";
import type { Graph } from "../src/lib/graph/types";
import { readCheckout } from "../src/lib/scanner/local";
import { basename } from "../src/lib/scanner/paths";
import { scanRepo } from "../src/lib/scanner/scan";

export type FileKind = "source" | "env" | "deploy config" | "docs";
export const FILE_KINDS: FileKind[] = ["source", "env", "deploy config", "docs"];

const DOCS = /\.(mdx?|markdown|rst|adoc)$/i;
const ENV_FILE = /^\.env($|[.-])|\.env$|^env\.(example|sample)$|^\.dev\.vars($|\.)/i;
const SOURCE = /\.(m?[jt]sx?|c[jt]s|vue|svelte|astro|py|go|rb|php|java|kt|rs|cs|exs?|sh|bash)$/i;

export function fileKind(path: string): FileKind {
  const name = basename(path);
  if (ENV_FILE.test(name)) return "env";
  if (DOCS.test(name)) return "docs";
  if (SOURCE.test(name)) return "source";
  return "deploy config";
}

type Counts = Record<FileKind, { found: number; of: number }>;

export interface NameAudit {
  name: string;
  /** Apps whose folder names it (text search), and the ones of those Xerg names. */
  apps: { found: string[]; missing: string[]; onlyXerg: string[] };
  files: Counts;
  missingFiles: string[];
  /** Files Xerg names that the text search doesn't find the name in. */
  onlyXergFiles: string[];
}

export interface Audit {
  repo: string;
  commit?: string;
  sourceFilesRead: number;
  sourceFiles: number;
  names: NameAudit[];
  total: { names: number; namesMissingAnApp: number; apps: { found: number; of: number }; files: Counts };
}

const emptyCounts = (): Counts => ({ source: { found: 0, of: 0 }, env: { found: 0, of: 0 }, "deploy config": { found: 0, of: 0 }, docs: { found: 0, of: 0 } });

/** Xerg's scan of a checkout, read as the CLI reads it. */
export function scanCheckout(dir: string): { graph: Graph; paths: string[]; root: string } {
  const checkout = readCheckout(dir);
  return { graph: scanRepo(checkout.meta, checkout.files, { paths: checkout.paths }), paths: checkout.paths, root: checkout.root };
}

/** Xerg's apps and files for each env variable name it knows in a checkout, against a text search for the name. */
export function auditEnvNames(dir: string): Audit {
  const { graph, paths, root } = scanCheckout(dir);
  const meta = graph.repos[0];
  const repo = meta.fullName;
  const uses = envNameUses(graph);

  // The apps Xerg found, by folder. A repo that is one app at its root is that app.
  const apps = graph.nodes.filter((n) => n.kind === "service").map((n) => ({ id: n.id, label: n.label, dir: n.meta.Path === "(repo root)" ? "" : (n.meta.Path ?? "") }));
  const repoNode = graph.nodes.find((n) => n.id === `repo:${repo}`);
  const rootApp = !apps.length && repoNode && (repoNode.meta.Framework || repoNode.meta.Language) ? { id: repoNode.id, label: repoNode.label, dir: "" } : null;
  const appOf = (path: string) => {
    if (rootApp) return rootApp;
    let best: (typeof apps)[number] | undefined;
    for (const a of apps) if ((a.dir === "" || path.startsWith(a.dir + "/")) && (!best || a.dir.length > best.dir.length)) best = a;
    return best;
  };

  // The text search: every file once, every name that stands alone in it.
  const wanted = new Set(uses.keys());
  const filesNaming = new Map<string, Set<string>>();
  for (const path of paths) {
    let text: string;
    try {
      const raw = readFileSync(join(root, ...path.split("/")));
      if (raw.subarray(0, 8000).includes(0)) continue; // binary
      text = raw.toString("utf8");
    } catch {
      continue;
    }
    for (const m of text.matchAll(/[A-Za-z_][A-Za-z0-9_]*/g)) {
      if (!wanted.has(m[0])) continue;
      if (!filesNaming.has(m[0])) filesNaming.set(m[0], new Set());
      filesNaming.get(m[0])!.add(path);
    }
  }

  const names: NameAudit[] = [];
  const total = { names: 0, namesMissingAnApp: 0, apps: { found: 0, of: 0 }, files: emptyCounts() };
  for (const [name, use] of [...uses].sort((a, b) => a[0].localeCompare(b[0]))) {
    const searched = [...(filesNaming.get(name) ?? [])].sort();
    const xergFiles = new Set([...use.files].filter((f) => f.startsWith(repo + "/")).map((f) => f.slice(repo.length + 1)));
    const files = emptyCounts();
    const missingFiles: string[] = [];
    const appsByText = new Map<string, string>();
    for (const path of searched) {
      const kind = fileKind(path);
      files[kind].of++;
      if (xergFiles.has(path)) files[kind].found++;
      else missingFiles.push(path);
      const app = kind === "docs" ? undefined : appOf(path);
      if (app) appsByText.set(app.id, app.label);
    }
    const xergApps = new Map([...use.usedBy.values()].filter((n) => n.kind === "service" || n.id === rootApp?.id).map((n) => [n.id, n.label]));
    const found = [...appsByText].filter(([id]) => xergApps.has(id)).map(([, label]) => label).sort();
    const missing = [...appsByText].filter(([id]) => !xergApps.has(id)).map(([, label]) => label).sort();
    const onlyXerg = [...xergApps].filter(([id]) => !appsByText.has(id)).map(([, label]) => label).sort();
    names.push({ name, apps: { found, missing, onlyXerg }, files, missingFiles, onlyXergFiles: [...xergFiles].filter((f) => !searched.includes(f)).sort() });
    total.names++;
    if (missing.length) total.namesMissingAnApp++;
    total.apps.found += found.length;
    total.apps.of += appsByText.size;
    for (const k of FILE_KINDS) {
      total.files[k].found += files[k].found;
      total.files[k].of += files[k].of;
    }
  }
  const sourceFilesRead = Number(/^\d+/.exec(repoNode?.meta["Source files read"] ?? "")?.[0] ?? 0);
  return { repo, commit: meta.commit, sourceFilesRead, sourceFiles: meta.sourceFiles ?? 0, names, total };
}

const fileCounts = (c: Counts) => {
  const all = FILE_KINDS.reduce((s, k) => ({ found: s.found + c[k].found, of: s.of + c[k].of }), { found: 0, of: 0 });
  return `${all.found} of ${all.of} (${FILE_KINDS.map((k) => `${k} ${c[k].found}/${c[k].of}`).join(", ")})`;
};

export function auditText(a: Audit, only: string[] = []): string {
  const lines = [`${a.repo}${a.commit ? ` at ${a.commit.slice(0, 12)}` : ""}: ${a.total.names} env variable names known to Xerg; ${a.sourceFilesRead} of ${a.sourceFiles} source files read`, ""];
  const shown = only.length ? a.names.filter((n) => only.includes(n.name)) : a.names;
  for (const missing of only.filter((o) => !a.names.some((n) => n.name === o))) lines.push(`${missing}: Xerg doesn't know this name here`);
  for (const n of shown) {
    const textApps = n.apps.found.length + n.apps.missing.length;
    lines.push(`${n.name}: apps ${n.apps.found.length} of ${textApps}${n.apps.missing.length ? ` (missing ${n.apps.missing.join(", ")})` : ""}${n.apps.onlyXerg.length ? ` (only Xerg: ${n.apps.onlyXerg.join(", ")})` : ""}; files ${fileCounts(n.files)}`);
    if (only.length) {
      for (const k of FILE_KINDS) {
        const missing = n.missingFiles.filter((f) => fileKind(f) === k);
        if (missing.length) lines.push(`  ${k} files Xerg doesn't list (${missing.length}): ${missing.join(", ")}`);
      }
      if (n.onlyXergFiles.length) lines.push(`  files Xerg lists that don't name it: ${n.onlyXergFiles.join(", ")}`);
    }
  }
  lines.push("", `Overall, ${a.total.names} names: apps ${a.total.apps.found} of ${a.total.apps.of}; ${a.total.namesMissingAnApp} names with an app missing; files ${fileCounts(a.total.files)}`);
  return lines.join("\n");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const only: string[] = [];
  const dirs: string[] = [];
  let json = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--name" && args[i + 1]) only.push(args[++i]);
    else if (args[i].startsWith("--name=")) only.push(args[i].slice(7));
    else if (args[i] === "--json") json = true;
    else if (!args[i].startsWith("--")) dirs.push(args[i]);
  }
  if (dirs.length !== 1) {
    console.error("usage: npx tsx scripts/audit-env-names.ts <checkout> [--name NAME]… [--json]");
    process.exit(1);
  }
  const audit = auditEnvNames(dirs[0]);
  console.log(json ? JSON.stringify(only.length ? { ...audit, names: audit.names.filter((n) => only.includes(n.name)) } : audit, null, 1) : auditText(audit, only));
}
