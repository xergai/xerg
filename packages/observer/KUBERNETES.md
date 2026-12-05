# Restricted Kubernetes / Flux collection

Use a Kubernetes identity with **get/list only** for the namespaces and resource kinds you permit. Do not grant Secret access. The collector reads workload/controller identity, selected image/status metadata and Flux reconciliation status; it drops env values, ConfigMap/Secret contents and arbitrary custom-resource specs. It never runs apply, patch or delete.

Create a scope file:

```json
{"clusterId":"cluster-east","environment":"customer-east","namespaces":["apps"],"customKinds":["Database"]}
```

Cluster identity is supplied by the operator, not attested by Xerg. Custom kinds must be explicitly permitted. A kind that cannot be listed makes collection partial; incomplete pagination cannot prove absence. Flux's applied revision and a CR's API version do not establish the operator software version.

## Local or disconnected operation

From a checkout of this repository, with `xerg` installed:

```sh
node packages/observer/collect-kubernetes.mjs scope.json explicit-kubectl-context collection.json
xerg observe --scope scope.json --input collection.json --graph example
```

This collects from your selected Kubernetes context and writes a bounded local file. Import makes no network calls. You can schedule collection locally with cron or your existing scheduler and copy the file into a disconnected environment's review process. Preserve its original collection time. Older observations cannot replace newer ones. Complete matching scopes can record inventory absence; partial imports preserve previous resources. Neither proves that nobody uses a resource.

Local MCP can read imported evidence through `production_context` and compare explicit workload targets through `change_reports`, using `expectedImage` (an immutable sha256 digest) and `targets` with `clusterId`, `environment`, `uid`, and `container`. Missing, old or unreachable environments prevent migration completion. Runtime consumers require explicit evidence links; controller ownership is structural.
