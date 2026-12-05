import { projectGraph, type GraphScope } from "@/lib/graph/projection";
import { spawn } from "node:child_process";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { join } from "node:path";
import { int, parse, CliError } from "../args";
import { pickGraph } from "../context";
import { viewerPage, VIEWER_DIR } from "../export/page";
import { dataDir, latestSnapshot } from "../store";

export const VIEW_HELP = `Usage: xerg view [options]

Shows the newest graph in your browser, in the app's own views: organic (3D and 2D), grid and inventory,
with each node's details, isolate, search and the legend. It's served on 127.0.0.1 only, at an address
with a key in it that only you have; Ctrl-C stops it. Nothing on the page reaches the network: it
carries the graph, its scripts, fonts and logos itself. Logos are bundled with Xerg; a service
without one shows its initials.

Options
  --scope <scope>    workspace (default), repos, references or accounts
  --repos <names>    Comma-separated repo names; empty selects none in repos/references scope
  --graph <name>     Show this graph (default: the newest that holds the repo you're in, else the newest)
  --port <n>         The port to use (default: any free one)
  --no-open          Print the address without opening a browser
  --data-dir <dir>   Where graphs are kept (default ~/.xerg, or XERG_HOME)`;

const SECURITY_HEADERS = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Resource-Policy": "same-origin",
};

/** Opens a URL in the default browser, or says it couldn't. */
function openBrowser(url: string) {
  const [cmd, args] = process.platform === "darwin" ? ["open", [url]] : process.platform === "win32" ? ["cmd", ["/c", "start", "", url]] : ["xdg-open", [url]];
  try {
    const child = spawn(cmd, args as string[], { stdio: "ignore", detached: true, windowsHide: true });
    child.on("error", () => process.stderr.write(`xerg: couldn't open a browser; open ${url}\n`));
    child.unref();
  } catch {
    process.stderr.write(`xerg: couldn't open a browser; open ${url}\n`);
  }
}

export async function runView(argv: string[]): Promise<{ text: string; json: unknown; code: number } | null> {
  const { values } = parse(argv, { scope: { type: "string" }, repos: { type: "string" }, graph: { type: "string" }, port: { type: "string" }, "no-open": { type: "boolean" } }, "view");
  if (values.help) return { text: VIEW_HELP, json: null, code: 0 };
  if (values.scope && !["workspace", "repos", "references", "accounts"].includes(values.scope)) throw new CliError("Unknown --scope. Choose workspace, repos, references or accounts.");
  const projection = { scope: values.scope as GraphScope | undefined, repos: values.repos === undefined ? undefined : values.repos.split(",").filter(Boolean) };
  const data = dataDir(values["data-dir"]);
  const name = pickGraph(data, { graph: values.graph, cwd: process.cwd() });
  if (!name) throw new CliError(`There are no graphs in ${data} yet. Make one with xerg scan.`);
  const port = int(values.port, "port", 0, 0);
  const key = randomBytes(18).toString("base64url");
  const keyOk = (given: string | null | undefined) => {
    const a = Buffer.from(given ?? "");
    const b = Buffer.from(key);
    return a.length === b.length && timingSafeEqual(a, b);
  };
  const assets = { "/assets/viewer.js": "text/javascript; charset=utf-8", "/assets/viewer.css": "text/css; charset=utf-8" } as const;

  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const addr = server.address();
    const p = typeof addr === "object" && addr ? addr.port : port;
    // Only this machine, by the name it was given (a page elsewhere can't rebind a name to 127.0.0.1).
    if (![`127.0.0.1:${p}`, `localhost:${p}`, `[::1]:${p}`].includes(req.headers.host ?? "")) {
      res.writeHead(421, SECURITY_HEADERS).end("Open the address xerg view printed.");
      return;
    }
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.writeHead(405, { ...SECURITY_HEADERS, Allow: "GET" }).end();
      return;
    }
    const url = new URL(req.url ?? "/", `http://127.0.0.1:${p}`);
    const cookie = /(?:^|;\s*)xerg_view=([^;]+)/.exec(req.headers.cookie ?? "")?.[1];
    const allowed = keyOk(url.searchParams.get("k")) || keyOk(cookie);
    if (!allowed) {
      res.writeHead(403, { ...SECURITY_HEADERS, "Content-Type": "text/plain; charset=utf-8" }).end("Open the address xerg view printed: it has the key in it.");
      return;
    }
    if (url.pathname === "/") {
      // Read on each load, so a graph made again shows on a reload.
      const snap = latestSnapshot(data, name);
      if (!snap) {
        res.writeHead(404, SECURITY_HEADERS).end("That graph has no snapshots any more.");
        return;
      }
      snap.graph = projectGraph(snap.graph,projection);
      const { html, csp } = viewerPage(snap, { inline: false, scope: projection.scope });
      res.writeHead(200, {
        ...SECURITY_HEADERS,
        "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy": csp,
        "Set-Cookie": `xerg_view=${key}; Path=/; HttpOnly; SameSite=Strict`,
      });
      res.end(req.method === "HEAD" ? undefined : html);
      return;
    }
    if (url.pathname in assets) {
      res.writeHead(200, { ...SECURITY_HEADERS, "Content-Type": assets[url.pathname as keyof typeof assets] });
      res.end(req.method === "HEAD" ? undefined : readFileSync(join(VIEWER_DIR, url.pathname.slice("/assets/".length))));
      return;
    }
    res.writeHead(404, SECURITY_HEADERS).end();
  });

  await new Promise<void>((done, fail) => {
    server.once("error", (err: NodeJS.ErrnoException) => fail(new CliError(err.code === "EADDRINUSE" ? `Port ${port} is taken. Leave out --port to use a free one.` : err.message)));
    server.listen(port, "127.0.0.1", done);
  });
  const addr = server.address();
  const url = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : port}/?k=${key}`;
  process.stdout.write(`Showing "${name}" at ${url}\nOnly this machine can open it. Ctrl-C stops it.\n`);
  if (!values["no-open"]) openBrowser(url);
  await new Promise<void>((done) => {
    const stop = () => server.close(() => done());
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
  });
  return null;
}
