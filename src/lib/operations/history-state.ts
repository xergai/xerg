import { canonical, factKey, type Fact } from "./model";
export interface RecordedSourceState {
  source: string;
  sourceVersion?: number;
  repo: string;
  environment: string;
  observedAt: string;
  recordedAt: string;
  observationId: string;
  coverage: string;
  limitations: string[];
  facts: Fact[];
  totalFacts: number;
  error?: string;
  supportingDetailAvailable?: boolean;
}
/** A missing scope on either side is unknown, never a fabricated introduction/removal. */
export function compareStates(
  before: RecordedSourceState[],
  after: RecordedSourceState[],
) {
  const changes: {
      source: string;
      subject: string;
      predicate: string;
      before?: Fact;
      after?: Fact;
    }[] = [],
    unknownScopes: string[] = [];
  for (const source of new Set([...before, ...after].map((s) => s.source))) {
    const a = before.find((s) => s.source === source),
      b = after.find((s) => s.source === source);
    if (
      !a ||
      !b ||
      a.sourceVersion !== b.sourceVersion ||
      a.totalFacts > a.facts.length ||
      b.totalFacts > b.facts.length ||
      a.error ||
      b.error ||
      a.coverage === "limited" ||
      b.coverage === "limited"
    ) {
      unknownScopes.push(source);
      continue;
    }
    const old = new Map(a.facts.map((f) => [factKey(f), f])),
      next = new Map(b.facts.map((f) => [factKey(f), f]));
    for (const key of new Set([...old.keys(), ...next.keys()])) {
      const x = old.get(key),
        y = next.get(key);
      if (canonical(x?.value) !== canonical(y?.value)) {
        const f = y ?? x!;
        changes.push({
          source,
          subject: f.subject,
          predicate: f.predicate,
          before: x,
          after: y,
        });
      }
    }
  }
  return {
    changes: changes.slice(0, 250),
    totalChanges: changes.length,
    unknownScopes,
    limitations: [
      "Comparison concerns recorded evidence, not all production state. Missing, limited or truncated source states are not compared as complete inventories.",
    ],
  };
}
