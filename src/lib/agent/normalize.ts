import type { Evidence, Graph, GraphNode } from "@/lib/graph/types";

const str = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : typeof v === "number" ? String(v) : "");
const strings = (v: unknown, max: number, cap: number) => (Array.isArray(v) ? v.filter((x) => typeof x === "string").slice(0, cap).map((x: string) => x.slice(0, max)) : []);

/**
 * Any member can save a graph, so the tools don't trust its shape: every field they read is coerced
 * to the right type and clipped. Long strings are also cut, since tool results reach coding agents.
 */
export function normalize(g: Graph): Graph {
  const nodes: GraphNode[] = (Array.isArray(g?.nodes) ? g.nodes : []).slice(0, 20_000).map((n) => {
    const meta: Record<string, string> = {};
    for (const [k, v] of Object.entries(n?.meta && typeof n.meta === "object" ? n.meta : {}).slice(0, 60)) meta[k.slice(0, 80)] = str(v, 500);
    const evidence: Evidence[] = (Array.isArray(n?.evidence) ? n.evidence : []).slice(0, 500).map((e) => ({
      repo: str(e?.repo, 200),
      path: str(e?.path, 300),
      kind: str(e?.kind, 20) as Evidence["kind"],
      detail: str(e?.detail, 300),
      ...(["import", "api-call", "api-endpoint", "oauth-config", "navigation", "asset-load"].includes(e?.signal ?? "") ? { signal: e.signal } : {}),
    }));
    const codeowners = Array.isArray(n?.codeowners)
      ? n.codeowners.slice(0, 500).map((r) => ({
          pattern: str(r?.pattern, 200),
          owners: strings(r?.owners, 100, 20),
          ...(typeof r?.section === "string" ? { section: r.section.slice(0, 200) } : {}),
        }))
      : undefined;
    return {
      id: str(n?.id, 500),
      ...(n?.aliases ? { aliases: strings(n.aliases, 500, 20) } : {}),
      kind: (["repo", "service", "tool", "resource"].includes(n?.kind) ? n.kind : "resource") as GraphNode["kind"],
      label: str(n?.label, 200) || str(n?.id, 200),
      category: (typeof n?.category === "string" ? n.category : "unknown") as GraphNode["category"],
      status: (["connected", "detected", "unrecognized"].includes(n?.status) ? n.status : "detected") as GraphNode["status"],
      subtitle: n?.subtitle ? str(n.subtitle, 200) : undefined,
      repos: strings(n?.repos, 200, 200),
      evidence,
      meta,
      envNames: n?.envNames ? strings(n.envNames, 200, 500) : undefined,
      ...(n?.envFiles && typeof n.envFiles === "object" ? { envFiles: Object.fromEntries(Object.entries(n.envFiles).slice(0, 500).map(([name, paths]) => [name.slice(0, 200), strings(paths, 300, 40)])) } : {}),
      connectable: Boolean(n?.connectable),
      ...(codeowners ? { codeowners } : {}),
    };
  });
  const links = (Array.isArray(g?.edges) ? g.edges : [])
    .slice(0, 80_000)
    .filter((e) => e && typeof e.source === "string" && typeof e.target === "string")
    .map((e) => ({ ...e, id: str(e.id, 1000), kind: (typeof e.kind === "string" ? e.kind : "uses") as typeof e.kind }));
  const repos = (Array.isArray(g?.repos) ? g.repos : []).filter((r) => r && typeof r.fullName === "string");
  return { nodes, edges: links, repos, generatedAt: str(g?.generatedAt, 40) };
}
