import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Graph, GraphNode } from "@/lib/graph/types";
import { gridSvg } from "../src/export/grid-svg";

const node = (id: string, extra: Partial<GraphNode>): GraphNode => ({
  id, kind: "tool", label: id, category: "devtools", status: "detected", repos: ["acme/api"], evidence: [], meta: {}, ...extra,
});
const graph: Graph = {
  nodes: [
    node("repo:acme/api", { kind: "repo", category: "code", label: "api" }),
    node("agent:cursor", { label: "Cursor", mcp: { role: "client", client: "cursor" } }),
    node("mcp:payments", { label: "payments", mcp: { role: "server", transport: "http", access: "unverified", enabled: true } }),
    node("mcp:disabled", { label: "disabled", mcp: { role: "server", transport: "stdio", access: "unverified", enabled: false } }),
    node("tool:stripe", { label: "Stripe", category: "payments", status: "connected" }),
  ],
  edges: [
    { id: "config", source: "repo:acme/api", target: "agent:cursor", kind: "defines", confidence: "inferred" },
    { id: "agent-server", source: "agent:cursor", target: "mcp:payments", kind: "uses", confidence: "inferred", mcp: { access: "unverified", enabled: true } },
    { id: "server-provider", source: "mcp:payments", target: "tool:stripe", kind: "uses", confidence: "inferred", mcp: { access: "unverified", enabled: true } },
    { id: "disabled", source: "agent:cursor", target: "mcp:disabled", kind: "uses", confidence: "inferred", mcp: { access: "unverified", enabled: false } },
  ],
  repos: [], generatedAt: "2026-10-28T00:00:00Z",
};

describe("MCP paths in the printable SVG graph", () => {
  it("preserves agent → server → provider with static, unverified configuration labels", () => {
    const svg = gridSvg(graph);
    assert.match(svg, /data-mcp-source="agent:cursor" data-mcp-target="mcp:payments"/);
    assert.match(svg, /data-mcp-source="mcp:payments" data-mcp-target="tool:stripe"/);
    assert.match(svg, /<title>Cursor → payments: configured; access not verified<\/title>/);
    assert.match(svg, /<title>payments → Stripe: configured; access not verified<\/title>/);
    assert.match(svg, /stroke-dasharray="4 3"[^>]*data-mcp-target="mcp:payments"/);
    assert.match(svg, /stroke-dasharray="1 4"[^>]*data-mcp-target="mcp:disabled"/);
    assert.match(svg, /disabled in config; access not verified/);
    assert.match(svg, /Access and runtime use not verified\./);
    assert.doesNotMatch(svg, /<animate|animation|<script/);
    assert.doesNotMatch(svg, /NaN|Infinity/);
  });

  it("escapes configuration labels in SVG titles and accessibility attributes", () => {
    const hostile = { ...graph, nodes: graph.nodes.map((n) => n.id === "mcp:payments" ? { ...n, label: '\"><script>alert(1)</script>&' } : n) };
    const svg = gridSvg(hostile);
    assert.match(svg, /&quot;&gt;&lt;script&gt;alert\(1\)&lt;\/script&gt;&amp;/);
    assert.doesNotMatch(svg, /<script|onload=/);
  });

  it("does not add an MCP legend to ordinary graphs or draw dangling paths", () => {
    const ordinary = gridSvg({ ...graph, nodes: graph.nodes.filter((n) => !n.mcp), edges: [] });
    assert.doesNotMatch(ordinary, /MCP links:|data-mcp-source=/);
    const missing = gridSvg({ ...graph, nodes: graph.nodes.filter((n) => n.id !== "mcp:payments") });
    assert.doesNotMatch(missing, /data-mcp-target="mcp:payments"|data-mcp-source="mcp:payments"/);
  });
});
