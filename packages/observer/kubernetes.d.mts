export interface KubernetesScope {
  clusterId: string;
  environment: string;
  namespaces: string[];
  customKinds?: string[];
}
export interface KubernetesResource {
  id: string;
  uid: string;
  namespace: string;
  name: string;
  kind: string;
  apiVersion: string | null;
  owners: { uid: string; kind: string; controller: boolean }[];
  phase?: string | null;
  containers?: {
    name: string | null;
    image: string | null;
    imageId: string | null;
    ready: boolean;
    restarts: number | null;
  }[];
  requestedImages?: { name: string | null; image: string | null }[];
  readyReplicas?: number | null;
  reconciliation?: {
    lastAppliedRevision: string | null;
    artifactRevision: string | null;
    observedGeneration: number | null;
    conditions: {
      type: string | null;
      status: string | null;
      reason: string | null;
      observedGeneration: number | null;
    }[];
  };
}
export interface KubernetesReport {
  version: 1;
  scope: KubernetesScope;
  observedAt: string;
  resources: KubernetesResource[];
  failures: string[];
  omitted: number;
  coverage: "limited" | "selected_resources";
  limitations: string[];
}
export function kubernetesScope(input: unknown): KubernetesScope;
export function normalizeKubernetes(
  input: unknown,
  scope: unknown,
): KubernetesReport;
export interface MigrationTarget {
  clusterId: string;
  environment: string;
  uid: string;
  container: string;
}
export function migrationAssessment(
  reports: KubernetesReport[],
  expectedImage: string,
  targets: MigrationTarget[],
): {
  expectedImage: string;
  states: (MigrationTarget & {
    state: string;
    matching: (NonNullable<KubernetesResource["containers"]>[number] & {
      pod: string;
      namespace: string;
    })[];
    remaining: (NonNullable<KubernetesResource["containers"]>[number] & {
      pod: string;
      namespace: string;
    })[];
  })[];
  complete: boolean;
  limitations: string[];
};
