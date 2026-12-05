import { projectGraph, type GraphScope } from "@/lib/graph/projection";
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { parse, CliError, UsageError } from "../args";
import { pickGraph } from "../context";
import { inventory, toCsv, toMarkdown } from "../export/inventory";
import { viewerPage } from "../export/page";
import { dataDir, latestSnapshot } from "../store";

export const EXPORT_HELP = `Usage: xerg export --html <file> | --json <file> | --csv <file> | --md <file> [options]

Writes the newest graph to files you can hand over. Give one format or several; "-" writes to standard
output (not for --html).

  --html <file>   One page with the graph and the app's views, which opens offline with a double-click
                  and makes no request. Printing it gives a cover, the graph and the inventory
  --json <file>   The graph as data, with its repos and their commits
  --csv <file>    The inventory: every repo, app, outside service and cloud resource, where it was
  --md <file>     found, in which repo, its env variable names and its owners (CODEOWNERS). For
                  security questionnaires and SOC 2 vendor lists

Options
  --scope <scope>    workspace (default), repos, references or accounts
  --repos <names>    Comma-separated repo names; empty selects none in repos/references scope
  --graph <name>     Export this graph (default: the newest that holds the repo you're in, else the newest)
  --data-dir <dir>   Where graphs are kept (default ~/.xerg, or XERG_HOME)

Exports hold names, files and env variable names, never a secret's value, and not where the
checkouts are on this machine. Nothing leaves this machine.`;

export function runExport(argv: string[]) {
  const { values } = parse(argv, { scope: { type: "string" }, repos: { type: "string" }, graph: { type: "string" }, html: { type: "string" }, json: { type: "string" }, csv: { type: "string" }, md: { type: "string" } }, "export");
  if (values.help) return { text: EXPORT_HELP, json: null, code: 0 };
  // --json is both a format (with a file) and the common "print as JSON" flag: as a format here.
  const wanted = (["html", "json", "csv", "md"] as const).filter((f) => typeof values[f] === "string");
  if (!wanted.length) throw new UsageError("Say what to write: --html, --json, --csv or --md, each with a file. Try xerg export --help.");
  if (values.html === "-") throw new UsageError("--html needs a file: it's a page to open.");
  if (values.scope && !["workspace", "repos", "references", "accounts"].includes(values.scope)) throw new CliError("Unknown --scope. Choose workspace, repos, references or accounts.");
  const projection = { scope: values.scope as GraphScope | undefined, repos: values.repos === undefined ? undefined : values.repos.split(",").filter(Boolean) };
  const data = dataDir(values["data-dir"]);
  const name = pickGraph(data, { graph: values.graph, cwd: process.cwd() });
  if (!name) throw new CliError(`There are no graphs in ${data} yet. Make one with xerg scan.`);
  const snap = latestSnapshot(data, name)!;
  snap.graph = projectGraph(snap.graph,projection);
  const rows = inventory(snap.graph);
  const repos = snap.repos.map((r) => ({ name: r.name, commit: r.commit, branch: r.branch, dirty: r.dirty }));
  const content = {
    html: () => viewerPage(snap, { inline: true, scope: projection.scope }).html,
    json: () => `${JSON.stringify({ xerg: { cli: snap.cli, name: snap.name, at: snap.at, repos }, graph: snap.graph }, null, 2)}\n`,
    csv: () => toCsv(rows),
    md: () => toMarkdown(rows, { name: snap.name, at: snap.at, repos }),
  };
  const written: string[] = [];
  let stdout = "";
  for (const f of wanted) {
    const target = values[f] as string;
    const text = content[f]();
    if (target === "-") stdout += text;
    else {
      writeFileSync(resolve(target), text);
      written.push(resolve(target));
    }
  }
  if (stdout) process.stdout.write(stdout);
  return { text: written.map((w) => `Wrote ${w}`).join("\n") || "", json: null, code: 0, quiet: !written.length };
}
