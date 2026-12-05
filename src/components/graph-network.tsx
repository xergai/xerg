"use client";

import type { Core, ElementDefinition, EventObject, NodeSingular, StylesheetJson } from "cytoscape";
import { useEffect, useRef, useState } from "react";
import { CATEGORY_LABELS, type Category, type Graph, type GraphNode } from "@/lib/graph/types";
import { onTheme } from "@/lib/theme";
import { LAYERS, downwards, drawing, initialsOf, isChip, type Grouping } from "./graph/drawing";
import { CATEGORY_PREFIX } from "./graph/graph-grid";
import { iconIsGlyph, toolIconUrl, toolIdOf } from "./tool-logo";

/**
 * Network graph: every app, outside service and cloud resource is a node, every link a line
 * between two, grouped as in 3D (graph/drawing.ts) with compound nodes: repos are areas round their apps
 * (Repos); rows of repos, apps, outside services, cloud and hosting (Layers); or outside services
 * in their categories' areas round the apps (Categories). A force layout (fcose) pulls connected
 * things into clusters; Layers is laid out in rows. Drag, pinch and zoom freely; tap a node for
 * details. Satellites' names show when zoomed in or pointed at; "+N" chips open on a tap.
 * The marks match 3D (graph/visuals.ts): a repo's name has a small square, apps are small circles,
 * outside services their logos (or initials on a tile), cloud resources small diamonds, unrecognized
 * services a dotted "?" tile; connected nodes have a green square on their top-right corner.
 * Picking out and selecting follow the same rules as 3D and the grid: a highlight (a legend chip, a
 * search) only fades the rest; a selection fades the rest, draws its lines in green and moves dots
 * along those that carry traffic, the way it flows (on a canvas over the graph).
 */

const CATEGORIES: Category[] = [
  "code",
  "hosting",
  "cloud",
  "database",
  "queue",
  "storage",
  "payments",
  "observability",
  "analytics",
  "ai",
  "auth",
  "messaging",
  "devtools",
  "ci",
  "infra",
  "unknown",
];

const SHAPES: Record<GraphNode["kind"], string> = {
  repo: "rectangle",
  service: "ellipse",
  tool: "round-rectangle",
  resource: "diamond",
};

/** A repo's mark before its name, as in 3D. */
const REPO_MARK = "\u25A0 ";

/** An outside service's initials (or "?"), drawn on its tile as an SVG picture in the theme's ink. */
function initialsImage(text: string, ink: string) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48" viewBox="0 0 48 48"><text x="24" y="25" text-anchor="middle" dominant-baseline="central" font-family="Azeret Mono, ui-monospace, Menlo, monospace" font-size="${text.length > 1 ? 19 : 24}" font-weight="600" fill="${ink}">${text}</text></svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

/**
 * The connected mark: a green square with an edge in the page's colour, as in the grid. It's drawn as
 * an extra background image on the node's top-right corner (the middle of a diamond's top-right side).
 */
function cornerImage(accent: string, ground: string) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 12 12"><rect width="12" height="12" fill="${ground}"/><rect x="2" y="2" width="8" height="8" fill="${accent}"/></svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}
/** The corner's size on a tile and on a diamond (graph px). */
const CORNER = 7;
const CORNER_SMALL = 5;

/** Traffic dots, as in 3D: speed (graph px a second), spacing (graph px) and radius (screen px). The same on every line. */
const DOT_SPEED = 40;
const DOT_GAP = 16;
const DOT_RADIUS = 2.2;

/** A repo's area: a compound node round its apps (the repo itself is a small dot inside it). */
const areaId = (repo: string) => `area:${repo}`;

function palette() {
  const css = getComputedStyle(document.documentElement);
  const v = (name: string) => css.getPropertyValue(name).trim() || "#888";
  const cat = Object.fromEntries(CATEGORIES.map((c) => [c, v(`--cat-${c}`)])) as Record<Category, string>;
  return {
    cat,
    hazard: v("--hazard"),
    ink: v("--ink"),
    ink2: v("--ink-2"),
    ground: v("--ground"),
    edge: v("--edge"),
    edgeStrong: v("--edge-strong"),
    focus: v("--focus"),
    accent: v("--accent"),
    surface: v("--surface"),
    line: v("--line"),
  };
}

function stylesheet(p: ReturnType<typeof palette>): StylesheetJson {
  const corner = cornerImage(p.accent, p.ground);
  return [
    {
      selector: "node",
      style: {
        shape: "data(shape)" as never,
        "background-color": "data(color)",
        width: "data(size)",
        height: "data(size)",
        label: "data(label)",
        "font-family": "Azeret Mono, ui-monospace, monospace",
        "font-size": 10,
        "font-weight": 500,
        color: p.ink,
        "text-valign": "bottom",
        "text-margin-y": 4,
        "text-background-color": p.ground,
        "text-background-opacity": 0.85,
        "text-background-padding": "1.5px",
        "text-background-shape": "roundrectangle",
        "text-wrap": "ellipsis",
        "text-max-width": "120px",
        "min-zoomed-font-size": 7,
        "border-width": 0,
        "overlay-opacity": 0,
      },
    },
    {
      // Repos are areas: a soft box round their apps, named on its top edge.
      selector: "node[kind = 'area']",
      style: {
        shape: "round-rectangle",
        "background-color": p.surface,
        "background-opacity": 0.55,
        "border-width": 1,
        "border-color": p.line,
        "text-valign": "top",
        "text-halign": "center",
        "text-margin-y": 7,
        "text-background-opacity": 1,
        "font-size": 10,
        color: p.ink2,
        padding: "12px",
        "min-zoomed-font-size": 0,
      },
    },
    // Categories' and rows' boxes: named in small capitals, quieter than a repo's.
    {
      selector: "node[kind = 'area'][group != 'repo']",
      style: { "font-family": "Azeret Mono, ui-monospace, monospace", "text-transform": "uppercase", "font-size": 9, color: p.ink2, "background-opacity": 0.35 },
    },
    // A repo's name carries its mark, a small square.
    { selector: "node[kind = 'area'][group = 'repo']", style: { label: "data(name)" } },
    // The repo itself: a small square where its own lines meet (none when it has no lines of its own).
    { selector: "node[kind = 'repo']", style: { width: 6, height: 6, label: "", "background-color": p.ink } },
    { selector: "node[kind = 'repo'][!hub]", style: { "background-opacity": 0 } },
    // In Layers a repo is a named badge on its row.
    {
      selector: "node[?badge]",
      style: {
        shape: "round-rectangle",
        width: "data(w)",
        height: 18,
        label: "data(name)",
        "background-color": p.surface,
        "background-opacity": 1,
        "border-width": 1,
        "border-color": p.ink,
        "text-valign": "center",
        "text-margin-y": 0,
        "text-background-opacity": 0,
      },
    },
    // Satellites: named only once zoomed in, pointed at or picked out.
    { selector: "node[?satellite]", style: { "min-zoomed-font-size": 16 } },
    // A logo whose company has another node on the graph: named at any zoom, since the logo alone doesn't say which.
    { selector: "node[?twin]", style: { "min-zoomed-font-size": 7 } },
    {
      selector: "node[kind = 'chip']",
      style: {
        shape: "ellipse",
        "background-color": p.surface,
        "border-width": 1,
        "border-color": p.edgeStrong,
        "text-valign": "center",
        "text-margin-y": 0,
        "text-background-opacity": 0,
        "font-size": 8,
        "font-weight": 600,
        "min-zoomed-font-size": 0,
      },
    },
    { selector: "node[kind = 'resource']", style: { "font-size": 9, "font-weight": 400, color: p.ink2 } },
    {
      // Outside services with a known brand show its logo as an app-style tile.
      selector: "node[logo]",
      style: {
        "background-color": "#ffffff",
        "background-image": "data(logo)",
        "background-fit": "cover",
        "background-clip": "node",
        "background-image-crossorigin": "anonymous",
        "border-width": 1,
        "border-color": p.edge,
        "border-style": "solid",
      },
    },
    { selector: "node[?glyph]", style: { "background-fit": "none", "background-width": "64%", "background-height": "64%" } },
    {
      // No logo: the service's initials on a plain tile.
      selector: "node[initials]",
      style: {
        "background-color": p.surface,
        "background-image": "data(img)",
        "background-fit": "contain",
        "border-width": 1,
        "border-color": p.edgeStrong,
        "border-style": "solid",
      },
    },
    {
      selector: "node[status = 'unrecognized']",
      style: { "border-width": 1.5, "border-color": p.hazard, "border-style": "dotted", opacity: 0.75 },
    },
    {
      // Connected (seen live in a connected account): a green square on the top-right corner, as in
      // the grid. It's the first background image, drawn over the edge and not clipped to the shape;
      // the logo or initials, if any, come second.
      selector: "node[?corner]",
      style: {
        "background-image": ((n: NodeSingular) => [corner, ...[n.data("logo") ?? n.data("img")].filter(Boolean)]) as never,
        "background-image-crossorigin": ["anonymous", "anonymous"],
        "background-image-containment": ["over", "inside"],
        "background-clip": ["none", "node"],
        "background-fit": ["none", "cover"],
        "background-width": [CORNER, "auto"],
        "background-height": [CORNER, "auto"],
        "background-position-x": ["100%", "50%"],
        "background-position-y": ["0%", "50%"],
        "background-offset-x": [CORNER / 2, 0],
        "background-offset-y": [-CORNER / 2, 0],
        "bounds-expansion": CORNER / 2,
      },
    },
    { selector: "node[?corner][?glyph]", style: { "background-fit": ["none", "none"], "background-width": [CORNER, "64%"], "background-height": [CORNER, "64%"] } },
    { selector: "node[?corner][initials]", style: { "background-fit": ["none", "contain"] } },
    {
      // A diamond's corner: the middle of its top-right side.
      selector: "node[?corner][kind = 'resource']",
      style: {
        "background-width": [CORNER_SMALL],
        "background-height": [CORNER_SMALL],
        "background-position-x": ["75%"],
        "background-position-y": ["25%"],
        "background-offset-x": [CORNER_SMALL / 4],
        "background-offset-y": [-CORNER_SMALL / 4],
      },
    },
    // Setup's "find services the code no longer uses": faded, as in 3D.
    { selector: "node[?unused]", style: { opacity: 0.4 } },
    {
      selector: "edge",
      style: {
        width: 1.2,
        "line-color": p.edge,
        "curve-style": "bezier",
        opacity: 0.75,
      },
    },
    { selector: "edge[confidence = 'inferred']", style: { "line-style": "dashed", "line-dash-pattern": [5, 4] } },
    { selector: ".faded", style: { opacity: 0.12 } },
    { selector: "node[kind = 'area'].faded", style: { opacity: 0.4 } },
    { selector: "node.show", style: { "min-zoomed-font-size": 0 } },
    { selector: "node.hover", style: { label: "data(full)", "min-zoomed-font-size": 0, "text-max-width": "400px", "z-index": 100 } },
    // The selection's lines are green, as in 3D and the grid; a highlight only fades the rest.
    { selector: "edge.lit", style: { width: 1.5, "line-color": p.accent, opacity: 1 } },
    {
      selector: "node:selected",
      style: { "border-width": 3, "border-color": p.focus, "border-style": "solid", "border-opacity": 1 },
    },
  ];
}

function elements(graph: Graph, colors: Record<Category, string>, ink: string, open: ReadonlySet<string>, grouping: Grouping): ElementDefinition[] {
  const d = drawing(graph, open);
  const byId = new Map(d.nodes.map((n) => [n.id, n]));
  const links = grouping === "layers" ? [...downwards(d.links, d.nodes), ...d.ties] : d.links;
  const hubs = new Set(d.links.flatMap((l) => [l.source, l.target]));
  // Which area each node is in: a repo's (the repo itself, its apps, and in Repos what hangs off
  // only them); in Categories an outside service's or resource's category; in Layers its row.
  const areaOf = (id: string | null): string | null => {
    const n = id ? byId.get(id) : undefined;
    if (!n) return null;
    if (grouping === "layers") return `row:${n.layer}`;
    if (n.kind === "repo") return areaId(n.id);
    if (n.kind === "service") return n.region ? areaId(n.region) : null;
    if (grouping === "categories" && (n.kind === "tool" || n.kind === "resource")) return `cat:${n.category}`;
    return null;
  };
  const area = (id: string, label: string, full: string, group: "repo" | "category" | "row", repo?: string): ElementDefinition => ({
    group: "nodes",
    data: { id, label, name: group === "repo" ? REPO_MARK + label : label, full, kind: "area", group, ...(repo ? { repo } : {}), shape: "round-rectangle", color: colors.code, size: 10 },
  });
  const areas: ElementDefinition[] =
    grouping === "layers"
      ? LAYERS.map((label, k) => area(`row:${k}`, label, label, "row"))
      : d.regions.map((r) => area(areaId(r.id), r.label, r.full, "repo", r.id));
  if (grouping === "categories") {
    const cats = new Set(d.nodes.filter((n) => n.kind === "tool" || n.kind === "resource").map((n) => n.category));
    for (const c of cats) areas.push(area(`cat:${c}`, CATEGORY_LABELS[c], CATEGORY_LABELS[c], "category"));
  }
  const nodes: ElementDefinition[] = d.nodes.map((n) => {
    const toolId = n.kind === "tool" && n.status !== "unrecognized" ? toolIdOf(n.id) : null;
    const logo = toolId ? toolIconUrl(toolId, 96) : null;
    const initials = n.kind === "tool" && !logo ? (n.status === "unrecognized" ? "?" : initialsOf(n.label)) : null;
    const base = n.kind === "service" ? 13 : n.kind === "tool" ? 26 * (n.size / 1.1) : n.kind === "chip" ? 18 : 13;
    const parent = areaOf(n.id) ?? (n.satellite ? areaOf(n.parent) : null);
    // In Layers a repo is a node on its row, named; otherwise it's the dot in its area's middle.
    const badge = grouping === "layers" && n.kind === "repo";
    return {
      group: "nodes",
      data: {
        id: n.id,
        label: n.kind === "repo" && !badge ? "" : n.label,
        ...(badge ? { badge: true, name: REPO_MARK + n.label, w: Math.round((n.label.length + 2) * 6.4 + 16) } : {}),
        layer: n.layer,
        full: n.full,
        kind: n.kind,
        status: n.status,
        ...(n.status === "connected" && (n.kind === "tool" || n.kind === "resource") ? { corner: true } : {}),
        ...(n.unused ? { unused: true } : {}),
        shape: n.kind === "chip" ? "ellipse" : SHAPES[n.kind],
        ...(logo ? { logo } : {}),
        ...(initials ? { initials, img: initialsImage(initials, ink) } : {}),
        ...(toolId && iconIsGlyph(toolId) ? { glyph: true } : {}),
        ...(n.satellite ? { satellite: true, hangs: n.parent } : {}),
        ...(n.twin ? { twin: true } : {}),
        ...(n.kind === "repo" && hubs.has(n.id) ? { hub: true } : {}),
        ...(parent ? { parent } : {}),
        color: colors[n.category],
        size: Math.round(base),
      },
    };
  });
  const lines: ElementDefinition[] = links.map((l) => ({
    group: "edges",
    data: {
      id: l.id,
      source: l.source,
      target: l.target,
      confidence: l.confirmed ? "confirmed" : "inferred",
      ...(l.forward ? { out: true } : {}),
      ...(l.backward ? { back: true } : {}),
    },
  }));
  return [...areas, ...nodes, ...lines];
}

/** What a click selects: a node; a repo's box, the repo; a category's box, the category (as the grid's box does). */
const selectable = (n: NodeSingular): string | null =>
  n.data("kind") !== "area"
    ? n.id()
    : n.data("group") === "category"
      ? `${CATEGORY_PREFIX}${n.id().slice("cat:".length)}`
      : ((n.data("repo") as string | undefined) ?? null);

/** A node as the 2D layouts see it: the room it takes across (its icon, or its name when that's wider) and down. */
type Cell = { id: string; area: string | null; layer: number; across: number; size: number; named: boolean };
/** Names are 10px Azeret Mono, cut off at 120px (the stylesheet's text-max-width). */
const CHAR = 6.4;
const NAME_MAX = 120;
/** The line a name takes under its icon. */
const NAME_ROOM = 18;
/** Between neighbours, and between a box and the next. */
const SPACE = 18;
/** A box's padding round what's in it (the stylesheet's), and its name on its top edge. */
const BOX_PAD = 12;
const BOX_HEAD = 12;

function cellsOf(cy: Core): Cell[] {
  return cy
    .nodes()
    .filter((x) => !x.isParent())
    .map((x) => {
      const label = String(x.data("label") ?? "");
      const badge = Boolean(x.data("badge"));
      // A satellite's name shows once zoomed in, so it gets room too; a chip's is inside it.
      const named = Boolean(label) && !badge && x.data("kind") !== "chip";
      const size = badge ? 18 : Number(x.data("size")) || 14;
      const across = badge ? Number(x.data("w")) : Math.max(size, named ? Math.min(NAME_MAX, label.length * CHAR + 4) : 0);
      return { id: x.id(), area: (x.data("parent") as string | undefined) ?? null, layer: Number(x.data("layer") ?? 0), across, size, named };
    });
}

/** How far down from one line of cells to the next: the biggest icon, a name under it, and a space. */
const pitchOf = (cells: Cell[]) => Math.max(...cells.map((c) => c.size)) + (cells.some((c) => c.named) ? NAME_ROOM : 0) + SPACE;

/** Cells in a grid of `cols` columns, each column as wide as its widest cell, round (0, 0). */
function grid(cells: Cell[], cols: number) {
  const widths = new Array<number>(cols).fill(0);
  cells.forEach((c, i) => (widths[i % cols] = Math.max(widths[i % cols], c.across)));
  const pitch = pitchOf(cells);
  const rows = Math.ceil(cells.length / cols);
  const w = widths.reduce((a, b) => a + b, 0) + SPACE * (cols - 1);
  const middles: number[] = [];
  widths.reduce((x, cw, i) => ((middles[i] = x + cw / 2), x + cw + SPACE), -w / 2);
  const at = new Map<string, { x: number; y: number }>();
  cells.forEach((c, i) => at.set(c.id, { x: middles[i % cols], y: (Math.floor(i / cols) - (rows - 1) / 2) * pitch }));
  return { at, w, h: rows * pitch - SPACE };
}

/** A cluster's grid: as many columns as make it a little wider than tall. */
function cluster(cells: Cell[]) {
  let best = grid(cells, 1);
  for (let cols = 2; cols <= cells.length; cols++) {
    const g = grid(cells, cols);
    if (Math.abs(Math.log(g.w / g.h / 1.3)) < Math.abs(Math.log(best.w / best.h / 1.3))) best = g;
  }
  return best;
}

/**
 * Categories: each repo's apps in a cluster in the middle, and each category's services and
 * resources in a cluster round them, on an oval the stage's shape (bigger categories first, round
 * the clock). Each cluster gets the room its names take, and the oval grows only until no two
 * boxes meet.
 */
function ringPositions(cells: Cell[], aspect: number, nameOf: (area: string) => string) {
  const groups = new Map<string, Cell[]>();
  for (const c of cells) groups.set(c.area ?? "", [...(groups.get(c.area ?? "") ?? []), c]);
  const at: Record<string, { x: number; y: number }> = {};
  const place = (g: ReturnType<typeof grid>, cx: number, cy: number) => g.at.forEach((p, id) => (at[id] = { x: cx + p.x, y: cy + p.y }));
  // A box is as wide as its name at least.
  const boxed = ([area, cs]: [string, Cell[]]) => {
    const g = cluster(cs);
    return { ...g, w: Math.max(g.w, area ? nameOf(area).length * CHAR + 8 : 0) };
  };
  // Half a box's size, with its padding, its name and half a space round it.
  const halves = (g: ReturnType<typeof grid>) => [g.w / 2 + BOX_PAD + SPACE / 2, g.h / 2 + BOX_PAD + BOX_HEAD / 2 + SPACE / 2];
  // The middle: repos' clusters (and anything in no area), biggest first, in rows about as wide
  // as the whole is tall.
  const middle = [...groups.entries()]
    .filter(([k]) => !k.startsWith("cat:"))
    .map(boxed)
    .sort((a, b) => b.w * b.h - a.w * a.h);
  const room = middle.reduce((a, g) => a + 4 * halves(g)[0] * halves(g)[1], 0);
  const across = Math.max(0, ...middle.map((g) => 2 * halves(g)[0]), Math.sqrt(room * 1.3));
  const shelves: { boxes: ReturnType<typeof grid>[]; w: number; h: number }[] = [];
  for (const g of middle) {
    const [hw, hh] = halves(g);
    const shelf = shelves.at(-1);
    if (shelf && shelf.w + 2 * hw <= across) {
      shelf.boxes.push(g);
      shelf.w += 2 * hw;
      shelf.h = Math.max(shelf.h, 2 * hh);
    } else shelves.push({ boxes: [g], w: 2 * hw, h: 2 * hh });
  }
  const tall = shelves.reduce((a, sh) => a + sh.h, 0);
  let y = -tall / 2;
  for (const sh of shelves) {
    let x = -sh.w / 2;
    for (const g of sh.boxes) {
      place(g, x + halves(g)[0], y + sh.h / 2);
      x += 2 * halves(g)[0];
    }
    y += sh.h;
  }
  const boxes = middle.length ? [{ x: 0, y: 0, hw: Math.max(...shelves.map((sh) => sh.w)) / 2, hh: tall / 2 }] : [];
  // The oval: each category takes a share of the way round as big as it is.
  const ring = [...groups.entries()]
    .filter(([k]) => k.startsWith("cat:"))
    .sort((a, b) => b[1].length - a[1].length)
    .map(boxed);
  const sizes = ring.map((g) => halves(g));
  const total = sizes.reduce((a, [hw, hh]) => a + hw + hh, 0);
  let turned = 0;
  const angles = sizes.map(([hw, hh]) => {
    const a = -Math.PI / 2 + ((turned + (hw + hh) / 2) / total) * 2 * Math.PI;
    turned += hw + hh;
    return a;
  });
  const stretch = Math.sqrt(Math.min(2, Math.max(0.6, aspect)));
  const meets = (a: { x: number; y: number; hw: number; hh: number }, b: typeof a) => Math.abs(a.x - b.x) < a.hw + b.hw && Math.abs(a.y - b.y) < a.hh + b.hh;
  const oval = (r: number) => sizes.map(([hw, hh], i) => ({ x: Math.cos(angles[i]) * r * stretch, y: Math.sin(angles[i]) * (r / stretch), hw, hh }));
  let r = Math.max(1, ...boxes.map((b) => Math.min(b.hw, b.hh)));
  for (let tries = 0; tries < 200; tries++) {
    const placed = oval(r);
    if (placed.every((a, i) => boxes.every((b) => !meets(a, b)) && placed.every((b, j) => j <= i || !meets(a, b)))) break;
    r *= 1.04;
  }
  oval(r).forEach((b, i) => place(ring[i], b.x, b.y));
  return at;
}

/**
 * Layers: rows top to bottom, each node under the middle of what links to it in the rows above (so
 * lines run mostly down, not across). Long rows wrap into lines that each keep that order, at the
 * width that best matches the stage's shape.
 */
function rowPositions(cells: Cell[], links: { source: string; target: string }[], aspect: number) {
  const above = new Map<string, string[]>();
  for (const l of links) above.set(l.target, [...(above.get(l.target) ?? []), l.source]);
  const rows = LAYERS.map((_, k) => cells.filter((c) => c.layer === k)).filter((row) => row.length);
  const widthOf = (line: Cell[]) => line.reduce((w, c) => w + c.across + SPACE, -SPACE);
  const lay = (width: number) => {
    const at: Record<string, { x: number; y: number }> = {};
    let y = 0;
    let bottom: number | null = null;
    let wide = 0;
    for (const row of rows) {
      const key = (c: Cell) => {
        const xs = (above.get(c.id) ?? []).map((id) => at[id]?.x).filter((x): x is number => x !== undefined);
        return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0;
      };
      const sorted = [...row].sort((a, b) => key(a) - key(b) || a.id.localeCompare(b.id));
      const lines = Math.max(1, Math.ceil(widthOf(sorted) / width));
      const pitch = pitchOf(row);
      const half = Math.max(...row.map((c) => c.size)) / 2;
      if (bottom !== null) y = bottom + 2 * BOX_PAD + BOX_HEAD + SPACE + half;
      for (let l = 0; l < lines; l++) {
        // Every lines-th node, so each line runs the row's order from left to right.
        const line = sorted.filter((_, i) => i % lines === l);
        const w = widthOf(line);
        wide = Math.max(wide, w);
        let x = -w / 2;
        for (const c of line) {
          at[c.id] = { x: x + c.across / 2, y: y + l * pitch };
          x += c.across + SPACE;
        }
      }
      bottom = y + (lines - 1) * pitch + half + (row.some((c) => c.named) ? NAME_ROOM : 0);
    }
    const top = rows.length ? Math.max(...rows[0].map((c) => c.size)) / 2 : 0;
    return { at, w: wide, h: (bottom ?? 0) + top };
  };
  const narrowest = Math.max(1, ...cells.map((c) => c.across));
  const widest = Math.max(narrowest, ...rows.map(widthOf));
  let best = lay(widest);
  for (let i = 0; i < 24; i++) {
    const tried = lay(narrowest * Math.pow(widest / narrowest, i / 24));
    if (Math.abs(Math.log(tried.w / tried.h / aspect)) < Math.abs(Math.log(best.w / best.h / aspect))) best = tried;
  }
  return best.at;
}

/** Most a fit zooms in: a small graph stays readable instead of filling the stage with giant nodes. */
const MAX_FIT_ZOOM = 1.8;

/** Space kept between the graph and a details panel beside it (px). */
const COVER_GAP = 16;

/** The stage less a details panel over it (on the right from tablets up; a sheet at the bottom on phones). */
function freeSpace(cy: Core, cover: HTMLElement | null | undefined): [number, number, number, number] {
  const W = cy.width();
  const H = cy.height();
  const el = cy.container();
  if (!el || !cover?.isConnected) return [0, 0, W, H];
  const a = el.getBoundingClientRect();
  const b = cover.getBoundingClientRect();
  if (!b.width || !b.height || b.left >= a.right || b.right <= a.left || b.top >= a.bottom || b.bottom <= a.top) return [0, 0, W, H];
  if (b.left > a.left + a.width * 0.35) return [0, 0, Math.max(W * 0.3, b.left - a.left - COVER_GAP), H];
  if (b.top > a.top + 60) return [0, 0, W, Math.max(60, b.top - a.top - COVER_GAP / 2)];
  return [0, 0, W, H];
}

/** Frames the whole graph in the space it has, animated unless the person prefers less motion. */
function fitGraph(cy: Core, cover?: HTMLElement | null, animate = true) {
  if (cy.destroyed() || !cy.elements().length) return;
  const eles = cy.elements();
  const bb = eles.boundingBox();
  const pad = 28;
  const [x0, y0, x1, y1] = freeSpace(cy, cover);
  const zoom = Math.min(MAX_FIT_ZOOM, (x1 - x0 - 2 * pad) / Math.max(1, bb.w), (y1 - y0 - 2 * pad) / Math.max(1, bb.h));
  const level = Math.max(cy.minZoom(), zoom);
  cy.scratch("_fitZoom", level); // the zoom readout counts from here
  const pan = { x: (x0 + x1) / 2 - level * (bb.x1 + bb.w / 2), y: (y0 + y1) / 2 - level * (bb.y1 + bb.h / 2) };
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  cy.stop(true, true);
  if (!animate || reduced) cy.viewport({ zoom: level, pan });
  else cy.animate({ zoom: level, pan, duration: 300, easing: "ease-out" });
}

/** Pans (keeping the zoom) so a node is inside the space the graph has, if it isn't. */
function bringIntoView(cy: Core, id: string, cover?: HTMLElement | null) {
  const n = cy.getElementById(id);
  if (n.empty()) return;
  const [x0, y0, x1, y1] = freeSpace(cy, cover);
  const p = n.renderedPosition();
  const m = 40;
  const dx = p.x < x0 + m ? x0 + m - p.x : p.x > x1 - m ? x1 - m - p.x : 0;
  const dy = p.y < y0 + m ? y0 + m - p.y : p.y > y1 - m ? y1 - m - p.y : 0;
  if (dx || dy) cy.animate({ panBy: { x: dx, y: dy }, duration: 300, easing: "ease-out" });
}

export function GraphNetwork({
  graph,
  selectedId,
  onSelect,
  highlight = null,
  handleRef,
  coverRef,
  grouping = "repos",
  onZoom,
}: {
  graph: Graph;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  /** Nodes to pick out; the rest fade. */
  highlight?: Set<string> | null;
  /** Fit and zoom, for the shared controls in GraphStage. */
  handleRef?: React.RefObject<{ fit: () => void; zoomBy: (factor: number) => void } | null>;
  /** The zoom, as a share of the fitted zoom (1 = fitted). */
  onZoom?: (k: number) => void;
  /** A details panel over part of the stage: the graph is framed in the space beside it. */
  coverRef?: React.RefObject<HTMLElement | null>;
  /** Repos, Layers or Categories (compound nodes for each). */
  grouping?: Grouping;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const cyRef = useRef<Core | null>(null);
  const dotsRef = useRef<HTMLCanvasElement>(null);
  const onSelectRef = useRef(onSelect);
  const onZoomRef = useRef(onZoom);
  const [ready, setReady] = useState(false);
  /** Nodes whose "+N" chip was opened. */
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  /** Where nodes were, by graph: going back to a graph (after Isolate) puts everything where it was. */
  const memoryRef = useRef(new Map<string, Record<string, { x: number; y: number }>>());
  const shownRef = useRef("");
  const coverAt = useRef(0);

  useEffect(() => {
    onSelectRef.current = onSelect;
  }, [onSelect]);
  useEffect(() => {
    onZoomRef.current = onZoom;
  }, [onZoom]);

  // Create the graph once.
  useEffect(() => {
    let cancelled = false;
    let cleanupScheme: (() => void) | undefined;
    (async () => {
      const [{ default: cytoscape }, { default: fcose }] = await Promise.all([import("cytoscape"), import("cytoscape-fcose")]);
      if (cancelled || !containerRef.current) return;
      cytoscape.use(fcose);
      const p = palette();
      const cy = cytoscape({
        container: containerRef.current,
        style: stylesheet(p),
        minZoom: 0.15,
        maxZoom: 3,
        boxSelectionEnabled: false,
        selectionType: "single",
      });
      // Frame the result once the layout has placed everything (fcose's own fit can run on the start positions).
      cy.on("layoutstop", () => requestAnimationFrame(() => fitGraph(cy, coverRef?.current)));
      cy.on("tap", "node", (evt: EventObject) => {
        const n = evt.target as NodeSingular;
        // A "+N" chip opens: the services in it take its place.
        if (isChip(n.id())) setOpen((o) => new Set([...o, n.id().slice("chip:".length)]));
        else {
          const id = selectable(n);
          if (id) onSelectRef.current(id); // a row's box isn't on the graph
        }
      });
      cy.on("tap", (evt: EventObject) => {
        if (evt.target === cy) onSelectRef.current(null);
      });
      let shown = 1;
      cy.on("zoom", () => {
        const k = cy.zoom() / ((cy.scratch("_fitZoom") as number | undefined) ?? cy.zoom());
        if (Math.round(k * 100) === Math.round(shown * 100)) return; // the readout is whole percents
        shown = k;
        onZoomRef.current?.(k);
      });
      // Pointing at a node shows its full name (and a satellite's name at any zoom).
      cy.on("mouseover", "node", (evt: EventObject) => evt.target.addClass("hover"));
      cy.on("mouseout", "node", (evt: EventObject) => evt.target.removeClass("hover"));
      const restyle = () => {
        const p = palette();
        cy.style(stylesheet(p));
        // Initials are pictures in the theme's ink: redraw them in the new one.
        cy.nodes("[initials]").forEach((n) => {
          n.data("img", initialsImage(String(n.data("initials")), p.ink));
        });
      };
      cleanupScheme = onTheme(restyle);
      // When the stage changes size (sidebar collapsed, window resized), fill the new space.
      let refit: number | undefined;
      const ro = new ResizeObserver(() => {
        cy.resize();
        window.clearTimeout(refit);
        refit = window.setTimeout(() => fitGraph(cy, coverRef?.current), 150);
      });
      ro.observe(containerRef.current);
      (containerRef.current as HTMLDivElement & { __ow2d?: unknown }).__ow2d = cy; // lets browser tests read the layout
      const prevCleanup = cleanupScheme;
      cleanupScheme = () => {
        prevCleanup?.();
        ro.disconnect();
        window.clearTimeout(refit);
      };
      cyRef.current = cy;
      setReady(true);
    })();
    return () => {
      cancelled = true;
      cleanupScheme?.();
      cyRef.current?.destroy();
      cyRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- created once; coverRef is a ref
  }, []);

  // Load elements and lay out whenever the set of nodes or links changes. A graph shown before (back
  // from Isolate) comes back where it was; an opened chip's services start next to it.
  const signature = `${graph.nodes.map((n) => `${n.id}:${n.status}${n.meta.Unused ? ":u" : ""}`).join("|")}#${graph.edges.length}#${[...open].join("|")}#${grouping}`;
  useEffect(() => {
    const cy = cyRef.current;
    if (!cy || !ready) return;
    const p = palette();
    const was: Record<string, { x: number; y: number }> = {};
    cy.nodes().forEach((n) => {
      if (!n.isParent()) was[n.id()] = { ...n.position() };
    });
    if (shownRef.current && Object.keys(was).length) memoryRef.current.set(shownRef.current, was);
    // Only a chip opened (same nodes, same grouping): keep everything where it was.
    const [before, now] = [shownRef.current.split("#"), signature.split("#")];
    const opened = before[0] === now[0] && before[3] === now[3];
    shownRef.current = signature;
    cy.elements().remove();
    cy.add(elements(graph, p.cat, p.ink, open, grouping));
    const saved = memoryRef.current.get(signature);
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (saved && cy.nodes().toArray().every((n) => (n as NodeSingular).isParent() || Boolean(saved[n.id()]))) {
      cy.layout({ name: "preset", positions: (n: NodeSingular) => saved[n.id()], fit: false } as never).run();
      return;
    }
    if (grouping === "categories") {
      // A ring of categories round the apps, laid out here (fcose overlaps the boxes).
      const at = ringPositions(cellsOf(cy), cy.width() > 0 && cy.height() > 0 ? cy.width() / cy.height() : 1.4, (area) =>
        String(cy.getElementById(area).data("label") ?? ""),
      );
      cy.layout({ name: "preset", positions: (x: NodeSingular) => at[x.id()] ?? { x: 0, y: 0 }, fit: false } as never).run();
      return;
    }
    if (grouping === "layers") {
      // Rows, laid out here (fcose would mix them).
      const at = rowPositions(
        cellsOf(cy),
        cy.edges().map((e) => ({ source: e.source().id(), target: e.target().id() })),
        cy.width() > 0 && cy.height() > 0 ? cy.width() / cy.height() : 1.4,
      );
      cy.layout({ name: "preset", positions: (x: NodeSingular) => at[x.id()] ?? { x: 0, y: 0 }, fit: false } as never).run();
      return;
    }
    const n = graph.nodes.length;
    if (opened) {
      // Everything stays where it was; what's new starts on the chip it came from.
      cy.nodes().forEach((node) => {
        if (node.isParent()) return;
        const hangs = node.data("hangs") as string | undefined;
        const at = was[node.id()] ?? (hangs ? (was[`chip:${hangs}`] ?? was[hangs]) : undefined);
        if (at) node.position(at);
      });
    }
    cy.layout({
      name: "fcose",
      quality: n > 250 ? "draft" : "default",
      randomize: !opened,
      animate: !reduced && n < 250,
      animationDuration: 650,
      fit: false,
      nodeSeparation: 60,
      idealEdgeLength: (e: { source: () => NodeSingular; target: () => NodeSingular }) =>
        e.source().data("satellite") || e.target().data("satellite") ? 30 : 70,
      nodeRepulsion: (node: NodeSingular) => (node.data("satellite") ? 1500 : 6500),
      edgeElasticity: () => 0.35,
      gravity: 0.3,
      numIter: 2500,
      packComponents: true,
    } as never).run();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- signature captures the graph's shape
  }, [signature, ready]);

  // Selection: highlight the node and its direct neighbours (a repo with its apps, a category with
  // its services). Otherwise pick
  // out the highlighted ones. Names of what's lit show at any zoom. A service folded into a chip is
  // shown first; the graph moves into the space beside the details panel, keeping the node in view.
  useEffect(() => {
    const cy = cyRef.current;
    if (!cy || !ready) return;
    // A category is selected as the grid has it ("category:<category>"); here it's its box.
    const selected = selectedId?.startsWith(CATEGORY_PREFIX) ? `cat:${selectedId.slice(CATEGORY_PREFIX.length)}` : selectedId;
    if (selected && cy.getElementById(selected).empty()) {
      const chip = cy.nodes().filter((n) => isChip(n.id()) && graphMembers(graph, open, n.id()).includes(selected));
      if (chip.nonempty()) {
        setOpen((o) => new Set([...o, chip.first().id().slice("chip:".length)]));
        return;
      }
    }
    cy.batch(() => {
      cy.elements().removeClass("faded lit mark show").unselect();
      if (selected) {
        const node = cy.getElementById(selected);
        if (node.empty()) return;
        node.select();
        let group = node.union(cy.collection());
        if (node.data("kind") === "repo") {
          const area = cy.getElementById(areaId(selected));
          area.select();
          group = group.union(area.children().filter((c) => c.data("kind") === "service"));
        }
        // A category: everything in its box.
        if (node.data("group") === "category") group = node.children().union(cy.collection());
        const hood = group.closedNeighborhood().union(group.parent());
        cy.elements().not(hood).addClass("faded");
        group.connectedEdges().addClass("lit");
        hood.nodes().addClass("show");
        return;
      }
      if (!highlight) return;
      const marked = cy.nodes().filter((n) => highlight.has(n.id()) || (isChip(n.id()) && graphMembers(graph, open, n.id()).some((m) => highlight.has(m))));
      marked.addClass("mark show");
      marked.connectedEdges().addClass("mark");
      cy.elements().not(marked).not(marked.connectedEdges()).not(marked.connectedEdges().connectedNodes()).not(marked.parents()).addClass("faded");
    });
    // The details panel opened or closed: frame the graph in the space it leaves; else keep the node in view.
    const frame = requestAnimationFrame(() => {
      const covered = freeSpace(cy, coverRef?.current)[2] + freeSpace(cy, coverRef?.current)[3];
      if (Math.abs(covered - coverAt.current) > 4) {
        coverAt.current = covered;
        fitGraph(cy, coverRef?.current);
      } else if (selected) bringIntoView(cy, selected, coverRef?.current);
    });
    return () => cancelAnimationFrame(frame);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- coverRef is a ref; signature covers graph and open
  }, [selectedId, highlight, ready, signature]);

  // Traffic: dots along the selection's lines that carry it (the lit ones), the way it flows: from an
  // app to what it calls, from a service to the app it sends webhooks to; both ways when both. Drawn
  // each frame while something is selected; with reduced motion they stand still.
  useEffect(() => {
    const cy = cyRef.current;
    const canvas = dotsRef.current;
    const g = canvas?.getContext("2d");
    const box = containerRef.current as (HTMLDivElement & { __ow2dDots?: () => unknown }) | null;
    if (!cy || !canvas || !g || !ready) return;
    const accent = palette().accent;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let lines: { link: string; from: string; to: string; at: [number, number][] }[] = [];
    if (box) box.__ow2dDots = () => lines; // for browser tests
    let raf = 0;
    const draw = (now: number) => {
      const dpr = window.devicePixelRatio || 1;
      const W = canvas.clientWidth;
      const H = canvas.clientHeight;
      if (canvas.width !== Math.round(W * dpr) || canvas.height !== Math.round(H * dpr)) {
        canvas.width = Math.round(W * dpr);
        canvas.height = Math.round(H * dpr);
      }
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, W, H);
      const z = cy.zoom();
      const gap = DOT_GAP * z;
      const travelled = reduced ? gap / 2 : ((now / 1000) * DOT_SPEED * z) % gap;
      g.fillStyle = accent;
      lines = [];
      cy.edges(".lit").forEach((e) => {
        const a = e.renderedSourceEndpoint();
        const b = e.renderedTargetEndpoint();
        for (const [on, from, to, ids] of [
          [e.data("out"), a, b, [e.source().id(), e.target().id()]],
          [e.data("back"), b, a, [e.target().id(), e.source().id()]],
        ] as const) {
          if (!on) continue;
          const dx = to.x - from.x;
          const dy = to.y - from.y;
          const len = Math.hypot(dx, dy) || 1;
          const at: [number, number][] = [];
          for (let d = travelled; d < len; d += gap) {
            const x = from.x + (dx * d) / len;
            const y = from.y + (dy * d) / len;
            g.beginPath();
            g.arc(x, y, DOT_RADIUS, 0, Math.PI * 2);
            g.fill();
            at.push([x, y]);
          }
          lines.push({ link: e.id(), from: ids[0], to: ids[1], at });
        }
      });
      raf = requestAnimationFrame(draw);
    };
    if (selectedId) raf = requestAnimationFrame(draw);
    else g.clearRect(0, 0, canvas.width, canvas.height);
    return () => {
      cancelAnimationFrame(raf);
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.clearRect(0, 0, canvas.width, canvas.height);
      lines = [];
    };
  }, [selectedId, ready, signature]);

  useEffect(() => {
    if (!handleRef) return;
    handleRef.current = {
      fit: () => cyRef.current && fitGraph(cyRef.current, coverRef?.current),
      zoomBy: (factor: number) => {
        const cy = cyRef.current;
        if (!cy) return;
        const base = (cy.scratch("_fitZoom") as number | undefined) ?? cy.zoom();
        const level = Math.max(cy.minZoom(), base * 0.4, Math.min(cy.maxZoom(), base * 3, cy.zoom() * factor));
        const [x0, y0, x1, y1] = freeSpace(cy, coverRef?.current);
        const c = { x: (x0 + x1) / 2, y: (y0 + y1) / 2 };
        const p = cy.pan();
        const k = level / cy.zoom();
        cy.stop(true, true);
        cy.animate({ zoom: level, pan: { x: c.x - (c.x - p.x) * k, y: c.y - (c.y - p.y) * k }, duration: 200, easing: "ease-out" });
      },
    };
  }, [handleRef, coverRef]);

  return (
    <div className="absolute inset-0">
      <div ref={containerRef} className="h-full w-full" aria-label="Network graph of your systems" role="img" />
      <canvas ref={dotsRef} className="pointer-events-none absolute inset-0 h-full w-full" aria-hidden="true" />
    </div>
  );
}

/** The services folded into a chip. */
function graphMembers(graph: Graph, open: ReadonlySet<string>, chip: string) {
  return drawing(graph, open).nodes.find((n) => n.id === chip)?.members ?? [];
}
