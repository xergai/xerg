#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { kubernetesScope, normalizeKubernetes } from "./kubernetes.mjs";

const kinds = [
  "Pod",
  "Deployment",
  "StatefulSet",
  "DaemonSet",
  "ReplicaSet",
  "Job",
  "CronJob",
  "Service",
  "Kustomization",
  "HelmRelease",
  "GitRepository",
  "OCIRepository",
];
/** Only get/list, bounded output, no shell. Raw CR/Pod payloads never leave this process. */
export function collectKubernetes(scopeInput, read) {
  const scope = kubernetesScope(scopeInput),
    observedAt = new Date().toISOString(),
    items = [],
    failures = [];
  for (const namespace of scope.namespaces)
    for (const kind of [...kinds, ...scope.customKinds]) {
      try {
        const result = read(namespace, kind);
        if (!Array.isArray(result?.items) || result.metadata?.continue)
          throw new Error("Incomplete list");
        if (items.length + result.items.length > 10000)
          throw new Error("Resource budget exhausted");
        items.push(...result.items);
      } catch {
        failures.push(
          `Collection unavailable or incomplete for ${namespace}/${kind}.`,
        );
      }
    }
  const report = normalizeKubernetes(
    { items, observedAt, failures, complete: !failures.length },
    scope,
  );
  // Re-export a minimal List so both hosted and local import run the same normalizer again.
  return {
    kind: "List",
    observedAt,
    complete: report.coverage === "selected_resources",
    failures: report.failures,
    items: report.resources.map((r) => ({
      kind: r.kind,
      apiVersion: r.apiVersion,
      metadata: {
        uid: r.uid,
        name: r.name,
        namespace: r.namespace,
        ownerReferences: r.owners,
      },
      ...(r.kind === "Pod"
        ? {
            spec: { containers: r.requestedImages },
            status: {
              phase: r.phase,
              containerStatuses: r.containers?.map((c) => ({
                name: c.name,
                image: c.image,
                imageID: c.imageId,
                ready: c.ready,
                restartCount: c.restarts,
              })),
            },
          }
        : {}),
      ...(r.readyReplicas !== undefined
        ? {
            spec: { template: { spec: { containers: r.requestedImages } } },
            status: { readyReplicas: r.readyReplicas },
          }
        : {}),
      ...(r.reconciliation
        ? {
            status: {
              lastAppliedRevision: r.reconciliation.lastAppliedRevision,
              artifact: { revision: r.reconciliation.artifactRevision },
              observedGeneration: r.reconciliation.observedGeneration,
              conditions: r.reconciliation.conditions,
            },
          }
        : {}),
    })),
  };
}
if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const [scopeFile, context, out] = process.argv.slice(2);
  if (!scopeFile || !context || !out) {
    console.error(
      "Usage: node collect-kubernetes.mjs scope.json explicit-kubectl-context output.json\nUses existing local kubectl credentials. No uploads or Xerg account.",
    );
    process.exitCode = 2;
  } else {
    const deadline = Date.now() + 60_000;
    const result = collectKubernetes(
      JSON.parse(readFileSync(scopeFile, "utf8")),
      (namespace, kind) => {
        if (Date.now() > deadline)
          throw new Error("Collection budget exhausted");
        return JSON.parse(
          execFileSync(
            "kubectl",
            [
              "get",
              kind,
              "--context",
              context,
              "--namespace",
              namespace,
              "--output=json",
              "--chunk-size=200",
              "--request-timeout=10s",
            ],
            {
              encoding: "utf8",
              timeout: 12_000,
              maxBuffer: 4_000_000,
              stdio: ["ignore", "pipe", "pipe"],
            },
          ),
        );
      },
    );
    writeFileSync(out, JSON.stringify(result, null, 2) + "\n", {
      mode: 0o600,
      flag: "wx",
    });
    console.log(
      `Saved ${result.items.length} restricted observations. ${result.failures.length} scopes unavailable. Nothing uploaded.`,
    );
    if (result.failures.length) process.exitCode = 1;
  }
}
