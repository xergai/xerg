import { statSync } from "node:fs";
import { relative, resolve, isAbsolute } from "node:path";
import { normalize } from "@/lib/agent/normalize";
import { resolve as resolveNode, type AgentContext } from "@/lib/agent/tools";
import { compact, KEEP_DAYS, type Snapshot as Compact } from "@/lib/graph/history";
import { emptyGraph } from "@/lib/graph/merge";
import { atOf, listGraphs, readSnapshot, snapshotFiles, StoreError } from "./store";
import {localHistory,localHistoricalState} from "./history";

/**
 * What the agent tools read for a local graph: the newest snapshot, `normalize()`d as the app does a
 * saved graph, with history (what_changed) from the graph's earlier snapshots instead of Postgres.
 * No connections: everything on a local graph comes from code.
 */

export const LOCAL_HINTS = {
  empty: "Nothing is scanned yet. Run xerg scan in a checkout, or a folder of them, first.",
  howToConnect: "Connect it in Xerg's hosted app (app.xerg.ai) to see it live; local repository and explicitly imported evidence are available without an account.",
};

/** Which graph to serve: the one asked for, else the newest that holds the repo `cwd` is in, else the newest. */
export function pickGraph(data: string, opts: { graph?: string; cwd?: string } = {}): string | null {
  const graphs = listGraphs(data);
  if (opts.graph) {
    if (!graphs.some((g) => g.name === opts.graph)) throw new StoreError(`There's no graph called ${opts.graph}. xerg graphs lists them.`);
    return opts.graph;
  }
  if (opts.cwd) {
    const here = resolve(opts.cwd);
    const inside = (root: string) => {
      const rel = relative(resolve(root), here);
      return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
    };
    const holding = graphs.find((g) => g.repos.some((r) => inside(r.path)));
    if (holding) return holding.name;
  }
  return graphs[0]?.name ?? null;
}

/** The tools' context for one graph, by its name, read fresh whenever its newest snapshot changes. */
export function localContext(data: string, name: string | null): () => Promise<AgentContext> {
  let cached: { file: string; mtime: number; ctx: AgentContext } | null = null;
  const compacts = new Map<string, Compact>();
  const compactOf = (file: string) => {
    if (!compacts.has(file)) {
      const snap = readSnapshot(file);
      compacts.set(file, compact(snap.graph, snap.at));
    }
    return compacts.get(file)!;
  };
  const within = (file: string) => atOf(file) >= new Date(Date.now() - KEEP_DAYS * 86_400_000).toISOString();

  return async () => {
    const files = name ? snapshotFiles(data, name) : [];
    const latest = files[files.length - 1];
    if (!name || !latest) {
      return {
        workspace: { id: "local", name: name ?? "local" },
        graph: emptyGraph(),
        updatedAt: null,
        updatedBy: null,
        connections: [],
        snapshotBefore: async () => null,
        historyStart: async () => null,
        historyDays: KEEP_DAYS,
        historyNote: null,
        hints: LOCAL_HINTS,
      };
    }
    const mtime = statSync(latest).mtimeMs;
    if (cached && cached.file === latest && cached.mtime === mtime) return cached.ctx;
    const snap = readSnapshot(latest);
    const graph = normalize(snap.graph);
    // History is kept by node id. A node asked for by name is looked up on the graph first, as the
    // other tools do, so a name doesn't read as "no history".
    const idOf = (ref: string) => {
      const found = resolveNode(graph, ref);
      return "node" in found ? found.node.id : ref;
    };
    const ctx: AgentContext = {
      productionSources:async()=> (snap.observations??[]).map((report,index)=>({id:`local-kubernetes:${index}`,config:{kind:"kubernetes",repo:snap.repos[0]?.name??"local/checkout",environment:report.scope.environment,kubernetesScope:report.scope},policy:{intervalSeconds:900,maxAgeSeconds:900,hourlyBudget:4},version:1,enabled:true,lastAttemptAt:report.observedAt,lastSuccessAt:report.observedAt,error:report.failures.length?"Collection was incomplete":null,observationId:`${snap.at}:${index}`,pending:false,observation:{kind:"kubernetes",repo:snap.repos[0]?.name??"local/checkout",environment:report.scope.environment,observedAt:report.observedAt,completedAt:snap.at,revision:null,coverage:report.coverage,limitations:report.limitations,kubernetes:report}})),
      changeHistory:async query=>localHistory(data,name,query.node?{...query,node:idOf(query.node)}:query),
      historicalState:async query=>localHistoricalState(data,name,query.node?{...query,node:idOf(query.node)}:query),
      workspace: { id: `local:${name}`, name },
      graph,
      updatedAt: snap.at,
      updatedBy: "xerg scan",
      connections: [],
      // The newest earlier state: before `before`, or without it, from an earlier UTC day than today.
      snapshotBefore: async (before) => {
        const today = new Date().toISOString().slice(0, 10);
        const candidates = files.filter(within).filter((f) => (before ? atOf(f) <= before.toISOString() : atOf(f).slice(0, 10) < today));
        const pick = candidates[candidates.length - 1];
        return pick ? compactOf(pick) : null;
      },
      historyStart: async () => {
        const first = files.find(within);
        return first ? atOf(first) : null;
      },
      historyDays: KEEP_DAYS,
      historyNote: null,
      hints: LOCAL_HINTS,
    };
    cached = { file: latest, mtime, ctx };
    return ctx;
  };
}
