import type { KubernetesReport } from "../../../packages/observer/kubernetes.mjs";
import type { Graph, GraphLink, GraphNode } from "../graph/types";

/** Controller references are structural links, never traffic or confirmed API consumers. */
export function kubernetesGraph(
  report: KubernetesReport,
  repo?: string,
): Graph {
  const nodes: GraphNode[] = report.resources.map((r) => ({
    id: r.id,
    kind: "resource",
    category: "infra",
    status: "connected",
    label: r.name,
    subtitle: `${r.kind} (collector observation)`,
    repos: repo ? [repo] : [],
    evidence: [
      {
        repo: repo ?? "local",
        path: r.id,
        kind: "api",
        detail: `Selected ${r.namespace}/${r.kind}; collector observation`,
      },
    ],
    meta: {
      Cluster: report.scope.clusterId,
      Environment: report.scope.environment,
      Namespace: r.namespace,
      "Observed at": report.observedAt,
      "Evidence type": "control_plane",
      "API version": r.apiVersion ?? "Unknown",
      ...(r.containers
        ? {
            "Observed images": r.containers
              .map((c) => c.imageId ?? "Unknown")
              .join(", "),
          }
        : {}),
      ...(r.reconciliation
        ? {
            "Flux revision":
              r.reconciliation.lastAppliedRevision ??
              r.reconciliation.artifactRevision ??
              "Unknown",
          }
        : {}),
    },
  }));
  const byUID = new Map(report.resources.map((r) => [r.uid, r.id]));
  const links: GraphLink[] = report.resources.flatMap((r) =>
    r.owners
      .filter((o) => o.controller && byUID.has(o.uid))
      .map((o) => ({
        id: `${byUID.get(o.uid)}|hosts|${r.id}`,
        source: byUID.get(o.uid)!,
        target: r.id,
        kind: "hosts" as const,
        confidence: "confirmed" as const,
        evidence: [
          {
            repo: repo ?? "local",
            path: r.id,
            kind: "api" as const,
            // Recorded with the link, and history compares what was recorded: this wording stays as it is.
            detail:
              "Kubernetes controller UID reference; management relationship, not runtime use",
          },
        ],
      })),
  );
  return { nodes, edges: links, repos: [], generatedAt: report.observedAt };
}
