import {
  migrationAssessment,
  type MigrationTarget,
} from "../../../packages/observer/kubernetes.mjs";
import { sourceHealth, type SourceView } from "../context/model";
import type { Graph } from "../graph/types";
/** Explicit UID links only. Management and declared/observed consumption remain separate. */
export function migrationReport(
  sources: SourceView[],
  graph: Graph,
  image: string,
  targets: MigrationTarget[],
) {
  const reports = sources
    .filter(
      (s) => s.observation?.kubernetes && sourceHealth(s).state === "current",
    )
    .map((s) => s.observation!.kubernetes!);
  const assessment = migrationAssessment(reports, image, targets);
  return {
    ...assessment,
    states: assessment.states.map((state) => {
      const report = reports.find(
          (r) =>
            r.scope.clusterId === state.clusterId &&
            r.scope.environment === state.environment,
        ),
        resource = report?.resources.find((r) => r.uid === state.uid);
      const targetIds = new Set(
        [
          resource?.id,
          ...state.matching.map((p) => p.pod),
          ...state.remaining.map((p) => p.pod),
        ].filter(Boolean),
      );
      const consumers = graph.edges
        .filter(
          (e) =>
            targetIds.has(e.target) &&
            ["uses", "calls", "stores-data-in", "sends-webhooks-to"].includes(
              e.kind,
            ),
        )
        .map((e) => {
          const n = graph.nodes.find((n) => n.id === e.source);
          return {
            node: e.source,
            label: n?.label ?? e.source,
            link: e.kind,
            owner: n?.meta["Owner (human annotation)"] ?? null,
            evidenceType: e.id.startsWith("human:")
              ? "human_declared"
              : n?.meta["Evidence type"] === "runtime"
                ? "observed_sample"
                : "declared_or_control_plane",
            evidence: e.evidence ?? [],
            consumerCompatibility: "unverified",
          };
        });
      return {
        ...state,
        resource: resource?.id ?? null,
        owner:
          graph.nodes.find((n) => n.id === resource?.id)?.meta[
            "Owner (human annotation)"
          ] ?? null,
        consumers,
        managedResources:
          report?.resources
            .filter((r) =>
              r.owners.some((o) => o.controller && o.uid === state.uid),
            )
            .map((r) => ({ id: r.id, kind: r.kind, name: r.name })) ?? [],
        consumerCoverage:
          "Only explicitly linked consumers are listed; missing links remain unknown.",
      };
    }),
    limitations: [
      ...assessment.limitations,
      "Controller-managed resources are separate from traffic consumers. A consumer link does not prove compatibility, zero traffic or migration of an unobserved consumer.",
      "No link from a service's name to a cluster is inferred. Owner fields are human annotations; missing ownership remains unresolved.",
    ],
  };
}
