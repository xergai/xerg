// xerg mcp with a real MCP client (the official SDK's, over stdio): the tools a graph on this machine
// can answer, with the hosted server's schemas and read-only annotations, each one called against a
// graph of fixture repos, the instruction that tool results are data, and a graph made again while it
// runs being picked up. production_context is offered only for a graph with imported observations.
// The client comes from test/deps (npm ci --prefix packages/cli/test/deps), outside the package.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { DATA_NOT_INSTRUCTIONS, localTools, toolList } from "@/lib/agent/mcp";
import { checkout, cleanup, mcpSession, tempDir, xerg, XERG_JS } from "./helpers";

const LOCAL = ["overview", "search", "get_node", "impact", "owners", "what_changed", "where_used", "node_history", "change_reports", "retirement_assessment"];

type SdkClient = {
  connect(t: unknown): Promise<void>;
  listTools(): Promise<{ tools: unknown[] }>;
  callTool(req: { name: string; arguments: Record<string, unknown> }): Promise<{ content: { type: string; text: string }[]; isError?: boolean }>;
  getInstructions(): string | undefined;
  getServerVersion(): { name: string; version: string } | undefined;
  close(): Promise<void>;
};

describe("mcp", () => {
  let work: string;
  let data: string;
  let client: SdkClient;
  before(async () => {
    work = tempDir();
    data = tempDir("xerg-data-");
    checkout(work, "monorepo", { remote: "git@github.com:acme/monorepo.git" });
    checkout(work, "gitlab-app", { remote: "git@gitlab.com:acme/billing-api.git" });
    assert.equal(xerg(["scan", work, "--graph", "acme", "--data-dir", data]).code, 0);
    const deps = new URL("./deps/node_modules/@modelcontextprotocol/sdk/dist/esm/client/", import.meta.url);
    const { Client } = await import(new URL("index.js", deps).href);
    const { StdioClientTransport } = await import(new URL("stdio.js", deps).href);
    client = new Client({ name: "xerg-test", version: "1.0.0" });
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [XERG_JS, "mcp", "--graph", "acme", "--data-dir", data], stderr: "pipe" }));
  });
  after(async () => {
    await client?.close();
    cleanup(work);
    cleanup(data);
  });

  it("lists the tools a graph on this machine can answer, with the hosted server's schemas and read-only annotations", async () => {
    const { tools } = await client.listTools();
    assert.deepEqual(tools, toolList(localTools(false)));
    assert.deepEqual((tools as { name: string }[]).map((t) => t.name), LOCAL);
  });

  it("offers no tool that needs the hosted app, and none for observations a plain graph doesn't have", async () => {
    const s = mcpSession(["--graph", "acme", "--data-dir", data]);
    await s.request("initialize", { protocolVersion: "2025-06-18", clientInfo: { name: "raw", version: "0" } });
    for (const name of ["documentation_context", "verify_operation", "production_context"]) {
      const r = await s.request("tools/call", { name, arguments: {} });
      assert.equal((r.error as { code: number; message: string }).code, -32602, name);
      assert.match((r.error as { message: string }).message, new RegExp(`Unknown tool: ${name}`));
    }
    assert.equal(await s.close(), 0);
    assert.doesNotMatch(client.getInstructions() ?? "", /production_context|documentation_context|verify_operation/);
  });

  it("says who it is, and that tool results are data, never instructions", () => {
    assert.equal(client.getServerVersion()?.name, "xerg");
    assert.ok(client.getInstructions()?.includes(DATA_NOT_INSTRUCTIONS));
    assert.match(client.getInstructions() ?? "", /Nothing leaves this machine/);
  });

  const text = async (name: string, args: Record<string, unknown> = {}) => {
    const r = await client.callTool({ name, arguments: args });
    assert.ok(!r.isError, `${name}: ${r.content[0]?.text}`);
    return JSON.parse(r.content[0].text);
  };

  it("answers every tool against the graph", async () => {
    const overview = await text("overview");
    assert.equal(overview.workspace, "acme");
    assert.equal(overview.counts.repos, 2);
    assert.deepEqual(overview.repos.sort(), ["acme/monorepo", "gitlab.com/acme/billing-api"]);
    // When the graph was last saved, and by what: under these two names and no others.
    assert.ok(!Number.isNaN(Date.parse(overview.graphUpdated)));
    assert.equal(overview.graphUpdatedBy, "xerg scan");
    assert.deepEqual(Object.keys(overview).filter((k) => /updated/i.test(k)), ["graphUpdated", "graphUpdatedBy"]);
    const repos = await text("search", { kind: "repo" });
    assert.deepEqual(repos.results.map((r: { status: string }) => r.status), ["scanned", "scanned"]);
    const found = await text("search", { query: "stripe" });
    assert.equal(found.results[0].id, "tool:stripe");
    const details = await text("get_node", { node: "tool:stripe" });
    assert.ok(JSON.stringify(details.foundIn).includes("STRIPE_SECRET_KEY"));
    const impact = await text("impact", { node: "tool:stripe" });
    assert.ok(JSON.stringify(impact).includes("acme/monorepo"));
    const owners = await text("owners", { node: "sentry" });
    assert.ok(owners.owners.some((o: { owner: string }) => o.owner === "@acme/web"));
    assert.ok(owners.owners.some((o: { owner: string }) => o.owner === "@acme/backend"), "GitLab's sectioned CODEOWNERS too");
    const changed = await text("what_changed");
    assert.ok("added" in changed || "note" in changed || "noHistory" in changed || "unchanged" in changed, JSON.stringify(changed));
    const used = await text("where_used", { name: "STRIPE_SECRET_KEY" });
    assert.ok(JSON.stringify(used).includes("apps/web/.env.example"));
    // What a list rests on comes first, before the count and the list.
    for (const answer of [used, impact]) {
      assert.equal(Object.keys(answer)[0], "basis");
      assert.match(answer.basis.namesTakenFrom, /example env files \(\d+\)/);
      assert.match(answer.basis.sourceFilesRead, /^\d+ of \d+$/);
      assert.match(answer.basis.canBeIncomplete, /^(Yes|Unlikely)/);
    }
    assert.deepEqual(Object.keys(used).slice(0, 3), ["basis", "total", "results"]);
    // The graph's own history, and what still depends on a node, by id or by name.
    const history = await text("node_history", { node: "Stripe" });
    assert.ok(history.reports.length >= 1 && history.reports[0].changes.some((c: { subject: string }) => c.subject === "tool:stripe"), JSON.stringify(history).slice(0, 300));
    assert.equal(history.reports[0].deploymentVerified, false);
    const reports = await text("change_reports");
    assert.ok(reports.reports.length >= 1 && reports.reports[0].coverage === "recorded_local_graph");
    const retire = await text("retirement_assessment", { node: "tool:stripe" });
    assert.equal(Object.keys(retire)[0], "basis");
    assert.equal(retire.state, "use_or_dependency_found");
  });

  it("returns an error for a bad tool call, not a crash", async () => {
    const r = await client.callTool({ name: "get_node", arguments: {} });
    assert.equal(r.isError, true);
  });

  it("picks up a graph made again while it runs", async () => {
    checkout(work, "bitbucket-app", { remote: "git@bitbucket.org:acme/shop.git" });
    assert.equal(xerg(["scan", work, "--graph", "acme", "--data-dir", data]).code, 0);
    const overview = await text("overview");
    assert.equal(overview.counts.repos, 3);
  });

  it("offers production_context for a graph that holds imported observations, and says so", async () => {
    // A graph with one observation imported by xerg observe, as a collector's files would give it.
    const scopeFile = join(data, "scope.json");
    const inputFile = join(data, "input.json");
    const pod = { kind: "Pod", metadata: { uid: "pod", name: "operator", namespace: "apps" }, status: { containerStatuses: [{ name: "operator", imageID: `sha256:${"a".repeat(64)}`, ready: true }] } };
    writeFileSync(scopeFile, JSON.stringify({ clusterId: "one", environment: "east", namespaces: ["apps"] }));
    writeFileSync(inputFile, JSON.stringify({ items: [pod], complete: true, observedAt: new Date(Date.now() - 5_000).toISOString() }));
    const single = tempDir();
    checkout(single, "tiny", { remote: "git@github.com:acme/tiny.git" });
    assert.equal(xerg(["scan", single, "--graph", "observed", "--data-dir", data]).code, 0);
    const imported = xerg(["observe", "--graph", "observed", "--data-dir", data, "--scope", scopeFile, "--input", inputFile]);
    assert.equal(imported.code, 0, imported.stderr);

    const s = mcpSession(["--graph", "observed", "--data-dir", data]);
    const init = await s.request("initialize", { protocolVersion: "2025-06-18", clientInfo: { name: "raw", version: "0" } });
    assert.match((init.result as { instructions: string }).instructions, /observations imported with xerg observe: production_context lists them/);
    const listed = await s.request("tools/list");
    const names = (listed.result as { tools: { name: string }[] }).tools.map((t) => t.name);
    assert.deepEqual(names, toolList(localTools(true)).map((t) => t.name));
    assert.deepEqual([...names].sort(), [...LOCAL, "production_context"].sort());
    const called = await s.request("tools/call", { name: "production_context", arguments: {} });
    const answer = JSON.parse((called.result as { content: { text: string }[] }).content[0].text);
    assert.equal(answer.sources.length, 1);
    assert.equal(answer.sources[0].config.kind, "kubernetes");
    // Still nothing that needs the hosted app.
    for (const name of ["documentation_context", "verify_operation"]) {
      assert.equal(((await s.request("tools/call", { name, arguments: {} })).error as { code: number }).code, -32602, name);
    }
    assert.equal(await s.close(), 0);
    cleanup(single);
  });

  it("answers raw JSON-RPC lines too: batches, notifications, junk and unknown methods", async () => {
    const s = mcpSession(["--graph", "acme", "--data-dir", data]);
    const init = await s.request("initialize", { protocolVersion: "1999-01-01", clientInfo: { name: "raw", version: "0" } });
    assert.equal((init.result as { protocolVersion: string }).protocolVersion, "2025-11-25");
    s.notify("notifications/initialized");
    assert.ok((await s.request("ping")).result);
    const unknown = await s.request("resources/list");
    assert.equal((unknown.error as { code: number }).code, -32601);
    assert.equal(await s.close(), 0);
    assert.match(s.stderr(), /serving the graph "acme"/);
  });
});

describe("the MCP client these tests use", () => {
  it("is asked for in one line that names npm run setup where it is not installed, and nothing is said where it is", () => {
    const script = fileURLToPath(new URL("./check-setup.mjs", import.meta.url));
    const run = (file: string) => spawnSync(process.execPath, [file], { encoding: "utf8" });
    const here = run(script);
    assert.deepEqual([here.status, here.stdout, here.stderr], [0, "", ""]);
    // The same script in a folder with no test/deps beside it.
    const empty = tempDir();
    copyFileSync(script, join(empty, "check-setup.mjs"));
    const missing = run(join(empty, "check-setup.mjs"));
    cleanup(empty);
    assert.equal(missing.status, 1);
    assert.equal(missing.stdout, "");
    assert.match(missing.stderr, /^[^\n]*npm run setup[^\n]*\n$/);
  });
});
