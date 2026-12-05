// The local agent context: the newest snapshot as the graph, what_changed from earlier snapshots, the
// local wording, and which graph the MCP server picks.
import assert from "node:assert/strict";
import { join } from "node:path";
import { describe, it } from "node:test";
import { runTool } from "@/lib/agent/tools";
import type { Graph, GraphNode } from "@/lib/graph/types";
import { HOSTED_LIMITS } from "@/lib/scanner/paths";
import { localContext, pickGraph } from "../src/context";
import { saveSnapshot } from "../src/store";
import { cleanup, tempDir } from "./helpers";

const node = (id: string, label: string, kind: GraphNode["kind"] = "tool"): GraphNode => ({ id, kind, label, category: "payments", status: "detected", repos: ["acme/api"], evidence: [], meta: {} });
const graph = (nodes: GraphNode[]): Graph => ({ nodes, edges: [], repos: [{ fullName: "acme/api", defaultBranch: "main", url: "", private: true, filesScanned: 1, truncated: false }], generatedAt: "" });
const save = (data: string, name: string, at: string, nodes: GraphNode[], path = "/code/api") =>
  saveSnapshot(data, { version: 1, at, cli: "test", name, limits: HOSTED_LIMITS, repos: [{ name: "acme/api", path }], graph: graph(nodes) });

describe("local context", () => {
  it("serves the newest snapshot, and what changed since an earlier day", async () => {
    const data = tempDir();
    const day = 86_400_000;
    save(data, "acme", new Date(Date.now() - 3 * day).toISOString(), [node("repo:acme/api", "api", "repo"), node("tool:stripe", "Stripe")]);
    save(data, "acme", new Date(Date.now() - 1000).toISOString(), [node("repo:acme/api", "api", "repo"), node("tool:stripe", "Stripe"), node("tool:openai", "OpenAI")]);
    const ctx = await localContext(data, "acme")();
    assert.equal(ctx.graph.nodes.length, 3);
    assert.equal(ctx.updatedBy, "xerg scan");
    const changed = (await runTool(ctx, "what_changed", {})).result as { added: { name: string }[] };
    assert.deepEqual(changed.added.map((a) => a.name), ["OpenAI"]);
    const history=(await runTool(ctx,"node_history",{node:"tool:openai"})).result as {reports:{changes:unknown[];deploymentVerified:boolean}[]};
    assert.equal(history.reports.length,1);
    assert.equal(history.reports[0].deploymentVerified,false);
    const excluded=(await runTool(ctx,"node_history",{node:"tool:openai",scope:"repos",repos:[]})).result as {reports:unknown[]};
    assert.equal(excluded.reports.length,0,"history respects explicit empty repository scope");
    const retirement=(await runTool(ctx,"retirement_assessment",{node:"tool:openai"})).result as {state:string};
    assert.equal(retirement.state,"insufficient_evidence","absence from a source graph is not proof of no production use");
    const since = (await runTool(ctx, "what_changed", { since: "7d" })).result as Record<string, unknown>;
    assert.ok(!("added" in since), "nothing from 7 days ago to compare with"); // the first snapshot is 3 days old
    cleanup(data);
  });

  it("says how to scan and how to connect, in local words", async () => {
    const data = tempDir();
    const empty = await localContext(data, null)();
    const overview = (await runTool(empty, "overview", {})).result as { empty: string };
    assert.match(overview.empty, /Run xerg scan/);
    save(data, "acme", new Date().toISOString(), [node("tool:stripe", "Stripe")]);
    const ctx = await localContext(data, "acme")();
    const details = (await runTool(ctx, "get_node", { node: "stripe" })).result as { howToConnect: string };
    assert.match(details.howToConnect, /app\.xerg\.ai/);
    cleanup(data);
  });

  it("picks the graph asked for, else the newest holding the repo the agent is in, else the newest", () => {
    const data = tempDir();
    save(data, "client-a", "2026-10-26T10:00:00.000Z", [], join(data, "code", "a"));
    save(data, "client-b", "2026-10-27T10:00:00.000Z", [], join(data, "code", "b"));
    assert.equal(pickGraph(data, { graph: "client-a" }), "client-a");
    assert.throws(() => pickGraph(data, { graph: "nope" }), /no graph called nope/);
    assert.equal(pickGraph(data, { cwd: join(data, "code", "a", "src") }), "client-a");
    assert.equal(pickGraph(data, { cwd: join(data, "elsewhere") }), "client-b");
    assert.equal(pickGraph(tempDir(), {}), null);
    cleanup(data);
  });
});
