"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { CATEGORY_LABELS, type Category, type Graph, type GraphNode } from "@/lib/graph/types";
import { projectGraph, type GraphScope } from "@/lib/graph/projection";
import { findMatches } from "@/lib/graph/find";
import { plural, nodeStatusLabel, summarize } from "@/lib/graph/view";
import { Segmented } from "./segmented";
import { accountCheckedAt, type DeploymentSeen, type NodeUse } from "@/lib/graph/node-details";
import type { WorkspaceRef } from "./connect-panel";
import { DetailPanel, type NodeToolsSlot } from "./detail-panel";
import { neighbourhood } from "./graph/drawing";
import { CATEGORY_PREFIX, GraphGrid, type ViewHandle } from "./graph/graph-grid";
import { LegendBar, type StatusFilter } from "./graph/legend";
import { GraphView } from "./graph-view";
import { Inventory } from "./inventory";
import { NodeIcon } from "./tool-logo";

/**
 * The graph's stage: the drawing fills it, with floating pieces round it. Top left, a panel (the
 * workspace's Repos panel, or by default the graph's name, counts, search and an example's line); top
 * right, the selection's details; bottom left, the controls (3D|2D in the organic view,
 * organic|grid|inventory, fit, legend, isolate) with the legend bar over them; bottom right, the zoom;
 * along the bottom, a hint.
 *
 * Three layouts: organic (the force-laid graph, by category; 3D turns, 2D is flat), grid (your code
 * in the middle and a box per category round it; always flat) and inventory (a list by section). The
 * layout and 3D|2D are remembered per device. In every layout a legend chip or a search picks
 * services out (the rest fade), and a selection fades the rest and shows its links.
 * Used for the team's own graph, the examples and the signed-out home page.
 */

export type Layout = "organic" | "grid" | "inventory";
type Mode = "3d" | "2d";
const LAYOUT_KEY = "xerg:graph-layout";
const MODE_KEY = "xerg:graph-mode";

function recall<T extends string>(key: string, allowed: readonly T[]): T | null {
  try {
    const v = window.localStorage.getItem(key);
    return v && (allowed as readonly string[]).includes(v) ? (v as T) : null;
  } catch {
    return null;
  }
}

function remember(key: string, value: string) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // per-device convenience only
  }
}

const isOutside = (n: GraphNode) => n.kind === "tool" || n.kind === "resource";

export function GraphStage({
  graph,
  selectedId,
  onSelect,
  title,
  freshness,
  meta,
  metaAction,
  readOnly = false,
  note,
  workspace,
  onConnected,
  onDisconnected,
  onRemove,
  onScanAgain,
  scanningRepo,
  empty,
  panel,
  query: givenQuery,
  hiddenRepos,
  initialScope = "repos",
  layout: givenLayout,
  scope: givenScope,
  onLayout,
  onScope,
  onViewChange,
  onAsk,
  deployments,
  onNodeUse,
  nodeTools,
}: {
  graph: Graph;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  /** Name shown first in the default panel. */
  title?: ReactNode;
  /** After the counts, e.g. "updated 17 min ago". */
  freshness?: ReactNode;
  /** An example's line under the top row, e.g. "uptime monitoring · owner/repo · scanned 2 h ago". */
  meta?: ReactNode;
  /** Right of that line, e.g. a "back to your graph →" link. */
  metaAction?: ReactNode;
  /** Examples and sample data: nothing to connect, nothing to scan again. */
  readOnly?: boolean;
  /** Shown at the top of the details panel. */
  note?: ReactNode;
  workspace?: WorkspaceRef | null;
  onConnected?: (vendor: string, fragment: Graph) => void;
  onDisconnected?: (vendor: string) => void;
  /** Takes a service added by hand, and never connected, off the graph. */
  onRemove?: (id: string) => void;
  /** Scans one repo again. */
  onScanAgain?: (fullName: string) => void;
  /** The repo being scanned again now, if one is. */
  scanningRepo?: string | null;
  /** Shown instead of the drawing when there's nothing in it. */
  empty?: ReactNode;
  /** The top-left panel, in place of the default one (name, counts, search, an example's line). */
  panel?: ReactNode;
  /** A search from outside (the workspace's top bar); the default panel's own field is left out. */
  query?: string;
  /** Repos hidden from the graph (node ids). */
  hiddenRepos?: ReadonlySet<string>;
  initialScope?: GraphScope;
  /** The layout to show, when something outside names one (in the app, the address). Left out, it's the one last picked on this device. */
  layout?: Layout;
  /** The scope to show, when something outside decides it. Left out, it starts at `initialScope`. */
  scope?: GraphScope;
  /** A layout was picked here. */
  onLayout?: (layout: Layout) => void;
  /** The scope showing changed here: picked, or switched to show a selected node. */
  onScope?: (scope: GraphScope) => void;
  /** Where the workspace's evidence sources saw repos deployed, for a node's details (the hosted app only). */
  deployments?: DeploymentSeen[];
  /** What was done in a node's details, by kind (the app counts it, with consent: trackNodeUse). */
  onNodeUse?: (use: NodeUse) => void;
  /** A node's history and tools, for its details (the hosted app only). */
  nodeTools?: NodeToolsSlot;
  /** Someone switched 3D|2D or the layout (the app counts it, with consent: trackGraphView). */
  onViewChange?: (mode: Mode, layout: Layout) => void;
  onAsk?: (node: GraphNode) => void;
}) {
  const [ownLayout, setOwnLayout] = useState<Layout>("organic");
  const layout = givenLayout ?? ownLayout;
  const setLayout = useCallback(
    (l: Layout) => {
      setOwnLayout(l);
      onLayout?.(l);
    },
    [onLayout],
  );
  const [mode, setMode] = useState<Mode>("3d");
  const [ownQuery, setOwnQuery] = useState("");
  const query = givenQuery ?? ownQuery;
  const [ownScope, setOwnScope] = useState<GraphScope>(initialScope);
  const scope = givenScope ?? ownScope;
  const setScope = useCallback(
    (s: GraphScope) => {
      setOwnScope(s);
      onScope?.(s);
    },
    [onScope],
  );
  const [filter, setFilter] = useState<StatusFilter | null>(null);
  const [legendOpen, setLegendOpen] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [isolated, setIsolated] = useState<string | null>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const controlsRef = useRef<HTMLDivElement>(null);
  const detailsRef = useRef<HTMLElement>(null);
  const handle = useRef<ViewHandle | null>(null);
  const [insets, setInsets] = useState<{ top: number; bottom: number; width: number } | null>(null);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- preferences live in the browser
    setOwnLayout(recall<Layout>(LAYOUT_KEY, ["organic", "grid", "inventory"]) ?? "organic");
    setMode(recall<Mode>(MODE_KEY, ["3d", "2d"]) ?? "3d");
  }, []);

  // The drawing sits between the top-left panel and what's at the bottom left (the controls, and the
  // status filters beside or over them), so neither covers it.
  useEffect(() => {
    const stage = stageRef.current;
    const panelBox = panelRef.current;
    const controls = controlsRef.current;
    if (!stage || !panelBox || !controls) return;
    const measure = () => {
      const s = stage.getBoundingClientRect();
      setInsets({
        top: Math.round(panelBox.getBoundingClientRect().bottom - s.top + 12),
        bottom: Math.round(s.bottom - controls.getBoundingClientRect().top + 10),
        width: Math.round(s.width),
      });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(stage);
    ro.observe(panelBox);
    ro.observe(controls);
    return () => ro.disconnect();
  }, [graph.nodes.length > 0]); // eslint-disable-line react-hooks/exhaustive-deps -- the controls exist once there's a graph

  // A different graph starts with nothing picked out.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reset when the graph itself changes
    setFilter(null);
    setOwnQuery("");
  }, [graph]);

  const visible = useMemo(() => projectGraph(graph, { scope, repos: graph.repos.filter(r => !hiddenRepos?.has(`repo:${r.fullName}`)).map(r => r.fullName), includeAccountContext: true }), [graph, hiddenRepos, scope]);
  const shown = useMemo(() => (isolated ? neighbourhood(visible, isolated) : visible), [visible, isolated]);
  const group = selectedId?.startsWith(CATEGORY_PREFIX) ? (selectedId.slice(CATEGORY_PREFIX.length) as Category) : null;
  const nodeId = group ? null : selectedId;
  const selected = nodeId ? (visible.nodes.find((n) => n.id === nodeId) ?? null) : null;

  // Explicit selection from Settings/Ask may refer to an account's node or a weak reference.
  const previousSelection = useRef<string | null>(null);
  useEffect(() => {
    const changed = previousSelection.current !== nodeId;
    previousSelection.current = nodeId;
    if (!nodeId || visible.nodes.some(n=>n.id===nodeId)) return;
    if (!changed) { onSelect(null); return; }
    const target=graph.nodes.find(n=>n.id===nodeId);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- follows an explicit external selection of a node
    if (target && projectGraph(graph,{scope:"accounts"}).nodes.some(n=>n.id===nodeId)) setScope("accounts");
    else if (target && projectGraph(graph,{scope:"references",repos:visible.repos.map(r=>r.fullName)}).nodes.some(n=>n.id===nodeId)) setScope("references");
    else onSelect(null);
  },[nodeId,visible,graph,onSelect,setScope]);

  // Isolated, and then the node is gone from the graph, or something not in view is selected (from
  // the details panel): show everything again.
  const lost = isolated !== null && (!visible.nodes.some((n) => n.id === isolated) || (nodeId !== null && !shown.nodes.some((n) => n.id === nodeId)));
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- follows the graph and the selection
    if (lost) setIsolated(null);
  }, [lost]);

  // I isolates the selected node (or shows everything again); Escape shows everything.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) return;
      if (e.metaKey || e.ctrlKey || e.altKey || layout !== "organic") return;
      if (e.key === "Escape" && isolated) setIsolated(null);
      else if ((e.key === "i" || e.key === "I") && nodeId) setIsolated((id) => (id === nodeId ? null : nodeId));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isolated, nodeId, layout]);

  const counts = useMemo(() => {
    const c: Record<StatusFilter, number> = { connected: 0, detected: 0, unrecognized: 0, mcp: 0 };
    for (const n of visible.nodes) if (isOutside(n)) c[n.mcp ? "mcp" : n.status]++;
    return c;
  }, [visible]);

  // What a search finds (services by name or group, apps, repos), and what the legend's chips pick out.
  const q = query.trim().toLowerCase();
  const searchHits = useMemo(() => (q ? new Set(visible.nodes.filter((n) => findMatches(n, q)).map((n) => n.id)) : null), [visible, q]);
  const highlight = useMemo(() => {
    const byStatus = filter ? new Set(visible.nodes.filter((n) => isOutside(n) && (filter === "mcp" ? !!n.mcp : !n.mcp && n.status === filter)).map((n) => n.id)) : null;
    if (searchHits && byStatus) return new Set([...searchHits].filter((id) => byStatus.has(id)));
    return searchHits ?? byStatus;
  }, [visible, filter, searchHits]);

  const pickLayout = (l: Layout) => {
    setLayout(l);
    remember(LAYOUT_KEY, l);
    setZoom(1);
    if (l === "inventory" && group) onSelect(null); // a category is a box in the grid and an area in the organic view
    if (l !== layout) onViewChange?.(mode, l);
  };
  const pickMode = (m: Mode) => {
    setMode(m);
    remember(MODE_KEY, m);
    setZoom(1);
    if (m !== mode) onViewChange?.(m, layout);
  };
  const onZoom = useCallback((k: number) => setZoom(k), []);

  const summary = summarize(visible);
  const countLine = [
    plural(summary.repos, "repo"),
    summary.apps > 0 ? plural(summary.apps, "app") : null,
    plural(summary.tools, "outside service"),
    summary.agents > 0 ? plural(summary.agents, "configured agent") : null,
    summary.mcpServers > 0 ? plural(summary.mcpServers, "MCP server") : null,
    summary.resources > 0 ? plural(summary.resources, "cloud resource") : null,
  ]
    .filter(Boolean)
    .join(" · ");
  const hasGraph = graph.nodes.length > 0;
  const drawn = hasGraph && layout !== "inventory";
  // On phones, while a details sheet is open the graph has only the top 40% of the screen: the panel
  // keeps just its top row there.
  const phoneHidden = selectedId ? "max-md:hidden" : "";
  const button =
    "h-[30px] rounded-[2px] border border-line bg-surface px-2 text-[11px] text-ink transition-colors duration-150 hover:border-ink-3 aria-pressed:border-ink-2 md:h-8 md:px-3 md:text-[12px]";
  const hint = q
    ? searchHits?.size
      ? plural(searchHits.size, "match", "matches")
      : "no matches"
    : selectedId
      ? ""
      : layout === "grid"
        ? "Click a group, app or service · drag to move"
        : layout === "organic"
          ? `Click a service, group, app or repo · drag to ${mode === "3d" ? "turn" : "move"}`
          : "";

  return (
    // On phones, while a details sheet is open, the stage moves above it (the sheet would cover it).
    <div
      ref={stageRef}
      className={`relative min-h-0 min-w-0 flex-1 overflow-hidden bg-ground ${selectedId ? "max-md:fixed max-md:inset-x-0 max-md:top-0 max-md:z-20 max-md:h-[40dvh]" : ""}`}
    >
      {!hasGraph ? (
        <div className="absolute inset-x-0 bottom-0 top-16 grid place-items-center p-6 text-center text-[12px] text-ink-2 md:top-24">
          {empty ?? "Nothing scanned yet."}
        </div>
      ) : !visible.nodes.length ? (
        <div className="absolute inset-0 grid place-items-center text-[12px] text-ink-2">{scope === "accounts" ? "No account inventory yet." : "No repositories selected."}</div>
      ) : layout === "grid" ? (
        <div className="absolute inset-0 animate-[fade-in_320ms_cubic-bezier(0.2,0,0.2,1)]">
          <GraphGrid
            graph={visible}
            selectedId={selectedId}
            onSelect={onSelect}
            highlight={highlight}
            handleRef={handle}
            onZoom={onZoom}
            coverRef={detailsRef}
            top={insets?.top ?? 72}
            bottom={insets?.bottom ?? 64}
          />
        </div>
      ) : (
        layout === "organic" && (
          <div className="absolute inset-0 animate-[fade-in_320ms_cubic-bezier(0.2,0,0.2,1)]">
            <GraphView
              graph={shown}
              mode={mode}
              selectedId={selectedId}
              onSelect={onSelect}
              highlight={highlight}
              top={insets?.top ?? null}
              bottom={insets?.bottom ?? null}
              cover={detailsRef}
              handleRef={handle}
              onZoom={onZoom}
            />
          </div>
        )
      )}

      {/* Top left: the panel */}
      <div
        ref={panelRef}
        className="pointer-events-none absolute left-3 right-3 top-3 md:left-4 md:right-auto md:top-4 md:w-[min(560px,calc(100%-2rem))]"
      >
        {panel ?? (
          <section aria-label="Graph" className="pointer-events-auto rounded-[4px] border border-line bg-surface text-[12px] shadow-lift">
            {/* One row: name, counts and freshness, search. On phones, search goes under it. */}
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2 py-1.5 pl-3.5 pr-1.5 md:h-11 md:flex-nowrap md:py-0">
              <p className="min-h-8 min-w-0 flex-1 truncate leading-8">
                <span className="font-medium text-ink">{title ?? "Graph"}</span>
                {hasGraph && <span className="text-ink-2"> · {countLine}</span>}
                {freshness && <span className="text-ink-2"> · {freshness}</span>}
              </p>
              {hasGraph && givenQuery === undefined && (
                <input
                  type="search"
                  value={ownQuery}
                  onChange={(e) => setOwnQuery(e.target.value)}
                  placeholder="Find a service, app or group"
                  aria-label="Find a service, app or group"
                  className={`${phoneHidden} order-last mr-2 h-[30px] w-full shrink-0 basis-full rounded-[2px] border border-line bg-surface px-2 text-[16px] text-ink outline-none transition-colors duration-150 focus:border-accent md:order-none md:mr-0 md:w-[240px] md:basis-auto md:text-[12px]`}
                />
              )}
            </div>
            {(meta || metaAction) && (
              <div
                className={`${phoneHidden} flex flex-col gap-1 border-t border-line px-3.5 py-2 text-[12px] text-ink-2 sm:flex-row sm:justify-between sm:gap-3`}
              >
                <span className="min-w-0">{meta}</span>
                {metaAction && <span className="shrink-0">{metaAction}</span>}
              </div>
            )}
          </section>
        )}
      </div>

      {/* The inventory layout */}
      {hasGraph && visible.nodes.length > 0 && layout === "inventory" && (
        <div
          className={`pointer-events-auto absolute inset-x-3 overflow-hidden rounded-[4px] border border-line bg-surface md:left-4 ${selectedId ? "md:right-[392px]" : "md:right-4"}`}
          style={{ top: insets?.top ?? 72, bottom: insets?.bottom ?? 64 }}
        >
          <Inventory graph={visible} selectedId={nodeId} onSelect={onSelect} highlight={highlight} />
        </div>
      )}

      {/* Top right: the selection's details. A sheet from the bottom on phones. */}
      {(selected || group) && (
        <aside
          ref={detailsRef}
          className="pointer-events-auto fixed inset-x-0 bottom-0 z-30 flex h-[60dvh] w-full max-w-full overflow-hidden rounded-t-[4px] border-t border-line bg-surface pb-[env(safe-area-inset-bottom)] shadow-lift md:absolute md:inset-auto md:bottom-16 md:right-4 md:top-4 md:z-10 md:h-auto md:w-[360px] md:rounded-[4px] md:border md:pb-0"
        >
          {selected ? (
            <DetailPanel
              key={selected.id}
              graph={visible}
              node={selected}
              workspace={workspace}
              readOnly={readOnly}
              note={note}
              onSelect={onSelect}
              onClose={() => onSelect(null)}
              onConnected={onConnected}
              onDisconnected={onDisconnected}
              onRemove={onRemove}
              onScanAgain={onScanAgain}
              onAsk={!readOnly && onAsk ? () => onAsk(selected) : undefined}
              deployments={deployments}
              onUse={onNodeUse}
              tools={readOnly ? undefined : nodeTools}
              // The repo graph shows a node without its account's details; when the account was read is the connector's own record.
              accountChecked={selected.status === "connected" ? accountCheckedAt(graph.nodes.find((n) => n.id === selected.id) ?? selected) : null}
              onShowDependencies={() => {
                pickLayout("organic");
                setIsolated(selected.id);
              }}
              scanning={Boolean(scanningRepo && selected.id === `repo:${scanningRepo}`)}
            />
          ) : (
            group && <GroupDetails graph={visible} category={group} onSelect={onSelect} />
          )}
        </aside>
      )}

      {/* Bottom left: one toolbar for what the graph shows and how, with the status filters over it.
          They sit here, not under find at the top, whose list would cover them. On a phone there's
          no room for the filters in view: "legend" opens them. */}
      {hasGraph && (
        <div ref={controlsRef} className="pointer-events-none absolute bottom-3 left-3 right-3 flex flex-col items-start gap-2 md:bottom-4 md:left-4 md:right-[136px]">
          {/* Beside an open node's details, not under them. */}
          <div className={`max-w-full ${legendOpen ? "" : "max-md:hidden"} ${selectedId ? "md:max-w-[calc(100%-252px)]" : ""}`}>
            <LegendBar counts={counts} filter={filter} onFilter={setFilter} />
          </div>
          <div role="toolbar" aria-label="Show and view" className="pointer-events-auto flex flex-wrap items-center gap-1 md:gap-2">
            <Segmented
              large
              label="Show"
              options={[
                ["repos", "Dependencies"],
                ["references", "References"],
                ["accounts", "Accounts"],
              ]}
              value={scope as "repos" | "references" | "accounts"}
              onChange={(to) => {
                setScope(to);
                onSelect(null);
              }}
            />
            <Segmented
              large
              label="View"
              options={[
                ["organic", "Graph"],
                ["grid", "Grid"],
                ["inventory", "List"],
              ]}
              value={layout}
              onChange={pickLayout}
            />
            {/* 3D or 2D is the organic view's: the grid is flat, the inventory a list. */}
            {layout === "organic" && (
              <Segmented
                large
                label="Graph view"
                options={[
                  ["3d", "3D"],
                  ["2d", "2D"],
                ]}
                value={mode}
                onChange={pickMode}
              />
            )}
            {drawn && (
              <button type="button" onClick={() => handle.current?.fit()} className={button}>
                fit
              </button>
            )}
            <button type="button" aria-pressed={legendOpen} onClick={() => setLegendOpen((o) => !o)} className={`${button} md:hidden`}>
              legend
            </button>
            {layout === "organic" &&
              (isolated ? (
                <button type="button" onClick={() => setIsolated(null)} title="Show everything (Esc)" className={button}>
                  show all
                </button>
              ) : (
                nodeId && (
                  <button type="button" onClick={() => setIsolated(nodeId)} title="Show only this and what it's linked to (I)" className={button}>
                    isolate
                  </button>
                )
              ))}
          </div>
        </div>
      )}

      {/* Along the bottom: what to do, or how many a search found (where the stage has room beside the controls) */}
      {drawn && hint && (insets?.width ?? 0) >= 1280 && (
        <p
          aria-live="polite"
          className="pointer-events-none absolute bottom-[26px] left-1/2 -translate-x-1/2 whitespace-nowrap font-mono text-[11px] uppercase tracking-[0.12em] text-ink-3"
        >
          {hint}
        </p>
      )}

      {/* Bottom right: zoom */}
      {drawn && (
        <div
          role="group"
          aria-label="Zoom"
          className="absolute bottom-4 right-4 hidden rounded-[4px] border border-line bg-surface text-[14px] text-ink-2 md:flex"
        >
          <button
            type="button"
            onClick={() => handle.current?.zoomBy(1 / 1.2)}
            aria-label="Zoom out"
            className="grid h-9 w-9 place-items-center border-r border-line transition-colors duration-150 hover:text-ink"
          >
            –
          </button>
          <span
            className="flex h-9 min-w-[3.5rem] items-center justify-center border-r border-line px-3 text-[12px] tabular-nums"
            aria-label="Zoom level"
          >
            {Math.round(zoom * 100)}%
          </span>
          <button
            type="button"
            onClick={() => handle.current?.zoomBy(1.2)}
            aria-label="Zoom in"
            className="grid h-9 w-9 place-items-center transition-colors duration-150 hover:text-ink"
          >
            +
          </button>
        </div>
      )}
    </div>
  );
}

/** A category's box, selected in the grid: its services, connected first, each opening its details. */
function GroupDetails({ graph, category, onSelect }: { graph: Graph; category: Category; onSelect: (id: string | null) => void }) {
  const list = graph.nodes
    .filter((n) => isOutside(n) && (n.status === "unrecognized" ? "unknown" : n.category) === category)
    .sort((a, b) => Number(b.status === "connected") - Number(a.status === "connected") || a.label.localeCompare(b.label));
  const notConnected = list.filter((n) => !n.mcp && n.status !== "connected").length;
  const mcpCount = list.filter((n) => n.mcp).length;
  const name = CATEGORY_LABELS[category];
  return (
    <aside aria-label={`Details for ${name}`} className="flex h-full w-full flex-col overflow-hidden bg-surface">
      <header className="flex items-start gap-3 px-4 pb-3 pt-4">
        <div className="min-w-0 flex-1">
          <p className="font-mono text-[11px] uppercase tracking-[0.12em] text-ink-3">Group</p>
          <h2 className="mt-1 break-words text-[18px] font-medium leading-tight tracking-[-0.04em] text-ink">{name}</h2>
        </div>
        <button
          type="button"
          onClick={() => onSelect(null)}
          aria-label="Close details"
          className="-mr-1 shrink-0 rounded-[2px] p-2 text-ink-3 hover:bg-surface-2 hover:text-ink"
        >
          <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
            <path d="M3 3l10 10M13 3L3 13" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
          </svg>
        </button>
      </header>
      <p className="px-4 pb-2 font-mono text-[11px] uppercase tracking-[0.12em] text-ink-3">
        {plural(list.length, mcpCount ? "node" : "outside service")} · {notConnected} found in code{mcpCount > 0 ? ` · ${mcpCount} MCP configurations` : ""}
      </p>
      <ul className="min-h-0 flex-1 overflow-y-auto border-t border-line">
        {list.map((n) => (
          <li key={n.id}>
            <button
              type="button"
              onClick={() => onSelect(n.id)}
              className="grid h-9 w-full grid-cols-[20px_minmax(0,1fr)_auto] items-center gap-2.5 border-b border-line px-4 text-left text-[12px] text-ink-2 transition-colors duration-150 hover:text-ink"
            >
              <NodeIcon node={n} size={18} />
              <span className="truncate">{n.label}</span>
              <span className={`font-mono text-[11px] uppercase tracking-[0.06em] ${n.status === "connected" ? "text-ok" : "text-ink-3"}`}>
                {nodeStatusLabel(n)}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </aside>
  );
}
