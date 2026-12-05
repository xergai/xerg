import { basename, resolve } from "node:path";
import { answerBasis } from "@/lib/graph/basis";
import { mergeGraphs } from "@/lib/graph/merge";
import { CATEGORY_LABELS, type Graph } from "@/lib/graph/types";
import { markUnused } from "@/lib/graph/unused";
import { plural } from "@/lib/graph/view";
import { isApp } from "@/lib/graph/apps";
import { readCheckout } from "@/lib/scanner/local";
import { HOSTED_LIMITS, type ReadLimits } from "@/lib/scanner/paths";
import { scanRepo } from "@/lib/scanner/scan";
import { int, parse, CliError, UsageError } from "../args";
import { discover } from "../discover";
import { dataDir, graphName, saveSnapshot, latestSnapshot, type Snapshot, type SnapshotRepo } from "../store";
import { VERSION } from "../version";

export const SCAN_HELP = `Usage: xerg scan [folders…] [options]

Scans each checkout given, or every git checkout inside a folder, into one graph, and saves it in the
data folder (never in the checkouts). With no folder, scans the one you're in. A folder with no git
repos in it is scanned as one repo. It reads what Xerg's hosted app reads, by the same rules: config
files, the names of env variables (never their values) and, narrowly, source files (imports, API
hostnames and the names of env variables they read). It ends with what a list of uses or dependents
from the graph rests on: where names were taken from, and how many source files were read.

Options
  --graph <name>           Save as this graph (default: the folder's name; "default" for several)
  --name <name>            Name the repo on the graph (one checkout only; default: from its git remote)
  --depth <n>              How many folders deep to look for repos (default 4)
  --no-source              Read config files only, no source files
  --max-files <n>          Config files to read per repo (default ${HOSTED_LIMITS.maxFiles})
  --max-source-files <n>   Source files to read per repo (default ${HOSTED_LIMITS.maxSourceFiles})
  --max-source-kb <n>      Largest source file to read, in KB (default ${HOSTED_LIMITS.maxSourceBytes / 1000})
  --find-unused            Mark services the code no longer imports or calls
  --data-dir <dir>         Where graphs are kept (default ~/.xerg, or XERG_HOME)
  --json                   Print the summary as JSON

Nothing leaves this machine.`;

export interface ScanResult {
  /** The graph's name. */
  name: string;
  file: string;
  snapshot: Snapshot;
  failed: { path: string; reason: string }[];
  skipped: { path: string; reason: string }[];
  notes: string[];
}

/**
 * Scans folders into a saved snapshot. Shared by `xerg scan` and `xerg mcp <folders>`. `graph` is the
 * graph to save as (--graph) and `name` the repo's name on it (--name).
 */
export function scanFolders(
  folders: string[],
  opts: { graph?: string; name?: string; depth?: number; source?: boolean; limits?: ReadLimits; findUnused?: boolean; dataDir: string },
): ScanResult {
  const found = discover(folders.length ? folders : ["."], opts.depth ?? 4);
  if (opts.name && found.roots.length > 1) throw new UsageError(`--name names one repo, and ${found.roots.length} were found. Leave it out, or scan them one at a time.`);
  const name = graphName(opts.graph ?? (folders.length > 1 ? "default" : basename(resolve(folders[0] ?? "."))));

  const failed: ScanResult["failed"] = [];
  const skipped: ScanResult["skipped"] = [];
  const scanned: { graph: Graph; repo: SnapshotRepo }[] = [];
  const at = new Date().toISOString();
  for (const root of found.roots) {
    try {
      const c = readCheckout(root, { name: opts.name, source: opts.source, limits: opts.limits });
      const dupe = scanned.find((s) => s.repo.name === c.meta.fullName);
      if (dupe) {
        skipped.push({ path: root, reason: `another checkout of ${c.meta.fullName} (${dupe.repo.path}) is already on this graph` });
        continue;
      }
      scanned.push({
        graph: scanRepo(c.meta, c.files, { paths: c.paths, generatedAt: at }),
        repo: { name: c.meta.fullName, path: c.root, commit: c.meta.commit, branch: c.meta.branch, dirty: c.meta.dirty },
      });
    } catch (err) {
      failed.push({ path: root, reason: (err as Error).message });
    }
  }
  if (!scanned.length) throw new CliError(failed.length ? `Couldn't scan ${failed.map((f) => `${f.path}: ${f.reason}`).join("; ")}.` : "Found nothing to scan.");

  // In name order, so the same checkouts always make the same graph.
  scanned.sort((a, b) => a.repo.name.localeCompare(b.repo.name));
  let graph = scanned[0].graph;
  for (const s of scanned.slice(1)) graph = mergeGraphs(graph, s.graph);
  graph = markUnused(graph, Boolean(opts.findUnused));

  const previous=latestSnapshot(opts.dataDir,name);
  const observedIds=new Set(Object.values(previous?.observationIdentities??{}).flat());
  if(previous?.observations)for(const report of previous.observations)for(const resource of report.resources)observedIds.add(resource.id);
  if(previous&&observedIds.size)graph=mergeGraphs(graph,{...previous.graph,nodes:previous.graph.nodes.filter(n=>observedIds.has(n.id)),edges:previous.graph.edges.filter(e=>observedIds.has(e.source)&&observedIds.has(e.target)),repos:[]});
  const snapshot: Snapshot = { observations:previous?.observations,observationIdentities:previous?.observationIdentities, version: 1, at, cli: VERSION, name, limits: opts.limits ?? HOSTED_LIMITS, repos: scanned.map((s) => s.repo), graph };
  const file = saveSnapshot(opts.dataDir, snapshot);
  return { name, file, snapshot, failed, skipped, notes: found.notes };
}

/** What's on a graph, in numbers. */
export function counts(graph: Graph) {
  const tools = graph.nodes.filter((n) => n.kind === "tool" && !n.mcp);
  const configuredAgents = graph.nodes.filter((n) => n.mcp?.role === "client").length;
  const mcpServers = graph.nodes.filter((n) => n.mcp?.role === "server").length;
  const known = tools.filter((n) => n.status !== "unrecognized");
  const byCategory: Record<string, number> = {};
  for (const n of known) byCategory[CATEGORY_LABELS[n.category]] = (byCategory[CATEGORY_LABELS[n.category]] ?? 0) + 1;
  return {
    repos: graph.repos.length,
    apps: graph.nodes.filter(isApp).length,
    services: known.length,
    resources: graph.nodes.filter((n) => n.kind === "resource").length,
    ...(configuredAgents || mcpServers ? { configuredAgents, mcpServers } : {}),
    byCategory: Object.fromEntries(Object.entries(byCategory).sort((a, b) => a[0].localeCompare(b[0]))),
    unrecognized: tools.filter((n) => n.status === "unrecognized").map((n) => n.label).sort(),
  };
}

export function summaryText(r: ScanResult): string {
  const c = counts(r.snapshot.graph);
  const lines = [
    `Scanned ${plural(c.repos, "repo")} into "${r.name}": ${plural(c.apps, "app")}, ${plural(c.services, "outside service")}, ${plural(c.resources, "cloud resource")}${c.configuredAgents ? `, ${plural(c.configuredAgents, "configured agent")}` : ""}${c.mcpServers ? `, ${plural(c.mcpServers, "MCP server")}` : ""}`,
  ];
  if (c.configuredAgents || c.mcpServers) lines.push("  MCP entries describe configuration; access and runtime activity are not verified.");
  if (c.services) lines.push(`  Outside services: ${Object.entries(c.byCategory).map(([k, v]) => `${k} ${v}`).join(" · ")}`);
  if (c.unrecognized.length) lines.push(`  Not recognized: ${c.unrecognized.length} (${c.unrecognized.slice(0, 5).join(", ")}${c.unrecognized.length > 5 ? ", …" : ""})`);
  for (const repo of r.snapshot.repos) {
    const meta = r.snapshot.graph.repos.find((m) => m.fullName === repo.name);
    const commit = repo.commit ? ` at ${repo.commit.slice(0, 12)}${repo.dirty ? " (with changes not yet committed)" : ""}` : " (no commit: read without git)";
    lines.push(`  ${repo.name}${commit}: ${plural(meta?.filesScanned ?? 0, "config file")}${meta?.sourceSkipped ? "" : `, ${sourceRead(meta, r.snapshot.limits.maxSourceFiles)}`} read`);
  }
  for (const n of r.notes) lines.push(`  Note: ${n}`);
  for (const s of r.skipped) lines.push(`  Skipped ${s.path}: ${s.reason}.`);
  for (const f of r.failed) lines.push(`  Couldn't scan ${f.path}: ${f.reason}`);
  lines.push(`Saved ${r.file}`);
  lines.push(`Next: xerg mcp --print-config claude-code`);
  // Last, what an agent's answers from this graph start with: what its lists of uses and dependents rest on.
  const basis = answerBasis(r.snapshot.graph);
  lines.push("What a list of uses or dependents from this graph rests on:");
  lines.push(`  Names taken from: ${basis.namesTakenFrom}`);
  lines.push(`  Source files read: ${basis.sourceFilesRead}`);
  lines.push(`  Can a list be incomplete? ${basis.canBeIncomplete}`);
  return lines.join("\n");
}

/** "5 source files", or "321 of 2,540 source files" when the repo has more than were read. */
function sourceRead(meta: Graph["repos"][number] | undefined, cap: number): string {
  const total = meta?.sourceFiles ?? 0;
  const read = meta?.sourceFilesRead ?? Math.min(total, cap);
  return total > read ? `${read.toLocaleString("en-US")} of ${plural(total, "source file").replace(/^\d+/, total.toLocaleString("en-US"))}` : plural(read, "source file");
}

export function summaryJson(r: ScanResult) {
  return {
    name: r.name,
    snapshot: r.file,
    at: r.snapshot.at,
    repos: r.snapshot.repos.map((repo) => {
      const meta = r.snapshot.graph.repos.find((m) => m.fullName === repo.name);
      return { name: repo.name, path: repo.path, commit: repo.commit ?? null, branch: repo.branch ?? null, dirty: repo.dirty ?? null, configFiles: meta?.filesScanned ?? 0, sourceFiles: meta?.sourceFiles ?? 0, sourceFilesRead: meta?.sourceSkipped ? 0 : (meta?.sourceFilesRead ?? null) };
    }),
    counts: counts(r.snapshot.graph),
    basis: answerBasis(r.snapshot.graph),
    notes: r.notes,
    skipped: r.skipped,
    failed: r.failed,
  };
}

export function limitsFrom(values: Record<string, unknown>): ReadLimits {
  return {
    maxFiles: int(values["max-files"] as string | undefined, "max-files", HOSTED_LIMITS.maxFiles),
    maxFileBytes: HOSTED_LIMITS.maxFileBytes,
    maxSourceFiles: int(values["max-source-files"] as string | undefined, "max-source-files", HOSTED_LIMITS.maxSourceFiles),
    maxSourceBytes: int(values["max-source-kb"] as string | undefined, "max-source-kb", HOSTED_LIMITS.maxSourceBytes / 1000) * 1000,
  };
}

export const SCAN_OPTIONS = {
  graph: { type: "string" },
  name: { type: "string" },
  depth: { type: "string" },
  "no-source": { type: "boolean" },
  "max-files": { type: "string" },
  "max-source-files": { type: "string" },
  "max-source-kb": { type: "string" },
  "find-unused": { type: "boolean" },
} as const;

export function runScan(argv: string[]): { text: string; json: unknown; code: number } {
  const { values, positionals } = parse(argv, SCAN_OPTIONS, "scan");
  if (values.help) return { text: SCAN_HELP, json: null, code: 0 };
  const r = scanFolders(positionals, {
    graph: values.graph,
    name: values.name,
    depth: int(values.depth, "depth", 4, 0),
    source: !values["no-source"],
    limits: limitsFrom(values),
    findUnused: values["find-unused"],
    dataDir: dataDir(values["data-dir"]),
  });
  return { text: summaryText(r), json: summaryJson(r), code: r.failed.length ? 1 : 0 };
}
