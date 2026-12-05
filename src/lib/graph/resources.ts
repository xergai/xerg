import type { Graph } from "./types";

/**
 * Which outside service each cloud resource belongs to: the one it runs on (or that hosts it), or
 * else that of a resource it's linked to (a Worker's D1 database is Cloudflare's too). Resources
 * with neither are left out.
 */
export function resourceVendors(graph: Graph): Map<string, string> {
  const kind = new Map(graph.nodes.map((n) => [n.id, n.kind]));
  const vendor = new Map<string, string>();
  for (const e of graph.edges) {
    if (e.kind === "runs-on" && kind.get(e.source) === "resource" && kind.get(e.target) === "tool" && !vendor.has(e.source)) {
      vendor.set(e.source, e.target);
    }
    if (e.kind === "hosts" && kind.get(e.source) === "tool" && kind.get(e.target) === "resource" && !vendor.has(e.target)) {
      vendor.set(e.target, e.source);
    }
  }
  const between = graph.edges.filter((e) => kind.get(e.source) === "resource" && kind.get(e.target) === "resource");
  for (let changed = true; changed; ) {
    changed = false;
    for (const e of between) {
      const a = vendor.get(e.source);
      const b = vendor.get(e.target);
      if (a && !b) vendor.set(e.target, a);
      else if (b && !a) vendor.set(e.source, b);
      else continue;
      changed = true;
    }
  }
  return vendor;
}

/** How many cloud resources each outside service has on the graph. */
export function resourceCounts(graph: Graph): Map<string, number> {
  const counts = new Map<string, number>();
  for (const v of resourceVendors(graph).values()) counts.set(v, (counts.get(v) ?? 0) + 1);
  return counts;
}
