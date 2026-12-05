import type { Graph, GraphNode, LinkKind } from "../graph/types";
import type { Observation, SourceConfig } from "../context/model";
import { modelAlignmentProblems } from "./model-alignment";

export type EvidenceType =
  "source" | "control_plane" | "runtime" | "instruction" | "human";
export interface Fact {
  source: string;
  subject: string;
  predicate: string;
  value: unknown;
  repo: string;
  environment: string;
  dimensions?: Record<string, string>;
  observedAt: string;
  observationId: string;
  revision: string | null;
  evidenceType: EvidenceType;
  limitations: string[];
}
export interface Annotation {
  subject: string;
  label?: string;
  owner?: string;
  hidden?: boolean;
  /** The links a person declared from this node. Saved annotations hold them under this key, so it keeps its name. */
  relationships?: {
    target: string;
    kind: LinkKind;
    author: string;
    reason: string;
    updatedAt: string;
  }[];
  reason: string;
  author: string;
  updatedAt: string;
}
export interface Change {
  subject: string;
  predicate: string;
  before?: Fact;
  after?: Fact;
}
export interface ChangeReport {
  id: string;
  source: string;
  repo: string;
  environment: string;
  dimensions?: Record<string, string>;
  observedAt: string;
  recordedAt: string;
  changes: Change[];
  coverage: string;
  limitations: string[];
  deploymentVerified: false;
  expectation?: import("./assessment").Expectation | null;
}
export const factKey = (f: Pick<Fact, "subject" | "predicate">) =>
  JSON.stringify([f.subject, f.predicate]);
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object")
    return (
      "{" +
      Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`)
        .join(",") +
      "}"
    );
  return JSON.stringify(value) ?? "null";
}

/** No timestamp inference: these are facts from one explicitly scoped observation. */
export function observationFacts(
  source: string,
  observationId: string,
  config: SourceConfig,
  observation: Observation,
): Fact[] {
  const facts: Fact[] = [];
  const add = (
    subject: string,
    predicate: string,
    value: unknown,
    evidenceType: EvidenceType,
    observedAt = observation.observedAt,
  ) =>
    facts.push({
      source,
      subject,
      predicate,
      value,
      evidenceType,
      repo: config.repo,
      environment: config.environment,
      ...(config.dimensions ? { dimensions: config.dimensions } : {}),
      observedAt,
      observationId,
      revision: observation.revision,
      limitations: observation.limitations,
    });
  if (observation.graph) {
    for (const node of observation.graph.nodes) {
      const type: EvidenceType =
        node.meta["Evidence type"] === "instruction"
          ? "instruction"
          : node.meta["Evidence type"] === "control_plane"
            ? "control_plane"
            : node.meta["Evidence type"] === "runtime"
              ? "runtime"
              : "source";
      const collected =
        type === "control_plane" || type === "runtime"
          ? node.meta["Observed at"]
          : undefined;
      const observedAt =
        collected && Number.isFinite(Date.parse(collected))
          ? collected
          : observation.observedAt;
      add(
        node.id,
        "entity",
        {
          kind: node.kind,
          label: node.label,
          category: node.category,
          status: node.status,
          repos: node.repos,
          evidence: node.evidence,
        },
        type,
        observedAt,
      );
      for (const [key, value] of Object.entries(node.meta))
        if (
          ![
            "Observed at",
            "Last refreshed",
            "Catalog retrieved at",
            "Deployment inventory observed at",
            "Cost window start",
            "Cost window end",
          ].includes(key)
        )
          add(node.id, `property:${key}`, value, type, observedAt);
    }
    const byId = new Map(observation.graph.nodes.map((n) => [n.id, n]));
    for (const link of observation.graph.edges) {
      const node = byId.get(link.source),
        declared = node?.meta["Evidence type"];
      const type: EvidenceType =
        declared === "control_plane" ||
        declared === "runtime" ||
        declared === "instruction"
          ? declared
          : "source";
      const collected = node?.meta["Observed at"],
        observedAt =
          collected && Number.isFinite(Date.parse(collected))
            ? collected
            : observation.observedAt;
      // Recorded facts name a link's predicate "relationship:<id>": history compares against it, so it keeps that name.
      add(link.source, `relationship:${link.id}`, link, type, observedAt);
    }
    for (const repo of observation.graph.repos)
      if (repo.commit)
        add(`repo:${repo.fullName}`, "source_revision", repo.commit, "source");
  }
  for (const pull of observation.pullRequests?.pulls ?? [])
    add(`repo:${config.repo}`, `pull_request:${pull.number}`, pull, "human");
  for (const deployment of observation.deployments ?? []) {
    const id = `deployment:${encodeURIComponent(config.projectId ?? source)}:${encodeURIComponent(config.domain ?? config.environment)}:${deployment.id}`;
    add(id, "deployment", deployment, "control_plane");
  }
  return facts;
}

/** Partial collection never proves removal. Re-observation refreshes provenance without inventing a change. */
export function reconcileFacts(
  previous: Fact[],
  incoming: Fact[],
  complete: boolean,
): { facts: Fact[]; changes: Change[] } {
  const old = new Map(previous.map((f) => [factKey(f), f]));
  const next = complete ? new Map<string, Fact>() : new Map(old);
  for (const fact of incoming) next.set(factKey(fact), fact);
  const changes: Change[] = [];
  for (const key of new Set([...old.keys(), ...next.keys()])) {
    const before = old.get(key),
      after = next.get(key);
    if (canonical(before?.value) !== canonical(after?.value))
      changes.push({
        subject: (after ?? before)!.subject,
        predicate: (after ?? before)!.predicate,
        ...(before ? { before } : {}),
        ...(after ? { after } : {}),
      });
  }
  return { facts: [...next.values()], changes };
}

export function conflictingFacts(facts: Fact[]) {
  const groups = new Map<string, Fact[]>();
  for (const f of facts) {
    const key = JSON.stringify([
      f.subject,
      f.predicate,
      f.environment,
      canonical(f.dimensions ?? {}),
    ]);
    groups.set(key, [...(groups.get(key) ?? []), f]);
  }
  return [...groups.values()].filter(
    (group) =>
      new Set(
        group.map((f) => {
          // Evidence locations and contributing repos are additive provenance, not contradictory values.
          if (
            f.predicate === "entity" &&
            f.value &&
            typeof f.value === "object"
          ) {
            const value = f.value as Record<string, unknown>;
            return canonical({
              kind: value.kind,
              label: value.label,
              category: value.category,
              status: value.status,
            });
          }
          return canonical(f.value);
        }),
      ).size > 1,
  );
}

/** Overlay never edits or removes the underlying recorded evidence. */
export function annotateGraph(graph: Graph, annotations: Annotation[]): Graph {
  const byId = new Map(annotations.map((a) => [a.subject, a]));
  const hidden = new Set(
    annotations.filter((a) => a.hidden).map((a) => a.subject),
  );
  return {
    ...graph,
    nodes: graph.nodes
      .filter((n) => !hidden.has(n.id))
      .map((n) => {
        const a = byId.get(n.id);
        return !a
          ? n
          : {
              ...n,
              ...(a.label ? { label: a.label } : {}),
              meta: {
                ...n.meta,
                ...(a.owner ? { "Owner (human annotation)": a.owner } : {}),
                Annotation: a.reason,
                "Annotated by": a.author,
              },
            };
      }),
    edges: [
      ...graph.edges.filter((e) => !e.id.startsWith("human:")),
      ...annotations.flatMap((a) =>
        (a.relationships ?? [])
          .filter(
            (r) =>
              graph.nodes.some((n) => n.id === r.target) &&
              graph.nodes.some((n) => n.id === a.subject),
          )
          .map((r) => ({
            id: `human:${JSON.stringify([a.subject, r.kind, r.target])}`,
            source: a.subject,
            target: r.target,
            kind: r.kind,
            confidence: "inferred" as const,
            evidence: [
              {
                repo:
                  graph.nodes.find((n) => n.id === a.subject)?.repos[0] ?? "",
                path: "human-annotation",
                kind: "config" as const,
                detail: `Link declared by ${r.author} at ${r.updatedAt}: ${r.reason}. Not observed runtime use.`,
              },
            ],
          })),
      ),
    ].filter((e) => !hidden.has(e.source) && !hidden.has(e.target)),
  };
}

export interface Problem {
  key: string;
  conflictDimensions?: string;
  subject: string;
  title: string;
  severity: "warning" | "urgent";
  detail: string;
}
export function graphProblems(graph: Graph, now = Date.now()): Problem[] {
  const findings: Problem[] = [];
  for (const node of graph.nodes) {
    if (
      node.meta["Evidence type"] === "instruction" &&
      node.meta["Instruction claims"]
    ) {
      try {
        const claims = JSON.parse(node.meta["Instruction claims"]);
        if (Array.isArray(claims))
          for (const claim of claims.slice(0, 20)) {
            const matches = graph.nodes.filter((n) => n.id === claim.target),
              target = matches.length === 1 ? matches[0] : null;
            const age = target
              ? now - Date.parse(target.meta["Observed at"] ?? "")
              : NaN;
            if (
              target &&
              age >= 0 &&
              age <= 15 * 60000 &&
              target.meta["Evidence type"] === "control_plane" &&
              !target.meta["Evidence conflict"] &&
              typeof claim.expected === "string" &&
              typeof target.meta[claim.property] === "string" &&
              target.meta[claim.property] !== "Unknown" &&
              target.meta[claim.property] !== claim.expected
            )
              findings.push({
                key: `instruction:${node.id}:${claim.target}:${claim.property}`,
                subject: node.id,
                title: "Potentially stale agent instruction",
                severity: "warning",
                detail: `${node.label} explicitly expects ${claim.property} = ${claim.expected}; the selected node ${claim.target} was observed as ${target.meta[claim.property]}. Check intended rollout and instruction ownership. This is an instructional reference, not evidence of runtime consumption.`,
              });
          }
      } catch {
        /* Unparseable source metadata supplies no conclusion. */
      }
    }
    const expires = Date.parse(node.meta.Expires ?? "");
    if (Number.isFinite(expires) && /cert/i.test(node.subtitle ?? "")) {
      const days = Math.ceil((expires - now) / 86_400_000);
      if (days <= 30)
        findings.push({
          key: `certificate:${node.id}`,
          subject: node.id,
          title:
            days < 0
              ? "Certificate expired"
              : `Certificate expires in ${days} days`,
          severity: days <= 7 ? "urgent" : "warning",
          detail: `Renewal: ${node.meta.Renewal ?? "unknown"}. In use: ${node.meta["In use"] ?? "unknown"}. Latest connected metadata; verify collection age.`,
        });
    }
    if (/secret/i.test(node.subtitle ?? "") && node.meta.Rotation === "Off")
      findings.push({
        key: `rotation:${node.id}`,
        subject: node.id,
        title: "Automatic secret rotation is disabled",
        severity: "warning",
        detail:
          "Metadata only. Check the owner's rotation policy; this does not establish a vulnerability or expose the secret.",
      });
    if (
      /secret/i.test(node.subtitle ?? "") &&
      node.meta.Rotation === "On" &&
      Number.isFinite(Date.parse(node.meta["Next rotation"] ?? "")) &&
      Date.parse(node.meta["Next rotation"]) < now
    )
      findings.push({
        key: `rotation-overdue:${node.id}`,
        subject: node.id,
        title: "Configured secret rotation is overdue",
        severity: "warning",
        detail: `Provider next-rotation deadline: ${node.meta["Next rotation"]}. Verify the metadata is current and check the rotation job. Secret values were not read; age alone does not establish a vulnerability.`,
      });
    if (/webhook/i.test(node.subtitle ?? "") && node.meta.Status === "disabled")
      findings.push({
        key: `webhook-disabled:${node.id}`,
        subject: node.id,
        title: "Webhook endpoint is disabled",
        severity: "warning",
        detail:
          "The connected provider reports this endpoint disabled. Check whether it is intentionally retired and who still expects deliveries. This does not establish a delivery failure or authorize re-enabling it.",
      });
    if (
      node.meta["Evidence type"] === "runtime" &&
      /webhook/i.test(node.subtitle ?? "") &&
      (node.meta.Processing === "failed" ||
        Number(node.meta["Delivery HTTP status"]) >= 400)
    )
      findings.push({
        key: `webhook-delivery:${node.id}`,
        subject: node.id,
        title:
          node.meta.Processing === "failed"
            ? "Webhook processing failed"
            : "Observed webhook delivery failed",
        severity: "warning",
        detail: `HTTP: ${node.meta["Delivery HTTP status"]}; processing: ${node.meta.Processing}. This finding applies to the independently observed delivery, not every event. Collection age and missing processing evidence remain relevant.`,
      });
  }
  return [...findings, ...modelAlignmentProblems(graph, now)];
}

export function deploymentNode(fact: Fact): GraphNode | null {
  if (
    fact.predicate !== "deployment" ||
    !fact.value ||
    typeof fact.value !== "object"
  )
    return null;
  const d = fact.value as {
    id: string;
    commit: string | null;
    ready: boolean;
    trafficPercent: number | null;
  };
  return {
    id: fact.subject,
    kind: "resource",
    category: "hosting",
    status: "connected",
    label: d.id,
    subtitle: "Observed deployment",
    repos: [fact.repo],
    evidence: [],
    meta: {
      Environment: fact.environment,
      Revision: d.commit ?? "Unknown",
      Ready: d.ready ? "Yes" : "No",
      Traffic: d.trafficPercent === null ? "Unknown" : `${d.trafficPercent}%`,
      "Observed at": fact.observedAt,
      Evidence:
        "Control plane; runtime and concurrent coverage may be incomplete",
    },
  };
}
