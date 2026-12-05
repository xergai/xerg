import { plural } from "@/lib/graph/view";
import { parse, UsageError } from "../args";
import { dataDir, forgetAll, forgetGraph, graphName, listGraphs } from "../store";

export const GRAPHS_HELP = `Usage: xerg graphs [options]

Lists the graphs in the data folder, newest first: each one's repos, when it was last scanned, and how
many snapshots its history keeps.

Options
  --data-dir <dir>   Where graphs are kept (default ~/.xerg, or XERG_HOME)
  --json             Print the list as JSON`;

export const FORGET_HELP = `Usage: xerg forget <graph> | --all [options]

Deletes a graph and its history from the data folder. --all deletes the whole data folder: every graph
and anything else Xerg kept. Your checkouts aren't touched.

Options
  --all              Delete the whole data folder
  --data-dir <dir>   Where graphs are kept (default ~/.xerg, or XERG_HOME)
  --json             Print what was deleted as JSON`;

export function runGraphs(argv: string[]) {
  const { values } = parse(argv, {}, "graphs");
  if (values.help) return { text: GRAPHS_HELP, json: null, code: 0 };
  const data = dataDir(values["data-dir"]);
  const graphs = listGraphs(data);
  const text = graphs.length
    ? graphs
        .map((g) => `${g.name}  ${plural(g.repos.length, "repo")}, scanned ${g.at.replace("T", " ").slice(0, 16)} UTC, ${plural(g.snapshots, "snapshot")}\n${g.repos.map((r) => `  ${r.name}  ${r.path}`).join("\n")}`)
        .join("\n")
    : `No graphs in ${data} yet. Make one with xerg scan.`;
  return { text, json: { dataDir: data, graphs: graphs.map((g) => ({ name: g.name, at: g.at, snapshots: g.snapshots, repos: g.repos })) }, code: 0 };
}

export function runForget(argv: string[]) {
  const { values, positionals } = parse(argv, { all: { type: "boolean" } }, "forget");
  if (values.help) return { text: FORGET_HELP, json: null, code: 0 };
  const data = dataDir(values["data-dir"]);
  if (values.all) {
    if (positionals.length) throw new UsageError("Give a graph's name or --all, not both.");
    const done = forgetAll(data);
    return { text: done ? `Deleted ${data}.` : `There's nothing at ${data}.`, json: { deleted: done ? data : null }, code: 0 };
  }
  if (positionals.length !== 1) throw new UsageError("Say which graph to forget (xerg graphs lists them), or --all. Try xerg forget --help.");
  const name = graphName(positionals[0]);
  const done = forgetGraph(data, name);
  return { text: done ? `Deleted the graph ${name} and its history.` : `There's no graph called ${name}.`, json: { deleted: done ? name : null }, code: done ? 0 : 1 };
}
