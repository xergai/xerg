import { CATEGORY_LABELS, TRAFFIC_LINKS, type Category, type Graph, type GraphNode } from "@/lib/graph/types";
import { resourceVendors } from "@/lib/graph/resources";
import { repoOwner, repoShortName } from "@/lib/scanner/repo-id";
import { trimLabel } from "./drawing";

/**
 * The grid view's layout, worked out without a browser: your code as one block in the middle (a
 * column per repo, its apps listed under it) and the outside services in a box per category round
 * it: a row above, a row below and a column each side. Boxes never overlap each other or the block.
 * Every service is the same tile; a service's cloud resources aren't tiles of their own (its details
 * list them), unless no service of theirs is on the graph.
 */

export const TILE = 24;
const TILE_GAP = 12;
const PAD = 14;
/** Room a box's name takes above it. */
export const LABEL_H = 22;
const REPO_ROW = 34;
const APP_ROW = 28;
const APPS_PER_COLUMN = 10;
const CORE_PAD_X = 28;
const COLUMN_GAP = 36;
const MAX_CORE_W = 760;
/** Between the block and the rows above and below it (the lines and their counts are drawn there). */
const GAP_V = 120;
/** Between the block and the columns beside it. */
const GAP_H = 72;
/** Least room between two boxes in a row. */
const GAP_ROW = 44;
/** Between two boxes stacked in a side column. */
const GAP_STACK = 36;

/** Categories in the order they're placed: the top row from the left, then the sides, then the bottom row. */
const ORDER: Category[] = [
  "ai",
  "database",
  "storage",
  "hosting",
  "cloud",
  "observability",
  "analytics",
  "auth",
  "devtools",
  "ci",
  "code",
  "messaging",
  "queue",
  "payments",
  "infra",
  "unknown",
];

/** Width of text in Azeret Mono (about 0.62em a character). */
export const textWidth = (text: string, size: number) => text.length * size * 0.62;

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface GridApp {
  id: string;
  label: string;
  full: string;
  x: number;
  y: number;
}

export interface GridRepo {
  id: string;
  label: string;
  full: string;
  x: number;
  y: number;
  apps: GridApp[];
}

export interface GridTile {
  /** The node drawn: a service, or a cloud resource with no service on the graph. */
  id: string;
  x: number;
  y: number;
}

export interface GridGroup extends Box {
  category: Category;
  label: string;
  /** The room it takes across: the box, or its name when that's wider. */
  span: number;
  tiles: GridTile[];
}

export interface GridLayout {
  core: Box;
  repos: GridRepo[];
  groups: GridGroup[];
  /** Everything drawn, names included. */
  bounds: Box;
  /** For each tile: the apps (or repos) that use it. */
  users: Map<string, string[]>;
  /** Each app-to-tile line ("<app>><tile>"), as the organic view draws a line: confirmed or found in code, and which way traffic flows. */
  links: Map<string, GridLink>;
  /** Cloud resources drawn as their service's tile. */
  folded: Map<string, string>;
  /** Apps, and repos, by repo. */
  appsOf: Map<string, string[]>;
}

export interface GridLink {
  confirmed: boolean;
  /** Traffic from the app to the service (it calls it), and back (the service sends it webhooks). */
  out: boolean;
  back: boolean;
}

const isCode = (n: GraphNode | undefined) => n?.kind === "repo" || n?.kind === "service";

const repoShort = (id: string, owners: number) => {
  const full = id.slice("repo:".length);
  return owners === 1 ? repoShortName(full) || full : full;
};

const clipName = (s: string, max = 26) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

/** Columns for a box of n tiles: a single row up to three, then about square, at most six across. */
export function tileColumns(n: number) {
  return n <= 3 ? Math.max(1, n) : n <= 4 ? 2 : n <= 6 ? 3 : n <= 12 ? 4 : n <= 20 ? 5 : 6;
}

/**
 * Lays the graph out. `aspect` is the drawing's width over its height: rows are spread that wide when
 * there's room, so the graph fills the screen instead of bunching in the middle.
 */
export function gridLayout(graph: Graph, aspect = 1.6): GridLayout {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));

  // Repos and their apps (a repo contains its apps).
  const appsOf = new Map<string, string[]>();
  const repoOf = new Map<string, string>();
  for (const e of graph.edges) {
    if (e.kind !== "contains" || byId.get(e.source)?.kind !== "repo" || byId.get(e.target)?.kind !== "service" || repoOf.has(e.target)) continue;
    repoOf.set(e.target, e.source);
    appsOf.set(e.source, [...(appsOf.get(e.source) ?? []), e.target]);
  }
  const repoNodes = graph.nodes.filter((n) => n.kind === "repo");
  const owners = new Set(repoNodes.map((r) => repoOwner(r.id.slice(5)))).size;
  repoNodes.sort((a, b) => repoShort(a.id, owners).localeCompare(repoShort(b.id, owners)));
  // Apps whose repo isn't on the graph (left from an older graph) get a column of their own.
  const orphans = graph.nodes.filter((n) => n.kind === "service" && !repoOf.has(n.id));

  // Tiles: services, and resources whose service isn't on the graph. A resource's users are its service's.
  const vendors = resourceVendors(graph);
  const folded = new Map<string, string>();
  for (const [res, vendor] of vendors) if (byId.has(res) && byId.has(vendor)) folded.set(res, vendor);
  const tileOf = (id: string) => folded.get(id) ?? id;
  const outside = graph.nodes.filter((n) => (n.kind === "tool" || n.kind === "resource") && !folded.has(n.id));

  const users = new Map<string, Set<string>>();
  const links = new Map<string, GridLink>();
  for (const n of outside) users.set(n.id, new Set());
  for (const e of graph.edges) {
    const fromCode = isCode(byId.get(e.source));
    const [code, other] = fromCode ? [e.source, e.target] : [e.target, e.source];
    if (!isCode(byId.get(code)) || isCode(byId.get(other))) continue;
    const tile = tileOf(other);
    if (!users.has(tile)) continue;
    users.get(tile)!.add(code);
    const key = `${code}>${tile}`;
    const link = links.get(key) ?? { confirmed: false, out: false, back: false };
    link.confirmed ||= e.confidence === "confirmed";
    if (!e.mcp && TRAFFIC_LINKS.has(e.kind)) link[fromCode ? "out" : "back"] = true;
    links.set(key, link);
  }

  // The block: a column per repo (apps past APPS_PER_COLUMN wrap into another column under the
  // same name), wrapped into rows of columns no wider than MAX_CORE_W.
  type Column = { id: string; label: string; full: string; apps: { id: string; label: string; full: string }[]; w: number; appW: number };
  const column = (id: string, label: string, full: string, apps: Column["apps"]): Column => {
    const sub = Math.max(1, Math.ceil(apps.length / APPS_PER_COLUMN));
    const appW = Math.max(0, ...apps.map((a) => 16 + textWidth(a.label, 11))) + COLUMN_GAP / 2;
    return { id, label, full, apps, appW, w: Math.max(16 + textWidth(label, 12), sub * appW - COLUMN_GAP / 2) };
  };
  const columns: Column[] = repoNodes.map((r) => {
    const full = r.id.slice(5);
    const apps = (appsOf.get(r.id) ?? [])
      .map((id) => byId.get(id)!)
      .map((a) => ({ id: a.id, full: a.label, label: clipName(trimLabel(a.label, full)) }))
      .sort((a, b) => a.label.localeCompare(b.label));
    return column(r.id, clipName(repoShort(r.id, owners)), full, apps);
  });
  if (orphans.length) {
    const apps = orphans.map((a) => ({ id: a.id, full: a.label, label: clipName(a.label) })).sort((a, b) => a.label.localeCompare(b.label));
    columns.push(column("", "other apps", "Apps whose repo isn't on the graph", apps));
  }
  const lines: Column[][] = [];
  for (const c of columns) {
    const line = lines[lines.length - 1];
    const used = line ? line.reduce((s, x) => s + x.w + COLUMN_GAP, 0) : Infinity;
    if (!line || used + c.w > MAX_CORE_W) lines.push([c]);
    else line.push(c);
  }
  const rowsIn = (c: Column) => Math.min(APPS_PER_COLUMN, c.apps.length);
  const lineH = (line: Column[]) => REPO_ROW + 4 + Math.max(0, ...line.map(rowsIn)) * APP_ROW + 12;
  const coreW = Math.max(240, CORE_PAD_X * 2 + Math.max(0, ...lines.map((l) => l.reduce((s, c) => s + c.w, 0) + COLUMN_GAP * (l.length - 1))));
  const coreH = Math.max(96, 16 + lines.reduce((s, l) => s + lineH(l), 0));
  const core: Box = { x: -coreW / 2, y: -coreH / 2, w: coreW, h: coreH };
  const repos: GridRepo[] = [];
  let ly = core.y + 16;
  for (const line of lines) {
    let lx = core.x + CORE_PAD_X;
    for (const c of line) {
      repos.push({
        id: c.id,
        label: c.label,
        full: c.full,
        x: lx + 7,
        y: ly + 18,
        apps: c.apps.map((a, i) => ({
          ...a,
          x: lx + 7 + Math.floor(i / APPS_PER_COLUMN) * c.appW,
          y: ly + REPO_ROW + 4 + 14 + (i % APPS_PER_COLUMN) * APP_ROW,
        })),
      });
      lx += c.w + COLUMN_GAP;
    }
    ly += lineH(line);
  }

  // The boxes, each sized to its tiles.
  const byCategory = new Map<Category, GraphNode[]>();
  for (const n of outside) {
    const cat = n.status === "unrecognized" ? "unknown" : n.category;
    byCategory.set(cat, [...(byCategory.get(cat) ?? []), n]);
  }
  const rank = (c: Category) => (ORDER.includes(c) ? ORDER.indexOf(c) : ORDER.length - 1);
  const groups: GridGroup[] = [...byCategory.entries()]
    .sort(([a], [b]) => rank(a) - rank(b))
    .map(([category, list]) => {
      // Connected first, then by name.
      list.sort((a, b) => Number(b.status === "connected") - Number(a.status === "connected") || a.label.localeCompare(b.label));
      const cols = tileColumns(list.length);
      const rows = Math.ceil(list.length / cols);
      const label = CATEGORY_LABELS[category];
      const w = PAD * 2 + cols * TILE + (cols - 1) * TILE_GAP;
      return {
        category,
        label,
        x: 0,
        y: 0,
        w,
        h: PAD * 2 + rows * TILE + (rows - 1) * TILE_GAP,
        // Names are 10px capitals spaced 0.12em.
        span: Math.max(w, `${label}  ${list.length}`.length * 10 * 0.74 + 4),
        tiles: list.map((n, j) => ({ id: n.id, x: PAD + (j % cols) * (TILE + TILE_GAP), y: PAD + Math.floor(j / cols) * (TILE + TILE_GAP) })),
      };
    });

  // Which go where: from 5 boxes on, one each side (two from 13), the rest split between the rows.
  const n = groups.length;
  let sides = n >= 13 ? 2 : n >= 5 ? 1 : 0;
  const stackH = (list: GridGroup[]) => list.reduce((s, g) => s + LABEL_H + g.h, 0) + GAP_STACK * Math.max(0, list.length - 1);
  // Two a side only when they fit beside the block without pushing the rows much further out.
  if (sides === 2 && Math.max(stackH(groups.slice(0, 2)), stackH(groups.slice(-2))) > coreH + GAP_V) sides = 1;
  const rest = n - sides * 2;
  const topCount = Math.ceil(rest / 2);
  const top = groups.slice(0, topCount);
  const left = groups.slice(topCount, topCount + sides);
  const right = groups.slice(topCount + sides, topCount + sides * 2);
  const bottom = groups.slice(topCount + sides * 2);

  // Rows sit far enough out to clear the side columns.
  const sideH = Math.max(stackH(left), stackH(right));
  const gap = Math.max(GAP_V, (sideH - coreH) / 2 + 48);
  const topH = Math.max(0, ...top.map((g) => g.h));
  const bottomH = Math.max(0, ...bottom.map((g) => g.h));
  const rowW = (list: GridGroup[]) => list.reduce((s, g) => s + g.span, 0) + GAP_ROW * Math.max(0, list.length - 1);
  const sideW = (list: GridGroup[]) => Math.max(0, ...list.map((g) => g.span));
  // The side columns sit at the rows' ends, so the wider one sets how far out both are.
  const middleW = left.length || right.length ? 2 * (Math.max(sideW(left), sideW(right)) + GAP_H) + coreW : coreW;
  const totalH = (top.length ? topH + LABEL_H + gap : 0) + coreH + (bottom.length ? gap + LABEL_H + bottomH : 0);
  const needed = Math.max(rowW(top), rowW(bottom), middleW);
  // Spread wider when the screen is, but not much past what the boxes need.
  const width = Math.max(needed, Math.min(totalH * aspect, needed * 1.5));

  const spread = (list: GridGroup[], y: (g: GridGroup) => number) => {
    if (!list.length) return;
    const room = (width - list.reduce((s, g) => s + g.span, 0)) / list.length;
    let x = -width / 2 + room / 2;
    for (const g of list) {
      g.x = x;
      g.y = y(g);
      x += g.span + room;
    }
  };
  spread(top, (g) => core.y - gap - g.h);
  spread(bottom, () => core.y + coreH + gap + LABEL_H);
  const stack = (list: GridGroup[], x: (g: GridGroup) => number) => {
    let y = -stackH(list) / 2 + LABEL_H;
    for (const g of list) {
      g.x = x(g);
      g.y = y;
      y += g.h + GAP_STACK + LABEL_H;
    }
  };
  stack(left, () => -width / 2);
  stack(right, (g) => width / 2 - g.span);

  const all: Box[] = [core, ...groups.map((g) => ({ x: g.x, y: g.y - LABEL_H, w: g.span, h: g.h + LABEL_H }))];
  // Long app names can run past the block's edge.
  for (const r of repos) for (const a of r.apps) all.push({ x: a.x, y: a.y, w: 16 + textWidth(a.label, 11), h: 1 });
  const x0 = Math.min(...all.map((b) => b.x));
  const y0 = Math.min(...all.map((b) => b.y)) - LABEL_H; // the block's own name sits above it
  const x1 = Math.max(...all.map((b) => b.x + b.w));
  const y1 = Math.max(...all.map((b) => b.y + b.h));

  return {
    core,
    repos,
    groups,
    bounds: { x: x0, y: y0, w: x1 - x0, h: y1 - y0 },
    users: new Map([...users].map(([id, set]) => [id, [...set]])),
    links,
    folded,
    appsOf: new Map([...appsOf].map(([repo, apps]) => [repo, apps])),
  };
}

/** Where the line from a's middle towards b's middle leaves a. */
export function edgePoint(a: Box, b: Box): [number, number] {
  const cx = a.x + a.w / 2;
  const cy = a.y + a.h / 2;
  const dx = b.x + b.w / 2 - cx;
  const dy = b.y + b.h / 2 - cy;
  const t = Math.min(Math.abs(a.w / 2 / (dx || 1e-6)), Math.abs(a.h / 2 / (dy || 1e-6)));
  return [cx + dx * t, cy + dy * t];
}

/** True when two boxes overlap (for tests). */
export const overlaps = (a: Box, b: Box) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
