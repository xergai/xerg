import { MAX_CHART_FILES, MAX_CHART_FILES_PER_REPO } from "../scanner/paths";
import type { Graph, NameSource, RepoMeta } from "./types";

/**
 * What an answer that lists uses or dependents rests on, said before the list: which kinds of file
 * names were taken from, how many source files were read, and whether the list can be incomplete.
 * A count reads as complete unless something says otherwise first.
 */
export interface Basis {
  /** One plain statement: "Yes" with the reasons that apply, or "Unlikely" when everything was read. */
  canBeIncomplete: string;
  /** The kinds of file names were taken from, with how many files of each had names in them. */
  namesTakenFrom: string;
  /** Source files read, of those in the repos Xerg could read. */
  sourceFilesRead: string;
}

const ORDER: NameSource[] = ["example env files", "env schema files", "source files", "Dockerfiles", "Compose files", "Kubernetes and Helm files", "CI workflows", "build and deploy configs"];

const n = (x: number) => x.toLocaleString("en-US");
const repos = (x: number) => (x === 1 ? "1 repo" : `${n(x)} repos`);

/** What the lists drawn from these repos rest on. `only` narrows it to some of the graph's repos. */
export function answerBasis(graph: Graph, only?: readonly string[]): Basis {
  const metas: RepoMeta[] = only ? graph.repos.filter((r) => only.includes(r.fullName)) : graph.repos;
  if (!metas.length) return { canBeIncomplete: "Yes: no repo has been scanned here yet.", namesTakenFrom: "nothing yet", sourceFilesRead: "0 of 0" };

  const from = new Map<NameSource, number>();
  for (const r of metas) for (const [kind, count] of Object.entries(r.namesFrom ?? {})) from.set(kind as NameSource, (from.get(kind as NameSource) ?? 0) + (count ?? 0));
  const kinds = ORDER.filter((k) => from.get(k)).map((k) => `${k} (${n(from.get(k)!)})`);

  // Read and readable, where the scan recorded both.
  const counted = metas.filter((r) => r.sourceSkipped || typeof r.sourceFilesRead === "number");
  const read = counted.reduce((sum, r) => sum + (r.sourceSkipped ? 0 : (r.sourceFilesRead ?? 0)), 0);
  const total = counted.reduce((sum, r) => sum + Math.max(r.sourceFiles ?? 0, r.sourceSkipped ? 0 : (r.sourceFilesRead ?? 0)), 0);
  const uncounted = metas.length - counted.length;

  const old = metas.filter((r) => !r.namesFrom).length;
  const skipped = metas.filter((r) => r.sourceSkipped).length;
  const cut = metas.filter((r) => r.truncated).length;
  const unavailable = metas.reduce((sum, r) => sum + (r.filesUnavailable ?? 0), 0);
  const leftOut = metas.filter((r) => r.leftOut?.length).length;
  const unread = metas.reduce((sum, r) => sum + (r.envFilesNotRead ?? 0), 0);
  const charts = metas.reduce((sum, r) => sum + (r.chartFilesLeftOut ?? 0), 0);

  const why: string[] = [];
  if (old) why.push(`${old === metas.length ? (metas.length === 1 ? "this repo was" : "these repos were") : `${repos(old)} of ${n(metas.length)} were`} last scanned before Xerg took names from source files and deploy files, so ${old === 1 && metas.length === 1 ? "its" : "their"} names come from example env files and CI only: scan again`);
  if (skipped) why.push(`source reading is off for ${repos(skipped)}, so nothing in code was read there`);
  if (read < total) why.push(`${n(read)} of ${n(total)} source files were read, so a variable or service used only in a file that wasn't read is missing`);
  if (uncounted && !old) why.push(`${repos(uncounted)} did not record how many source files were read`);
  if (cut) why.push(`the file list was cut short in ${repos(cut)}`);
  if (unavailable) why.push(`${n(unavailable)} selected ${unavailable === 1 ? "file" : "files"} could not be read`);
  if (leftOut) why.push(`folders left out in setup were not read in ${repos(leftOut)}`);
  if (charts) why.push(`${n(charts)} Helm chart ${charts === 1 ? "file was" : "files were"} left out (Xerg reads ${MAX_CHART_FILES} per chart and ${MAX_CHART_FILES_PER_REPO} per repo, within its config-file limit)`);
  if (unread) why.push(`${n(unread)} committed env ${unread === 1 ? "file that isn't an example was" : "files that aren't examples were"} not read (Xerg never reads them)`);

  const always = "Names set only outside the repos (a host's dashboard, a secret store) or built at run time never show.";
  const sentence = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
  return {
    canBeIncomplete: why.length ? `Yes. ${why.map(sentence).join(". ")}. ${always}` : `Unlikely from what is in the repos: every source file Xerg could read was read. ${always}`,
    namesTakenFrom: kinds.length ? kinds.join(", ") : old ? "example env files and CI workflows (kinds not recorded by this scan)" : "no file had env variable names in it",
    sourceFilesRead: `${n(read)} of ${n(total)}${uncounted ? `, in the ${repos(counted.length)} that recorded it` : ""}`,
  };
}
