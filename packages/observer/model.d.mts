export interface Audience { role: string; plan: string; flags: string; region: string }
export interface JourneyDefinition {
  kind: "journey"; capability: string; owner: string; repo: string; environment: string;
  mode: "own_product" | "authorized_third_party"; audience: Audience; deploymentSourceId: string | null;
  startUrl: string; expectedPath: string[]; candidatePaths: string[][];
  access?: "public";
  identityMarker: string | null; authenticationMarker: string | null; audienceMarkers: Record<keyof Audience, string | null>;
  docs: { url: string; revisionHeader: string };
  bot: { url: string; question: string; answerField: string } | null;
}
export type SurfaceEvidence = { state: "not_configured" } | { state: "unavailable"; reason: string } | {
  state: "observed"; paths: string[][];
  source: { url: string; contentHash: string; indexingRevision: string | null };
  screenshotHash?: string;
};
export interface JourneyReport {
  definitionDigest: string; artifact: string | null; audience: Audience;
  startedAt: string; completedAt: string; durationMs: number;
  ui: SurfaceEvidence; docs: SurfaceEvidence; bot: SurfaceEvidence;
}
export interface JourneyFinding {
  key: string; capability: string; audience: Audience; surface: "ui" | "docs" | "bot";
  classification: "unavailable" | "context_dependent" | "unsupported" | "contradicted";
  expected: unknown; observed: unknown; severity: "high" | "medium"; owner: string;
  artifact: string | null; definitionDigest: string; observedAt: string;
  evidence: { ui: SurfaceEvidence; docs: SurfaceEvidence; bot: SurfaceEvidence };
}
export function hash(value: unknown): string;
export function definition(value: unknown): JourneyDefinition;
export function report(value: unknown, config: JourneyDefinition, now?: number): JourneyReport;
export function assessJourney(config: JourneyDefinition, observation: JourneyReport): { findings: JourneyFinding[]; supported: boolean; limitations: string[] };
