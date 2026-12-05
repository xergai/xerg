// The command line: help and version, graph (one checkout, a folder of them, a plain folder, the flags),
// graphs, forget, --json, errors and exit codes, and --print-config.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { COMMAND, PACKAGE } from "../src/version";
import { checkout, cleanup, tempDir, xerg, XERG_JS } from "./helpers";

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { name: string; version: string; bin: Record<string, string> };
const POSIX = process.platform !== "win32";

describe("help and version", () => {
  it("prints the version", () => {
    const r = xerg(["--version"]);
    assert.equal(r.code, 0);
    assert.equal(r.stdout.trim(), pkg.version);
  });
  it("lists the commands and says nothing leaves the machine", () => {
    const r = xerg(["--help"]);
    assert.equal(r.code, 0);
    for (const c of ["scan", "graphs", "mcp", "forget"]) assert.match(r.stdout, new RegExp(`\\n  ${c}\\b`));
    assert.match(r.stdout, /Nothing leaves this machine/);
  });
  it("has help for each command", () => {
    for (const c of ["scan", "graphs", "mcp", "forget"]) {
      const r = xerg([c, "--help"]);
      assert.equal(r.code, 0, c);
      assert.match(r.stdout, new RegExp(`^Usage: xerg ${c}`), c);
    }
    assert.match(xerg(["help", "mcp"]).stdout, /^Usage: xerg mcp/);
  });
  it("refuses an unknown command or flag with exit code 2", () => {
    const a = xerg(["frobnicate"]);
    assert.equal(a.code, 2);
    assert.match(a.stderr, /no command called frobnicate/);
    const b = xerg(["scan", "--frobnicate"]);
    assert.equal(b.code, 2);
    assert.match(b.stderr, /Try xerg scan --help/);
  });
});

describe("the name scan had before", () => {
  it("is not a command: there are no aliases", () => {
    const r = xerg(["graph", "."]);
    assert.equal(r.code, 2);
    assert.match(r.stderr, /no command called graph\./);
  });
});

describe("scan", () => {
  let work: string;
  let data: string;
  before(() => {
    work = tempDir();
    data = tempDir("xerg-data-");
    checkout(work, "monorepo", { remote: "git@github.com:acme/monorepo.git" });
    checkout(work, "gitlab-app", { remote: "https://gitlab.com/acme/platform/billing-api.git" });
    checkout(work, "bitbucket-app", { remote: "git@bitbucket.org:acme/shop.git" });
  });
  after(() => {
    cleanup(work);
    cleanup(data);
  });

  it("scans every checkout in a folder into one graph, named after the folder", () => {
    const r = xerg(["scan", work, "--data-dir", data, "--json"]);
    assert.equal(r.code, 0, r.stderr);
    const out = JSON.parse(r.stdout);
    assert.equal(out.name, work.split(/[\\/]/).pop()!.toLowerCase().replace(/[^a-z0-9._-]+/g, "-"));
    assert.ok(!("graph" in out), "the name is name: graph is only ever the graph itself");
    assert.deepEqual(out.repos.map((x: { name: string }) => x.name).sort(), ["acme/monorepo", "bitbucket.org/acme/shop", "gitlab.com/acme/platform/billing-api"]);
    assert.equal(out.counts.repos, 3);
    assert.ok(out.counts.services > 10);
    assert.ok(out.repos.every((x: { commit: string | null }) => /^[0-9a-f]{40}$/.test(x.commit ?? "")));
    assert.ok(statSync(out.snapshot).isFile());
  });

  it("prints a summary: repos, apps, services by kind, not recognized, where it was saved", () => {
    const r = xerg(["scan", join(work, "monorepo"), "--data-dir", data]);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /^Scanned 1 repo into "monorepo": 3 apps, \d+ outside services, 7 cloud resources/);
    assert.match(r.stdout, /Outside services: .*Payments 1/);
    assert.match(r.stdout, /Not recognized: 1 \(Acmepay\)/);
    assert.match(r.stdout, /acme\/monorepo at [0-9a-f]{12}: 17 config files, 5 source files read/);
    assert.match(r.stdout, /Saved .*snapshots/);
  });

  it("ends with what a list of uses or dependents from the graph rests on, as an agent's answers begin", () => {
    const r = xerg(["scan", join(work, "monorepo"), "--data-dir", data]);
    assert.equal(r.code, 0, r.stderr);
    const last = r.stdout.trimEnd().split("\n").slice(-4);
    assert.equal(last[0], "What a list of uses or dependents from this graph rests on:");
    assert.match(last[1], /^  Names taken from: example env files \(\d+\)/);
    assert.equal(last[2], "  Source files read: 5 of 5");
    assert.match(last[3], /^  Can a list be incomplete\? (Yes|Unlikely)/);
    const json = JSON.parse(xerg(["scan", join(work, "monorepo"), "--data-dir", data, "--json"]).stdout);
    assert.deepEqual(Object.keys(json.basis).sort(), ["canBeIncomplete", "namesTakenFrom", "sourceFilesRead"]);
    assert.equal(json.basis.sourceFilesRead, "5 of 5");
    assert.equal(json.repos[0].sourceFilesRead, 5);
  });

  it("saves outside the checkouts, in private folders and files", () => {
    for (const repo of ["monorepo", "gitlab-app", "bitbucket-app"]) assert.ok(!readdirSync(join(work, repo)).some((f) => /xerg/i.test(f)));
    const dir = join(data, "graphs", "monorepo", "snapshots");
    const files = readdirSync(dir);
    assert.ok(files.length >= 1 && files.every((f) => f.endsWith(".json")), files.join());
    if (POSIX) {
      assert.equal(statSync(data).mode & 0o777, 0o700);
      assert.equal(statSync(dir).mode & 0o777, 0o700);
      assert.equal(statSync(join(dir, files[0])).mode & 0o777, 0o600);
    }
  });

  it("scans a folder with no git repo in it as one folder, honouring .gitignore", () => {
    const plain = join(work, "..", `${work.split(/[\\/]/).pop()}-plain`);
    checkout(join(plain, ".."), "tiny", { as: plain.split(/[\\/]/).pop(), noGit: true });
    mkdirSync(join(plain, "generated"), { recursive: true });
    writeFileSync(join(plain, "generated", "package.json"), JSON.stringify({ dependencies: { stripe: "^1" } }));
    writeFileSync(join(plain, ".gitignore"), "generated/\n");
    const r = xerg(["scan", plain, "--data-dir", data, "--json"]);
    cleanup(plain);
    assert.equal(r.code, 0, r.stderr);
    const out = JSON.parse(r.stdout);
    assert.equal(out.repos[0].name, `local/${plain.split(/[\\/]/).pop()}`);
    assert.equal(out.repos[0].commit, null);
    assert.match(out.notes.join(" "), /isn't a git repo/);
    const snap = JSON.parse(readFileSync(out.snapshot, "utf8"));
    assert.ok(snap.graph.nodes.some((n: { id: string }) => n.id === "tool:stripe"), "the folder's own files are read");
    assert.ok(!JSON.stringify(snap.graph).includes("generated/"), "generated/ is in .gitignore, so it isn't read");
  });

  it("takes a path inside a repo as the whole repo", () => {
    const r = xerg(["scan", join(work, "monorepo", "apps", "web"), "--data-dir", data, "--json", "--graph", "inside"]);
    assert.equal(r.code, 0, r.stderr);
    const out = JSON.parse(r.stdout);
    assert.equal(out.repos[0].name, "acme/monorepo");
    assert.match(out.notes.join(" "), /inside the repo/);
  });

  it("--name names one checkout; with several, it's refused", () => {
    const one = JSON.parse(xerg(["scan", join(work, "gitlab-app"), "--name", "acme/billing", "--data-dir", data, "--json"]).stdout);
    assert.equal(one.repos[0].name, "acme/billing");
    const several = xerg(["scan", work, "--name", "x/y", "--data-dir", data]);
    assert.equal(several.code, 2);
  });

  it("--no-source reads config files only; the limits flags say so on the repo", () => {
    const r = JSON.parse(xerg(["scan", join(work, "monorepo"), "--no-source", "--graph", "nosource", "--data-dir", data, "--json"]).stdout);
    const snap = JSON.parse(readFileSync(r.snapshot, "utf8"));
    assert.ok(!snap.graph.nodes.some((n: { evidence: { kind: string }[] }) => n.evidence.some((e) => e.kind === "source")));
    const l = JSON.parse(xerg(["scan", join(work, "monorepo"), "--max-source-files", "2", "--graph", "limited", "--data-dir", data, "--json"]).stdout);
    const repo = JSON.parse(readFileSync(l.snapshot, "utf8")).graph.nodes.find((n: { kind: string }) => n.kind === "repo");
    assert.match(repo.meta["Read limits"], /2 source files/);
    assert.equal(xerg(["scan", work, "--max-files", "zero", "--data-dir", data]).code, 2);
  });

  it("says what's wrong, with exit code 1, for a folder that isn't there", () => {
    const r = xerg(["scan", join(work, "nope"), "--data-dir", data]);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /There's no folder at/);
    const j = xerg(["scan", join(work, "nope"), "--data-dir", data, "--json"]);
    assert.match(JSON.parse(j.stdout).error, /no folder/);
  });

  it("lists graphs, and forgets one or everything", () => {
    const list = JSON.parse(xerg(["graphs", "--data-dir", data, "--json"]).stdout);
    const names = list.graphs.map((g: { name: string }) => g.name);
    for (const n of ["monorepo", "inside", "nosource", "limited"]) assert.ok(names.includes(n), n);
    assert.match(xerg(["graphs", "--data-dir", data]).stdout, /acme\/monorepo/);
    assert.equal(xerg(["forget", "inside", "--data-dir", data]).code, 0);
    assert.ok(!JSON.parse(xerg(["graphs", "--data-dir", data, "--json"]).stdout).graphs.some((g: { name: string }) => g.name === "inside"));
    assert.equal(xerg(["forget", "inside", "--data-dir", data]).code, 1);
    assert.equal(xerg(["forget", "--data-dir", data]).code, 2);
    writeFileSync(join(data, "mine.txt"), "not Xerg's");
    const refused = xerg(["forget", "--all", "--data-dir", data]);
    assert.equal(refused.code, 1);
    assert.match(refused.stderr, /files Xerg didn't make/);
    cleanup(join(data, "mine.txt"));
    assert.equal(xerg(["forget", "--all", "--data-dir", data]).code, 0);
    assert.match(xerg(["graphs", "--data-dir", data]).stdout, /No graphs/);
  });

  it("uses XERG_HOME when there's no --data-dir", () => {
    const home = tempDir("xerg-home-");
    const r = xerg(["scan", join(work, "bitbucket-app"), "--json"], { env: { XERG_HOME: home } });
    assert.equal(r.code, 0, r.stderr);
    assert.ok(JSON.parse(r.stdout).snapshot.startsWith(home));
    cleanup(home);
  });
});

describe("the package's name and the command's", () => {
  it("the package has a scope, and the command it installs is xerg", () => {
    // npm refuses a new unscoped name that is close to an existing one.
    assert.match(pkg.name, /^@[a-z0-9-]+\/[a-z0-9-]+$/);
    assert.deepEqual(pkg.bin, { [COMMAND]: "dist/xerg.js" });
    assert.equal(COMMAND, "xerg");
    // Run from source there is no build to put the name in: version.ts holds a copy of it.
    assert.equal(PACKAGE, pkg.name);
  });
});

describe("mcp --print-config", () => {
  it("started through npx, prints the npx command with the package's name, and how to install it", () => {
    // npx runs a command from a folder named _npx. The same file, copied under one (as .mjs: it is
    // one ES module, and here no package.json says so).
    const home = tempDir();
    const dir = join(home, "_npx", "0000");
    mkdirSync(dir, { recursive: true });
    const copy = join(dir, "xerg.mjs");
    copyFileSync(XERG_JS, copy);
    const run = (...args: string[]) => spawnSync(process.execPath, [copy, "mcp", "--print-config", ...args], { encoding: "utf8" });
    const cc = run("claude-code");
    assert.equal(cc.status, 0, cc.stderr);
    assert.ok(cc.stdout.includes(`claude mcp add xerg -- npx -y ${pkg.name} mcp\n`), cc.stdout);
    assert.ok(cc.stdout.includes(`Install it once (npm i -g ${pkg.name})`), cc.stdout);
    const cursor = run("cursor", "--graph", "acme").stdout;
    assert.deepEqual(JSON.parse(cursor.slice(cursor.indexOf("{"), cursor.lastIndexOf("}") + 1)), { mcpServers: { xerg: { command: "npx", args: ["-y", pkg.name, "mcp", "--graph", "acme"] } } });
    assert.ok(run("codex").stdout.includes(`codex mcp add xerg -- npx -y ${pkg.name} mcp\n`));
    cleanup(home);
  });
  it("prints each agent's setup", () => {
    const cc = xerg(["mcp", "--print-config", "claude-code"]);
    assert.equal(cc.code, 0);
    assert.match(cc.stdout, /claude mcp add xerg -- xerg mcp/);
    const cursor = xerg(["mcp", "--print-config", "cursor", "--graph", "acme"]);
    const json = JSON.parse(cursor.stdout.slice(cursor.stdout.indexOf("{"), cursor.stdout.lastIndexOf("}") + 1));
    assert.deepEqual(json, { mcpServers: { xerg: { command: "xerg", args: ["mcp", "--graph", "acme"] } } });
    const codex = xerg(["mcp", "--print-config", "codex"]);
    assert.match(codex.stdout, /codex mcp add xerg -- xerg mcp/);
    assert.match(codex.stdout, /\[mcp_servers\.xerg\]\ncommand = "xerg"\nargs = \["mcp"\]/);
    assert.equal(xerg(["mcp", "--print-config", "vim"]).code, 2);
  });
  it("registers the server under another name with --name, to keep hosted Xerg's beside it", () => {
    assert.match(xerg(["mcp", "--print-config", "claude-code", "--name", "xerg-local"]).stdout, /claude mcp add xerg-local -- xerg mcp/);
    const cursor = xerg(["mcp", "--print-config", "cursor", "--name", "xerg-local", "--graph", "acme"]);
    const json = JSON.parse(cursor.stdout.slice(cursor.stdout.indexOf("{"), cursor.stdout.lastIndexOf("}") + 1));
    assert.deepEqual(json, { mcpServers: { "xerg-local": { command: "xerg", args: ["mcp", "--graph", "acme"] } } });
    const codex = xerg(["mcp", "--print-config", "codex", "--name", "xerg-local"]);
    assert.match(codex.stdout, /codex mcp add xerg-local -- xerg mcp/);
    assert.match(codex.stdout, /\[mcp_servers\.xerg-local\]\ncommand = "xerg"/);
    const bad = xerg(["mcp", "--print-config", "codex", "--name", "two words"]);
    assert.equal(bad.code, 2);
    assert.match(bad.stderr, /--name takes letters, digits, dashes and underscores/);
    assert.match(xerg(["mcp", "--help"]).stdout, /A project has one of them: to switch, remove it and add the other/);
  });
});
