#!/usr/bin/env node
// The version is written once, in packages/cli/package.json. This fails when anything else that
// shows a version shows another one:
//
// - the changelog's top heading, and the lockfile's entry for the package;
// - in the published tree, the root package.json and the lockfile's root;
// - with --tag v1.2.3, the tag (the release workflow passes the tag it was started by);
// - with --built, what the built command says: xerg --version, the MCP server's serverInfo, the
//   cli field of a saved graph, and the exported JSON and page;
// - with --tarball <file>, the package.json inside the packed tarball.
//
// It also fails when the Node.js lines CI tests are not exactly the ones packages/cli/package.json
// lists (testedNode, beside engines). engines names only the lowest line: with a list there, npm
// would warn everyone on a line in between, such as 25 or 27.
// It fails as well when release.yml or ci.yml does not run scripts/release/pack.mjs: that script
// holds the release's build steps, and CI rehearses a release by running it.
// --notes prints the changelog entry for the version, for the release's notes, and checks nothing.
//
//   node scripts/release/check-version.mjs [--built] [--tag v0.1.0] [--tarball xerg-xerg-0.1.0.tgz]
//
// It reads the repository this file is in, whatever folder it is run from. A --tarball or XERG_JS
// path is the caller's, so it is read from the folder the command was run in.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";

// This file is scripts/release/check-version.mjs: the repository is two folders up.
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const value = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const json = (path) => JSON.parse(readFileSync(join(root, path), "utf8"));

const pkg = json("packages/cli/package.json");
const version = pkg.version;
// The published tree keeps its changelog and workflows at the top; the tree it is exported from
// keeps them in open-source/.
const published = existsSync(join(root, "CHANGELOG.md"));
const changelogPath = published ? "CHANGELOG.md" : "open-source/CHANGELOG.md";
const workflows = published ? ".github/workflows" : "open-source/dot-github/workflows";
const changelog = readFileSync(join(root, changelogPath), "utf8");

/** The changelog's entries: each "## <version>" heading and the text under it. */
function entries() {
  const out = [];
  for (const part of changelog.split(/^## /m).slice(1)) {
    const [heading, ...body] = part.split("\n");
    out.push({ version: heading.trim().replace(/^\[|\].*$/g, "").split(/\s/)[0], body: body.join("\n").trim() });
  }
  return out;
}

if (flag("--notes")) {
  const entry = entries().find((e) => e.version === version);
  if (!entry) {
    console.error(`${changelogPath} has no entry for ${version}.`);
    process.exit(1);
  }
  console.log(entry.body);
  process.exit(0);
}

const found = [];
const see = (what, got) => found.push({ what, got: String(got) });

see(`${changelogPath}, top heading`, entries()[0]?.version ?? "(no heading)");
const lock = json("package-lock.json");
see("package-lock.json, packages/cli", lock.packages?.["packages/cli"]?.version ?? "(missing)");
if (published) {
  see("package.json at the top", json("package.json").version);
  see("package-lock.json, its own version", lock.version);
  see("package-lock.json, the top package", lock.packages?.[""]?.version ?? "(missing)");
}

const tag = value("--tag");
if (tag !== undefined) see("the tag", tag.replace(/^v/, tag.startsWith("v") ? "" : "(no v) "));

/** One file out of a .tgz, read here so this runs the same on every system. */
function fromTarball(file, wanted) {
  const tar = gunzipSync(readFileSync(resolve(file)));
  for (let at = 0; at + 512 <= tar.length; ) {
    const name = tar.toString("utf8", at, at + 100).replace(/\0.*$/, "");
    if (!name) break;
    const size = parseInt(tar.toString("utf8", at + 124, at + 136).replace(/\0.*$/, "").trim() || "0", 8);
    if (name === wanted) return tar.toString("utf8", at + 512, at + 512 + size);
    at += 512 + Math.ceil(size / 512) * 512;
  }
  throw new Error(`${file} has no ${wanted}.`);
}
const tarball = value("--tarball");
if (tarball !== undefined) {
  const packed = JSON.parse(fromTarball(tarball, "package/package.json"));
  see(`${tarball}, its package.json`, packed.version);
  if (packed.name !== pkg.name) see(`${tarball}, the package's name (${packed.name}, not ${pkg.name})`, "another package");
}

if (flag("--built")) {
  const cli = process.env.XERG_JS ? resolve(process.env.XERG_JS) : join(root, "packages/cli/dist/xerg.js");
  if (!existsSync(cli)) {
    console.error(`${cli} isn't built. Run npm run build first.`);
    process.exit(1);
  }
  const work = mkdtempSync(join(tmpdir(), "xerg-version-"));
  try {
    const run = (argv, input) => {
      const r = spawnSync(process.execPath, [cli, ...argv], { encoding: "utf8", input, timeout: 120_000 });
      if (r.status !== 0) throw new Error(`xerg ${argv.join(" ")} failed: ${r.stderr}`);
      return r.stdout;
    };
    see("xerg --version", run(["--version"]).trim());
    // A made-up folder to scan, so a graph is saved and exported.
    const repo = join(work, "shop");
    const data = join(work, "data");
    mkdirSync(repo);
    writeFileSync(join(repo, "package.json"), JSON.stringify({ name: "shop", scripts: { start: "node server.js" }, dependencies: { stripe: "^17.0.0" } }));
    run(["scan", repo, "--graph", "shop", "--data-dir", data]);
    const saved = join(data, "graphs", "shop", "snapshots");
    see("a saved graph, its cli field", JSON.parse(readFileSync(join(saved, readdirSync(saved)[0]), "utf8")).cli);
    see("xerg export --json, xerg.cli", JSON.parse(run(["export", "--graph", "shop", "--data-dir", data, "--json", "-"])).xerg.cli);
    run(["export", "--graph", "shop", "--data-dir", data, "--html", join(work, "shop.html")]);
    see("xerg export --html, its generator", /<meta name="generator" content="[^"]* ([^" ]+)">/.exec(readFileSync(join(work, "shop.html"), "utf8"))?.[1] ?? "(none)");
    const hello = { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", clientInfo: { name: "check-version", version: "0" } } };
    const answer = run(["mcp", "--graph", "shop", "--data-dir", data], `${JSON.stringify(hello)}\n`);
    see("xerg mcp, serverInfo.version", JSON.parse(answer.split("\n")[0]).result.serverInfo.version);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

let bad = 0;
for (const { what, got } of found) {
  const ok = got === version;
  if (!ok) bad++;
  console.log(`${ok ? "PASS" : "FAIL"} ${what}: ${got}`);
}

// The Node.js lines: testedNode lists them, CI tests exactly them, the lowest is the one engines
// names, and the release runs on one of them.
const lines = Array.isArray(pkg.testedNode) ? pkg.testedNode.map(Number) : [];
const minimum = Number(/^>=\s*(\d+)$/.exec(String(pkg.engines?.node ?? "").trim())?.[1]);
const matrix = /^\s*node:\s*\[([^\]]+)\]/m.exec(readFileSync(join(root, workflows, "ci.yml"), "utf8"))?.[1].split(",").map((n) => Number(n.trim())) ?? [];
const same = lines.length > 0 && lines.length === matrix.length && lines.every((n, i) => n === matrix[i]);
if (!same) bad++;
console.log(`${same ? "PASS" : "FAIL"} Node.js lines: testedNode lists ${lines.join(", ")}; ci.yml tests ${matrix.join(", ")}`);
const lowest = lines.length > 0 && lines[0] === minimum;
if (!lowest) bad++;
console.log(`${lowest ? "PASS" : "FAIL"} engines.node is ${pkg.engines?.node ?? "(missing)"}: the lowest line tested, and no upper limit`);
const releaseYml = readFileSync(join(root, workflows, "release.yml"), "utf8");
const releaseNode = [...releaseYml.matchAll(/node-version:\s*(\d+)/g)].map((m) => Number(m[1]));
const releaseOk = releaseNode.length > 0 && releaseNode.every((n) => lines.includes(n));
if (!releaseOk) bad++;
console.log(`${releaseOk ? "PASS" : "FAIL"} release.yml runs on Node.js ${[...new Set(releaseNode)].join(", ")}, a line that is tested`);

// A release and its rehearsal run the same build steps: both workflows run the one script that
// holds them, and neither packs for itself.
const runs = (yml, argument) => new RegExp(`^\\s*run: node scripts/release/pack\\.mjs ${argument}`, "m").test(yml);
const ciYml = readFileSync(join(root, workflows, "ci.yml"), "utf8");
const oneScript = runs(releaseYml, "--tag ") && runs(ciYml, "--rehearse\\s*$") && !/\bnpm pack\b/.test(releaseYml + ciYml);
if (!oneScript) bad++;
console.log(`${oneScript ? "PASS" : "FAIL"} release.yml builds a release with scripts/release/pack.mjs --tag, and ci.yml rehearses one with --rehearse`);

if (bad) {
  console.error(`The version is ${version} in packages/cli/package.json. ${bad} ${bad === 1 ? "place disagrees" : "places disagree"}.`);
  process.exit(1);
}
console.log(`Everything shows ${version}.`);
