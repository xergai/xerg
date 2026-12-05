import { canonical } from "@/lib/operations/model";
import { readFileSync, statSync } from "node:fs";
import { normalizeKubernetes } from "../../../observer/kubernetes.mjs";
import { parse, CliError, UsageError } from "../args";
import { dataDir, latestSnapshot, saveSnapshot } from "../store";
import { pickGraph } from "../context";
import { kubernetesGraph } from "@/lib/operations/kubernetes";
export const OBSERVE_HELP = `xerg observe --input <collection.json> --scope <scope.json> --graph <name>

Import restricted Kubernetes/Flux metadata into a local graph. Scope specifies clusterId,
environment, explicit namespaces and optional customKinds. Input contains items, observedAt
and failures. Secrets, env values, ConfigMap data and CR specifications are discarded.
Use --json for the normalized report. No network calls or uploads are made.`;
function read(file: string) {
  if (statSync(file).size > 4_000_000)
    throw new CliError("Observation input exceeds 4 MB.");
  return JSON.parse(readFileSync(file, "utf8"));
}
export function runObserve(argv: string[]) {
  const { values } = parse(
    argv,
    {
      input: { type: "string" },
      scope: { type: "string" },
      graph: { type: "string" },
    },
    "observe",
  );
  if (values.help) return { text: OBSERVE_HELP, json: null, code: 0 };
  if (!values.input || !values.scope)
    throw new UsageError("Choose --input and --scope JSON files.");
  const data = dataDir(values["data-dir"]),
    name = pickGraph(data, { graph: values.graph });
  if (!name) throw new CliError("Run xerg scan first.");
  const snapshot = latestSnapshot(data, name);
  if (!snapshot) throw new CliError("That graph has no snapshots any more.");
  const report = normalizeKubernetes(read(values.input), read(values.scope));
  const previous = (snapshot.observations ?? []).find(
    (r) => canonical(r.scope) === canonical(report.scope),
  );
  if (
    previous &&
    Date.parse(previous.observedAt) > Date.parse(report.observedAt)
  )
    throw new CliError(
      "This import is older than the last observation of this scope.",
    );
  const otherReports = (snapshot.observations ?? []).filter(
    (r) => canonical(r.scope) !== canonical(report.scope),
  );
  const protectedIds = new Set(
    otherReports.flatMap((r) => r.resources.map((n) => n.id)),
  );
  const scopeKey = canonical(report.scope),
    previousIds =
      snapshot.observationIdentities?.[scopeKey] ??
      previous?.resources.map((r) => r.id) ??
      [];
  const removed = new Set(
    report.coverage === "selected_resources"
      ? previousIds.filter(
          (id) =>
            !report.resources.some((n) => n.id === id) && !protectedIds.has(id),
        )
      : [],
  );
  const observed = kubernetesGraph(report),
    nodes = observed.nodes;
  const incoming = new Set(nodes.map((n) => n.id));
  const at = new Date().toISOString();
  const graph = {
    ...snapshot.graph,
    generatedAt: at,
    nodes: [
      ...snapshot.graph.nodes.filter(
        (n) => !incoming.has(n.id) && !removed.has(n.id),
      ),
      ...nodes,
    ],
    edges: [
      ...snapshot.graph.edges.filter(
        (e) =>
          !incoming.has(e.source) &&
          !incoming.has(e.target) &&
          !removed.has(e.source) &&
          !removed.has(e.target),
      ),
      ...observed.edges,
    ],
  };
  const saved = saveSnapshot(data, {
    ...snapshot,
    at,
    graph,
    observations: [...otherReports, report],
    observationIdentities: {
      ...snapshot.observationIdentities,
      [scopeKey]: [
        ...new Set([
          ...(report.coverage === "selected_resources" ? [] : previousIds),
          ...report.resources.map((r) => r.id),
        ]),
      ],
    },
  });
  return {
    text: `Imported ${nodes.length} observations into ${name}. ${report.failures.length} collection failures. Complete matching scopes record inventory absence; partial imports retain prior resources. Neither establishes absence of use.\nSaved ${saved}`,
    json: report,
    code: report.failures.length ? 1 : 0,
  };
}
