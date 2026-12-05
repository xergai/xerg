import type { Graph, GraphNode } from "./types";

/** A sole root app is represented by its repo node, with its framework or language retained. */
export function isApp(node: GraphNode): boolean {
  return node.kind === "service" || (node.kind === "repo" && Boolean(node.meta.Framework || node.meta.Language));
}

/** Display counts include root apps without adding duplicate nodes to the graph. */
export function countAppsByRepo(graph: Graph): Map<string, number> {
  const counts = new Map<string, number>();
  for (const node of graph.nodes) {
    if (isApp(node) && node.repos[0]) counts.set(node.repos[0], (counts.get(node.repos[0]) ?? 0) + 1);
  }
  return counts;
}
