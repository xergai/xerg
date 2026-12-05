"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { CATEGORY_PREFIX } from "@/lib/graph/find";
import type { Graph, GraphNode } from "@/lib/graph/types";
import { isUnused } from "@/lib/graph/unused";
import { isApp } from "@/lib/graph/apps";
import { plural, nodeStatusLabel, withoutRepos } from "@/lib/graph/view";
import { iconIsGlyph, toolIconUrl, toolIdOf } from "../tool-logo";
import { EMBEDDED_ZOOM } from "./drawing";
import { edgePoint, gridLayout, LABEL_H, TILE, type GridGroup } from "./grid-layout";

/**
 * The grid view: your code as one block in the middle, a column per repo with its apps under it, and
 * the outside services in a box per category round it (grid-layout.ts). Every service is a white tile
 * with its logo, marked as in the organic view: a green corner when connected, a dotted tile with "?"
 * when unrecognized. By default one line runs from your code to each box, with how many apps use it.
 * As in the organic view, picking out (a legend chip, a search) only fades the rest; selecting a
 * service, app, repo or box fades the rest and draws its links in green, solid when confirmed and
 * dashed when found in code, with dots moving the way traffic flows. Drag to move, the wheel or the
 * zoom buttons to zoom. Always flat: 3D is the organic view's.
 */

export interface ViewHandle {
  fit: () => void;
  zoomBy: (factor: number) => void;
}

/** A category's box, as a selection: "category:<category>". */
export { CATEGORY_PREFIX };

const MIN_ZOOM = 0.4;
const MAX_ZOOM = 3;
const MAX_FIT = 1.4;
const EASE = "cubic-bezier(0.2,0,0.2,1)";
/** Traffic dots: their spacing along a line (px; the `flow` keyframes in globals.css move them one gap a cycle). */
const FLOW_GAP = 16;

interface View {
  s: number;
  x: number;
  y: number;
}

export function GraphGrid({
  graph,
  selectedId,
  onSelect,
  highlight = null,
  hiddenRepos,
  handleRef,
  onZoom,
  coverRef,
  top = 0,
  bottom = 0,
  embedded = false,
}: {
  graph: Graph;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  /** Nodes to pick out (a search or a status); the rest fade. */
  highlight?: Set<string> | null;
  /** Repos hidden from the graph (their node ids): drawn faded, with what only they use. */
  hiddenRepos?: ReadonlySet<string>;
  handleRef?: React.RefObject<ViewHandle | null>;
  /** The zoom, as a share of the fitted zoom (1 = fitted). */
  onZoom?: (k: number) => void;
  /** A details panel over part of the stage: Fit frames the graph in the space beside it. */
  coverRef?: React.RefObject<HTMLElement | null>;
  /** Room kept clear at the top (the floating panel) and bottom (the controls), in px. */
  top?: number;
  bottom?: number;
  /**
   * On a page that scrolls (the homepage): the wheel and vertical swipes are the page's; a pinch
   * (a trackpad's is the wheel with Ctrl) zooms, within EMBEDDED_ZOOM.
   */
  embedded?: boolean;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<{ W: number; H: number } | null>(null);
  const [view, setView] = useState<View>({ s: 1, x: 0, y: 0 });
  const [smooth, setSmooth] = useState(false);
  const [hovered, setHovered] = useState<string | null>(null);
  const fitRef = useRef(1);
  /** Someone moved or zoomed by hand: the view stays put when the graph or the window changes. */
  const movedRef = useRef(false);
  const viewRef = useRef(view);
  const insets = useRef({ top, bottom });
  useEffect(() => {
    viewRef.current = view;
  }, [view]);
  useEffect(() => {
    insets.current = { top, bottom };
  }, [top, bottom]);

  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const measure = () => setSize({ W: el.clientWidth, H: el.clientHeight });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Rows spread as wide as the screen's shape allows (in steps, so a small resize doesn't move boxes).
  const aspect = size ? Math.round((size.W / Math.max(1, size.H - top - bottom)) * 4) / 4 : 1.6;
  const layout = useMemo(() => gridLayout(graph, Math.max(0.5, Math.min(2.4, aspect))), [graph, aspect]);
  const byId = useMemo(() => new Map(graph.nodes.map((n) => [n.id, n])), [graph]);
  const visibleIds = useMemo(() => new Set(withoutRepos(graph, hiddenRepos ?? new Set()).nodes.map((n) => n.id)), [graph, hiddenRepos]);
  const visibleMcpTargets = useMemo(() => new Set(graph.edges.filter((e) => e.mcp && visibleIds.has(e.source)).map((e) => e.target)), [graph, visibleIds]);

  /** The space the graph is framed in: the stage, less the panel, the controls and an open details panel. */
  const free = () => {
    const el = rootRef.current;
    const W = el?.clientWidth ?? 1;
    const H = el?.clientHeight ?? 1;
    let right = W;
    const cover = coverRef?.current;
    if (el && cover?.isConnected && window.matchMedia("(min-width: 768px)").matches) {
      const a = el.getBoundingClientRect();
      const b = cover.getBoundingClientRect();
      if (b.width > 0 && b.left > a.left + a.width * 0.35 && b.left < a.right) right = b.left - a.left - 12;
    }
    return { x0: 0, y0: insets.current.top, x1: Math.max(W * 0.3, right), y1: Math.max(insets.current.top + 80, H - insets.current.bottom) };
  };

  const fit = (animate: boolean) => {
    const f = free();
    const b = layout.bounds;
    const pad = 24;
    const s = Math.max(0.15, Math.min(MAX_FIT, (f.x1 - f.x0 - pad * 2) / Math.max(1, b.w), (f.y1 - f.y0 - pad * 2) / Math.max(1, b.h)));
    fitRef.current = s;
    movedRef.current = false;
    setSmooth(animate);
    setView({ s, x: (f.x0 + f.x1) / 2 - (b.x + b.w / 2) * s, y: (f.y0 + f.y1) / 2 - (b.y + b.h / 2) * s });
  };

  const [minZoom, maxZoom] = embedded ? EMBEDDED_ZOOM : [MIN_ZOOM, MAX_ZOOM];
  /** Zooms by a factor about a point on screen (px in the stage), within minZoom..maxZoom of fitted. */
  const zoomAt = (factor: number, px: number, py: number, animate: boolean) => {
    const v = viewRef.current;
    const s = Math.max(fitRef.current * minZoom, Math.min(fitRef.current * maxZoom, v.s * factor));
    const k = s / v.s;
    movedRef.current = true;
    setSmooth(animate);
    setView({ s, x: px - (px - v.x) * k, y: py - (py - v.y) * k });
  };

  // Framed on first draw, and again when the graph or the space changes, unless moved by hand.
  useEffect(() => {
    if (!size || movedRef.current) return;
    fit(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- fit reads refs and the layout
  }, [size, layout, top, bottom]);

  useEffect(() => {
    onZoom?.(view.s / fitRef.current);
  }, [view, onZoom]);

  useEffect(() => {
    if (!handleRef) return;
    handleRef.current = {
      fit: () => fit(true),
      zoomBy: (factor: number) => {
        const f = free();
        zoomAt(factor, (f.x0 + f.x1) / 2, (f.y0 + f.y1) / 2, true);
      },
    };
  });

  // The wheel zooms about the pointer. Embedded, it scrolls the page, and only a pinch zooms.
  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (embedded && !e.ctrlKey) return;
      e.preventDefault();
      const r = el.getBoundingClientRect();
      zoomAt(Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015)), e.clientX - r.left, e.clientY - r.top, false);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- zoomAt reads refs, and its range follows embedded
  }, [embedded]);

  // Dragging the background moves the graph; a press that doesn't move clears the selection. Two
  // fingers pinch to zoom.
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const startPan = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    const el = rootRef.current;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.current.size > 1) return; // the first finger's handlers follow the pinch
    const start = { x: e.clientX, y: e.clientY, v: viewRef.current, moved: false };
    let pinch: { d: number; v: View } | null = null;
    const move = (ev: PointerEvent) => {
      if (!pointers.current.has(ev.pointerId)) return;
      pointers.current.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
      const [a, b] = [...pointers.current.values()];
      if (b && el) {
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        if (!pinch) pinch = { d, v: viewRef.current };
        const r = el.getBoundingClientRect();
        const px = (a.x + b.x) / 2 - r.left;
        const py = (a.y + b.y) / 2 - r.top;
        const s = Math.max(fitRef.current * minZoom, Math.min(fitRef.current * maxZoom, pinch.v.s * (d / Math.max(1, pinch.d))));
        const k = s / pinch.v.s;
        start.moved = true;
        movedRef.current = true;
        setSmooth(false);
        setView({ s, x: px - (px - pinch.v.x) * k, y: py - (py - pinch.v.y) * k });
        return;
      }
      if (pinch) return; // a pinch ended with one finger still down: hold still
      const dx = ev.clientX - start.x;
      const dy = ev.clientY - start.y;
      if (!start.moved && Math.abs(dx) + Math.abs(dy) <= 3) return;
      start.moved = true;
      movedRef.current = true;
      setSmooth(false);
      setView({ ...start.v, x: start.v.x + dx, y: start.v.y + dy });
    };
    const up = (ev: PointerEvent) => {
      pointers.current.delete(ev.pointerId);
      if (pointers.current.size > 0) return;
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      if (!start.moved) onSelect(null);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  };

  // What's hidden, and what's in focus for the selection.
  const hidden = hiddenRepos ?? new Set<string>();
  const shownUser = (id: string) => {
    if (hidden.has(id)) return false;
    const repo = layout.repos.find((r) => r.apps.some((a) => a.id === id));
    return !repo || !hidden.has(repo.id);
  };
  const usersOf = (tile: string) => (layout.users.get(tile) ?? []).filter(shownUser);
  const live = (tile: string) => {
    return visibleIds.has(tile) && (visibleMcpTargets.has(tile) || (layout.users.get(tile) ?? []).length === 0 || usersOf(tile).length > 0);
  };
  const selected = selectedId ? (layout.folded.get(selectedId) ?? selectedId) : null;
  const focus = useMemo(() => {
    if (!selected) return null;
    const tiles = new Set<string>();
    const apps = new Set<string>();
    const groups = new Set<string>();
    const links: [string, string][] = [];
    const add = (user: string, tile: string) => {
      tiles.add(tile);
      apps.add(user);
      links.push([user, tile]);
    };
    if (selected.startsWith(CATEGORY_PREFIX)) {
      const g = layout.groups.find((x) => x.category === selected.slice(CATEGORY_PREFIX.length));
      if (!g) return null;
      groups.add(g.category);
      for (const t of g.tiles) {
        tiles.add(t.id);
        for (const u of usersOf(t.id)) add(u, t.id);
      }
    } else if (layout.users.has(selected)) {
      tiles.add(selected);
      for (const u of usersOf(selected)) add(u, selected);
    } else {
      const node = byId.get(selected);
      if (node?.kind !== "repo" && node?.kind !== "service") return null;
      const mine = new Set([selected, ...(node.kind === "repo" ? (layout.appsOf.get(selected) ?? []) : [])]);
      for (const a of mine) apps.add(a);
      for (const [tile, users] of layout.users) for (const u of users) if (mine.has(u)) add(u, tile);
    }
    // MCP chains join tiles to each other, rather than directly to an app. Keep the whole
    // configured chain visible when any of its nodes (or its repository) is selected.
    const configuration = graph.edges.filter((e) => e.mcp && layout.users.has(e.source) && layout.users.has(e.target) && live(e.source) && live(e.target));
    const seeds = new Set(tiles);
    const paths = new Set<string>();
    // Walk upstream and downstream separately. Sharing a provider must not pull another
    // agent's unrelated servers into the selected agent's chain.
    for (const out of [true, false]) {
      const reached = new Set(seeds);
      let changed = true;
      while (changed) {
        changed = false;
        for (const e of configuration) {
          const from = out ? e.source : e.target;
          const to = out ? e.target : e.source;
          if (!reached.has(from)) continue;
          paths.add(e.id);
          tiles.add(to);
          if (!reached.has(to)) changed = true;
          reached.add(to);
        }
      }
    }
    return { tiles, apps, groups, links, configuration: configuration.filter((e) => paths.has(e.id)) };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- usersOf follows layout and hidden
  }, [selected, layout, byId, hiddenRepos, graph, visibleIds, visibleMcpTargets]);

  // Where each app and repo sits, for the lines.
  const at = useMemo(() => {
    const m = new Map<string, [number, number]>();
    for (const r of layout.repos) {
      if (r.id) m.set(r.id, [r.x, r.y]);
      for (const a of r.apps) m.set(a.id, [a.x, a.y]);
    }
    return m;
  }, [layout]);
  const tileAt = useMemo(() => {
    const m = new Map<string, { g: GridGroup; x: number; y: number }>();
    for (const g of layout.groups) for (const t of g.tiles) m.set(t.id, { g, x: g.x + t.x, y: g.y + t.y });
    return m;
  }, [layout]);

  const core = layout.core;
  const repoCount = layout.repos.filter((r) => r.id).length;
  const appCount = graph.nodes.filter(isApp).length;
  const stop = (e: React.PointerEvent) => e.stopPropagation();
  const hoverNode = hovered ? byId.get(hovered) : null;
  const hoverAt = hovered ? tileAt.get(hovered) : null;

  return (
    <div
      ref={rootRef}
      onPointerDown={startPan}
      className={`absolute inset-0 cursor-grab select-none overflow-hidden active:cursor-grabbing ${embedded ? "touch-pan-y" : "touch-none"}`}
      role="group"
      aria-label="Graph by group"
    >
      <div
        className="absolute left-0 top-0"
        style={{
          transform: `translate(${view.x}px, ${view.y}px) scale(${view.s})`,
          transformOrigin: "0 0",
          transition: smooth ? `transform 280ms ${EASE}` : undefined,
        }}
      >
        <svg className="absolute left-0 top-0 overflow-visible" width="1" height="1" aria-hidden="true">
          {!focus &&
            layout.groups.map((g) => {
              const users = new Set(g.tiles.flatMap((t) => usersOf(t.id)));
              if (!users.size) return null;
              const box = { x: g.x, y: g.y, w: g.w, h: g.h };
              const [ax, ay] = edgePoint(core, box);
              const [bx, by] = edgePoint(box, core);
              return <line key={g.category} x1={ax} y1={ay} x2={bx} y2={by} stroke="var(--edge)" strokeWidth={1} />;
            })}
          {focus?.links.map(([user, tile]) => {
            const a = at.get(user);
            const b = tileAt.get(tile);
            if (!a || !b) return null;
            const end: [number, number] = [b.x + TILE / 2, b.y + TILE / 2];
            const link = layout.links.get(`${user}>${tile}`);
            return (
              <g key={`${user}>${tile}`}>
                <line
                  x1={a[0]}
                  y1={a[1]}
                  x2={end[0]}
                  y2={end[1]}
                  stroke="var(--accent)"
                  strokeWidth={1}
                  strokeDasharray={link?.confirmed ? undefined : "4 3"}
                  opacity={0.75}
                  data-link={`${user}>${tile}`}
                  data-confirmed={link?.confirmed ? "" : undefined}
                />
                {link?.out && <Flow from={a} to={end} id={`${user}>${tile}`} />}
                {link?.back && <Flow from={end} to={a} id={`${tile}>${user}`} />}
              </g>
            );
          })}
        </svg>

        {/* How many apps use each box, on its line. */}
        {!focus &&
          layout.groups.map((g) => {
            const users = new Set(g.tiles.flatMap((t) => usersOf(t.id)));
            if (!users.size) return null;
            const box = { x: g.x, y: g.y, w: g.w, h: g.h };
            const [ax, ay] = edgePoint(core, box);
            const [bx, by] = edgePoint(box, core);
            return (
              <span
                key={`n:${g.category}`}
                className="pointer-events-none absolute whitespace-nowrap rounded-[2px] border border-line bg-ground px-1.5 text-[9.5px] leading-[15px] tracking-[0.04em] text-ink-2"
                style={{ left: (ax + bx) / 2, top: (ay + by) / 2, transform: "translate(-50%, -50%)" }}
              >
                {plural(users.size, "app")}
              </span>
            );
          })}

        {/* Your code */}
        <div
          className="absolute rounded-[4px] border border-line bg-ground"
          style={{ left: core.x, top: core.y, width: core.w, height: core.h }}
        />
        <p
          className="pointer-events-none absolute whitespace-nowrap text-[10px] uppercase leading-none tracking-[0.12em] text-ink-2"
          style={{ left: core.x, top: core.y - 16 }}
        >
          Your code{" "}
          <span className="text-ink-3">
            &nbsp;{plural(repoCount, "repo")} · {plural(appCount, "app")}
          </span>
        </p>
        {layout.repos.map((r) => {
          const isSel = selected === r.id;
          return (
            <div key={r.id || "other"} style={{ opacity: r.id && hidden.has(r.id) ? 0.25 : 1 }}>
              {r.id ? (
                <button
                  type="button"
                  onPointerDown={stop}
                  onClick={() => onSelect(r.id)}
                  aria-pressed={isSel}
                  aria-label={`Repo ${r.full}`}
                  title={r.full}
                  className="absolute flex h-6 items-center gap-2.5 whitespace-nowrap text-[12px] font-medium text-ink"
                  style={{ left: r.x - 7, top: r.y - 12 }}
                >
                  <span
                    className={`h-3.5 w-3.5 rounded-[2px] bg-ink ${isSel ? "outline outline-[1.5px] outline-offset-[3px] outline-accent" : ""}`}
                  />
                  {r.label}
                </button>
              ) : (
                <p className="absolute whitespace-nowrap text-[12px] text-ink-3" style={{ left: r.x - 7, top: r.y - 9 }}>
                  {r.label}
                </p>
              )}
              {r.apps.map((a) => {
                const on = focus?.apps.has(a.id) ?? false;
                const isApp = selected === a.id;
                const dim = r.id && hidden.has(r.id) ? 1 : focus && !on ? 0.3 : 1;
                return (
                  <button
                    key={a.id}
                    type="button"
                    onPointerDown={stop}
                    onClick={() => onSelect(a.id)}
                    aria-pressed={isApp}
                    aria-label={`App ${a.full}`}
                    title={a.full}
                    className="absolute flex h-6 items-center gap-3 whitespace-nowrap pr-2 text-[11px] text-ink-2 transition-opacity duration-150 hover:text-ink"
                    style={{ left: a.x - 5, top: a.y - 12, opacity: dim }}
                  >
                    <span
                      className={`h-[9px] w-[9px] rounded-full ${on && !isApp ? "bg-accent" : "bg-ink"} ${isApp ? "outline outline-[1.5px] outline-offset-[3px] outline-accent" : ""}`}
                    />
                    {a.label}
                  </button>
                );
              })}
            </div>
          );
        })}

        {/* The boxes */}
        {layout.groups.map((g) => {
          const isSel = focus?.groups.has(g.category) ?? false;
          const any = !focus || g.tiles.some((t) => focus.tiles.has(t.id));
          const pick = () => onSelect(`${CATEGORY_PREFIX}${g.category}`);
          return (
            <div key={g.category} style={{ opacity: any ? 1 : 0.45 }} className="transition-opacity duration-150">
              <button
                type="button"
                onPointerDown={stop}
                onClick={pick}
                aria-pressed={isSel}
                aria-label={`${g.label}: ${plural(g.tiles.length, "service")}`}
                className={`absolute rounded-[4px] border bg-ground transition-colors duration-150 ${isSel ? "border-accent" : "border-line hover:border-ink-3"}`}
                style={{ left: g.x, top: g.y, width: g.w, height: g.h }}
              />
              <button
                type="button"
                tabIndex={-1}
                aria-hidden="true"
                onPointerDown={stop}
                onClick={pick}
                className="absolute whitespace-nowrap text-[10px] uppercase leading-none tracking-[0.12em] text-ink-2 hover:text-ink"
                style={{ left: g.x, top: g.y - LABEL_H + 6 }}
              >
                {g.label} <span className="text-ink-3">&nbsp;{g.tiles.length}</span>
              </button>
              {g.tiles.map((t) => {
                const n = byId.get(t.id);
                if (!n) return null;
                const isTile = selected === t.id;
                let op = live(t.id) ? 1 : 0.25;
                if (focus && !focus.tiles.has(t.id)) op = Math.min(op, 0.22);
                if (highlight && !highlight.has(t.id)) op = Math.min(op, 0.25);
                if (isUnused(n)) op = Math.min(op, 0.5);
                return (
                  <Tile
                    key={t.id}
                    node={n}
                    x={g.x + t.x}
                    y={g.y + t.y}
                    opacity={op}
                    selected={isTile}
                    onPointerDown={stop}
                    onClick={() => onSelect(t.id)}
                    onHover={(on) => setHovered(on ? t.id : null)}
                  />
                );
              })}
            </div>
          );
        })}

        {/* Configured MCP paths have no traffic animation: neither access nor use is verified. */}
        {focus && <svg className="pointer-events-none absolute left-0 top-0 overflow-visible" width="1" height="1" aria-hidden="true">
          {focus.configuration.map((link) => {
            const a = tileAt.get(link.source);
            const b = tileAt.get(link.target);
            if (!a || !b) return null;
            const dx = b.x - a.x;
            const dy = b.y - a.y;
            const distance = Math.hypot(dx, dy);
            const inset = Math.min(TILE / 2 + 3, distance / 2) / (distance || 1);
            return <line key={link.id} x1={a.x + TILE / 2 + dx * inset} y1={a.y + TILE / 2 + dy * inset}
              x2={b.x + TILE / 2 - dx * inset} y2={b.y + TILE / 2 - dy * inset}
              stroke="var(--accent)" strokeWidth={1} strokeDasharray={link.mcp?.enabled ? "4 3" : "1 4"}
              opacity={link.mcp?.enabled ? 0.8 : 0.4} data-link={`${link.source}>${link.target}`} data-mcp-access="unverified" />;
          })}
        </svg>}

        {hoverNode && hoverAt && (
          <span
            className="pointer-events-none absolute z-10 whitespace-nowrap rounded-[2px] border border-ink-2 bg-ground px-2 text-[11px] leading-[20px] text-ink"
            style={{ left: hoverAt.x + TILE / 2, top: hoverAt.y + TILE + 8, transform: "translateX(-50%)" }}
          >
            {hoverNode.label}
            {hoverNode.status === "connected" && !hoverNode.mcp ? "" : ` · ${nodeStatusLabel(hoverNode).toLowerCase()}`}
          </span>
        )}
      </div>
    </div>
  );
}

/**
 * A service, marked as in the organic view: its logo on a white tile, every tile the same size; a
 * green corner when connected; a dotted tile with "?" when unrecognized. Green ring: selected.
 */
function Tile({
  node,
  x,
  y,
  opacity,
  selected,
  onPointerDown,
  onClick,
  onHover,
}: {
  node: GraphNode;
  x: number;
  y: number;
  opacity: number;
  selected: boolean;
  onPointerDown: (e: React.PointerEvent) => void;
  onClick: () => void;
  onHover: (on: boolean) => void;
}) {
  const [failed, setFailed] = useState(false);
  const toolId = node.kind === "tool" ? toolIdOf(node.id) : null;
  const src = toolId ? toolIconUrl(toolId, 28) : null;
  const unknown = node.status === "unrecognized";
  return (
    <button
      type="button"
      onPointerDown={onPointerDown}
      onClick={onClick}
      onMouseEnter={() => onHover(true)}
      onMouseLeave={() => onHover(false)}
      onFocus={() => onHover(true)}
      onBlur={() => onHover(false)}
      aria-pressed={selected}
      aria-label={`${node.label}, ${nodeStatusLabel(node).toLowerCase()}`}
      data-node={node.id}
      className={`absolute flex items-center justify-center rounded-[3px] transition-opacity duration-150 ${
        unknown ? "border border-dotted border-hazard bg-surface" : "bg-white shadow-[0_0_0_1px_rgba(12,12,12,0.08)]"
      } ${selected ? "outline outline-[1.5px] outline-offset-4 outline-accent" : ""}`}
      style={{ left: x, top: y, width: TILE, height: TILE, opacity }}
    >
      {unknown ? (
        <span className="text-[11px] font-semibold text-ink-2">?</span>
      ) : src && !failed ? (
        // The logo comes from where every view's does (tool-logo.tsx).
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={src}
          alt=""
          width={toolId && iconIsGlyph(toolId) ? 12 : 14}
          height={toolId && iconIsGlyph(toolId) ? 12 : 14}
          draggable={false}
          referrerPolicy="strict-origin-when-cross-origin"
          onError={() => setFailed(true)}
          className="pointer-events-none"
        />
      ) : (
        <span className="text-[8px] font-medium text-[#0c0c0c]">{node.label.slice(0, 2).toUpperCase()}</span>
      )}
      {node.status === "connected" && <span className="absolute -right-[3px] -top-[3px] h-1.5 w-1.5 border border-ground bg-accent" />}
    </button>
  );
}

/** Traffic on a selected link, as in the organic view: dots moving from `from` to `to`, a gap apart (still with reduced motion). */
function Flow({ from, to, id }: { from: [number, number]; to: [number, number]; id: string }) {
  return (
    <line
      x1={from[0]}
      y1={from[1]}
      x2={to[0]}
      y2={to[1]}
      stroke="var(--accent)"
      strokeWidth={3.5}
      strokeLinecap="round"
      strokeDasharray={`0 ${FLOW_GAP}`}
      className="animate-[flow_0.4s_linear_infinite]"
      data-flow={id}
    />
  );
}
