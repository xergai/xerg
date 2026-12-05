import { CATEGORY_LABELS, type Graph, type GraphNode } from "./types";

/** The id a group (a category of outside services) is selected by: "category:payments". */
export const CATEGORY_PREFIX = "category:";

const outside = (n: GraphNode) => n.kind === "tool" || n.kind === "resource";
// An id starts with what kind of thing it is ("tool:stripe"). That part isn't a name: "tool" mustn't find every service.
const KIND = /^(repo|tool|service):/;

/**
 * Whether find's words pick a node out: its name or id, a service's group, an MCP server's
 * address, or "agents" for a configured agent. `q` is trimmed and lower case.
 */
export function findMatches(n: GraphNode, q: string): boolean {
  return (
    n.label.toLowerCase().includes(q) ||
    n.id.replace(KIND, "").toLowerCase().includes(q) ||
    (n.mcp?.role === "server" && (n.mcp.endpointOrigin ?? "").toLowerCase().includes(q)) ||
    (n.mcp?.role === "client" && (q === "agent" || q === "agents")) ||
    (outside(n) && CATEGORY_LABELS[n.category].toLowerCase().includes(q))
  );
}

/** One thing find lists: a node on the graph, or a group of services. */
export interface FindResult {
  /** What selecting it selects: a node's id, or a group's ("category:payments"). */
  id: string;
  label: string;
  /** What it is, in a word or two: "Repo", "App", "Payments", "Group". */
  kind: string;
  /** The node, for its picture. A group has none. */
  node?: GraphNode;
}

const kindOf = (n: GraphNode) =>
  n.mcp?.role === "client"
    ? "Agent"
    : n.mcp?.role === "server"
      ? "MCP server"
      : n.kind === "repo"
        ? "Repo"
        : n.kind === "service"
          ? "App"
          : n.status === "unrecognized"
            ? "Unrecognized"
            : n.kind === "resource"
              ? "Cloud resource"
              : CATEGORY_LABELS[n.category];

/**
 * What find lists for what was typed: the groups and nodes it picks out. A name that is the words
 * comes first, then one that starts with them, then one that contains them, then what matched some
 * other way (a group's services, an id); by name within each. `total` counts them all.
 */
export function findResults(graph: Graph, query: string, limit = 8): { results: FindResult[]; total: number } {
  const q = query.trim().toLowerCase();
  if (!q) return { results: [], total: 0 };
  const groups = [...new Set(graph.nodes.filter((n) => outside(n) && n.status !== "unrecognized").map((n) => n.category))]
    .filter((c) => CATEGORY_LABELS[c].toLowerCase().includes(q))
    .map((c): FindResult => ({ id: `${CATEGORY_PREFIX}${c}`, label: CATEGORY_LABELS[c], kind: "Group" }));
  const nodes = graph.nodes.filter((n) => findMatches(n, q)).map((n): FindResult => ({ id: n.id, label: n.label, kind: kindOf(n), node: n }));
  const rank = (r: FindResult) => {
    const name = r.label.toLowerCase();
    return name === q ? 0 : name.startsWith(q) ? 1 : name.includes(q) ? 2 : 3;
  };
  const all = [...groups, ...nodes].sort((a, b) => rank(a) - rank(b) || a.label.localeCompare(b.label) || a.id.localeCompare(b.id));
  return { results: all.slice(0, limit), total: all.length };
}
