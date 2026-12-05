import { kindInWords, type Graph, type McpNode, type NodeKind, type NodeStatus } from "./types";

/**
 * The pure part of a graph's history: the compact copy of a graph that history keeps, and what changed between two
 * of them. Shared by the hosted app (src/lib/history.ts keeps them in Postgres) and the CLI (which
 * keeps them in files). No database here.
 */

// The optional sixth field preserves compatibility with previously saved five-field nodes.
export type SnapshotNode = [id: string, label: string, kind: NodeKind, status: NodeStatus, subtitle: string, mcp?: McpNode];

export interface Snapshot {
  at: string;
  nodes: SnapshotNode[];
  edges: string[];
}

export const KEEP_DAYS = 180;

/** Keep only configuration facts. No command, arguments, headers, values or URL paths enter history. */
function mcpConfig(mcp: McpNode): McpNode {
  if (mcp.role === "client") return { role: "client", client: mcp.client };
  let endpointOrigin: string | undefined;
  if (mcp.endpointOrigin) {
    try {
      const url = new URL(mcp.endpointOrigin);
      if (url.protocol === "http:" || url.protocol === "https:") endpointOrigin = url.origin;
    } catch { /* An invalid endpoint is unknown, never an access result. */ }
  }
  return {
    role: "server", transport: mcp.transport, access: "unverified", enabled: mcp.enabled,
    ...(endpointOrigin ? { endpointOrigin } : {}),
  };
}

export function compact(graph: Graph, at = new Date().toISOString()): Snapshot {
  return {
    at,
    nodes: graph.nodes.map((n): SnapshotNode => {
      const base: SnapshotNode = [n.id, n.label, n.kind, n.mcp ? "detected" : n.status, n.subtitle ?? ""];
      if (n.mcp) base.push(mcpConfig(n.mcp));
      return base;
    }),
    edges: graph.edges.map((e) => e.id),
  };
}

export interface ChangedNode {
  id: string;
  name: string;
  /** In words: repo, app, outside service, cloud resource, configured agent or MCP server. */
  kind: string;
  type: string;
  mcp?: McpNode;
}

export interface ConfigurationChange extends ChangedNode {
  before: McpNode;
  after: McpNode;
}

export interface GraphDiff {
  from: string;
  to: string;
  added: ChangedNode[];
  removed: ChangedNode[];
  connected: ChangedNode[];
  disconnected: ChangedNode[];
  configurationChanged: ConfigurationChange[];
  linksAdded: number;
  linksRemoved: number;
}

const changed = (n: SnapshotNode): ChangedNode => ({
  id: n[0], name: n[1], kind: kindInWords(n[2], n[5]), type: n[4] || kindInWords(n[2]),
  ...(n[5] ? { mcp: mcpConfig(n[5]) } : {}),
});

export function diff(old: Snapshot, current: Snapshot): GraphDiff {
  const before = new Map(old.nodes.map((n) => [n[0], n]));
  const after = new Map(current.nodes.map((n) => [n[0], n]));
  const added: ChangedNode[] = [];
  const connected: ChangedNode[] = [];
  const disconnected: ChangedNode[] = [];
  const configurationChanged: ConfigurationChange[] = [];
  for (const [id, n] of after) {
    const was = before.get(id);
    if (!was) added.push(changed(n));
    else {
      // A legacy snapshot has no MCP baseline to compare. Config never proves account access.
      if (was[5] && n[5]) {
        const previous = mcpConfig(was[5]);
        const next = mcpConfig(n[5]);
        if (JSON.stringify(previous) !== JSON.stringify(next)) configurationChanged.push({ ...changed(n), before: previous, after: next });
      }
      if (!was[5] && !n[5] && n[2] !== "repo") {
        if (was[3] !== "connected" && n[3] === "connected") connected.push(changed(n));
        else if (was[3] === "connected" && n[3] !== "connected") disconnected.push(changed(n));
      }
    }
  }
  const removed = [...before.values()].filter((n) => !after.has(n[0])).map(changed);
  const oldLinks = new Set(old.edges);
  const newLinks = new Set(current.edges);
  return {
    from: old.at,
    to: current.at,
    added,
    removed,
    connected,
    disconnected,
    configurationChanged,
    linksAdded: [...newLinks].filter((e) => !oldLinks.has(e)).length,
    linksRemoved: [...oldLinks].filter((e) => !newLinks.has(e)).length,
  };
}
