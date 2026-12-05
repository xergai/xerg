import { isMcpServer, type Graph, type GraphNode } from "./types";

/** Where one env variable name is used: who names it, in which files, and whose it is. */
export interface EnvNameUse {
  /** The repos, apps and MCP servers that name it, by id. */
  usedBy: Map<string, GraphNode>;
  /** The files it was found in, as repo/path. */
  files: Set<string>;
  /** The outside services it belongs to, by label. */
  services: Set<string>;
}

const ENV_NAME = /^[A-Z][A-Z0-9_]*$/;

/**
 * Every env variable name on the graph, or those containing `query` (uppercase): who names it, in
 * which files, and which outside service it belongs to. Names only: the graph has no values.
 * The where_used tool answers from this, and scripts/audit-env-names.ts checks it against a text search.
 */
export function envNameUses(graph: Graph, query = ""): Map<string, EnvNameUse> {
  const vars = new Map<string, EnvNameUse>();
  const entry = (v: string) => {
    if (!vars.has(v)) vars.set(v, { usedBy: new Map(), files: new Set(), services: new Set() });
    return vars.get(v)!;
  };
  for (const n of graph.nodes) {
    for (const v of n.envNames ?? []) if (v.toUpperCase().includes(query)) {
      const x = entry(v);
      x.usedBy.set(n.id, n);
      if (isMcpServer(n)) for (const e of n.evidence) if (e.kind === "config") x.files.add(`${e.repo}/${e.path}`);
    }
    // The files each of an app's names came from (graphs scanned since names were taken from code have them).
    for (const [v, paths] of Object.entries(n.envFiles ?? {})) if (v.toUpperCase().includes(query)) {
      const x = entry(v);
      for (const path of paths) x.files.add(`${n.repos[0] ?? ""}/${path}`);
    }
    for (const e of n.evidence) {
      // A webhook's secret (STRIPE_WEBHOOK_SECRET) is listed on its service too; route evidence isn't a name.
      if (e.kind === "api" || !["env", "workflow", "config", "webhook"].includes(e.kind)) continue;
      const name = e.detail.trim();
      if (!ENV_NAME.test(name) || !name.includes(query)) continue;
      const x = entry(name);
      x.files.add(`${e.repo}/${e.path}`);
      if (n.kind === "tool") x.services.add(n.label);
      else x.usedBy.set(n.id, n);
    }
  }
  return vars;
}
