import { MAX_SOURCE_FILES } from "../scanner/paths";
import { repoShortName } from "../scanner/repo-id";
import type { EvidenceKind, Graph, GraphNode, RepoMeta } from "./types";

/**
 * "Find services the code no longer uses" (setup): services the scan found in a manifest, an env
 * variable name or a connected account that no source file imports or calls. Worked out on the
 * whole graph, so a service one repo lists and another calls counts as used. Marked in the node's
 * meta (`Unused`), so the details panel, the inventory, Ask and MCP all see it; the graph fades it.
 *
 * Only where Xerg read a repo's source in full: with source reading off, more source files than it
 * reads, or GitHub's limit cutting reading short, absence proves nothing, so nothing is marked.
 */

export const UNUSED_KEY = "Unused";

/** Services an app talks to at run time. Hosting, CI, dev tools and infrastructure aren't imported. */
const RUNTIME = new Set<GraphNode["category"]>(["payments", "ai", "auth", "messaging", "analytics", "observability", "database", "queue", "storage"]);
/** Evidence that can stand for a service the code no longer uses. Anything else shows it's in use. */
const LISTED_ONLY = new Set<EvidenceKind>(["dependency", "env", "api"]);

/** Xerg read every source file in the repo (so a missing import means something). */
export const sourceReadInFull = (r: RepoMeta) =>
  !r.sourceSkipped && !r.sourceLimited && (r.sourceFiles ?? 0) > 0 && (r.sourceFiles ?? 0) <= MAX_SOURCE_FILES;

export const isUnused = (n: GraphNode) => Boolean(n.meta[UNUSED_KEY]);

function where(n: GraphNode): string {
  const places = [...new Set(n.evidence.filter((e) => e.kind !== "api").map((e) => `${e.path} (${repoShortName(e.repo)})`))];
  const connected = n.evidence.some((e) => e.kind === "api");
  const shown = places.slice(0, 3);
  if (places.length > shown.length) shown.push(`${places.length - shown.length} more`);
  if (connected) shown.push("a connected account");
  return shown.length > 1 ? `${shown.slice(0, -1).join(", ")} and ${shown[shown.length - 1]}` : (shown[0] ?? "the graph");
}

/** The graph with `Unused` set where it applies (`on`), and cleared everywhere else. */
export function markUnused(graph: Graph, on: boolean): Graph {
  const complete = new Map(graph.repos.map((r) => [r.fullName, sourceReadInFull(r)]));
  const allComplete = graph.repos.length > 0 && [...complete.values()].every(Boolean);
  let changed = false;
  const nodes = graph.nodes.map((n) => {
    const was = n.meta[UNUSED_KEY];
    let now: string | undefined;
    if (on && n.kind === "tool" && RUNTIME.has(n.category) && n.evidence.length && n.evidence.every((e) => LISTED_ONLY.has(e.kind) || e.signal === "navigation" || e.signal === "oauth-config" || e.signal === "api-endpoint")) {
      const judged = n.repos.length ? n.repos.every((r) => complete.get(r)) : allComplete;
      if (judged) now = `Found in ${where(n)}, but no source file Xerg read imports it or calls its API.`;
    }
    if (was === now) return n;
    changed = true;
    const meta = { ...n.meta };
    if (now) meta[UNUSED_KEY] = now;
    else delete meta[UNUSED_KEY];
    return { ...n, meta };
  });
  return changed ? { ...graph, nodes } : graph;
}
