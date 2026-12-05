import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { compact, diff, type Snapshot } from "@/lib/graph/history";
import type { Graph, GraphNode, McpNode } from "@/lib/graph/types";
import { inventory, toCsv, toMarkdown } from "../src/export/inventory";

const serverConfig: Extract<McpNode, { role: "server" }> = {
  role: "server", transport: "http", access: "unverified", enabled: true,
  endpointOrigin: "https://mcp.stripe.com",
};
const node = (overrides: Partial<GraphNode>): GraphNode => ({
  id: "mcp:payments", kind: "tool", label: "payments", category: "devtools", status: "detected",
  subtitle: "MCP server", repos: ["acme/api"],
  evidence: [{ repo: "acme/api", path: ".cursor/mcp.json", kind: "config", detail: "MCP server payments" }],
  meta: {}, ...overrides,
});
const graph = (mcp = serverConfig): Graph => ({
  nodes: [
    node({ id: "agent:cursor", label: "Cursor", subtitle: "Configured agent", mcp: { role: "client", client: "cursor" } }),
    node({ mcp }),
    node({ id: "tool:stripe", label: "Stripe", subtitle: "Payments", category: "payments", status: "connected", evidence: [] }),
  ],
  edges: [{ id: "agent:cursor|uses|mcp:payments", source: "agent:cursor", target: "mcp:payments", kind: "uses", confidence: "inferred", mcp: { access: "unverified", enabled: mcp.enabled } }],
  repos: [], generatedAt: "2026-10-28T00:00:00Z",
});

describe("MCP history and exports", () => {
  it("retains only safe configuration in snapshots, and never promotes configuration to access", () => {
    const unsafe = {
      ...serverConfig,
      endpointOrigin: "https://user:TOP_SECRET@mcp.stripe.com/private-path?key=TOP_SECRET#fragment",
      command: "TOP_SECRET", headers: { Authorization: "TOP_SECRET" },
    };
    const current = graph(unsafe);
    current.nodes[1].status = "connected";
    current.nodes[1].meta.secret = "TOP_SECRET";
    const saved = compact(current);
    assert.equal(saved.nodes[1][3], "detected");
    assert.deepEqual(saved.nodes[1][5], serverConfig);
    assert.equal(saved.nodes[2].length, 5, "ordinary snapshots keep their existing shape");
    assert.doesNotMatch(JSON.stringify(saved), /TOP_SECRET|private-path|Authorization|fragment/);
  });

  it("detects disabled, endpoint and transport changes without reporting account connection changes", () => {
    const before = compact(graph(), "2026-10-27T00:00:00Z");
    const changes: Partial<typeof serverConfig>[] = [
      { enabled: false }, { endpointOrigin: "https://other.example" }, { transport: "sse" }, { endpointOrigin: undefined },
    ];
    for (const change of changes) {
      const afterConfig = { ...serverConfig, ...change };
      const result = diff(before, compact(graph(afterConfig)));
      assert.equal(result.configurationChanged.length, 1);
      assert.equal(result.configurationChanged[0].id, "mcp:payments");
      assert.deepEqual(result.configurationChanged[0].before, serverConfig);
      assert.equal(result.configurationChanged[0].after.role, "server");
      assert.deepEqual(result.connected, []);
      assert.deepEqual(result.disconnected, []);
      assert.equal(result.linksAdded, 0, "changing configuration is separate from adding a link");
      assert.equal(result.linksRemoved, 0);
    }
    assert.deepEqual(diff(before, compact(graph())).configurationChanged, []);
  });

  it("reads older five-field snapshots without inventing a configuration baseline", () => {
    const current = compact(graph());
    const legacy: Snapshot = {
      ...current,
      nodes: current.nodes.map((n) => [n[0], n[1], n[2], n[3], n[4]]),
    };
    const result = diff(legacy, current);
    assert.deepEqual(result.configurationChanged, []);
    assert.deepEqual(result.connected, []);
    assert.deepEqual(result.disconnected, []);
    const empty: Snapshot = { ...current, nodes: [], edges: [] };
    assert.deepEqual(diff(empty, current).added.find((n) => n.id === "mcp:payments")?.mcp, serverConfig);
  });

  it("keeps connected vendor accounts separate from configured and disabled MCP servers in both exports", () => {
    const current = graph({ ...serverConfig, enabled: false, endpointOrigin: "https://user:TOP_SECRET@mcp.stripe.com/path?secret=TOP_SECRET" });
    current.nodes[1].status = "connected"; // A stale/foreign graph still must not imply verified MCP access.
    const rows = inventory(current);
    const client = rows.find((r) => r.name === "Cursor")!;
    const server = rows.find((r) => r.name === "payments")!;
    assert.equal(client.kind, "configured agent");
    assert.equal(client.status, "configured; activity not observed");
    assert.equal(server.kind, "MCP server");
    assert.equal(server.status, "disabled in config; access not verified");
    assert.equal(server.mcpTransport, "http");
    assert.equal(server.mcpEndpointOrigin, "https://mcp.stripe.com");
    assert.equal(server.domain, "");
    assert.equal(rows.find((r) => r.name === "Stripe")?.status, "account connected");
    assert.equal(inventory(graph()).find((r) => r.name === "payments")?.status, "configured; access not verified");

    const csv = toCsv(rows);
    const markdown = toMarkdown(rows, { name: "acme", at: current.generatedAt, repos: [] });
    assert.match(csv, /"MCP transport","MCP endpoint origin"/);
    assert.match(csv, /disabled in config; access not verified/);
    assert.match(markdown, /## Configured agents/);
    assert.match(markdown, /## MCP servers/);
    assert.match(markdown, /permissions, reachability and runtime activity have not been verified/);
    assert.match(markdown, /\| http \| https:\/\/mcp\.stripe\.com \|/);
    assert.doesNotMatch(csv + markdown, /TOP_SECRET|\/path\?|user:/);
  });
});
