/** Restricted Kubernetes/Flux metadata. Never retains Secrets, env values, ConfigMap data or CR specs. */
const STANDARD = new Set([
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
]);
const text = (v, max = 300) => (typeof v === "string" ? v.slice(0, max) : null);
const identity = (v, max = 300) =>
  typeof v === "string" &&
  v.length > 0 &&
  v.length <= max &&
  !/[\u0000-\u001f]/.test(v)
    ? v
    : null;
const list = (v) => (Array.isArray(v) ? v : []);
export function kubernetesScope(input) {
  if (!input || typeof input !== "object")
    throw new Error("Choose a Kubernetes scope.");
  if (!identity(input.clusterId) || !identity(input.environment))
    throw new Error("Pin a cluster identity and environment.");
  const namespaces = list(input.namespaces);
  if (
    !namespaces.length ||
    namespaces.length > 50 ||
    namespaces.some(
      (n) => typeof n !== "string" || !/^[a-z0-9][a-z0-9-]{0,62}$/.test(n),
    )
  )
    throw new Error("Choose 1–50 explicit namespaces.");
  const customKinds = list(input.customKinds);
  if (
    customKinds.length > 20 ||
    customKinds.some(
      (k) =>
        typeof k !== "string" ||
        !/^[A-Za-z][A-Za-z0-9]{0,79}$/.test(k) ||
        /secret|configmap/i.test(k),
    )
  )
    throw new Error(
      "Choose bounded custom-resource kinds; secret/configuration payloads are excluded.",
    );
  return {
    clusterId: text(input.clusterId),
    environment: text(input.environment),
    namespaces: [...new Set(namespaces)],
    customKinds: [...new Set(customKinds)],
  };
}
export function normalizeKubernetes(input, scopeInput) {
  const scope = kubernetesScope(scopeInput);
  if (
    !input ||
    typeof input !== "object" ||
    !Array.isArray(input.items) ||
    input.items.length > 10000
  )
    throw new Error(
      "Supply a Kubernetes List of at most 10,000 selected resources.",
    );
  const observedAt = text(input.observedAt);
  if (
    !observedAt ||
    !Number.isFinite(Date.parse(observedAt)) ||
    Date.parse(observedAt) > Date.now() + 30000
  )
    throw new Error("Supply the actual collection time.");
  const failures = list(input.failures)
    .slice(0, 100)
    .map((f) => text(f, 200))
    .filter(Boolean);
  const resources = [];
  const seen = new Set();
  let omitted = 0;
  for (const item of input.items) {
    const kind = text(item?.kind),
      m = item?.metadata;
    if (
      !kind ||
      (!STANDARD.has(kind) && !scope.customKinds.includes(kind)) ||
      !scope.namespaces.includes(m?.namespace)
    ) {
      omitted++;
      continue;
    }
    if (!identity(m?.uid) || !identity(m?.name) || seen.has(m.uid)) {
      failures.push("A selected resource had a missing or duplicate UID.");
      continue;
    }
    seen.add(m.uid);
    const id = `k8s:${encodeURIComponent(scope.clusterId)}:${encodeURIComponent(m.uid)}`;
    const owners = list(m.ownerReferences)
      .slice(0, 10)
      .filter((o) => identity(o?.uid) && identity(o?.kind))
      .map((o) => ({
        uid: text(o.uid),
        kind: text(o.kind),
        controller: o.controller === true,
      }));
    const resource = {
      id,
      uid: text(m.uid),
      namespace: text(m.namespace),
      name: text(m.name),
      kind,
      apiVersion: text(item.apiVersion),
      owners,
    };
    if (kind === "Pod") {
      resource.phase = text(item.status?.phase);
      resource.containers = list(item.status?.containerStatuses)
        .slice(0, 100)
        .map((c) => ({
          name: text(c.name),
          image: text(c.image, 500),
          imageId: text(c.imageID, 1000),
          ready: c.ready === true,
          restarts: Number.isSafeInteger(c.restartCount)
            ? c.restartCount
            : null,
        }));
      resource.requestedImages = list(item.spec?.containers)
        .slice(0, 100)
        .map((c) => ({ name: text(c.name), image: text(c.image, 500) }));
    }
    if (
      ["Deployment", "StatefulSet", "DaemonSet", "ReplicaSet", "Job"].includes(
        kind,
      )
    ) {
      resource.requestedImages = list(item.spec?.template?.spec?.containers)
        .slice(0, 100)
        .map((c) => ({ name: text(c.name), image: text(c.image, 500) }));
      resource.readyReplicas = Number.isSafeInteger(item.status?.readyReplicas)
        ? item.status.readyReplicas
        : null;
    }
    if (
      [
        "Kustomization",
        "HelmRelease",
        "GitRepository",
        "OCIRepository",
      ].includes(kind)
    ) {
      resource.reconciliation = {
        lastAppliedRevision: text(item.status?.lastAppliedRevision),
        artifactRevision: text(item.status?.artifact?.revision),
        observedGeneration: Number.isSafeInteger(
          item.status?.observedGeneration,
        )
          ? item.status.observedGeneration
          : null,
        conditions: list(item.status?.conditions)
          .slice(0, 20)
          .map((c) => ({
            type: text(c.type),
            status: text(c.status),
            reason: text(c.reason),
            observedGeneration: Number.isSafeInteger(c.observedGeneration)
              ? c.observedGeneration
              : null,
          })),
      };
    }
    resources.push(resource);
  }
  return {
    version: 1,
    scope,
    observedAt,
    resources,
    failures,
    omitted,
    coverage:
      failures.length || input.complete !== true
        ? "limited"
        : "selected_resources",
    limitations: [
      "Cluster identity and collection completeness are asserted by the collector operator; this is not independent attestation.",
      "Only the selected namespaces and kinds were collected. API versions are not operator versions.",
      "Flux reconciliation does not establish every pod's running image. Owner references are management links, not runtime traffic.",
      ...(omitted
        ? [`${omitted} out-of-scope or unsupported resources were omitted.`]
        : []),
    ],
  };
}

/** Exact image evidence only. An unreachable/empty environment cannot make migration complete. */
export function migrationAssessment(reports, expectedImage, targets) {
  const digest = (v) =>
    typeof v === "string"
      ? (v.match(/(?:^|@)(sha256:[a-f0-9]{64})$/i)?.[1]?.toLowerCase() ?? null)
      : null;
  const expected = digest(expectedImage);
  if (
    !expected ||
    !Array.isArray(targets) ||
    !targets.length ||
    targets.some(
      (t) =>
        !identity(t?.clusterId) ||
        !identity(t?.environment) ||
        !identity(t?.uid) ||
        !identity(t?.container),
    )
  )
    throw new Error(
      "Choose an immutable image digest and explicit cluster, environment, workload UID and container targets.",
    );
  const states = targets.map((target) => {
    const selected = reports.filter(
      (r) =>
        r.scope.environment === target.environment &&
        r.scope.clusterId === target.clusterId,
    );
    // A UID, never a similar name, anchors the transitive controller chain.
    const resources = selected.flatMap((r) => r.resources),
      owned = new Set([target.uid]);
    for (let i = 0; i < resources.length; i++) {
      const previous = owned.size;
      for (const r of resources)
        if (r.owners.some((o) => o.controller && owned.has(o.uid)))
          owned.add(r.uid);
      if (owned.size === previous) break;
    }
    const pods = resources.filter((n) => n.kind === "Pod" && owned.has(n.uid));
    const containers = pods.flatMap((p) =>
      list(p.containers)
        .filter((c) => c.name === target.container)
        .map((c) => ({ pod: p.id, namespace: p.namespace, ...c })),
    );
    const unknown =
      selected.length !== 1 ||
      selected.some(
        (r) =>
          r.failures.length ||
          r.coverage !== "selected_resources" ||
          !Number.isFinite(Date.parse(r.observedAt)) ||
          Date.now() - Date.parse(r.observedAt) > 15 * 60000,
      ) ||
      !resources.some((r) => r.uid === target.uid) ||
      !pods.length ||
      pods.some(
        (p) => !list(p.containers).some((c) => c.name === target.container),
      ) ||
      containers.some((c) => !digest(c.imageId));
    const remaining = containers.filter(
      (c) => digest(c.imageId) && digest(c.imageId) !== expected,
    );
    const matching = containers.filter((c) => digest(c.imageId) === expected);
    return {
      ...target,
      state: unknown
        ? "unknown"
        : remaining.length
          ? "remaining"
          : containers.some((c) => !c.ready)
            ? "pending"
            : "observed_target",
      matching,
      remaining,
    };
  });
  return {
    expectedImage,
    states,
    complete: states.every((s) => s.state === "observed_target"),
    limitations: [
      "Applies only to the supplied workload/container scope and observation window. Does not prove application compatibility or absence of other consumers.",
    ],
  };
}
