// The command line: help and version, graph (one checkout, a folder of them, a plain folder, the flags),
// graphs, forget, --json, errors and exit codes, and --print-config.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { COMMAND, PACKAGE } from "../src/version";
import { checkout, cleanup, serving, tempDir, testEnv, xerg, XERG_JS } from "./helpers";

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { name: string; version: string; bin: Record<string, string> };
const POSIX = process.platform !== "win32";
/** The character a colour code starts with. */
const ESC = String.fromCharCode(27);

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
  it("help all prints xerg's help and every command's on one page, and xerg --help says so", () => {
    const r = xerg(["help", "all"]);
    assert.equal(r.code, 0);
    assert.match(r.stdout, /^xerg \S+: a graph of the code on this machine/);
    for (const c of ["scan", "view", "export", "graphs", "mcp", "forget"]) assert.match(r.stdout, new RegExp(`^Usage: xerg ${c}\\b`, "m"), c);
    assert.match(r.stdout, /^xerg observe /m);
    for (const flag of ["--view", "--print-config", "--html", "--port"]) assert.ok(r.stdout.includes(`  ${flag}`), flag);
    assert.match(xerg(["--help"]).stdout, /\n {2}help \[command\] .*"help all"/);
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

  it("prints a summary: what is on the graph, one kind to a row, what was read, and where it was saved", () => {
    const r = xerg(["scan", join(work, "monorepo"), "--data-dir", data]);
    assert.equal(r.code, 0, r.stderr);
    const lines = r.stdout.split("\n");
    assert.equal(lines[0], 'Scanned acme/monorepo into "monorepo"');
    assert.match(r.stdout, /^ {3}3 {2}apps$/m);
    assert.match(r.stdout, /^ +\d+ {2}outside services\n(?: {6}[^\n]*\n)*? {6}[^\n]*Payments 1/m);
    assert.match(r.stdout, /^ {3}7 {2}cloud resources$/m);
    assert.match(r.stdout, /^ {3}1 {2}not recognized\n {6}Acmepay$/m);
    assert.match(r.stdout, /^Read\n {2}17 config files · 5 of 5 source files · commit [0-9a-f]{12}$/m);
    assert.match(r.stdout, /^Saved to .*graphs[\\/]monorepo$/m);
    assert.ok(!r.stdout.includes(ESC), "no colour when the output is not a terminal");
    // Wrapped at 80 columns, down to where it was saved: a path is never broken.
    for (const l of lines.slice(0, lines.findIndex((x) => x.startsWith("Saved to ")))) assert.ok(l.length <= 80, l);
  });

  it("says what a list of uses or dependents rests on, as an agent's answers begin, and ends with what to run next", () => {
    const r = xerg(["scan", join(work, "monorepo"), "--data-dir", data]);
    assert.equal(r.code, 0, r.stderr);
    const out = r.stdout.trimEnd();
    const basis = out.slice(out.indexOf("What a list of uses or dependents from this graph rests on\n"), out.indexOf("\n\nSaved to "));
    assert.match(basis, /\n {2}Names taken from {7}example env files \(\d+\)/);
    assert.match(basis, /\n {2}Source files read {6}5 of 5\n/);
    assert.match(basis, /\n {2}Can it be incomplete\? {2}(Yes|Unlikely)/);
    // Last, the commands to run next, typed as this one was started: from an install, so xerg.
    const next = out.slice(out.lastIndexOf("\nNext\n") + 1).split("\n");
    assert.equal(next.length, 4, next.join("\n"));
    // The data folder was given, so the command that needs it carries it: in quotes if it has a space.
    assert.match(next[1], /^ {2}xerg view --data-dir \S.* +See it in your browser$/);
    assert.ok(next[1].includes(` --data-dir ${data} `) || next[1].includes(` --data-dir ${JSON.stringify(data)} `), next[1]);
    assert.match(next[2], /^ {2}xerg mcp --print-config claude-code +Connect your coding agent$/);
    assert.match(next[3], /^ {2}xerg help all +Every command and its options$/);
    assert.equal(new Set(next.slice(1).map((l) => l.search(/ {3}[A-Z]/))).size, 1, "what each command does lines up");
    const json = JSON.parse(xerg(["scan", join(work, "monorepo"), "--data-dir", data, "--json"]).stdout);
    assert.deepEqual(Object.keys(json.basis).sort(), ["canBeIncomplete", "namesTakenFrom", "sourceFilesRead"]);
    assert.equal(json.basis.sourceFilesRead, "5 of 5");
    assert.equal(json.repos[0].sourceFilesRead, 5);
  });

  it("lines several repos up under Read, each with its name", () => {
    const r = xerg(["scan", work, "--data-dir", data, "--graph", "several"]);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stdout.split("\n")[0], 'Scanned 3 repos into "several"');
    const rows = r.stdout.slice(r.stdout.indexOf("\nRead\n") + 6).split("\n").slice(0, 3);
    assert.deepEqual(rows.map((l) => l.trim().split(/\s+/)[0]), ["acme/monorepo", "bitbucket.org/acme/shop", "gitlab.com/acme/platform/billing-api"]);
    assert.equal(new Set(rows.map((l) => l.indexOf(" config file"))).size, 1, "their counts of config files line up");
    for (const l of rows) assert.match(l, / · \d+ of \d+ source files? · commit [0-9a-f]{12}$/);
  });

  it("colours the summary when asked to, and the words stay the same", () => {
    const args = ["scan", join(work, "monorepo"), "--data-dir", data, "--graph", "coloured"];
    const part = [...args, "--max-source-files", "3"];
    const plain = xerg(part).stdout;
    const coloured = xerg(part, { env: { FORCE_COLOR: "1" } }).stdout;
    assert.ok(!plain.includes(ESC));
    assert.equal(coloured.replaceAll(new RegExp(`${ESC}\\[\\d+m`, "g"), ""), plain);
    assert.ok(coloured.includes(`${ESC}[33m3 of 5 source files${ESC}[39m`), "a read that left files out is amber");
    assert.ok(coloured.includes(`${ESC}[33mnot recognized${ESC}[39m`), "and so is what was not recognized");
    assert.ok(coloured.includes(`${ESC}[36mxerg help all${ESC}[39m`), "the commands under Next are cyan");
    assert.ok(xerg(args, { env: { FORCE_COLOR: "1" } }).stdout.includes(`${ESC}[32m5 of 5 source files${ESC}[39m`), "a whole read is green");
    assert.ok(!xerg([...args, "--json"], { env: { FORCE_COLOR: "1" } }).stdout.includes(ESC), "--json is never coloured");
  });

  it("--view prints the summary, then serves the graph as xerg view does", async () => {
    const view = await serving(["scan", join(work, "monorepo"), "--data-dir", data, "--graph", "viewed", "--view", "--no-open"]);
    try {
      const out = view.printed();
      assert.ok(out.startsWith('Scanned acme/monorepo into "viewed"'), out);
      assert.ok(out.indexOf("\nNext\n") < out.indexOf('Showing "viewed" at http://127.0.0.1:'), "the summary first");
      assert.ok(!/^ {2}xerg view/m.test(out), "Next doesn't offer what is already open");
      assert.equal((await fetch(view.url)).status, 200);
    } finally {
      await view.stop();
    }
    const both = xerg(["scan", join(work, "monorepo"), "--data-dir", data, "--view", "--json"]);
    assert.equal(both.code, 2);
    assert.match(both.stderr, /--view shows the graph in your browser and --json prints data/);
    const alone = xerg(["scan", join(work, "monorepo"), "--data-dir", data, "--no-open"]);
    assert.equal(alone.code, 2);
    assert.match(alone.stderr, /--no-open goes with --view/);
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

describe("scan, started through npx", () => {
  it("says what to run next with npx and the package's name: there may be no xerg to run", () => {
    // npx runs a command from a folder named _npx: the same file, copied under one.
    const home = tempDir();
    const dir = join(home, "_npx", "0000");
    mkdirSync(dir, { recursive: true });
    const copy = join(dir, "xerg.mjs");
    copyFileSync(XERG_JS, copy);
    const repo = checkout(home, "tiny");
    const r = spawnSync(process.execPath, [copy, "scan", repo], { encoding: "utf8", env: testEnv({ XERG_HOME: join(home, "data") }) });
    assert.equal(r.status, 0, r.stderr);
    const next = r.stdout.trimEnd().split("\n").slice(-3);
    assert.match(next[0], new RegExp(`^ {2}npx ${pkg.name} view +See it in your browser$`));
    assert.match(next[1], new RegExp(`^ {2}npx ${pkg.name} mcp --print-config claude-code +Connect your coding agent$`));
    assert.ok(next.every((l) => l.length <= 80), "and it fits 80 columns");
    assert.match(next[2], new RegExp(`^ {2}npx ${pkg.name} help all +Every command and its options$`));
    assert.ok(!/^ {2}xerg /m.test(r.stdout), "no line tells someone without an install to run xerg");
    cleanup(home);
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
