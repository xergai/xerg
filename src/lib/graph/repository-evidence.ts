import type { RepoMeta } from "./types";
import { MAX_SOURCE_FILES } from "../scanner/paths";

/** Describes saved scanner observations, not an attestation or a freshness policy result. */
export function repositoryEvidence(repo: RepoMeta) {
  const timestamp = (value?: string) => value && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;
  const count = (value?: number) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
  const observedAt = timestamp(repo.observedAt);
  const completed = timestamp(repo.scanCompletedAt);
  const scanCompletedAt = observedAt && completed && completed >= observedAt ? completed : null;
  const commit = repo.commit && /^[a-f0-9]{40}$/i.test(repo.commit) ? repo.commit : null;
  const selected = count(repo.filesSelected);
  const configRead = count(repo.filesScanned);
  const sourceRead = count(repo.sourceFilesRead);
  const unavailable = count(repo.filesUnavailable);
  const limitations: string[] = [];
  if (repo.sourceSkipped) limitations.push("Source reading was off; dependencies may be missing.");
  else if (repo.sourceLimited || (!repo.checkout && (repo.sourceFiles ?? 0) > MAX_SOURCE_FILES)) limitations.push("Source reading was limited; dependencies may be missing.");
  if (repo.truncated) limitations.push("The repository listing or file selection was truncated.");
  if (repo.leftOut?.length) limitations.push(`${repo.leftOut.length} folders were excluded.`);
  if (unavailable) limitations.push(`${unavailable} selected files could not be read; dependencies may be missing.`);
  if (repo.checkout) limitations.push("Read from a working checkout; this is not an immutable GitHub snapshot.");
  const read = configRead !== null && sourceRead !== null ? configRead + sourceRead : null;
  if (selected !== null && read !== null && read < selected && !repo.sourceLimited && !unavailable) limitations.push("Some selected files were not read.");
  return {
    repo: repo.fullName,
    source: repo.checkout ? "checkout" : "github",
    revision: commit,
    ref: repo.branch ?? repo.defaultBranch,
    observedAt,
    scanCompletedAt,
    // Never substitute generatedAt, updatedAt or a connection's creation date here.
    observationTime: observedAt && scanCompletedAt ? "recorded" : "unknown",
    deployment: "not_verified",
    freshness: "not_assessed",
    coverage: limitations.length ? "limited" : selected !== null && read === selected && unavailable === 0 ? "selected_files_read" : "unknown",
    files: { selected, read, unavailable },
    limitations,
  };
}

export const REPOSITORY_EVIDENCE_NOTE = "Repository snapshots are not verified production deployments. Observation times do not establish freshness; graph saves do not recheck sources. Coverage describes selected files, not all dependencies.";
