import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { counts, scanFolders, summaryJson, summaryText, type ScanResult } from "../src/commands/scan";
import { printSection } from "../src/export/page";
import { gridSvg } from "../src/export/grid-svg";
import { cleanup, tempDir, viewServer, xerg } from "./helpers";

describe("MCP in scan summaries and the viewer", () => {
  let work: string;
  let data: string;
  let scanned: ScanResult;
  before(() => {
    work = tempDir("xerg-mcp-summary-");
    data = tempDir("xerg-mcp-data-");
    const repo = join(work, "mcp-config");
    mkdirSync(join(repo, ".cursor"), { recursive: true });
    writeFileSync(join(repo, ".cursor", "mcp.json"), JSON.stringify({
      mcpServers: {
        payments: { url: "https://mcp.stripe.com" },
        documents: { url: "https://mcp.notion.com" },
        issues: { url: "https://mcp.linear.app", disabled: true },
      },
    }));
    scanned = scanFolders([repo], { graph: "mcp-demo", name: "acme/mcp-demo", dataDir: data });
  });
  after(() => { cleanup(work); cleanup(data); });

  it("counts three providers separately from their client and three server configurations", () => {
    const c = counts(scanned.snapshot.graph);
    assert.equal(c.services, 3);
    assert.equal(c.configuredAgents, 1);
    assert.equal(c.mcpServers, 3, "disabled server configurations still belong in the inventory");
    assert.equal(Object.values(c.byCategory).reduce((sum, n) => sum + n, 0), 3);
    const text = summaryText(scanned);
    for (const row of ["3  outside services", "0  cloud resources", "1  configured agent", "3  MCP servers"]) assert.ok(text.split("\n").includes(`   ${row}`), row);
    assert.match(text.replace(/\s+/g, " "), /access and runtime activity are not verified/);
    assert.equal(summaryJson(scanned).counts.services, 3);
  });

  it("preserves the summary format for graphs without MCP configuration", () => {
    const repo = join(work, "ordinary");
    mkdirSync(repo);
    writeFileSync(join(repo, ".env.example"), "STRIPE_SECRET_KEY=\n");
    const ordinary = scanFolders([repo], { graph: "ordinary", dataDir: data });
    const text = summaryText(ordinary);
    assert.match(text.split("\n")[0], /^Scanned \S+ into "ordinary"$/);
    assert.match(text, /^ +\d+ {2}apps?\n {3}1 {2}outside service\n {6}Payments 1\n {3}0 {2}cloud resources$/m);
    assert.doesNotMatch(text, /configured agent|MCP server|MCP entries/);
    assert.equal(Object.hasOwn(summaryJson(ordinary).counts, "configuredAgents"), false);
    assert.equal(Object.hasOwn(summaryJson(ordinary).counts, "mcpServers"), false);
  });

  it("counts root apps and nested apps without counting schema or monorepo containers", () => {
    const repos = ["backend", "frontend", "mobile", "schema"].map((name) => join(work, name));
    for (const repo of repos) mkdirSync(repo);
    for (const [i, dependency] of ["@nestjs/core", "next", "expo"].entries()) {
      writeFileSync(join(repos[i], "package.json"), JSON.stringify({ dependencies: { [dependency]: "1.0.0" } }));
    }
    writeFileSync(join(repos[3], "schema.sql"), "CREATE TABLE sample (id integer);\n");
    const rootApps = scanFolders(repos, { graph: "root-apps", dataDir: data });
    assert.equal(counts(rootApps.snapshot.graph).apps, 3);
    assert.equal(rootApps.snapshot.graph.nodes.filter((n) => n.kind === "service").length, 0, "root apps stay represented by repo nodes");
    assert.equal(summaryJson(rootApps).counts.apps, 3);
    assert.match(summaryText(rootApps), /^Scanned 4 repos into "root-apps"\n\n {3}3 {2}apps$/m);
    assert.match(gridSvg(rootApps.snapshot.graph), /YOUR CODE  4 repos · 3 apps/);
    assert.match(printSection(rootApps.snapshot), /4 repos, 3 apps, 0 outside services/);

    const monorepo = join(work, "monorepo");
    mkdirSync(join(monorepo, "apps", "web"), { recursive: true });
    writeFileSync(join(monorepo, "package.json"), JSON.stringify({ workspaces: ["apps/*"] }));
    writeFileSync(join(monorepo, "apps", "web", "package.json"), JSON.stringify({ dependencies: { next: "1.0.0" } }));
    const mixedApps = scanFolders([...repos, monorepo], { graph: "mixed-apps", dataDir: data });
    assert.equal(counts(mixedApps.snapshot.graph).apps, 4);
    assert.equal(summaryJson(mixedApps).counts.apps, 4);
    assert.match(summaryText(mixedApps), /^Scanned 5 repos into "mixed-apps"\n\n {3}4 {2}apps$/m);
    assert.match(gridSvg(mixedApps.snapshot.graph), /YOUR CODE  5 repos · 4 apps/);
    assert.match(printSection(mixedApps.snapshot), /5 repos, 4 apps, 0 outside services/);
  });

  it("renders every MCP print group with configuration counts and accurate access wording", () => {
    const html = printSection(scanned.snapshot);
    assert.match(html, /<h2>Configured agents<\/h2>/);
    assert.match(html, /<h2>MCP servers<\/h2>/);
    assert.match(html, /3 outside services, 0 cloud resources, 1 configured agent, 3 MCP servers/);
    assert.match(html, /disabled in config; access not verified/);
    assert.match(html, /no secret values were kept/);
    assert.doesNotMatch(html, /<h2>undefined<\/h2>|values were read/);
  });

  it("exports HTML and serves a real MCP viewer request without crashing", async () => {
    const path = join(data, "mcp-demo.html");
    const exported = xerg(["export", "--graph", "mcp-demo", "--data-dir", data, "--html", path]);
    assert.equal(exported.code, 0, exported.stderr);
    const html = readFileSync(path, "utf8");
    assert.match(html, /<h2>Configured agents<\/h2>/);
    assert.match(html, /<h2>MCP servers<\/h2>/);
    assert.match(html, /disabled in config; access not verified/);

    const viewer = await viewServer(["--graph", "mcp-demo", "--data-dir", data]);
    try {
      const response = await fetch(viewer.url);
      assert.equal(response.status, 200);
      assert.match(response.headers.get("content-security-policy") ?? "", /connect-src 'none'/);
      const served = await response.text();
      assert.match(served, /<h2>Configured agents<\/h2>/);
      assert.match(served, /<h2>MCP servers<\/h2>/);
      assert.match(served, /access, permissions, reachability and runtime activity have not been verified/);
      assert.equal((await fetch(viewer.url)).status, 200, "the server remains alive after rendering MCP inventory");
    } finally {
      assert.ok([0, null].includes(await viewer.stop()));
    }
  });
});
