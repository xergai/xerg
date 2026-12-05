import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { Graph } from "@/lib/graph/types";
import type { ReadLimits } from "@/lib/scanner/paths";

/**
 * The data folder: everything Xerg keeps, outside the checkouts it reads. ~/.xerg by default, or
 * XERG_HOME, or --data-dir. Each graph is a folder of snapshots, one per run of `xerg scan`:
 *
 *   ~/.xerg/graphs/<name>/snapshots/2026-10-27T20-15-03.120Z.json
 *
 * A snapshot holds the graph and, apart from it, where each repo was read from and at which commit.
 * Folders are made private (700) and files 600. History retains all same-day states for 180 days,
 * and keeps the last 20 runs even if older, with their original collection timestamps.
 */

export const KEEP_RUNS = 20;
export const KEEP_DAYS = 180;

export interface SnapshotRepo {
  /** The repo's name on the graph. */
  name: string;
  /** Where its checkout is on this machine. Kept here only, never on the graph or in an export. */
  path: string;
  commit?: string;
  branch?: string;
  dirty?: boolean;
}

export interface Snapshot {
  observationIdentities?:Record<string,string[]>;
  observations?:import("../../observer/kubernetes.mjs").KubernetesReport[];
  version: 1;
  at: string;
  cli: string;
  /** The graph's name: its folder. */
  name: string;
  limits: ReadLimits;
  repos: SnapshotRepo[];
  graph: Graph;
}

export class StoreError extends Error {}

/** --data-dir, else XERG_HOME, else ~/.xerg. */
export function dataDir(flag?: string): string {
  return resolve(flag || process.env.XERG_HOME || join(homedir(), ".xerg"));
}

/** A graph's name as its folder: lowercase letters, digits, dots, dashes and underscores. */
export function graphName(raw: string): string {
  const name = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[-.]+|-+$/g, "")
    .slice(0, 64);
  if (!name) throw new StoreError(`"${raw}" can't be a graph's name. Use letters, digits, dots and dashes.`);
  return name;
}

/** The folder graphs were kept in before they were called graphs. */
const OLD_DIR = "maps";

/**
 * Where graphs are kept: <data>/graphs. A data folder from before keeps them in <data>/maps: the
 * first run moves them here, a graph at a time, never over one that is already here.
 */
function graphsDir(data: string): string {
  const dir = join(data, "graphs");
  const old = join(data, OLD_DIR);
  if (!existsSync(old)) return dir;
  try {
    if (!existsSync(dir)) renameSync(old, dir);
    else {
      for (const name of readdirSync(old)) if (!existsSync(join(dir, name))) renameSync(join(old, name), join(dir, name));
      if (!readdirSync(old).length) rmdirSync(old);
    }
  } catch (err) {
    throw new StoreError(`Couldn't move the graphs in ${old} to ${dir}: ${(err as Error).message}. Move that folder yourself, then run this again.`);
  }
  return dir;
}
const snapshotsDir = (data: string, name: string) => join(graphsDir(data), name, "snapshots");
const fileFor = (at: string) => `${at.replace(/:/g, "-")}.json`;

function privateDir(dir: string) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    chmodSync(dir, 0o700);
  } catch {
    // Windows: the user profile's own permissions apply
  }
}

/** Writes a file whole or not at all: a temporary file beside it, renamed into place. */
function writeAtomic(file: string, text: string) {
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, text, { mode: 0o600 });
  renameSync(tmp, file);
}

/** Saves a run, then prunes the graph's history. Returns the snapshot's file. */
export function saveSnapshot(data: string, snap: Snapshot): string {
  privateDir(data);
  privateDir(graphsDir(data));
  privateDir(join(graphsDir(data), snap.name));
  const dir = snapshotsDir(data, snap.name);
  privateDir(dir);
  const file = join(dir, fileFor(snap.at));
  writeAtomic(file, `${JSON.stringify(snap)}\n`);
  prune(data, snap.name, new Date(snap.at));
  return file;
}

/** A graph's snapshot files, oldest first. */
export function snapshotFiles(data: string, name: string): string[] {
  const dir = snapshotsDir(data, name);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => /^\d{4}-\d{2}-\d{2}T[\d-]+(\.\d+)?Z\.json$/.test(f))
    .sort()
    .map((f) => join(dir, f));
}

export function readSnapshot(file: string): Snapshot {
  let read: (Snapshot & { map?: string }) | null;
  try {
    read = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    throw new StoreError(`Couldn't read ${file}. Scan again with xerg scan, or delete it.`);
  }
  if (read?.version !== 1 || !read.graph || !Array.isArray(read.graph.nodes)) throw new StoreError(`${file} isn't a Xerg snapshot this version can read.`);
  // A snapshot saved before graphs were called graphs holds its name as "map".
  const { map: old, ...snap } = read;
  return { ...snap, name: snap.name ?? old ?? "" };
}

export function latestSnapshot(data: string, name: string): Snapshot | null {
  const files = snapshotFiles(data, name);
  return files.length ? readSnapshot(files[files.length - 1]) : null;
}

export interface GraphSummary {
  name: string;
  at: string;
  repos: SnapshotRepo[];
  snapshots: number;
}

/** Every graph, newest first. */
export function listGraphs(data: string): GraphSummary[] {
  if (!existsSync(graphsDir(data))) return [];
  const out: GraphSummary[] = [];
  for (const name of readdirSync(graphsDir(data))) {
    const files = snapshotFiles(data, name);
    if (!files.length) continue;
    try {
      const snap = readSnapshot(files[files.length - 1]);
      out.push({ name, at: snap.at, repos: snap.repos, snapshots: files.length });
    } catch {
      // an unreadable snapshot: the graph is skipped, and readSnapshot says so when it's asked for
    }
  }
  return out.sort((a, b) => b.at.localeCompare(a.at));
}

/** Preserve every recorded state for KEEP_DAYS, including multiple changes on one day. */
export function prune(data: string, name: string, now = new Date()) {
  const files = snapshotFiles(data, name);
  const keep = new Set(files.slice(-KEEP_RUNS));
  const oldest = new Date(now.getTime() - KEEP_DAYS * 86_400_000).toISOString();
  for (const f of files) {
    const at = atOf(f);
    if (at >= oldest) keep.add(f);
  }
  for (const f of files) if (!keep.has(f)) rmSync(f, { force: true });
}

/** The time a snapshot file was taken, from its name. */
export function atOf(file: string): string {
  const name = file.split(/[\\/]/).pop()!.replace(/\.json$/, "");
  return name.replace(/^(\d{4}-\d{2}-\d{2}T\d{2})-(\d{2})-(\d{2})/, "$1:$2:$3");
}

/** Deletes one graph and its history. */
export function forgetGraph(data: string, name: string): boolean {
  const dir = join(graphsDir(data), name);
  if (!existsSync(dir)) return false;
  rmSync(dir, { recursive: true, force: true });
  return true;
}

/** Deletes the whole data folder. Refuses anything that doesn't look like one. */
export function forgetAll(data: string): boolean {
  if (!existsSync(data)) return false;
  const entries = readdirSync(data);
  if (entries.some((e) => !["graphs", OLD_DIR, "credentials.json", "clones"].includes(e)))
    throw new StoreError(`${data} has files Xerg didn't make in it, so it wasn't deleted. Delete it yourself if it's Xerg's.`);
  rmSync(data, { recursive: true, force: true });
  return true;
}
