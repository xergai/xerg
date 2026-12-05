import { createHash } from "node:crypto";
import {
  observationFacts,
  reconcileFacts,
  type ChangeReport,
} from "@/lib/operations/model";
import { readSnapshot, snapshotFiles, atOf } from "./store";
import { projectGraph } from "@/lib/graph/projection";
import {
  compareStates,
  type RecordedSourceState,
} from "@/lib/operations/history-state";

export function localHistoricalState(
  data: string,
  name: string,
  query: { at: string; compareTo?: string; node?: string; repos?: string[] },
) {
  const readAt = (time: string): RecordedSourceState[] => {
    const at = Date.parse(time);
    if (
      !Number.isFinite(at) ||
      at > Date.now() + 1000 ||
      at < Date.now() - 180 * 86400_000
    )
      throw new Error("Choose a recorded time within the last 180 days.");
    const file = snapshotFiles(data, name)
      .filter(
        (f) =>
          Date.parse(atOf(f)) <= at &&
          Date.parse(atOf(f)) > Date.now() - 180 * 86400_000,
      )
      .at(-1);
    if (!file) return [];
    const snap = readSnapshot(file),
      graph = projectGraph(
        snap.graph,
        query.repos ? { scope: "repos", repos: query.repos } : {},
      ),
      source = `local:${name}`,
      id = createHash("sha256")
        .update(name + snap.at)
        .digest("hex");
    const facts = observationFacts(
      source,
      id,
      { kind: "github", repo: name, environment: "checkout" },
      {
        kind: "github",
        repo: name,
        environment: "checkout",
        observedAt: snap.at,
        completedAt: snap.at,
        revision: null,
        coverage: "limited",
        limitations: ["Local recorded graph; no exhaustive runtime coverage."],
        graph,
      },
    ).filter((f) => !query.node || f.subject === query.node);
    return [
      {
        source,
        repo: name,
        environment: "checkout",
        observedAt: snap.at,
        recordedAt: snap.at,
        observationId: id,
        coverage: "recorded_local_graph",
        limitations: [
          "Absence in a local graph does not establish absence of production use.",
        ],
        facts: facts.slice(0, 500),
        totalFacts: facts.length,
        supportingDetailAvailable: true,
      },
    ];
  };
  const states = readAt(query.at);
  return {
    at: query.at,
    states,
    compareTo: query.compareTo ?? null,
    comparison: query.compareTo
      ? compareStates(readAt(query.compareTo), states)
      : null,
    limitations: [
      "Only retained local graph states are compared; production observations require explicit imported evidence.",
    ],
  };
}

/** Reuses the hosted evidence diff. Local saves represent recorded checkout states, not deployments. */
export function localHistory(
  data: string,
  name: string,
  query: { node?: string; report?: string; before?: string; repos?: string[] },
) {
  const files = snapshotFiles(data, name).filter(
    (f) => Date.parse(atOf(f)) >= Date.now() - 180 * 86400000,
  );
  const reports: ChangeReport[] = [];
  let previous: ReturnType<typeof observationFacts> = [];
  for (const file of files) {
    const snap = readSnapshot(file),
      id = createHash("sha256")
        .update(name + snap.at)
        .digest("hex");
    const incoming = observationFacts(
      `local:${name}`,
      id,
      { kind: "github", repo: name, environment: "checkout" },
      {
        kind: "github",
        repo: name,
        environment: "checkout",
        observedAt: snap.at,
        completedAt: snap.at,
        revision: null,
        coverage: "limited",
        limitations: [
          "Recorded local graph state; removed entries do not establish absence of runtime use.",
        ],
        graph: snap.graph,
      },
    );
    const result = reconcileFacts(previous, incoming, true);
    previous = incoming;
    const changes = result.changes.filter(
      (c) =>
        (!query.node || c.subject === query.node) &&
        (!query.repos ||
          [c.before, c.after].some(
            (f) =>
              f &&
              ((f.predicate === "entity" &&
                (f.value as { repos: string[] }).repos.some((r) =>
                  query.repos!.includes(r),
                )) ||
                snap.graph.nodes
                  .find((n) => n.id === c.subject)
                  ?.repos.some((r) => query.repos!.includes(r))),
          )),
    );
    if (
      changes.length &&
      (!query.report || query.report === id) &&
      (!query.before || snap.at < query.before)
    )
      reports.push({
        id,
        source: `local:${name}`,
        repo: name,
        environment: "checkout",
        observedAt: snap.at,
        recordedAt: snap.at,
        changes,
        coverage: "recorded_local_graph",
        limitations: [
          "Source history only. No production rollout or exhaustive consumer coverage is established.",
        ],
        deploymentVerified: false,
      });
  }
  reports.reverse();
  return {
    reports: reports.slice(0, 50).map((r) => ({
      ...r,
      totalChanges: r.changes.length,
      changes: r.changes.slice(0, 250),
    })),
    nextBefore: reports.length > 50 ? reports[49].recordedAt : null,
    limitations: [
      "History begins at the first retained local save. No earlier states are inferred.",
    ],
  };
}
