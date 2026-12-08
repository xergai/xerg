// Shared by the CLI's tests: the CLI to run (the build, or the installed tarball's when XERG_JS says
// so), fixture repos made into git checkouts in a temporary folder, and a temporary data folder.
import { spawn, spawnSync, type SpawnSyncReturns } from "node:child_process";
import { cpSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const HERE = fileURLToPath(new URL(".", import.meta.url));
export const XERG_JS = process.env.XERG_JS ? resolve(process.env.XERG_JS) : resolve(HERE, "../dist/xerg.js");
export const FIXTURES = resolve(HERE, "../../../tests/e2e/fixtures/repos");
export const NO_NETWORK = resolve(HERE, "no-network.mjs");

/** A fresh temporary folder (its real path: macOS's /var is /private/var). */
export function tempDir(prefix = "xerg-test-"): string {
  return realpathSync(mkdtempSync(join(tmpdir(), prefix)));
}

export const cleanup = (dir: string) => rmSync(dir, { recursive: true, force: true });

export function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" } });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
}

/** A fixture repo copied into `parent` as a git checkout with one commit, and a remote if given. */
export function checkout(parent: string, fixture: string, opts: { remote?: string; as?: string; noGit?: boolean } = {}): string {
  const dir = join(parent, opts.as ?? fixture);
  cpSync(join(FIXTURES, fixture), dir, { recursive: true });
  if (opts.noGit) return dir;
  git(dir, "init", "-q", "-b", "main");
  git(dir, "add", "-A");
  git(dir, "-c", "user.name=Xerg Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "fixture");
  if (opts.remote) git(dir, "remote", "add", "origin", opts.remote);
  return dir;
}

export interface Run {
  code: number;
  stdout: string;
  stderr: string;
}

/**
 * The environment the CLI runs in under test: this one's, with colour off, so what a test reads is
 * the same wherever it runs. A test of colour turns it on itself (FORCE_COLOR: "1").
 */
export const testEnv = (env?: Record<string, string>) => ({ ...process.env, FORCE_COLOR: "0", ...env });

/** Runs the CLI to completion. */
export function xerg(args: string[], opts: { cwd?: string; env?: Record<string, string>; input?: string } = {}): Run {
  const r: SpawnSyncReturns<string> = spawnSync(process.execPath, [XERG_JS, ...args], {
    cwd: opts.cwd,
    encoding: "utf8",
    input: opts.input,
    env: testEnv(opts.env),
    timeout: 120_000,
  });
  return { code: r.status ?? -1, stdout: r.stdout, stderr: r.stderr };
}

/** Starts `xerg view --no-open` and waits for the address it prints; stop() sends SIGTERM. */
export function viewServer(args: string[], opts: { cwd?: string; env?: Record<string, string> } = {}): Promise<{ url: string; stop: () => Promise<number | null> }> {
  return serving(["view", "--no-open", ...args], opts);
}

/**
 * Starts a command that serves a graph until it is stopped (`xerg view`, or `xerg scan --view`) and
 * waits for the address it prints. printed() is what it has printed so far; stop() sends SIGTERM.
 */
export function serving(argv: string[], opts: { cwd?: string; env?: Record<string, string> } = {}): Promise<{ url: string; printed: () => string; stop: () => Promise<number | null> }> {
  const child = spawn(process.execPath, [XERG_JS, ...argv], { cwd: opts.cwd, env: testEnv(opts.env), stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  let err = "";
  child.stderr.setEncoding("utf8").on("data", (d) => (err += d));
  const exited = new Promise<number | null>((done) => child.on("exit", (code) => done(code)));
  return new Promise((done, fail) => {
    const t = setTimeout(() => fail(new Error(`xerg ${argv[0]} printed no address; stderr: ${err}`)), 30_000);
    child.stdout.setEncoding("utf8").on("data", (d: string) => {
      out += d;
      const m = /http:\/\/127\.0\.0\.1:\d+\/\?k=[\w-]+/.exec(out);
      if (!m) return;
      clearTimeout(t);
      done({
        url: m[0],
        printed: () => out,
        stop: () => {
          child.kill("SIGTERM");
          return exited;
        },
      });
    });
    exited.then((code) => fail(new Error(`xerg ${argv[0]} exited (${code}): ${err}`)));
  });
}

/** Starts the CLI's MCP server and talks JSON-RPC to it, one line per message. */
export function mcpSession(args: string[], opts: { cwd?: string; env?: Record<string, string> } = {}) {
  const child = spawn(process.execPath, [XERG_JS, "mcp", ...args], { cwd: opts.cwd, env: { ...process.env, ...opts.env }, stdio: ["pipe", "pipe", "pipe"] });
  let buffer = "";
  let stderr = "";
  const waiting = new Map<number, (msg: Record<string, unknown>) => void>();
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8").on("data", (d) => (stderr += d));
  child.stdout.on("data", (d: string) => {
    buffer += d;
    let i: number;
    while ((i = buffer.indexOf("\n")) !== -1) {
      const line = buffer.slice(0, i);
      buffer = buffer.slice(i + 1);
      const msg = JSON.parse(line);
      waiting.get(msg.id)?.(msg);
      waiting.delete(msg.id);
    }
  });
  let next = 1;
  return {
    request(method: string, params?: Record<string, unknown>): Promise<Record<string, unknown>> {
      const id = next++;
      return new Promise((done, fail) => {
        const t = setTimeout(() => fail(new Error(`no answer to ${method}; stderr: ${stderr}`)), 30_000);
        waiting.set(id, (m) => {
          clearTimeout(t);
          done(m);
        });
        child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, ...(params ? { params } : {}) })}\n`);
      });
    },
    notify(method: string) {
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method })}\n`);
    },
    raw(line: string) {
      child.stdin.write(`${line}\n`);
    },
    close(): Promise<number> {
      return new Promise((done) => {
        child.on("exit", (code) => done(code ?? -1));
        child.stdin.end();
      });
    },
    stderr: () => stderr,
  };
}
