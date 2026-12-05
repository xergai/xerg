import { sep } from "node:path";
import { LOCAL_OBSERVATION_TOOL, LOCAL_TOOLS, localMcpInstructions, localTools } from "@/lib/agent/mcp";
import { parse, UsageError } from "../args";
import { localContext, pickGraph } from "../context";
import { serveStdio } from "../mcp-stdio";
import { dataDir, latestSnapshot } from "../store";
import { PACKAGE, VERSION } from "../version";
import { limitsFrom, scanFolders, SCAN_OPTIONS } from "./scan";

/** Words as lines of at most `width` characters. */
function wrap(text: string, width = 100): string {
  const lines: string[] = [];
  for (const word of text.split(/\s+/)) {
    const last = lines[lines.length - 1];
    if (last !== undefined && last.length + 1 + word.length <= width) lines[lines.length - 1] = `${last} ${word}`;
    else lines.push(word);
  }
  return lines.join("\n");
}

export const MCP_HELP = `Usage: xerg mcp [folders…] [options]

${wrap(`Serves a graph to a coding agent over MCP (stdio), with the read-only tools that can answer from a graph on this machine: ${LOCAL_TOOLS.slice(0, -1).join(", ")} and ${LOCAL_TOOLS[LOCAL_TOOLS.length - 1]}. ${LOCAL_OBSERVATION_TOOL} is offered only when the graph holds observations imported with xerg observe, decided when the server starts.`)}

With folders, scans them first. Without, it serves --graph, else the newest graph holding the repo the
agent runs in, else the newest graph. A graph made again while it runs is picked up on the next call.

No key is needed, and nothing leaves this machine.

The server is registered as xerg, as hosted Xerg's is, so instructions written for one work with the
other. A project has one of them: to switch, remove it and add the other.

Options
  --graph <name>             Serve this graph
  --print-config <agent>     Print the setup for claude-code, cursor or codex, and exit
  --name <name>              With --print-config: register the server under this name instead of
                             xerg, to keep hosted Xerg's server in the same project
  --data-dir <dir>           Where graphs are kept (default ~/.xerg, or XERG_HOME)
  Scanning options (with folders): see xerg scan --help`;

const AGENTS = ["claude-code", "cursor", "codex"] as const;

/** How the agent should start this server: `xerg mcp` once installed, else through npx. */
function launcher(viaNpx: boolean, extra: string[]): { command: string; args: string[] } {
  return viaNpx ? { command: "npx", args: ["-y", PACKAGE, "mcp", ...extra] } : { command: "xerg", args: ["mcp", ...extra] };
}

/**
 * The setup an agent needs for this server. `graph` is the graph to serve (--graph). `name` is the
 * name to register it under (--name): xerg unless someone keeps hosted Xerg's server, which has
 * that name too, in the same project.
 */
export function printConfig(agent: string, opts: { graph?: string; name?: string; viaNpx: boolean }): string {
  if (!(AGENTS as readonly string[]).includes(agent)) throw new UsageError(`--print-config takes ${AGENTS.join(", ")}.`);
  const server = opts.name ?? "xerg";
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(server)) throw new UsageError("--name takes letters, digits, dashes and underscores.");
  const { command, args } = launcher(opts.viaNpx, opts.graph ? ["--graph", opts.graph] : []);
  const line = [command, ...args].join(" ");
  const note = opts.viaNpx
    ? `npx asks npm's registry for the package each time the agent starts it. Install it once (npm i -g ${PACKAGE}) and nothing reaches the network.`
    : "Runs the xerg you installed. Nothing reaches the network.";
  if (agent === "claude-code") return `Run this in your project (add --scope user for every project):\n\n  claude mcp add ${server} -- ${line}\n\n${note}`;
  if (agent === "cursor")
    return `Add this to .cursor/mcp.json in your project, or ~/.cursor/mcp.json for every project:\n\n${JSON.stringify({ mcpServers: { [server]: { command, args } } }, null, 2)}\n\n${note}`;
  return `Run:\n\n  codex mcp add ${server} -- ${line}\n\nor add this to ~/.codex/config.toml:\n\n[mcp_servers.${server}]\ncommand = "${command}"\nargs = [${args.map((a) => JSON.stringify(a)).join(", ")}]\n\n${note}`;
}

export async function runMcp(argv: string[]): Promise<{ text: string; json: unknown; code: number } | null> {
  const { values, positionals } = parse(argv, { ...SCAN_OPTIONS, "print-config": { type: "string" } }, "mcp");
  if (values.help) return { text: MCP_HELP, json: null, code: 0 };
  const data = dataDir(values["data-dir"]);
  if (values["print-config"] !== undefined) {
    const viaNpx = (process.argv[1] ?? "").includes(`${sep}_npx${sep}`);
    return { text: printConfig(values["print-config"], { graph: values.graph, name: values.name, viaNpx }), json: null, code: 0 };
  }
  // The name of the graph to serve.
  let serving: string | null;
  if (positionals.length) {
    const r = scanFolders(positionals, { graph: values.graph, name: values.name, source: !values["no-source"], limits: limitsFrom(values), findUnused: values["find-unused"], dataDir: data });
    process.stderr.write(`xerg: scanned ${r.snapshot.repos.length} repo(s) into "${r.name}"; serving it over MCP.\n`);
    serving = r.name;
  } else {
    serving = pickGraph(data, { graph: values.graph, cwd: process.cwd() });
    process.stderr.write(serving ? `xerg: serving the graph "${serving}" over MCP.\n` : `xerg: no graphs in ${data} yet; run xerg scan. Serving an empty graph over MCP.\n`);
  }
  // Decided once, as the server starts: production_context only has something to say for a graph
  // that holds imported observations (xerg observe).
  const observed = Boolean(serving && latestSnapshot(data, serving)?.observations?.length);
  await serveStdio({
    context: localContext(data, serving),
    serverInfo: { name: "xerg", title: `Xerg (local: ${serving ?? "no graph yet"})`, version: VERSION, websiteUrl: "https://xerg.ai" },
    instructions: localMcpInstructions(observed),
    tools: localTools(observed),
    onToolError: (tool, err) => process.stderr.write(`xerg: ${tool} failed: ${(err as Error).message}\n`),
  });
  return null;
}
