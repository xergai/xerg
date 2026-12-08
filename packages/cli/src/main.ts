import { CliError, UsageError } from "./args";
import { FORGET_HELP, GRAPHS_HELP, runForget, runGraphs } from "./commands/graphs";
import { SCAN_HELP, runScan } from "./commands/scan";
import { EXPORT_HELP, runExport } from "./commands/export";
import { MCP_HELP, runMcp } from "./commands/mcp";
import { VIEW_HELP, runView } from "./commands/view";
import { DiscoverError } from "./discover";
import { StoreError } from "./store";
import { VERSION } from "./version";
import {OBSERVE_HELP,runObserve} from "./commands/observe";

/**
 * xerg: Xerg's local mode. Scans checkouts on this machine, wherever they're hosted, into a graph and
 * serves it to coding agents. Reads only, writes only to its data folder, and makes no network calls.
 */

const HELP = `xerg ${VERSION}: a graph of the code on this machine, for you and your coding agents.

Usage: xerg <command> [options]

Commands
  scan [folders…]    Scan checkouts, or a folder of them, into one graph
  view               Show a graph in your browser, served on this machine only
  export             Write a graph as one HTML page, JSON, or an inventory (CSV, Markdown)
  observe            Import restricted Kubernetes/Flux observations from local files
  graphs             List the graphs you've made
  mcp                Serve a graph to a coding agent (MCP over stdio)
  forget <graph>     Delete a graph, or --all for everything Xerg kept
  help [command]     Help for a command, or "help all" for every command's options

Options
  --data-dir <dir>   Where graphs are kept (default ~/.xerg, or XERG_HOME)
  --json             Print data for scripts instead of text
  -h, --help         Help, for xerg or a command
  -v, --version      The version

Nothing leaves this machine: no telemetry, no update checks, no network calls.
Connecting accounts, a shared graph, history for a team and Ask are in the hosted app: app.xerg.ai.
Docs: https://xerg.ai/docs/local-mode`;

/** Each command's help, in the order xerg --help lists the commands. */
export const HELPS: Record<string, string> = { scan: SCAN_HELP, view: VIEW_HELP, export: EXPORT_HELP, observe: OBSERVE_HELP, graphs: GRAPHS_HELP, mcp: MCP_HELP, forget: FORGET_HELP };

/** `xerg help all`: xerg's own help, then every command's, on one page. */
const ALL_HELP = [HELP, ...Object.values(HELPS)].join("\n\n\n");

async function main(argv: string[]): Promise<number> {
  const [command, ...rest] = argv;
  if (!command || command === "-h" || command === "--help" || command === "help") {
    process.stdout.write(`${rest[0] === "all" ? ALL_HELP : rest[0] && HELPS[rest[0]] ? HELPS[rest[0]] : HELP}\n`);
    return command || rest.length ? 0 : 2;
  }
  if (command === "-v" || command === "--version" || command === "version") {
    process.stdout.write(`${VERSION}\n`);
    return 0;
  }
  const json = rest.includes("--json");
  try {
    let result: { text: string; json: unknown; code: number } | null;
    if (command === "scan") {
      const scanned = runScan(rest);
      if (scanned.view) {
        // --view: the summary first, then the graph in the browser until Ctrl-C stops it.
        process.stdout.write(`${scanned.text}\n\n`);
        await runView(scanned.view);
        return scanned.code;
      }
      result = scanned;
    } else if(command === "observe") result=runObserve(rest);
    else if (command === "graphs") result = runGraphs(rest);
    else if (command === "forget") result = runForget(rest);
    else if (command === "mcp") result = await runMcp(rest);
    else if (command === "view") result = await runView(rest);
    else if (command === "export") result = runExport(rest);
    else throw new UsageError(`There's no command called ${command}. Try xerg --help.`);
    if (!result) return 0; // a server that ran until its client left, or was stopped
    const isHelp = rest.includes("--help") || rest.includes("-h");
    const out = json && !isHelp && result.json !== null ? JSON.stringify(result.json, null, 2) : result.text;
    if (out) process.stdout.write(`${out}\n`);
    return result.code;
  } catch (err) {
    const message = (err as Error).message;
    if (err instanceof UsageError) {
      process.stderr.write(`xerg: ${message}\n`);
      return 2;
    }
    if (err instanceof CliError || err instanceof StoreError || err instanceof DiscoverError) {
      if (json) process.stdout.write(`${JSON.stringify({ error: message })}\n`);
      process.stderr.write(`xerg: ${message}\n`);
      return 1;
    }
    process.stderr.write(`xerg: something went wrong: ${(err as Error).stack ?? message}\n`);
    return 1;
  }
}

main(process.argv.slice(2)).then((code) => {
  process.exitCode = code;
});
