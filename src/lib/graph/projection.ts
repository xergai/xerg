import type { Evidence, Graph, GraphLink } from "./types";
import { resourceVendors } from "./resources";

export type GraphScope = "workspace" | "repos" | "references" | "accounts";
export interface Projection {
  scope?: GraphScope;
  repos?: readonly string[];
  /** Workspace UI may show explicitly labeled account connections beside repo evidence.
   * Agent responses and exports omit this context by default. Never accepts user tool input. */
  includeAccountContext?: boolean;
}
export const weakEvidence = (e: Evidence) => (e.kind === "env" && /(?:CLIENT_ID|CLIENT_SECRET)$/.test(e.detail)) || e.signal === "navigation" || e.signal === "api-endpoint" || e.signal === "oauth-config" || (e.kind === "source" && !e.signal && !/^(import|API call), line /i.test(e.detail));

/** Old snapshots remain intact. Unclassified source URLs cannot establish runtime dependencies. */
export function presentationGraph(graph: Graph): Graph {
  const nodes = new Map(graph.nodes.map(n => [n.id, n]));
  return { ...graph, edges: graph.edges.map((e): GraphLink => {
    if (e.confidence === "confirmed" || e.mcp || e.kind === "contains" || e.kind === "sends-webhooks-to") return e;
    const owner = nodes.get(e.source);
    if (!owner || !["repo", "service"].includes(owner.kind)) return e;
    const evidence = e.evidence ?? nodes.get(e.target)?.evidence.filter(ev => owner.repos.includes(ev.repo)) ?? [];
    if (evidence.length && evidence.every(weakEvidence)) return { ...e, kind: "references" };
    if (evidence.length && evidence.every(ev=>ev.kind==="source") && (e.kind==="deploys-to" || e.kind==="stores-data-in")) return { ...e, kind: evidence.some(ev=>ev.signal==="api-call" || /^API call, line /i.test(ev.detail)) ? "calls" : "uses" };
    return e;
  }) };
}

/** One projection for UI, agents and exports. Repo selection never assigns account resources. */
export function projectGraph(original: Graph, options: Projection = {}): Graph {
  options = { ...options, scope: options.scope ?? (options.repos === undefined ? "workspace" : "repos") };
  if (options.scope === "workspace") return original;
  const graph = presentationGraph(original);
  const byId = new Map(graph.nodes.map(n => [n.id,n]));
  const chosen = new Set(options.repos ?? graph.repos.map(r => r.fullName));
  const code = new Set(graph.nodes.filter(n => (n.kind === "repo" || n.kind === "service") && n.repos.some(r => chosen.has(r))).map(n => n.id));
  const keep = new Set<string>();
  let links: GraphLink[] = [];
  if (options.scope === "accounts") {
    for (const n of graph.nodes) if ((n.kind === "tool" || n.kind === "resource") && (n.status === "connected" || Boolean(n.meta.Added) || n.evidence.some(e => e.kind === "api"))) keep.add(n.id);
    for (const [resource, vendor] of resourceVendors(graph)) if (keep.has(resource)) keep.add(vendor);
    links = graph.edges.filter(e => keep.has(e.source) && keep.has(e.target) && !e.mcp);
  } else {
    for (const id of code) keep.add(id);
    for (const e of graph.edges) {
      if (!code.has(e.source) && !code.has(e.target)) continue;
      if (options.scope === "references" ? e.kind !== "references" : e.kind === "references") continue;
      const other = code.has(e.source) ? e.target : e.source;
      const n = byId.get(other);
      if (!n || ((n.kind === "repo" || n.kind === "service") && !code.has(other))) continue;
      keep.add(other); links.push(e);
    }
    // Repo-owned configuration nodes may form an MCP chain rather than a direct code link.
    if (options.scope === "repos") {
      for (const n of graph.nodes) if (n.mcp && n.repos.some(r => chosen.has(r))) keep.add(n.id);
      for (const e of graph.edges) if (e.mcp && keep.has(e.source)) { keep.add(e.target); links.push(e); }
      // Follow explicit resource dependencies from an attributed resource, never from a vendor
      // to its account inventory (that would invent repo ownership).
      for (let changed=true;changed;) {
        changed=false;
        for (const e of graph.edges) {
          if (!keep.has(e.source) || byId.get(e.source)?.kind !== "resource" || byId.get(e.target)?.kind !== "resource" || e.kind === "references") continue;
          if (!keep.has(e.target)) { keep.add(e.target); changed=true; }
          links.push(e);
        }
      }
      for (const [resource,vendor] of resourceVendors(graph)) if (keep.has(resource)) keep.add(vendor);
      for (const e of graph.edges) if ((e.kind === "hosts" || e.kind === "runs-on") && keep.has(e.source) && keep.has(e.target)) links.push(e);
    }
  }
  const projected = { ...graph, nodes: graph.nodes.filter(n => keep.has(n.id)), edges: [...new Map(links.map(e => [e.id,e])).values()], repos: options.scope === "accounts" ? [] : graph.repos.filter(r => chosen.has(r.fullName)) };
  if (options.scope === "accounts") return projected;
  // Projection is a response scope, not an authorization boundary. Shared nodes can contain
  // evidence and merged metadata from several repos/accounts. Metadata has no per-field origin;
  // omit it when we cannot attribute every contributing observation to the requested repos.
  return { ...projected, nodes: projected.nodes.map(n => {
    const evidence = n.evidence.filter(e => chosen.has(e.repo) || (options.includeAccountContext && e.kind === "api" && !e.repo));
    const complete = n.repos.length > 0 && n.repos.every(r => chosen.has(r)) && evidence.length === n.evidence.length;
    return { ...n, repos: n.repos.filter(r => chosen.has(r)), evidence,
      ...(complete ? {} : { meta: {}, subtitle: undefined, codeowners: undefined, envNames: evidence.filter(e => e.kind === "env" && /^[A-Z][A-Z0-9_]*$/.test(e.detail)).map(e => e.detail) }),
      ...(!options.includeAccountContext && (n.kind === "tool" || n.kind === "resource") && n.status === "connected" && !evidence.some(e => e.kind === "api") ? { status: "detected" as const } : {}) };
  }), edges: projected.edges.map(e => ({ ...e, ...(e.evidence ? { evidence: e.evidence.filter(ev => chosen.has(ev.repo)) } : {}),
    ...(e.confidence === "confirmed" && e.evidence?.some(ev => !chosen.has(ev.repo)) ? { confidence: "inferred" as const } : {}) })) };
}

export function countServicesByRepo(graph: Graph): Map<string, number> {
  const counts = new Map<string, number>();
  for (const repo of graph.repos) {
    const projected = presentationGraph(graph);
    counts.set(repo.fullName, projected.nodes.filter(n => n.kind === "tool" && !n.mcp && n.evidence.some(e => e.repo === repo.fullName && e.kind !== "api" && e.signal !== "navigation")).length);
  }
  return counts;
}
