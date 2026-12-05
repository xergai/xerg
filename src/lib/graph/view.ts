import type { Category, Graph, GraphLink, GraphNode, NodeStatus } from "./types";
import { CATEGORY_LABELS, LINK_LABELS, isMcpClient, isMcpServer, mcpAccessLabel } from "./types";
import { KEY_SPECS } from "@/lib/connectors/key-specs";
import { isApp } from "./apps";

export interface ViewFilters {
  hidden: Set<Category>;
  showResources: boolean;
  query: string;
}

export function filterGraph(graph: Graph, f: ViewFilters): Graph {
  const q = f.query.trim().toLowerCase();
  const keep = (n: GraphNode) => {
    if (f.hidden.has(n.category) && n.kind !== "repo") return false;
    if (!f.showResources && n.kind === "resource") return false;
    if (!q) return true;
    return (
      n.label.toLowerCase().includes(q) ||
      (n.subtitle ?? "").toLowerCase().includes(q) ||
      CATEGORY_LABELS[n.category].toLowerCase().includes(q) ||
      (n.mcp?.role === "server" && (q === "mcp" || (n.mcp.endpointOrigin ?? "").toLowerCase().includes(q))) ||
      (isMcpClient(n) && (q === "agent" || q === "agents"))
    );
  };
  let nodes = graph.nodes.filter(keep);
  // When searching, keep the matches' direct neighbours so results stay in context.
  if (q) {
    const ids = new Set(nodes.map((n) => n.id));
    const extra = new Set<string>();
    for (const e of graph.edges) {
      if (ids.has(e.source)) extra.add(e.target);
      if (ids.has(e.target)) extra.add(e.source);
    }
    nodes = graph.nodes.filter((n) => ids.has(n.id) || (extra.has(n.id) && (f.showResources || n.kind !== "resource")));
  }
  const ids = new Set(nodes.map((n) => n.id));
  const links = graph.edges.filter((e) => ids.has(e.source) && ids.has(e.target));
  return { ...graph, nodes, edges: links };
}

export function neighbors(graph: Graph, id: string): Set<string> {
  const set = new Set<string>([id]);
  for (const e of graph.edges) {
    if (e.source === id) set.add(e.target);
    if (e.target === id) set.add(e.source);
  }
  return set;
}

export function linksOf(graph: Graph, id: string): { outgoing: GraphLink[]; incoming: GraphLink[] } {
  return {
    outgoing: graph.edges.filter((e) => e.source === id),
    incoming: graph.edges.filter((e) => e.target === id),
  };
}

export function linkVerb(e: GraphLink): string {
  return LINK_LABELS[e.kind];
}

export const STATUS_LABEL: Record<NodeStatus, string> = {
  connected: "Connected",
  detected: "Found in code",
  unrecognized: "Unrecognized",
};

/** Configuration discovery is separate from a connected vendor account. */
export function nodeStatusLabel(n: GraphNode): string {
  if (isMcpClient(n)) return "Configured agent";
  if (n.mcp?.role === "server") return n.mcp.enabled ? mcpAccessLabel() : "Disabled in config";
  if (n.meta.Added && !n.evidence.length) return "Added manually";
  if (n.kind === "repo" || n.kind === "service") return "Scanned";
  if (n.status === "connected") return n.kind === "resource" ? "Observed in account" : "Account connected";
  return STATUS_LABEL[n.status];
}

/** `own` is false for examples and sample data, which aren't the viewer's code. */
export function statusExplanation(n: GraphNode, own = true): string {
  const whose = own ? "your" : "the";
  if (isMcpClient(n)) return "An agent configuration found in this repository. It does not prove an agent is installed, running, or using these servers.";
  if (n.mcp?.role === "server") return `${n.mcp.enabled ? "Found in an agent configuration." : "Disabled in the agent configuration."} Access not verified: Xerg has not contacted this server, tested credentials, or checked tool permissions. A connected vendor account does not verify this agent's access.`;
  if (n.kind === "repo") {
    return own ? "Read from GitHub. Refreshed whenever you scan it again." : "Read from its public GitHub repo.";
  }
  if (n.kind === "service") return "A deployable app inside a repo, found from its config files.";
  if (n.status === "unrecognized") {
    return n.evidence.some((e) => e.kind === "dns")
      ? "A DNS record points to an outside service Xerg doesn't recognize yet."
      : "An environment variable name points to an outside service Xerg doesn't recognize yet.";
  }
  if (n.kind === "resource") {
    if (n.status === "connected") return "Reported by a connected account at its last refresh.";
    // Say where it was actually found: Terraform, a config file such as wrangler.jsonc, or a DNS record.
    const config = n.evidence.find((e) => e.kind === "config");
    const where = n.evidence.some((e) => e.kind === "terraform")
      ? "Defined in Terraform"
      : config
        ? `Defined in ${config.path.split("/").pop() || "a config file"}`
        : n.evidence.some((e) => e.kind === "dns")
          ? "Found in a DNS record"
          : `Found in ${whose} code`;
    return `${where}. Connect its account to check which resources the account reports.`;
  }
  if (n.status === "connected") return `Account data retrieved from ${n.label}. This does not establish current health or your personal access. Refresh to check it again.`;
  if (n.meta.Added && !n.evidence.length) return `Added by hand. Connect ${n.label} to see what the account runs.`;
  return n.connectable || Object.hasOwn(KEY_SPECS, n.id.replace(/^tool:/, ""))
    ? `Found in ${whose} code. Connecting ${n.label} adds the account information this connector can read.`
    : `Found in ${whose} code. Xerg has no connector for ${n.label} yet.`;
}

export interface Summary {
  repos: number;
  apps: number;
  /** Separate app nodes only; root apps remain represented by repo nodes. */
  services: number;
  tools: number;
  agents: number;
  mcpServers: number;
  resources: number;
  notConnected: number;
  unrecognized: number;
}

export function summarize(graph: Graph): Summary {
  const count = (pred: (n: GraphNode) => boolean) => graph.nodes.filter(pred).length;
  return {
    repos: count((n) => n.kind === "repo"),
    apps: count(isApp),
    services: count((n) => n.kind === "service"),
    tools: count((n) => n.kind === "tool" && !n.mcp),
    agents: count(isMcpClient),
    mcpServers: count(isMcpServer),
    resources: count((n) => n.kind === "resource"),
    notConnected: count((n) => n.status === "detected" && !n.mcp),
    unrecognized: count((n) => n.status === "unrecognized"),
  };
}

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

/**
 * The graph without some repos (node ids): the repos, their apps, and what only they use. What
 * nothing on the graph uses (a connected account's own nodes) stays.
 */
export function withoutRepos(graph: Graph, hidden: ReadonlySet<string>): Graph {
  if (!hidden.size) return graph;
  const kind = new Map(graph.nodes.map((n) => [n.id, n.kind]));
  const code = (id: string) => kind.get(id) === "repo" || kind.get(id) === "service";
  const gone = new Set(hidden);
  for (const e of graph.edges) if (e.kind === "contains" && hidden.has(e.source) && kind.get(e.target) === "service") gone.add(e.target);
  // MCP nodes belong to a configuration file, even when their only link is to another MCP node.
  for (const n of graph.nodes) if (n.mcp && n.repos.length && n.repos.every((r) => hidden.has(`repo:${r}`))) gone.add(n.id);
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const users = new Map<string, string[]>();
  for (const e of graph.edges) {
    if (e.mcp && !byId.get(e.target)?.mcp) {
      // A provider may also be used by another visible repo's MCP configuration.
      users.set(e.target, [...(users.get(e.target) ?? []), e.source]);
    } else if (code(e.source) !== code(e.target)) {
      const [user, used] = code(e.source) ? [e.source, e.target] : [e.target, e.source];
      users.set(used, [...(users.get(used) ?? []), user]);
    }
  }
  for (const [used, list] of users) {
    if (!list.every((u) => gone.has(u))) continue;
    // An independently connected account stays when only its MCP config was hidden.
    if (byId.get(used)?.status === "connected" && list.every((u) => byId.get(u)?.mcp)) continue;
    gone.add(used);
  }
  const nodes = graph.nodes.filter((n) => !gone.has(n.id));
  return {
    ...graph,
    nodes,
    edges: graph.edges.filter((e) => !gone.has(e.source) && !gone.has(e.target)),
    repos: graph.repos.filter((r) => !gone.has(`repo:${r.fullName}`)),
  };
}
