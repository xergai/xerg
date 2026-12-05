// The data folder: graph names, saving and reading snapshots, history's retention, graphs kept in the
// folder an earlier version used, and nothing left half written.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, it } from "node:test";
import { emptyGraph } from "@/lib/graph/merge";
import { HOSTED_LIMITS } from "@/lib/scanner/paths";
import { KEEP_RUNS, atOf, dataDir, latestSnapshot, listGraphs, graphName, readSnapshot, saveSnapshot, snapshotFiles, StoreError, type Snapshot } from "../src/store";
import { cleanup, tempDir } from "./helpers";

const snap = (at: string, name = "acme"): Snapshot => ({ version: 1, at, cli: "test", name, limits: HOSTED_LIMITS, repos: [{ name: "acme/api", path: "/code/api" }], graph: { ...emptyGraph(), generatedAt: at } });

describe("store", () => {
  it("makes a graph's name safe to be a folder", () => {
    assert.equal(graphName("Acme Corp"), "acme-corp");
    assert.equal(graphName("../../etc"), "etc");
    assert.equal(graphName("client.v2_final"), "client.v2_final");
    assert.throws(() => graphName("///"), StoreError);
  });

  it("picks the data folder: --data-dir, then XERG_HOME, then ~/.xerg", () => {
    const was = process.env.XERG_HOME;
    process.env.XERG_HOME = "/tmp/from-env";
    assert.equal(dataDir("/tmp/from-flag"), resolve("/tmp/from-flag"));
    assert.ok(dataDir().endsWith("from-env"));
    delete process.env.XERG_HOME;
    assert.ok(/[\\/]\.xerg$/.test(dataDir()));
    if (was !== undefined) process.env.XERG_HOME = was;
  });

  it("saves, lists and reads snapshots; file names survive Windows", () => {
    const data = tempDir();
    const file = saveSnapshot(data, snap("2026-10-27T10:00:00.000Z"));
    assert.ok(!file.split(/[\\/]/).pop()!.includes(":"));
    assert.equal(atOf(file), "2026-10-27T10:00:00.000Z");
    saveSnapshot(data, snap("2026-10-27T11:00:00.000Z"));
    saveSnapshot(data, snap("2026-10-27T09:00:00.000Z", "other"));
    assert.equal(latestSnapshot(data, "acme")?.at, "2026-10-27T11:00:00.000Z");
    assert.deepEqual(listGraphs(data).map((g) => [g.name, g.snapshots]), [["acme", 2], ["other", 1]]);
    assert.ok(!readdirSync(join(data, "graphs", "acme", "snapshots")).some((f) => f.endsWith(".tmp")), "no temporary file is left");
    cleanup(data);
  });

  it("keeps every same-day state for 180 days and preserves recent runs", () => {
    const data = tempDir();
    const now = Date.parse("2026-10-28T12:00:00.000Z");
    // Three runs a day for 30 days, then two runs from 200 days ago.
    const ats: string[] = [];
    for (let d = 29; d >= 0; d--) for (const h of [9, 13, 17]) ats.push(new Date(now - d * 86_400_000 - (12 - h) * 3_600_000).toISOString());
    ats.unshift(new Date(now - 200 * 86_400_000).toISOString(), new Date(now - 200 * 86_400_000 + 3_600_000).toISOString());
    for (const at of ats) saveSnapshot(data, snap(at));
    const kept = snapshotFiles(data, "acme").map(atOf);
    const lastRuns = ats.slice(-KEEP_RUNS);
    for (const at of lastRuns) assert.ok(kept.includes(at), `keeps the run at ${at}`);
    const days = new Set(kept.map((a) => a.slice(0, 10)));
    assert.equal(days.size, 30, "one or more per day, for the 30 days");
    assert.ok(!kept.some((a) => a < new Date(now - 180 * 86_400_000).toISOString()), "nothing older than 180 days");
    assert.equal(kept.length,90,"all three same-day changes remain available");
    cleanup(data);
  });

  it("moves graphs kept in maps/ by a version before the first public one, and still reads them", () => {
    const data = tempDir();
    // A snapshot as it was saved then: in <data>/maps, with its name in "map".
    const { name, ...rest } = snap("2026-10-27T10:00:00.000Z");
    const before = (graph: string) => {
      const dir = join(data, "maps", graph, "snapshots");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "2026-10-27T10-00-00.000Z.json"), JSON.stringify({ ...rest, map: graph }));
    };
    before(name);
    assert.deepEqual(listGraphs(data).map((g) => g.name), ["acme"]);
    assert.ok(existsSync(join(data, "graphs", "acme", "snapshots")) && !existsSync(join(data, "maps")), "the folder is moved, not copied");
    const read = latestSnapshot(data, "acme")!;
    assert.equal(read.name, "acme");
    assert.ok(!("map" in read), "read under the name it has now");
    // A graph already in graphs/ is never replaced by one of the same name still in maps/.
    saveSnapshot(data, snap("2026-10-28T10:00:00.000Z"));
    before("acme");
    before("other");
    assert.deepEqual(listGraphs(data).map((g) => [g.name, g.snapshots]).sort(), [["acme", 2], ["other", 1]]);
    assert.ok(existsSync(join(data, "maps", "acme")) && !existsSync(join(data, "maps", "other")), "the one that would be replaced is left where it was");
    cleanup(data);
  });

  it("refuses a snapshot it can't read, saying what to do", () => {
    const data = tempDir();
    const file = saveSnapshot(data, snap("2026-10-27T10:00:00.000Z"));
    writeFileSync(file, "{ not json");
    assert.throws(() => readSnapshot(file), /Scan again with xerg scan/);
    cleanup(data);
  });
});
