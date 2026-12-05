import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { tempDir, cleanup } from "./helpers";
import { saveSnapshot, latestSnapshot } from "../src/store";
import { runObserve } from "../src/commands/observe";
import { localContext } from "../src/context";
import { runTool } from "@/lib/agent/tools";
import { emptyGraph } from "@/lib/graph/merge";
import { HOSTED_LIMITS } from "@/lib/scanner/paths";
test("offline observations retain partial evidence, reject older imports and expose current migration context", async (t) => {
  const data = tempDir();
  t.after(() => cleanup(data));
  const scope = { clusterId: "one", environment: "east", namespaces: ["apps"] },
    at = Date.now() - 10_000,
    digest = "sha256:" + "a".repeat(64);
  saveSnapshot(data, {
    version: 1,
    at: new Date(at - 1000).toISOString(),
    cli: "test",
    name: "pilot",
    limits: HOSTED_LIMITS,
    repos: [],
    graph: emptyGraph(),
  });
  const scopeFile = join(data, "scope.json"),
    inputFile = join(data, "input.json");
  writeFileSync(scopeFile, JSON.stringify(scope));
  const pod = {
    kind: "Pod",
    metadata: { uid: "pod", name: "operator", namespace: "apps" },
    status: {
      containerStatuses: [{ name: "operator", imageID: digest, ready: true }],
    },
  };
  const imported = (items: unknown[], complete: boolean, time: number) => {
    writeFileSync(
      inputFile,
      JSON.stringify({
        items,
        complete,
        observedAt: new Date(time).toISOString(),
      }),
    );
    return runObserve([
      "--data-dir",
      data,
      "--graph",
      "pilot",
      "--scope",
      scopeFile,
      "--input",
      inputFile,
    ]);
  };
  imported([pod], true, at);
  const ctx = await localContext(data, "pilot")(),
    result = (
      await runTool(ctx, "change_reports", {
        expectedImage: digest,
        targets: [
          {
            clusterId: "one",
            environment: "east",
            uid: "pod",
            container: "operator",
          },
        ],
      })
    ).result as { complete: boolean };
  assert.equal(result.complete, true);
  imported([], false, at + 1000);
  assert.equal(latestSnapshot(data, "pilot")!.graph.nodes.length, 1);
  assert.throws(() => imported([], true, at), /older/);
  imported([], true, at + 2000);
  assert.equal(latestSnapshot(data, "pilot")!.graph.nodes.length, 0);
});
