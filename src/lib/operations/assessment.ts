import type { Graph } from "../graph/types";
import { sourceHealth, type SourceView } from "../context/model";
export interface Expectation {
  repo: string;
  revision: string;
  environments: string[];
  reason: string;
  author: string;
  updatedAt: string;
  pendingStage?: string;
}
export function assessChange(
  expectation: Expectation | null,
  sources: SourceView[],
  graph: Graph,
) {
  if (!expectation)
    return {
      state: "no_expectation",
      environments: [],
      consumers: [],
      limitations: [
        "No intended revision and environment scope were supplied.",
      ],
    };
  const environments = expectation.environments.map((environment) => {
    const selected = sources.filter(
      (s) =>
        s.enabled &&
        s.config.repo === expectation.repo &&
        s.config.environment === environment &&
        s.config.kind === "vercel",
    );
    const deployments = selected.flatMap(
      (s) => s.observation?.deployments ?? [],
    );
    const unknown =
      !selected.length ||
      selected.some((s) => sourceHealth(s).state !== "current") ||
      !deployments.length ||
      deployments.some((d) => !d.commit);
    const remaining = deployments.filter(
      (d) => d.commit && d.commit !== expectation.revision,
    );
    return {
      environment,
      state: unknown
        ? "unknown"
        : remaining.length
          ? "remaining"
          : deployments.some((d) => !d.ready)
            ? "pending"
            : "observed_target",
      deployments,
      remaining,
    };
  });
  const affected = new Set(
    graph.nodes
      .filter(
        (n) =>
          (n.kind === "repo" || n.kind === "service") &&
          n.repos.includes(expectation.repo),
      )
      .map((n) => n.id),
  );
  const consumers = graph.edges
    .filter(
      (e) =>
        affected.has(e.target) &&
        !affected.has(e.source) &&
        !["contains", "hosts", "defines"].includes(e.kind),
    )
    .map((e) => ({
      node: e.source,
      link: e.kind,
      evidence:
        e.confidence === "confirmed"
          ? "A link a connected account confirmed; runtime coverage must still be checked"
          : "Declared or inferred reference; runtime use is unverified",
    }));
  return {
    state: expectation.pendingStage
      ? "pending_stage"
      : environments.every((e) => e.state === "observed_target")
        ? "observed_target_in_scope"
        : "unresolved",
    expectation,
    environments,
    consumers,
    limitations: [
      "Only the named environments and configured deployment sources were compared.",
      "Observed target revisions do not prove consumer compatibility, retirement readiness, or causation.",
    ],
  };
}
export function retirementAssessment(graph: Graph, id: string) {
  const node = graph.nodes.find((n) => n.id === id);
  if (!node)
    return {
      state: "insufficient_evidence",
      reason: "The selected graph scope has no such node.",
    };
  const candidates = graph.edges.filter(
    (e) =>
      ((e.target === id &&
        ["uses", "calls", "stores-data-in", "runs-on", "deploys-to"].includes(
          e.kind,
        )) ||
        (e.source === id && e.kind === "sends-webhooks-to")) &&
      e.mcp?.enabled !== false,
  );
  const dependencies = candidates.filter(
    (e) => e.confidence === "confirmed" || e.evidence?.length,
  );
  const potentialDependencies = candidates.filter(
    (e) => !dependencies.includes(e),
  );
  const references = graph.edges.filter(
    (e) => e.target === id && e.kind === "references",
  );
  for (const instruction of graph.nodes.filter(
    (n) =>
      n.meta["Evidence type"] === "instruction" && n.meta["Instruction claims"],
  )) {
    try {
      const claims = JSON.parse(instruction.meta["Instruction claims"]);
      if (
        Array.isArray(claims) &&
        claims.some((c) => c.target === id) &&
        !references.some((e) => e.source === instruction.id)
      )
        references.push({
          id: `instruction-claim:${instruction.id}:${id}`,
          source: instruction.id,
          target: id,
          kind: "references",
          confidence: "inferred",
          evidence: instruction.evidence,
        });
    } catch {
      /* No claim from malformed metadata. */
    }
  }
  return {
    node: id,
    state: dependencies.length
      ? "use_or_dependency_found"
      : "insufficient_evidence",
    dependencies,
    potentialDependencies,
    references,
    owner: node.meta["Owner (human annotation)"] ?? null,
    reason: dependencies.length
      ? "Dependencies exist in the selected graph; inspect their evidence type."
      : "No dependency was found in this graph. That does not establish absence of use.",
    cost:
      node.kind === "resource" &&
      node.meta["Cost scope ID"] &&
      ["Provider project", "Provider workspace"].includes(
        node.meta["Cost attribution"],
      ) &&
      node.meta["Spend (30 days)"]
        ? {
            amount: node.meta["Spend (30 days)"],
            attribution: node.meta["Cost attribution"],
            scopeId: node.meta["Cost scope ID"],
            windowStart: node.meta["Cost window start"],
            windowEnd: node.meta["Cost window end"],
            source: node.meta["Cost source"],
            limitation:
              "Provider-attributed scope total, not savings guaranteed by retirement. Verify collection age.",
          }
        : null,
    limitations: [
      "No complete observation window or exhaustive consumer inventory has been established.",
      "Account-wide spend is not resource-attributable cost.",
      "Owner review is required; this assessment does not authorize deletion.",
    ],
  };
}
