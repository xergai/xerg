import { basename, dirname, resolve } from "node:path";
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
import { invocation, paint, tidyPath, shouldColor, wrap, wrapWidth, type Paint } from "../term";
import { COMMAND, VERSION } from "../version";

export const SCAN_HELP = `Usage: xerg scan [folders…] [options]

Scans each checkout given, or every git checkout inside a folder, into one graph, and saves it in the
data folder (never in the checkouts). With no folder, scans the one you're in. A folder with no git
repos in it is scanned as one repo. It reads what Xerg's hosted app reads, by the same rules: config
files, the names of env variables (never their values) and, narrowly, source files (imports, API
hostnames and the names of env variables they read). It prints what it found and what it read, then
what a list of uses or dependents from the graph rests on: where names were taken from, and how many
source files were read. It ends with what to run next.

Options
  --graph <name>           Save as this graph (default: the folder's name; "default" for several)
  --name <name>            Name the repo on the graph (one checkout only; default: from its git remote)
  --depth <n>              How many folders deep to look for repos (default 4)
  --no-source              Read config files only, no source files
  --max-files <n>          Config files to read per repo (default ${HOSTED_LIMITS.maxFiles})
  --max-source-files <n>   Source files to read per repo (default ${HOSTED_LIMITS.maxSourceFiles})
  --max-source-kb <n>      Largest source file to read, in KB (default ${HOSTED_LIMITS.maxSourceBytes / 1000})
  --find-unused            Mark services the code no longer imports or calls
  --view                   Then show the graph in your browser, as xerg view does
  --no-open                With --view: print the address without opening a browser
  --data-dir <dir>         Where graphs are kept (default ~/.xerg, or XERG_HOME)
  --json                   Print the summary as JSON

On a terminal the summary is in colour. NO_COLOR turns colour off, and FORCE_COLOR turns it on.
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

/** How the summary is printed: for a person at a terminal, or plain. */
export interface SummaryStyle {
  /** Colour it. Off unless a terminal is reading. */
  color?: boolean;
  /** The width to wrap at (default 80). */
  width?: number;
  /** What starts the command again under Next: xerg, or npx with the package's name. */
  run?: string;
  /** --data-dir as it was given, so the command under Next finds this graph. */
  dataDir?: string;
  /** The viewer opens after this (--view), so Next doesn't offer it. */
  viewing?: boolean;
}

/** The width of the label column under "What a list … rests on". */
const LABEL = 23;

/**
 * What a scan found, for a person: what is on the graph, one kind to a row; what was read, repo by
 * repo; what a list of uses or dependents rests on; where it was saved; and, last, what to run next.
 * Colour only adds to the words: every line reads the same without it.
 */
export function summaryText(r: ScanResult, style: SummaryStyle = {}): string {
  const p = paint(Boolean(style.color));
  const width = style.width ?? 80;
  const run = style.run ?? COMMAND;
  const c = counts(r.snapshot.graph);
  const repos = r.snapshot.repos;
  const plain = (s: string) => s;

  const lines = [p.bold(`Scanned ${repos.length === 1 ? repos[0].name : plural(c.repos, "repo")} into "${r.name}"`), ""];
  const row = (n: number, label: string, tint = plain) => `${tint(p.bold(n.toLocaleString("en-US").padStart(4)))}  ${tint(label)}`;
  const word = (n: number, one: string) => plural(n, one).replace(/^\d+ /, "");
  const under = (text: string, joiner?: string) => wrap(text, width - 6, joiner).map((l) => `      ${p.dim(l)}`);
  lines.push(row(c.apps, word(c.apps, "app")), row(c.services, word(c.services, "outside service")));
  if (c.services) lines.push(...under(Object.entries(c.byCategory).map(([k, v]) => `${k} ${v}`).join(" · "), " · "));
  lines.push(row(c.resources, word(c.resources, "cloud resource")));
  if (c.configuredAgents) lines.push(row(c.configuredAgents, word(c.configuredAgents, "configured agent")));
  if (c.mcpServers) lines.push(row(c.mcpServers, word(c.mcpServers, "MCP server")));
  if (c.configuredAgents || c.mcpServers) lines.push(...under("MCP entries describe configuration; access and runtime activity are not verified."));
  if (c.unrecognized.length) {
    lines.push(row(c.unrecognized.length, "not recognized", p.amber));
    lines.push(...under(`${c.unrecognized.slice(0, 5).join(", ")}${c.unrecognized.length > 5 ? ", …" : ""}`, ", "));
  }

  // What was read, repo by repo. One repo is named in the first line, so its row leaves the name out.
  lines.push("", p.dim("Read"));
  const metaOf = (repo: SnapshotRepo) => r.snapshot.graph.repos.find((m) => m.fullName === repo.name);
  const configFiles = (repo: SnapshotRepo) => plural(metaOf(repo)?.filesScanned ?? 0, "config file");
  // Several repos line up: their names in one column, and their counts of config files in the next.
  const nameWidth = Math.min(40, Math.max(...repos.map((x) => x.name.length)));
  const configWidth = Math.max(...repos.map((x) => configFiles(x).length));
  for (const repo of repos) {
    const meta = metaOf(repo);
    const parts = [configFiles(repo).padStart(configWidth), meta?.sourceSkipped ? "source files not read" : sourceRead(meta, r.snapshot.limits.maxSourceFiles, p)];
    parts.push(p.dim(repo.commit ? `commit ${repo.commit.slice(0, 12)}${repo.dirty ? ", with uncommitted changes" : ""}` : "no commit: read without git"));
    lines.push(`  ${repos.length > 1 ? `${repo.name.padEnd(nameWidth)}  ` : ""}${parts.join(" · ")}`);
  }
  // What else there is to say about a repo, each wrapped with its later lines set in.
  const say = (text: string, tint = plain) => wrap(text, width - 4).map((l, i) => tint(`${i ? "    " : "  "}${l}`));
  for (const n of r.notes) lines.push(...say(`Note: ${n}`));
  for (const s of r.skipped) lines.push(...say(`Skipped ${s.path}: ${s.reason}.`));
  for (const f of r.failed) lines.push(...say(`Couldn't scan ${f.path}: ${f.reason}`, p.red));

  // What an agent's answers from this graph start with: what its lists of uses and dependents rest on.
  const basis = answerBasis(r.snapshot.graph);
  const counted = /^([\d,]+) of ([\d,]+)/.exec(basis.sourceFilesRead);
  const readTint = !counted || counted[2] === "0" ? plain : counted[1] === counted[2] ? p.green : p.amber;
  const fact = (label: string, value: string, tint: (s: string) => string, joiner?: string) => {
    const [first = "", ...rest] = wrap(value, width - 2 - LABEL, joiner);
    lines.push(`  ${p.dim(label.padEnd(LABEL))}${tint(first)}`, ...rest.map((l) => `  ${" ".repeat(LABEL)}${tint(l)}`));
  };
  lines.push("", p.dim("What a list of uses or dependents from this graph rests on"));
  fact("Names taken from", basis.namesTakenFrom, p.dim, ", ");
  fact("Source files read", basis.sourceFilesRead, readTint);
  fact("Can it be incomplete?", basis.canBeIncomplete, basis.canBeIncomplete.startsWith("Yes") ? p.amber : p.dim);

  // The graph's folder: each scan adds a file to it, and --json gives that file.
  lines.push("", `Saved to ${p.dim(tidyPath(dirname(dirname(r.file))))}`);

  // Last, what to run next, typed the way this command was started.
  const dir = style.dataDir === undefined ? "" : ` --data-dir ${/^[\w@%+=:,./\\~-]+$/.test(style.dataDir) ? style.dataDir : JSON.stringify(style.dataDir)}`;
  const next: [string, string][] = [[`${run} mcp --print-config claude-code`, "Connect your coding agent"], [`${run} help all`, "Every command and its options"]];
  if (!style.viewing) next.unshift([`${run} view${dir}`, "See it in your browser"]);
  const wide = Math.max(...next.map(([cmd]) => cmd.length));
  lines.push("", p.dim("Next"), ...next.map(([cmd, what]) => `  ${p.cyan(cmd)}${" ".repeat(wide - cmd.length)}   ${p.dim(what)}`));
  return lines.join("\n");
}

/** "133 of 133 source files": green when every one was read, amber when some were not. */
function sourceRead(meta: Graph["repos"][number] | undefined, cap: number, p: Paint): string {
  const read = meta?.sourceFilesRead ?? Math.min(meta?.sourceFiles ?? 0, cap);
  const total = Math.max(meta?.sourceFiles ?? 0, read);
  if (!total) return "0 source files";
  const text = `${read.toLocaleString("en-US")} of ${total.toLocaleString("en-US")} source ${total === 1 ? "file" : "files"}`;
  return read < total ? p.amber(text) : p.green(text);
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

/**
 * `view`, when --view was given, is what to hand `xerg view` once the summary is printed: the graph
 * just saved, and where it was saved.
 */
export function runScan(argv: string[]): { text: string; json: unknown; code: number; view?: string[] } {
  const { values, positionals } = parse(argv, { ...SCAN_OPTIONS, view: { type: "boolean" }, "no-open": { type: "boolean" } }, "scan");
  if (values.help) return { text: SCAN_HELP, json: null, code: 0 };
  if (values.view && values.json) throw new UsageError("--view shows the graph in your browser and --json prints data for a script. Use one of them. Try xerg scan --help.");
  if (values["no-open"] && !values.view) throw new UsageError("--no-open goes with --view. Try xerg scan --help.");
  const r = scanFolders(positionals, {
    graph: values.graph,
    name: values.name,
    depth: int(values.depth, "depth", 4, 0),
    source: !values["no-source"],
    limits: limitsFrom(values),
    findUnused: values["find-unused"],
    dataDir: dataDir(values["data-dir"]),
  });
  const text = summaryText(r, { color: shouldColor(), width: wrapWidth(), run: invocation(), dataDir: values["data-dir"], viewing: values.view });
  const out = { text, json: summaryJson(r), code: r.failed.length ? 1 : 0 };
  if (!values.view) return out;
  const given = values["data-dir"] === undefined ? [] : ["--data-dir", values["data-dir"]];
  return { ...out, view: ["--graph", r.name, ...given, ...(values["no-open"] ? ["--no-open"] : [])] };
}
