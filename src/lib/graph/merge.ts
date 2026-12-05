import type { Graph, GraphLink, GraphNode, NodeStatus } from "./types";
import { COMPUTE_RESOURCES } from "../scanner/terraform-types";
import { normalizeEnvName } from "../scanner/catalog";
import { endpointMatches } from "../scanner/webhooks";

const STATUS_RANK: Record<NodeStatus, number> = { connected: 3, detected: 2, unrecognized: 1 };

export function emptyGraph(): Graph {
  return { nodes: [], edges: [], repos: [], generatedAt: "" };
}

/** Union two graphs. Shared tools (e.g. one Stripe account used by two repos) become one node. */
export function mergeGraphs(a: Graph, b: Graph): Graph {
  const nodes = new Map<string, GraphNode>();
  for (const n of [...a.nodes, ...b.nodes]) {
    const existing = nodes.get(n.id);
    if (!existing) {
      nodes.set(n.id, { ...n, status: n.mcp ? "detected" : n.status,
        repos: [...n.repos], evidence: [...n.evidence], meta: { ...n.meta },
        ...(n.mcp ? { mcp: { ...n.mcp } } : {}),
      });
      continue;
    }
    existing.repos = [...new Set([...existing.repos, ...n.repos])];
    if (n.aliases) existing.aliases = [...new Set([...(existing.aliases ?? []), ...n.aliases])];
    for (const ev of n.evidence) {
      if (!existing.evidence.some((e) => e.repo === ev.repo && e.path === ev.path && e.detail === ev.detail)) {
        existing.evidence.push(ev);
      }
    }
    existing.meta = { ...existing.meta, ...n.meta };
    if (n.mcp) existing.mcp = { ...n.mcp };
    if (existing.mcp) existing.status = "detected";
    else if (STATUS_RANK[n.status] > STATUS_RANK[existing.status]) existing.status = n.status;
    if (n.envNames) existing.envNames = [...new Set([...(existing.envNames ?? []), ...n.envNames])].sort();
    if (n.envFiles) {
      const files: Record<string, string[]> = { ...existing.envFiles };
      for (const [name, paths] of Object.entries(n.envFiles)) files[name] = [...new Set([...(files[name] ?? []), ...paths])].sort();
      existing.envFiles = files;
    }
    existing.connectable ||= n.connectable;
    if (n.codeowners) existing.codeowners = n.codeowners;
  }

  const links = new Map<string, GraphLink>();
  for (const e of [...a.edges, ...b.edges]) {
    // Configuration alone never confirms an MCP link. A newer config can disable it.
    if (e.mcp) links.set(e.id, { ...e, confidence: "inferred", mcp: { ...e.mcp, access: "unverified" } });
    else if (!links.has(e.id)) links.set(e.id, e);
  }

  const repos = new Map(a.repos.map((r) => [r.fullName, r]));
  for (const r of b.repos) repos.set(r.fullName, r);

  return linkAcrossRepos({
    nodes: [...nodes.values()],
    edges: [...links.values()],
    repos: [...repos.values()],
    generatedAt: a.generatedAt > b.generatedAt ? a.generatedAt : b.generatedAt,
  });
}

/**
 * Removes everything only one repo contributed, so it can be scanned again cleanly.
 * Things other repos also use, and anything a live connector confirmed, stay. Apps that belong to
 * no repo at all (left from one no longer on the graph) go too, so any later scan clears them.
 */
export function withoutRepo(g: Graph, fullName: string): Graph {
  const repoId = `repo:${fullName}`;
  const nodes: GraphNode[] = [];
  for (const n of g.nodes) {
    if (n.id === repoId) continue;
    // An app left from a repo that's no longer on the graph (saved before apps went with their repo).
    if (n.kind === "service" && n.repos.length === 0) continue;
    if (!n.repos.includes(fullName)) {
      nodes.push(n);
      continue;
    }
    const repos = n.repos.filter((r) => r !== fullName);
    const evidence = n.evidence.filter((e) => e.repo !== fullName);
    // A connected account's nodes stay; an app is only ever its repo's, so it goes with it.
    if (repos.length === 0 && evidence.length === 0 && (n.status !== "connected" || n.kind === "service")) continue;
    nodes.push({ ...n, repos, evidence });
  }
  const ids = new Set(nodes.map((n) => n.id));
  return {
    ...g,
    nodes,
    edges: g.edges.filter((e) => ids.has(e.source) && ids.has(e.target)),
    repos: g.repos.filter((r) => r.fullName !== fullName),
  };
}

/**
 * Takes repos off the graph that aren't in `accessible` (the repos GitHub says the install can read),
 * with everything only they brought. Only call it with a list that loaded: an empty list removes all.
 */
export function keepAccessible(g: Graph, accessible: Iterable<string>): { graph: Graph; removed: string[] } {
  const can = new Set([...accessible].map((r) => r.toLowerCase()));
  const removed = g.repos.map((r) => r.fullName).filter((r) => !can.has(r.toLowerCase()));
  return { graph: removed.reduce(withoutRepo, g), removed };
}

/** Lower-case letters and digits only: "Northwind-API" -> "northwindapi". */
function norm(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function isRunnable(n: GraphNode): boolean {
  return n.kind === "service" || (n.kind === "repo" && Boolean(n.meta.Framework || n.meta.Language));
}

/**
 * Links that only appear once several repos are on one graph:
 *  - an app "calls" another when it references e.g. API_URL and an app named "api" exists
 *  - an app "runs-on" a Terraform compute resource with a matching name
 */
export function linkAcrossRepos(graph: Graph): Graph {
  const links = new Map(graph.edges.map((e) => [e.id, e]));
  const add = (source: string, target: string, kind: GraphLink["kind"]) => {
    const id = `${source}|${kind}|${target}`;
    if (!links.has(id)) links.set(id, { id, source, target, kind, confidence: "inferred" });
  };

  const owners = graph.nodes.filter(isRunnable);

  for (const target of owners) {
    const upper = target.label.toUpperCase().replace(/[^A-Z0-9]/g, "_");
    const names = new Set(
      ["URL", "API_URL", "HOST", "ENDPOINT", "BASE_URL", "SERVICE_URL", "ORIGIN"].map((s) => `${upper}_${s}`),
    );
    for (const source of owners) {
      if (source.id === target.id) continue;
      if (source.envNames?.some((n) => names.has(normalizeEnvName(n)))) add(source.id, target.id, "calls");
    }
  }

  const resourceType = (n: GraphNode) => n.meta["Resource type"] ?? (n.meta["Terraform address"] ?? "").split(".")[0];
  const resources = graph.nodes.filter((n) => n.kind === "resource" && COMPUTE_RESOURCES.has(resourceType(n)));
  for (const res of resources) {
    const tfName = (res.meta["Terraform address"] ?? "").split(".")[1] ?? res.label;
    const candidates = [norm(tfName), norm(res.label)];
    for (const owner of owners) {
      const o = norm(owner.label);
      if (o.length < 2) continue;
      const label = res.label.toLowerCase();
      const ownerLabel = owner.label.toLowerCase();
      const suffixMatch = label.endsWith(`-${ownerLabel}`) || label.endsWith(`_${ownerLabel}`);
      const matched = candidates.some((c) => c === o) || suffixMatch;
      if (matched) add(owner.id, res.id, "runs-on");
    }
  }

  confirmWebhooks(graph.nodes, links);
  return { ...graph, edges: [...links.values()] };
}

/**
 * Webhook endpoints a connected account lists (Stripe's, as "<vendor>:webhook:<id>" nodes named
 * "host/path") confirm the webhooks found in code: one found from its route when an endpoint's URL
 * is that route; one found only from a secret's env name when it's the only one from that service.
 */
function confirmWebhooks(nodes: GraphNode[], links: Map<string, GraphLink>) {
  const hooks = [...links.values()].filter((e) => e.kind === "sends-webhooks-to" && e.source.startsWith("tool:"));
  for (const e of hooks) {
    const vendor = e.source.slice("tool:".length);
    const endpoints = nodes.filter((n) => n.id.startsWith(`${vendor}:webhook:`));
    if (!endpoints.length) continue;
    // Routes found in code, with their URL paths (a handler's can't be told: an empty path).
    const routes = (e.evidence ?? [])
      .filter((ev) => ev.kind === "webhook" && (ev.detail.startsWith("webhook route /") || ev.detail === "webhook handler"))
      .map((ev) => (ev.detail === "webhook handler" ? [] : ev.detail.slice("webhook route /".length).split("/").filter(Boolean)));
    const fromVendor = hooks.filter((h) => h.source === e.source);
    const hit = routes.length
      ? endpoints.find((ep) => routes.some((url) => endpointMatches(ep.label, { vendor, url })))
      : fromVendor.length === 1
        ? endpoints[0]
        : undefined;
    if (!hit) continue;
    const label = nodes.find((n) => n.id === e.source)?.label ?? vendor;
    const live = { repo: label, path: "live", kind: "api" as const, detail: `webhook endpoint ${hit.label}` };
    const evidence = [...(e.evidence ?? []).filter((ev) => ev.kind !== "api"), live];
    links.set(e.id, { ...e, confidence: "confirmed", evidence });
  }
}
