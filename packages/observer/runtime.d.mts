import type { Audience } from "./model.mjs";
export interface RuntimeDefinition {
  kind: "runtime"; capability: string; owner: string; repo: string; environment: string;
  mode: "own_product"; deploymentSourceId: string; audience: Audience;
  windowSeconds: number; maxRecords: number; services: string[];
  contracts: { id: string; url: string; openApiUrl: string; openApiPath: string; expectedStatus: number; consumerSchema: Record<string, unknown> }[];
  webhooks: string[]; resources: { address: string; type: string; cloudId: string }[];
}
type Source = { contentHash: string; observedAt: string } | null;
export interface RuntimeReport {
  definitionDigest: string; artifact: string; audience: Audience; startedAt: string; completedAt: string;
  bytesRead: number; recordsExamined: number; durationMs: number;
  telemetry: { state: "observed" | "unavailable"; sampling: "sampled" | "unknown"; source: Source; excluded: number;
    relationships: { service: string | null; peer: string | null; environment: string | null; version: string | null; observedAt: string; kind: "observed" }[] };
  contracts: { id: string; state: "observed" | "unavailable"; status: number | null; producerSupported: boolean | null; consumerSupported: boolean | null; schemaHash: string | null; responseHash: string | null }[];
  webhooks: { id: string; configured: boolean | null; deliveryIdHash: string | null; httpStatus: number | null; processing: "unknown" | "failed" | "succeeded"; configurationSource: Source; deliverySource: Source; processingSource: Source }[];
  infrastructure: { address: string; type: string; cloudId: string; declared: boolean | null; observed: boolean | null; declaredSource: Source; observedSource: Source }[];
}
export interface RuntimeFinding {
  key: string; capability: string; audience: Audience; surface: "runtime" | "contract" | "webhook" | "infrastructure"; entity: string;
  classification: "unavailable" | "contradicted"; expected: unknown; observed: unknown; severity: "high" | "medium"; owner: string;
  artifact: string; definitionDigest: string; observedAt: string; evidence: unknown;
}
export function runtimeDefinition(input: unknown): RuntimeDefinition;
export function runtimeReport(input: unknown, definition: RuntimeDefinition, now?: number): RuntimeReport;
export function assessRuntime(definition: RuntimeDefinition, report: RuntimeReport): { supported: boolean; findings: RuntimeFinding[]; limitations: string[] };
export function hash(value: unknown): string;
