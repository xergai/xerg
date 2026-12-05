"use client";

import { useEffect, useRef } from "react";
import type { ForceGraph3DInstance } from "3d-force-graph";
import type * as THREE from "three";
import type { CSS2DObject } from "three/examples/jsm/renderers/CSS2DRenderer.js";
import type { Graph } from "@/lib/graph/types";
import { onTheme } from "@/lib/theme";
import { EMBEDDED_ZOOM, isChip, type Grouping } from "./drawing";

import {
  ICON_ONLY_FRACTION,
  clearTextures,
  nodeTexture,
  readPalette,
  toVisual,
  type Palette,
  type VisualLink,
  type VisualNode,
} from "./visuals";

/** The room an app keeps in the layout: its size before apps were drawn smaller (APP_SIZE), so its name still fits. */
const APP_ROOM = 1.15;
/**
 * The room a service two or more apps use keeps in the layout: its size from before every service
 * was drawn one size (1.25× a service's 1.1). Drawn smaller, they'd pack the middle tighter and
 * hide apps' names, as smaller apps did.
 */
const SHARED_ROOM = 1.375;
/** A node's size as the layout sees it. */
const layoutSize = (n: FNode) => (n.shared ? SHARED_ROOM : n.size);

/**
 * 3D graph on 3d-force-graph (Three.js + live d3-force-3d physics).
 * Slowly orbits; any touch, drag or selection pauses it, and it resumes after a few idle seconds.
 * Pointing at a node holds the orbit and magnifies it, and its neighbours a little, like the macOS
 * Dock. Clicks and hovers are picked in screen space (nearest icon or name), not by the sprites.
 * The layout is shaped to the drawing area and framed by what's on screen, names included; with a
 * details panel open, in the space beside it.
 * Repos are soft areas round their apps (drawn on a canvas behind the scene), named at the top.
 * Icons are sprites (nearer ones look bigger); labels are HTML so they stay sharp and readable.
 */

type FNode = VisualNode & {
  x?: number;
  y?: number;
  z?: number;
  vx?: number;
  vy?: number;
  vz?: number;
  fx?: number;
  fy?: number;
  fz?: number;
  /** Connected piece of the graph this node belongs to, and how many nodes it has. */
  comp?: number;
  compSize?: number;
  /** The repo whose area it's drawn in: the repo itself, its apps, and what hangs off only them. */
  area?: string | null;
};
type FLink = Omit<VisualLink, "source" | "target"> & { source: string | FNode; target: string | FNode };

interface OrbitLike {
  autoRotate: boolean;
  autoRotateSpeed: number;
  enableDamping: boolean;
  enableZoom: boolean;
  enablePan: boolean;
  target: THREE.Vector3;
  addEventListener: (type: string, fn: () => void) => void;
  update: (deltaTime?: number | null) => boolean;
}

const ROTATE_SPEED = 0.8; // one turn in about 75 seconds
const RESUME_AFTER_MS = 6000;
/** After pointing at a node, the orbit resumes this long after the pointer leaves the nodes. */
const RESUME_AFTER_HOVER_MS = 2000;
/** How often the framing that follows the turn is worked out again (it's eased toward on every frame). */
const FOLLOW_MS = 120;
const UNIT = 13; // world size of the icon of a node with size 1
/** Horizontal field of view: near nodes look about twice the size of far ones, without distortion. */
const HFOV_DEG = 46;
/** Panel area (px²) per visible label; beyond that, labels show only on the nearest nodes. */
const LABEL_AREA = 11000;
/**
 * Nodes nearer than the centre don't grow past a centre node's size (vs. 1.45× before 2026-10-27):
 * only some services are near at a time, so growing made a few look far bigger than the rest. Far
 * ones still shrink with distance, which keeps the depth.
 */
const MAX_GROW = 1;
/** Share of the drawing area the graph (icons and areas) may take on its limiting side. */
const FILL = 0.94;
/** Share names may take, using the margin. */
const NAMES_FILL = 0.99;
/** Framed tiles are never bigger than this (px). Closer in, tiles shrink in the world instead, so a small graph spreads out. */
const MAX_TILE_PX = 56;
/** How far tiles shrink for that: to half their size, so a small graph spreads out to twice its spacing at most. */
const MIN_TILE_SCALE = 0.5;

// Dock-style magnification: the node under the pointer, and a smaller wave around it.
const HOVER_GROW = 1.5;
const WAVE_GROW = 0.15;
const WAVE_RADIUS = 80; // px
const GROW_EASE_MS = 50; // time constant: about 95% of the way in 150 ms
/** How far names stick out past the icons at each side (px), for shaping the layout, until they're measured. */
const NAME_ROOM = 40;
/** Smallest hit area around a node's centre (radius, px): about 28px across. */
const MIN_HIT = 14;

// Layout.
const LINK_DISTANCE = 42;
/** Satellites (services with one line) sit this close to their node; apps this close to their repo's middle. */
const SATELLITE_DISTANCE = 16;
const TIE_DISTANCE = 24;
const CHARGE = -200;
const SATELLITE_CHARGE = -30;
/** Repulsion reaches this far, so far-off pieces aren't pushed further out. */
const CHARGE_RANGE = 260;
/** Areas closer than this (world units) are pushed apart, so each repo's area stays its own. */
const AREA_GAP = 16;
/** Layers: the height between rows (world units). */
const ROW_GAP = 70;
/** Layers, top down: repos, apps, outside services, cloud and hosting. */
const rowY = (layer: number) => (1.5 - layer) * ROW_GAP;
/** Categories: how far from the apps in the middle each category's area is pulled (world units). */
const CATEGORY_RING = 130;

/**
 * A satellite's name shows once its icon is this big on screen, or when it's pointed at or picked
 * out. Framed, a satellite is at most about 35px (MAX_TILE_PX, its size, and MAX_GROW), so this
 * takes zooming in by hand; below that, names popping in as the camera moved would stop the
 * framing short.
 */
const SATELLITE_NAME_PX = 44;
/** Room round a repo's apps inside its area (px). */
const AREA_PAD = 12;
/** Space kept between the graph and a details panel beside it (px). */
const COVER_GAP = 16;

/**
 * Dots on the selected node's traffic lines: how fast they move (world units a second) and how far
 * apart they are. The same on every line, so they show which way traffic flows, not how much.
 */
const DOT_SPEED = 24;
const DOT_GAP = 20;
const DOT_PX = 5;
const MAX_DOTS = 2000;

/** Vertical field of view (degrees) that keeps the horizontal one constant at any panel shape. */
function fovFor(aspect: number) {
  const tv = Math.tan((HFOV_DEG * Math.PI) / 360) / aspect;
  return Math.min(70, Math.max(12, (2 * Math.atan(tv) * 180) / Math.PI));
}

/**
 * How far the camera looks down: more on squarer panels, where there's room to show depth. Layers'
 * rows are flat, so they're looked at almost level, as bands.
 */
function elevationFor(aspect: number, grouping: Grouping = "repos") {
  if (grouping === "layers") return (5 * Math.PI) / 180;
  return (Math.min(26, Math.max(12, 30 - (aspect - 1) * 9)) * Math.PI) / 180;
}

/**
 * Height / width of the layout (an ellipsoid round the vertical axis, which the camera orbits) that
 * fills a W×H panel from this elevation: wider than tall on landscape panels, taller on portrait
 * ones. Names stick out past the icons at the sides and below, so the icons get the panel less
 * that room. Round seen from above, its width is the same from every side as it turns.
 */
function heightRatioFor(W: number, H: number, elevation: number, room = NAME_ROOM) {
  const aspect = Math.max(0.2 * W, W - 2 * room) / Math.max(1, H - 24);
  const s = Math.sin(elevation);
  return Math.min(2.6, Math.max(0.3, Math.sqrt(Math.max(0, 1 / (aspect * aspect) - s * s)) / Math.cos(elevation)));
}

interface NodeParts {
  node: FNode;
  group: THREE.Group;
  kind: VisualNode["kind"];
  sprite: THREE.Sprite;
  /** The HTML label's box; removed by hand when the graph reloads (three.js leaves it behind). */
  box: HTMLDivElement;
  text: HTMLSpanElement;
  /** Null for repos: their name sits at the top of their area, placed each frame. */
  labelObj: CSS2DObject | null;
  /** A service with one line: small, and named only when zoomed in, pointed at or picked out. */
  satellite: boolean;
  base: number;
  /** The tile scale its label's offset below the icon was set for. */
  tile: number;
  /** 1.3 for the selected node. */
  grow: number;
  /** Hover magnification now, and where it's heading. */
  mag: number;
  /** Last applied sprite scale, to skip redundant updates. */
  applied: number;
  /** Dimmed because another node is selected. */
  dim: boolean;
  /** Label always shown: repos, apps, twins (a logo whose company has another node), and `near` ones. */
  keep: boolean;
  /** The selected node and its neighbours, or what's picked out. */
  near: boolean;
  /** Apparent size relative to a node at the centre of the view (bigger = nearer). */
  depth: number;
  scale: string;
  opacity: string;
  /** The label's opacity this frame, before names covering the hovered node step back. */
  want: number;
  /** The label's size in px before scaling, measured once it's on the page. */
  lw: number;
  lh: number;
  // Where it was drawn last frame, for picking: centre, icon half-size, label box (null if hidden).
  sx: number;
  sy: number;
  half: number;
  label: [number, number, number, number] | null;
  front: boolean;
}

const endId = (end: string | FNode) => (typeof end === "string" ? end : end.id);
/** The middle of an area, not a node with an icon: a repo (in Repos and Categories), or a category. */
const anchorKind = (kind: VisualNode["kind"]) => kind === "repo" || kind === "category";

type Box = [number, number, number, number];

/**
 * A camera looking at `target` from `pos` (up is +y), as px on a W×H panel. `cx`, `cy` is where
 * the target shows: the middle of the panel, or of the space beside a details panel.
 */
interface View {
  pos: [number, number, number];
  target: [number, number, number];
  fovDeg: number;
  W: number;
  H: number;
  cx: number;
  cy: number;
}

/** Projects world points for a view: screen x, y (px), px per world unit there, and depth along the view. */
function projector(v: View) {
  const [px, py, pz] = v.pos;
  let fx = v.target[0] - px,
    fy = v.target[1] - py,
    fz = v.target[2] - pz;
  const fl = Math.hypot(fx, fy, fz) || 1;
  fx /= fl;
  fy /= fl;
  fz /= fl;
  // right = forward × up(0,1,0); up' = right × forward
  let rx = -fz,
    rz = fx;
  const rl = Math.hypot(rx, rz) || 1;
  rx /= rl;
  rz /= rl;
  const ux = -rz * fy,
    uy = rz * fx - rx * fz,
    uz = rx * fy;
  const t = Math.tan((v.fovDeg * Math.PI) / 360);
  const half = v.H / 2;
  return (x: number, y: number, z: number) => {
    const dx = x - px,
      dy = y - py,
      dz = z - pz;
    const depth = dx * fx + dy * fy + dz * fz;
    const k = half / (t * Math.max(1e-6, depth));
    return { x: v.cx + (dx * rx + dz * rz) * k, y: v.cy - (dx * ux + dy * uy + dz * uz) * k, k, depth };
  };
}

/**
 * How far names stick out past the icons at each side (px): most of the widest names, since the
 * ones at the edges set the width. Repos' names sit atop their areas and satellites have none.
 */
function nameRoom(parts: Iterable<NodeParts>) {
  const halves: number[] = [];
  for (const p of parts) {
    if (anchorKind(p.kind) || p.satellite) continue;
    halves.push((p.lw || 7 * (p.text.textContent?.length ?? 8) + 8) / 2);
  }
  if (!halves.length) return NAME_ROOM;
  halves.sort((a, b) => a - b);
  return Math.min(100, Math.max(24, halves[Math.floor(halves.length * 0.85)]));
}

/** Label scale for a node's apparent size (nearer = bigger), as drawn. */
const labelScale = (s: number) => Math.min(1, Math.max(0.74, s));

/** Where a label is drawn: repos' names are centred on a point (the top of their area); other names hang below the icon. */
function labelBox(part: NodeParts, anchor: { x: number; y: number }, scale: number): Box {
  const w = (part.lw || 7 * (part.text.textContent?.length ?? 8) + 8) * scale;
  const h = (part.lh || 15) * scale;
  return anchorKind(part.kind)
    ? [anchor.x - w / 2, anchor.y - h / 2, anchor.x + w / 2, anchor.y + h / 2]
    : [anchor.x - w / 2, anchor.y, anchor.x + w / 2, anchor.y + h];
}

const labelBelow = (node: FNode) => -(UNIT * node.size) / 2 - 0.8;

/** Nodes whose names compete for the label budget: not kept, not satellites, not repos. */
const budgeted = (p: NodeParts) => !p.keep && !p.satellite && !anchorKind(p.kind);

/**
 * Which labels show for a camera: kept ones always (apps, and what's selected or picked out), then
 * the nearest of the rest, up to a budget that suits the space. Returns the smallest apparent size
 * that still gets a label. Satellites' names wait until they're zoomed into (nameShown).
 */
function labelCutoff(parts: NodeParts[], depths: number[], W: number, H: number) {
  let kept = 0;
  const free: number[] = [];
  parts.forEach((p, i) => {
    if (budgeted(p)) free.push(depths[i]);
    else if (p.keep && !anchorKind(p.kind)) kept++;
  });
  const budget = Math.max(6, Math.floor((W * H) / LABEL_AREA) - kept);
  return free.length > budget ? free.sort((a, b) => b - a)[budget - 1] : 0;
}

/** Whether a node's name shows, for its apparent size and its icon's size on screen (px). */
function nameShown(part: NodeParts, s: number, cutoff: number, iconPx: number) {
  if (part.kind === "chip") return false; // its count is on the chip; what's in it shows on hover
  if (part.keep) return true;
  return part.satellite ? iconPx >= SATELLITE_NAME_PX : s >= cutoff;
}

/**
 * Which names show where they'd overlap: in order of importance (pointed at; the selection and its
 * neighbours, or what's picked out; repos' areas; apps and twins; shared services; then the nearest), a name
 * shows only where it doesn't cover one already showing. The selected node's and the hovered one's
 * always show. Framing uses it too, so what's framed is what's drawn.
 */
function placeNames(named: { part: NodeParts; box: Box }[], hovered: string | null, selected: string | null) {
  const rank = (part: NodeParts) =>
    part.node.id === hovered
      ? 6
      : part.dim
        ? 0
        : part.near && part.kind !== "service" && !anchorKind(part.kind)
          ? 5
          : anchorKind(part.kind)
            ? 4
            : part.kind === "service" || part.node.twin
              ? 3
              : part.node.shared
                ? 2
                : 1;
  const order = [...named].sort((a, b) => rank(b.part) - rank(a.part) || b.part.depth - a.part.depth);
  const placed: Box[] = [];
  const kept = new Set<NodeParts>();
  for (const { part, box: l } of order) {
    const must = part.node.id === hovered || part.node.id === selected;
    if (!must && placed.some((b) => Math.min(b[2], l[2]) - Math.max(b[0], l[0]) > 0 && Math.min(b[3], l[3]) - Math.max(b[1], l[1]) > 0)) continue;
    kept.add(part);
    placed.push(l);
  }
  return kept;
}

/** Convex hull of points (monotone chain), counter-clockwise. */
function hull(points: [number, number][]) {
  const pts = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (pts.length < 3) return pts;
  const cross = (o: [number, number], a: [number, number], b: [number, number]) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: [number, number][] = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper: [number, number][] = [];
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
    upper.push(p);
  }
  return [...lower.slice(0, -1), ...upper.slice(0, -1)];
}

/**
 * A repo's area on screen, from the boxes of its members' icons and names: the outline's corners
 * (drawn padded and rounded), its bounds with the padding, and the middle of its top edge, where
 * its name goes.
 */
function areaShape(boxes: Box[], pad: number) {
  const points: [number, number][] = [];
  let x0 = Infinity,
    y0 = Infinity,
    x1 = -Infinity,
    y1 = -Infinity;
  for (const b of boxes) {
    points.push([b[0], b[1]], [b[2], b[1]], [b[2], b[3]], [b[0], b[3]]);
    x0 = Math.min(x0, b[0]);
    y0 = Math.min(y0, b[1]);
    x1 = Math.max(x1, b[2]);
    y1 = Math.max(y1, b[3]);
  }
  return { points: hull(points), bounds: [x0 - pad, y0 - pad, x1 + pad, y1 + pad] as Box, top: { x: (x0 + x1) / 2, y: y0 - pad } };
}

/** "#rrggbb" a share `t` of the way to "#rrggbb" b. */
function mix(a: string, b: string, t: number) {
  const ch = (h: string, i: number) => parseInt(h.slice(1 + 2 * i, 3 + 2 * i), 16);
  if (!/^#[0-9a-f]{6}$/i.test(a) || !/^#[0-9a-f]{6}$/i.test(b)) return t < 0.5 ? a : b;
  const out = [0, 1, 2].map((i) => Math.round(ch(a, i) + (ch(b, i) - ch(a, i)) * t).toString(16).padStart(2, "0"));
  return `#${out.join("")}`;
}

/** Camera distance at which a tile at the centre is MAX_TILE_PX across; closer in, tiles shrink (tileScale). */
function capDistance(H: number, fovDeg: number) {
  return (UNIT * 1.4 * H) / (2 * Math.tan((fovDeg * Math.PI) / 360) * MAX_TILE_PX);
}
/** Tiles' size in the world, for the camera this far from what it looks at. */
function tileScale(d: number, H: number, fovDeg: number) {
  return Math.min(1, Math.max(MIN_TILE_SCALE, d / capDistance(H, fovDeg)));
}
/**
 * Icons, visible names and repos' areas (with their names) on screen for a view, with tiles at this
 * scale: [x0, y0, x1, y1] in px. `free` is the size of the space the graph has (beside a details panel).
 */
function footprint(
  parts: NodeParts[],
  v: View,
  tile: number,
  areas: Map<string, NodeParts[]>,
  free: [number, number] = [v.W, v.H],
  selected: string | null = null,
) {
  const p = projector(v);
  const ref = Math.hypot(v.pos[0] - v.target[0], v.pos[1] - v.target[1], v.pos[2] - v.target[2]) || 1;
  const depths = parts.map((part) => {
    const n = part.node;
    return ref / Math.max(1, Math.hypot((n.x ?? 0) - v.pos[0], (n.y ?? 0) - v.pos[1], (n.z ?? 0) - v.pos[2]));
  });
  const cutoff = labelCutoff(parts, depths, free[0], free[1]);
  const core: Box = [Infinity, Infinity, -Infinity, -Infinity];
  const all: Box = [Infinity, Infinity, -Infinity, -Infinity];
  const grow = (into: Box, b: Box) => {
    into[0] = Math.min(into[0], b[0]);
    into[1] = Math.min(into[1], b[1]);
    into[2] = Math.max(into[2], b[2]);
    into[3] = Math.max(into[3], b[3]);
  };
  // Icons and areas; names count only in `all`.
  const add = (b: Box) => {
    grow(core, b);
    grow(all, b);
  };
  // As drawn: icons; names that would show; repos' areas round their members' icons and those
  // names, named on the top edge; then names that would cover another one give way (placeNames).
  const icons = new Map<NodeParts, Box>();
  const names = new Map<NodeParts, Box>();
  const badges: [NodeParts, { x: number; y: number }][] = [];
  parts.forEach((part, i) => {
    const n = part.node;
    const c = p(n.x ?? 0, n.y ?? 0, n.z ?? 0);
    if (c.depth <= 0) return;
    const s = depths[i];
    part.depth = s;
    if (anchorKind(part.kind)) {
      icons.set(part, [c.x - 5, c.y - 5, c.x + 5, c.y + 5]);
      // Without an area (Layers), a repo is a name on its row.
      if (!areas.has(n.id)) badges.push([part, c]);
      return;
    }
    const half = ((part.base * tile * Math.min(1, MAX_GROW / s) * ICON_ONLY_FRACTION) / 2) * c.k;
    icons.set(part, [c.x - half, c.y - half, c.x + half, c.y + half]);
    if (nameShown(part, s, cutoff, half * 2)) names.set(part, labelBox(part, p(n.x ?? 0, (n.y ?? 0) + labelBelow(n) * tile, n.z ?? 0), labelScale(s)));
  });
  for (const [id, members] of areas) {
    const anchor = members.find((m) => m.node.id === id);
    const all = members.flatMap((m) => [icons.get(m), names.get(m)].filter((b): b is Box => Boolean(b)));
    if (!anchor || !all.length) continue;
    const shape = areaShape(all, AREA_PAD);
    add(shape.bounds);
    names.set(anchor, labelBox(anchor, shape.top, 1));
  }
  for (const [part, c] of badges) names.set(part, labelBox(part, c, 1));
  for (const [part, box] of icons) if (!anchorKind(part.kind)) add(box);
  const kept = placeNames(
    [...names].map(([part, box]) => ({ part, box })),
    null,
    selected,
  );
  for (const [part, box] of names) if (kept.has(part)) grow(all, box);
  return { all, core };
}

/**
 * Draw order, back to front: lines, then their traffic dots, then icons, so lines run behind icons;
 * the icon pointed at over everything. Lines are three-forcegraph's 10: it sets that on every link
 * object it's given.
 */
const DOT_ORDER = 11;
const SPRITE_ORDER = 12;
const HOVER_ORDER = 13;

/**
 * A category is selected from outside as the grid has it, "category:<category>"; here it's its
 * area's id, "cat:<category>".
 */
const CATEGORY = "category:";
const toArea = (id: string | null) => (id?.startsWith(CATEGORY) ? `cat:${id.slice(CATEGORY.length)}` : id);
const fromArea = (id: string) => (id.startsWith("cat:") ? `${CATEGORY}${id.slice(4)}` : id);

/** What a selection lights up: the node itself; a repo with its apps; a category with everything in its area. */
function selectionGroup(parts: Iterable<NodeParts>, selected: string) {
  const all = [...parts];
  const group = new Set([selected]);
  const kind = all.find((p) => p.node.id === selected)?.kind;
  if (kind === "repo") for (const p of all) if (p.node.region === selected) group.add(p.node.id);
  if (kind === "category") for (const p of all) if (p.node.area === selected) group.add(p.node.id);
  return group;
}

/** Whether a point is in an area as drawn: inside its outline, or within the padding round it. */
function inArea(points: [number, number][], x: number, y: number) {
  let inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const [xi, yi] = points[i];
    const [xj, yj] = points[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  if (inside) return true;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const [ax, ay] = points[j];
    const [bx, by] = points[i];
    const len = (bx - ax) ** 2 + (by - ay) ** 2;
    const t = len ? Math.max(0, Math.min(1, ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / len)) : 0;
    if (Math.hypot(x - (ax + t * (bx - ax)), y - (ay + t * (by - ay))) <= AREA_PAD) return true;
  }
  return false;
}

/**
 * The same rules as the 2D view and the grid. Selection: keeps the selected node and its neighbours,
 * fades everything else, and draws the selection's lines in green (the dots on them show traffic). A
 * selected repo counts with its apps, a selected category with its services; a selected app keeps its
 * repo's area lit.
 * Otherwise, with a highlight (a legend chip or a search), only fades the rest: no colour, no lines.
 * A "+N" chip counts as picked out when one of the services in it is.
 */
function highlight(
  parts: Map<string, NodeParts>,
  links: Map<string, { line: THREE.Line; link: FLink }>,
  selectedId: string | null,
  marked: Set<string> | null,
  accent: string,
) {
  const hood = new Set<string>();
  const group = new Set<string>();
  if (selectedId) {
    for (const id of selectionGroup(parts.values(), selectedId)) group.add(id);
    for (const id of group) hood.add(id);
    for (const { link } of links.values()) {
      if (group.has(endId(link.source))) hood.add(endId(link.target));
      if (group.has(endId(link.target))) hood.add(endId(link.source));
    }
    // The areas the lit nodes are in stay lit.
    for (const id of [...hood]) {
      const area = parts.get(id)?.node.area;
      if (area) hood.add(area);
    }
  }
  const picked = (part: NodeParts) => Boolean(marked && (marked.has(part.node.id) || part.node.members.some((m) => marked.has(m))));
  const pickedAreas = new Set<string>();
  for (const part of parts.values()) if (part.node.area && picked(part)) pickedAreas.add(part.node.area);
  const isMarked = (id: string, part: NodeParts) => (anchorKind(part.kind) ? pickedAreas.has(id) : picked(part));
  const lit = (id: string, part: NodeParts) => (selectedId ? hood.has(id) : marked ? isMarked(id, part) : true);
  for (const [id, part] of parts) {
    part.dim = !lit(id, part);
    part.near = selectedId ? hood.has(id) : marked ? isMarked(id, part) : false;
    part.keep = anchorKind(part.kind) || part.kind === "service" || part.node.twin || part.near;
    // A highlight keeps the rest visible for context; a selection pushes it further back.
    // Repos' sprites stay invisible: they're areas, named at the top.
    (part.sprite.material as THREE.SpriteMaterial).opacity = anchorKind(part.kind) ? 0 : part.dim ? (selectedId ? 0.16 : 0.35) : 1;
    part.grow = id === selectedId ? 1.3 : 1;
    part.text.style.fontWeight = id === selectedId ? "700" : "";
  }
  const markedEnd = (id: string) => {
    const part = parts.get(id);
    return Boolean(part && !anchorKind(part.kind) && picked(part));
  };
  for (const { line, link } of links.values()) {
    const s = endId(link.source);
    const t = endId(link.target);
    const material = line.material as THREE.LineBasicMaterial;
    const base = (line.userData.color as string | undefined) ?? `#${material.color.getHexString()}`;
    line.userData.color = base;
    if (selectedId) {
      const on = group.has(s) || group.has(t);
      material.color.set(on ? accent : base);
      material.opacity = on ? 1 : 0.06;
    } else if (marked) {
      material.color.set(base);
      material.opacity = markedEnd(s) || markedEnd(t) ? 0.88 : 0.14;
    } else {
      material.color.set(base);
      material.opacity = 0.88;
    }
  }
}

/** Numbers each connected piece of the graph and records its size on its nodes. */
function markComponents(nodes: FNode[], links: FLink[]) {
  const parent = new Map<string, string>(nodes.map((n) => [n.id, n.id]));
  const find = (id: string): string => {
    let r = id;
    while (parent.get(r) !== r) r = parent.get(r)!;
    parent.set(id, r);
    return r;
  };
  for (const l of links) {
    const a = find(endId(l.source));
    const b = find(endId(l.target));
    if (a !== b) parent.set(a, b);
  }
  const ids = new Map<string, number>();
  const sizes: number[] = [];
  for (const n of nodes) {
    const root = find(n.id);
    if (!ids.has(root)) {
      ids.set(root, sizes.length);
      sizes.push(0);
    }
    n.comp = ids.get(root)!;
    sizes[n.comp]++;
  }
  for (const n of nodes) n.compSize = sizes[n.comp!];
}

export interface Graph3DHandle {
  fit: () => void;
  /** Moves the camera in (factor > 1) or out, as someone zooming by hand. */
  zoomBy: (factor: number) => void;
}

export function Graph3DForce({
  graph,
  selectedId,
  onSelect,
  autoRotate,
  highlight: marked = null,
  handleRef,
  coverRef,
  grouping = "repos",
  scheme,
  embedded = false,
  onZoom,
}: {
  graph: Graph;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  autoRotate: boolean;
  /** Repos (areas round their apps), Layers (rows) or Categories (services clustered by kind). */
  grouping?: Grouping;
  /** Nodes to pick out (a category or search). */
  highlight?: Set<string> | null;
  handleRef?: React.RefObject<Graph3DHandle | null>;
  /** A details panel over part of the drawing: the graph is framed in the space beside it. */
  coverRef?: React.RefObject<HTMLElement | null>;
  /** Light or dark as the page chooses (the homepage has its own switch), instead of the system setting. */
  scheme?: "light" | "dark";
  /**
   * In a page that scrolls (the homepage): the wheel and vertical swipes scroll the page instead of
   * zooming or turning the graph, and nodes aren't dragged.
   */
  embedded?: boolean;
  /** The zoom, as a share of the framed distance (1 = framed, as Fit leaves it). */
  onZoom?: (k: number) => void;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const fgRef = useRef<ForceGraph3DInstance<FNode, FLink> | null>(null);
  const threeRef = useRef<typeof THREE | null>(null);
  const partsRef = useRef(new Map<string, NodeParts>());
  /** Every HTML label made, so ones whose node left the scene can be taken off the page. */
  const labelsRef = useRef(new Set<{ label: THREE.Object3D; box: HTMLDivElement }>());
  const linksRef = useRef(new Map<string, { line: THREE.Line; link: FLink }>());
  const paletteRef = useRef<Palette | null>(null);
  const schemeRef = useRef(scheme);
  const embeddedRef = useRef(embedded);
  /** Reads the colours again and redraws (set once the engine exists). */
  const restyleRef = useRef<(() => void) | null>(null);
  const onSelectRef = useRef(onSelect);
  const selectedRef = useRef(toArea(selectedId));
  const autoRotateRef = useRef(autoRotate);
  const resumeTimer = useRef<number | undefined>(undefined);
  const fittedRef = useRef(false);
  const fitTimer = useRef<number | undefined>(undefined);
  const tweenUntil = useRef(0);
  /** Keep refining the framing until then, even with the orbit stopped (reduced motion). */
  const refineUntil = useRef(0);
  const settledRef = useRef(false);
  const userZoomed = useRef(false);
  /** The camera's distance when the graph was last framed, and the zoom last reported. */
  const fitLen = useRef(0);
  /** Where `follow` eases the camera to: the framing `aim` last worked out. */
  const followGoal = useRef<{ d: number; target: number[] } | null>(null);
  const zoomShown = useRef(1);
  const onZoomRef = useRef(onZoom);
  /**
   * Correction to the layout's height ratio from what the framed camera sees: perspective makes the
   * near side of the graph look lower and bigger, so the footprint is taller than the shape alone.
   */
  const heightBias = useRef(1);
  /** Tiles' size in the world now (tileScale): kept as it is while someone zooms by hand. */
  const tileRef = useRef(1);
  const graphRef = useRef(graph);
  /** The pointer over the drawing (mouse or pen; touch doesn't hover), in px from its top left. */
  const pointerRef = useRef<{ x: number; y: number } | null>(null);
  const hoveredRef = useRef<string | null>(null);
  /** A node is being dragged, or the view orbited by hand: hover stays as it was meanwhile. */
  const draggingRef = useRef(false);
  const orbitingRef = useRef(false);
  const reducedRef = useRef(false);
  /** Repos' areas: each repo with the nodes drawn in it (itself, its apps, what hangs off only them). */
  const areasRef = useRef(new Map<string, string[]>());
  /** Repos with lines of their own (what they use that none of their apps does): a dot marks where they meet. */
  const hubsRef = useRef(new Set<string>());
  /** The engine builds nodes a moment after new data: the selection is drawn again once they exist. */
  const relight = useRef(false);
  const markedRef = useRef(marked);
  /** Behind the scene: the areas. Above it: their names. */
  const areaCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const areaLayerRef = useRef<HTMLDivElement | null>(null);
  /** Where the areas were drawn last frame (px), for browser tests. */
  const areaBoundsRef = useRef<Box[]>([]);
  /** Categories' areas as drawn this frame, for clicks: a click inside one selects the category. */
  const categoryShapesRef = useRef<{ id: string; points: [number, number][]; depth: number }[]>([]);
  /** The dots on the selected node's traffic lines, and where they are now (for browser tests). */
  const dotsRef = useRef<{ points: THREE.Points; positions: Float32Array } | null>(null);
  const dotLinesRef = useRef<{ link: string; from: string; to: string; at: [number, number, number][] }[]>([]);
  /** Nodes whose "+N" chip was opened. */
  const openRef = useRef(new Set<string>());
  /** Where nodes were, by layout: going back to a graph (after Isolate) puts everything where it was. */
  const memoryRef = useRef(new Map<string, Map<string, [number, number, number]>>());
  const layoutKey = useRef("");
  /**
   * The space the graph is framed in (px in the drawing), beside a details panel if one covers part
   * of it; and how far the view's middle is shifted to be its middle (camera view offset), now and
   * where it's heading.
   */
  const freeRef = useRef<Box | null>(null);
  const groupingRef = useRef(grouping);
  /** Layers: the nodes to put on their rows at their first tick (after dagMode's own placing). */
  const rowsFor = useRef<FNode[] | null>(null);
  const offsetGoal = useRef({ x: 0, y: 0 });
  const offsetNow = useRef({ x: 0, y: 0, W: 0, H: 0 });

  useEffect(() => {
    onSelectRef.current = onSelect;
  }, [onSelect]);
  useEffect(() => {
    onZoomRef.current = onZoom;
  }, [onZoom]);

  const controls = () => (fgRef.current?.controls() as OrbitLike | undefined) ?? null;
  const pause = () => {
    window.clearTimeout(resumeTimer.current);
    const c = controls();
    if (c) c.autoRotate = false;
  };
  const scheduleResume = (ms = RESUME_AFTER_MS) => {
    window.clearTimeout(resumeTimer.current);
    resumeTimer.current = window.setTimeout(() => {
      const c = controls();
      if (c && autoRotateRef.current && !selectedRef.current && !hoveredRef.current && !draggingRef.current && !orbitingRef.current) {
        c.autoRotate = true;
      }
    }, ms);
  };

  /** The current camera as a View, for the panel's size now. */
  const currentView = (): View | null => {
    const fg = fgRef.current;
    const el = containerRef.current;
    const c = controls();
    if (!fg || !el || !c) return null;
    const cam = fg.camera() as THREE.PerspectiveCamera;
    const W = Math.max(1, el.clientWidth);
    const H = Math.max(1, el.clientHeight);
    return {
      pos: [cam.position.x, cam.position.y, cam.position.z],
      target: [c.target.x, c.target.y, c.target.z],
      fovDeg: cam.fov,
      W,
      H,
      cx: W / 2 - offsetNow.current.x,
      cy: H / 2 - offsetNow.current.y,
    };
  };

  /**
   * The space the graph has: the drawing, less a details panel over it (on the right from tablets
   * up, a sheet at the bottom on phones). Sets where the view's middle is heading to match.
   */
  const measureFree = (): Box => {
    const el = containerRef.current;
    const W = Math.max(1, el?.clientWidth ?? 1);
    const H = Math.max(1, el?.clientHeight ?? 1);
    let free: Box = [0, 0, W, H];
    const cover = coverRef?.current;
    if (el && cover?.isConnected) {
      const a = el.getBoundingClientRect();
      const b = cover.getBoundingClientRect();
      if (b.width > 0 && b.height > 0 && b.left < a.right && b.right > a.left && b.top < a.bottom && b.bottom > a.top) {
        if (b.left > a.left + a.width * 0.35) free = [0, 0, Math.max(W * 0.3, b.left - a.left - COVER_GAP), H];
        else if (b.top > a.top + 60) free = [0, 0, W, Math.max(60, b.top - a.top - COVER_GAP / 2)];
      }
    }
    freeRef.current = free;
    offsetGoal.current = { x: W / 2 - (free[0] + free[2]) / 2, y: H / 2 - (free[1] + free[3]) / 2 };
    return free;
  };

  /** Repos' areas, as the parts drawn in each. */
  const areaParts = () => {
    const out = new Map<string, NodeParts[]>();
    for (const [id, ids] of areasRef.current) {
      const members = ids.map((m) => partsRef.current.get(m)).filter((m): m is NodeParts => Boolean(m));
      if (members.length) out.set(id, members);
    }
    return out;
  };

  /**
   * Framing for a camera looking from these turns of the orbit (azimuths) and elevation: the
   * distance at which the icons and visible names fit FILL of the drawing area from all of them,
   * and the point to look at so they're centred from the first. Worked out on screen, node by
   * node, so near nodes (which look bigger), names and the panel's shape all count.
   */
  const frame = (azimuths: number[], elevation: number) => {
    const fg = fgRef.current;
    const el = containerRef.current;
    const parts = [...partsRef.current.values()];
    if (!fg || !el || !parts.length) return null;
    let cx = 0,
      cy = 0,
      cz = 0;
    for (const { node: n } of parts) {
      cx += n.x ?? 0;
      cy += n.y ?? 0;
      cz += n.z ?? 0;
    }
    cx /= parts.length;
    cy /= parts.length;
    cz /= parts.length;
    const W = Math.max(1, el.clientWidth);
    const H = Math.max(1, el.clientHeight);
    const fovDeg = fovFor(W / H);
    const cam = fg.camera() as THREE.PerspectiveCamera;
    if (Math.abs(cam.fov - fovDeg) > 0.01) {
      cam.fov = fovDeg;
      cam.updateProjectionMatrix();
    }
    // Framed in the space beside a details panel, if one is open: its size, and its middle.
    const free = freeRef.current ?? measureFree();
    const fw = free[2] - free[0];
    const fh = free[3] - free[1];
    const mx = (free[0] + free[2]) / 2;
    const my = (free[1] + free[3]) / 2;
    const areas = areaParts();
    const se = Math.sin(elevation);
    const ce = Math.cos(elevation);
    const viewAt = (az: number, d: number, target: [number, number, number]): View => ({
      pos: [target[0] + Math.sin(az) * d * ce, target[1] + d * se, target[2] + Math.cos(az) * d * ce],
      target,
      fovDeg,
      W,
      H,
      cx: mx,
      cy: my,
    });
    type Point = [number, number, number];
    // Icons and areas fit FILL of the space; names may use the margin, but not go past it. (Names
    // give way to each other, so moving closer can bring one more in at the edge: were they held to
    // FILL too, that would stop the framing short, by a name's width.)
    const fits = (az: number, d: number, at: Point) => {
      const { all, core } = footprint(parts, viewAt(az, d, at), tileScale(d, H, fovDeg), areas, [fw, fh], selectedRef.current);
      return core[2] - core[0] <= fw * FILL && core[3] - core[1] <= fh * FILL && all[2] - all[0] <= fw * NAMES_FILL && all[3] - all[1] <= fh * NAMES_FILL;
    };
    // The footprint shrinks as the camera backs off: find the nearest distance that fits.
    let span = 0;
    for (const { node: n } of parts) span = Math.max(span, Math.hypot((n.x ?? 0) - cx, (n.y ?? 0) - cy, (n.z ?? 0) - cz));
    const t = Math.tan((fovDeg * Math.PI) / 360);
    const nearest = (at: Point) => {
      // Nearer than capDistance tiles shrink, so they stay MAX_TILE_PX on screen while the graph spreads out.
      let d = Math.max(capDistance(H, fovDeg) * MIN_TILE_SCALE, span * 1.2);
      for (const az of azimuths) {
        if (fits(az, d, at)) continue;
        let lo = d,
          hi = Math.max(d * 2, span * 6 + 50);
        while (!fits(az, hi, at) && hi < 1e6) hi *= 2;
        for (let i = 0; i < 18 && hi - lo > hi * 0.004; i++) {
          const mid = (lo + hi) / 2;
          if (fits(az, mid, at)) hi = mid;
          else lo = mid;
        }
        d = hi;
      }
      return d;
    };
    // Centre what's on screen (names hang below their icons, repos' names sit atop their areas), from
    // where the camera is headed.
    const centre = (d: number, at: Point): Point => {
      const [x0, y0, x1, y1] = footprint(parts, viewAt(azimuths[0], d, at), tileScale(d, H, fovDeg), areas, [fw, fh], selectedRef.current).all;
      const k = H / 2 / (t * d);
      const ox = ((x0 + x1) / 2 - mx) / k;
      const oy = ((y0 + y1) / 2 - my) / k;
      const az = azimuths[0];
      // Screen right is (cos az, 0, -sin az); screen up is (-sin e sin az, cos e, -sin e cos az).
      return [at[0] + ox * Math.cos(az) + oy * se * Math.sin(az), at[1] - oy * ce, at[2] - ox * Math.sin(az) + oy * se * Math.cos(az)];
    };
    // Moving the camera to centre it changes what it sees a little (nearer nodes move more), so the
    // distance is found again from the centred point.
    let target = centre(nearest([cx, cy, cz]), [cx, cy, cz]);
    const d = nearest(target);
    target = centre(d, target);
    return { d, target };
  };

  /** Where the camera is in its orbit now. */
  const orbit = () => {
    const v = currentView();
    if (!v) return null;
    const ox = v.pos[0] - v.target[0];
    const oy = v.pos[1] - v.target[1];
    const oz = v.pos[2] - v.target[2];
    const len = Math.hypot(ox, oy, oz) || 1;
    return { azimuth: Math.atan2(ox, oz), elevation: Math.asin(Math.max(-1, Math.min(1, oy / len))), len, ox, oy, oz };
  };

  /** Turns of the orbit around the current one: where the camera is now and where it's headed. */
  const aheadOf = (azimuth: number) => [0, -0.04, -0.08].map((k) => azimuth + k); // about a second ahead

  /** Frames the graph from where the camera is now, at the default tilt. */
  const fitView = (ms: number) => {
    const fg = fgRef.current;
    const el = containerRef.current;
    const o = orbit();
    if (!fg || !el || !o) return;
    userZoomed.current = false;
    measureFree();
    const elevation = elevationFor(el.clientWidth / Math.max(1, el.clientHeight), groupingRef.current);
    const f = frame(aheadOf(o.azimuth), elevation);
    if (!f) return;
    const { d, target } = f;
    fitLen.current = d;
    tweenUntil.current = performance.now() + ms + 120;
    refineUntil.current = tweenUntil.current + 3000;
    fg.cameraPosition(
      {
        x: target[0] + Math.sin(o.azimuth) * d * Math.cos(elevation),
        y: target[1] + d * Math.sin(elevation),
        z: target[2] + Math.cos(o.azimuth) * d * Math.cos(elevation),
      },
      { x: target[0], y: target[1], z: target[2] },
      ms,
    );
  };

  /**
   * While the graph turns, keep it filling the panel: ease the camera in when the graph is
   * narrow from this side, and out (sooner, and a little ahead of time) when it's about to widen,
   * and keep what's on screen centred. Stops once someone zooms by hand, until Fit is pressed.
   * `aim` works out where the camera should be a few times a second (it projects every node);
   * `follow` eases it there on every frame, so the framing glides instead of moving in steps.
   */
  const following = () => {
    const c = controls();
    const now = performance.now();
    if (!fgRef.current || !c || !fittedRef.current || userZoomed.current || now < tweenUntil.current) return null;
    if (!c.autoRotate && now > refineUntil.current) return null;
    return c;
  };
  const aim = () => {
    const o = following() ? orbit() : null;
    const f = o ? frame(aheadOf(o.azimuth), o.elevation) : null;
    followGoal.current = f;
    if (f) fitLen.current = f.d;
  };
  const follow = (dt: number) => {
    const c = following();
    const f = followGoal.current;
    const o = f && c ? orbit() : null;
    if (!c || !f || !o) return;
    // The same pace as before, per FOLLOW_MS: out 45% of the way (it's about to widen), in 8%, sideways 25%.
    const step = (share: number) => 1 - (1 - share) ** (dt / FOLLOW_MS);
    const next = o.len + (f.d - o.len) * step(f.d > o.len ? 0.45 : 0.08);
    const t = c.target;
    const k = step(0.25);
    const tx = t.x + (f.target[0] - t.x) * k;
    const ty = t.y + (f.target[1] - t.y) * k;
    const tz = t.z + (f.target[2] - t.z) * k;
    if (Math.abs(next - o.len) < 0.001 && Math.hypot(tx - t.x, ty - t.y, tz - t.z) < 0.0005) return;
    const r = next / o.len;
    t.set(tx, ty, tz);
    fgRef.current!.camera().position.set(tx + o.ox * r, ty + o.oy * r, tz + o.oz * r);
  };

  /**
   * A details panel opened, closed or changed size: frame the graph in the space left beside it
   * (unless someone zoomed by hand), and keep the selected node in that space either way.
   */
  const reframe = () => {
    const before = { ...offsetGoal.current };
    measureFree();
    const moved = Math.hypot(offsetGoal.current.x - before.x, offsetGoal.current.y - before.y) > 4;
    if (moved && !userZoomed.current && fittedRef.current) fitView(500);
    else bringIntoView(selectedRef.current);
  };

  /**
   * Zooms by hand: the camera moves in or out along its line, within 0.4–3× of the framed distance
   * (EMBEDDED_ZOOM on a page that scrolls), over `ms` (0 for a pinch, which follows the fingers).
   */
  const zoomBy = (factor: number, ms = 250) => {
    const fg = fgRef.current;
    const c = controls();
    const o = orbit();
    if (!fg || !c || !o) return;
    if (!userZoomed.current || !fitLen.current) fitLen.current = o.len;
    userZoomed.current = true;
    pause();
    scheduleResume(6000);
    const [lo, hi] = embeddedRef.current ? EMBEDDED_ZOOM : [0.4, 3];
    const len = Math.max(fitLen.current / hi, Math.min(fitLen.current / lo, o.len / factor));
    const k = len / o.len;
    const t = c.target;
    tweenUntil.current = performance.now() + ms + 70;
    fg.cameraPosition({ x: t.x + o.ox * k, y: t.y + o.oy * k, z: t.z + o.oz * k }, { x: t.x, y: t.y, z: t.z }, ms);
  };

  /** Tells the parent the zoom, when it has changed: 1 until someone zooms by hand. */
  const reportZoom = () => {
    const o = orbit();
    const k = userZoomed.current && o && fitLen.current ? fitLen.current / o.len : 1;
    if (Math.round(k * 100) === Math.round(zoomShown.current * 100)) return; // the readout is whole percents
    zoomShown.current = k;
    onZoomRef.current?.(k);
  };

  /** Pans the view (keeping its zoom) so a node is inside the space the graph has, if it isn't. */
  const bringIntoView = (id: string | null) => {
    const fg = fgRef.current;
    const part = id ? partsRef.current.get(id) : null;
    const c = controls();
    const v = currentView();
    const free = freeRef.current;
    if (!fg || !part || !c || !v || !free) return;
    // Where it will be once the view's middle has moved.
    const p = projector({ ...v, cx: v.W / 2 - offsetGoal.current.x, cy: v.H / 2 - offsetGoal.current.y });
    const n = part.node;
    const s = p(n.x ?? 0, n.y ?? 0, n.z ?? 0);
    const m = 48;
    const dx = s.x < free[0] + m ? free[0] + m - s.x : s.x > free[2] - m ? free[2] - m - s.x : 0;
    const dy = s.y < free[1] + m ? free[1] + m - s.y : s.y > free[3] - m ? free[3] - m - s.y : 0;
    if (s.depth <= 0 || (!dx && !dy)) return;
    // Moving the camera right by w world units moves the node left by w·k px; up by w moves it down.
    const cam = fg.camera() as THREE.PerspectiveCamera;
    cam.updateMatrixWorld();
    const e = cam.matrixWorld.elements;
    const wx = -dx / s.k;
    const wy = dy / s.k;
    const shift = [e[0] * wx + e[4] * wy, e[1] * wx + e[5] * wy, e[2] * wx + e[6] * wy];
    tweenUntil.current = performance.now() + 520;
    fg.cameraPosition(
      { x: cam.position.x + shift[0], y: cam.position.y + shift[1], z: cam.position.z + shift[2] },
      { x: c.target.x + shift[0], y: c.target.y + shift[1], z: c.target.z + shift[2] },
      400,
    );
  };

  /**
   * The node under a point (px in the drawing): within its icon (at least MIN_HIT from its centre)
   * or inside its visible name. Where targets overlap, the nearest wins.
   */
  const pick = (x: number, y: number) => {
    let best: string | null = null;
    let bestD = Infinity;
    for (const [id, part] of partsRef.current) {
      if (!part.front) continue;
      let d = Infinity;
      if (!anchorKind(part.kind)) {
        const dc = Math.hypot(x - part.sx, y - part.sy);
        if (dc <= Math.max(MIN_HIT, part.half)) d = dc;
      }
      const l = part.label;
      if (l && x >= l[0] - 2 && x <= l[2] + 2 && y >= l[1] - 2 && y <= l[3] + 2) {
        // On a name, how far along it doesn't matter: only how far from its middle line.
        d = Math.min(d, Math.abs(y - (l[1] + l[3]) / 2));
      }
      if (d < bestD) {
        bestD = d;
        best = id;
      }
    }
    return best;
  };

  /** The category whose area is under a point (the nearest, where they overlap), or null. */
  const areaAt = (x: number, y: number) => {
    let best: { id: string; depth: number } | null = null;
    for (const a of categoryShapesRef.current) if (inArea(a.points, x, y) && (!best || a.depth > best.depth)) best = a;
    return best?.id ?? null;
  };

  /**
   * Feeds the current graph into the engine (sprites and lines are built by the accessors). A graph
   * shown before (back from Isolate) comes back where it was; with `carry` (a "+N" chip opened),
   * everything stays where it is and what's new starts next to what it hangs off. Either way those
   * nodes are held in place until the physics settles. Anything else is laid out fresh.
   */
  const load = (carry = false) => {
    const fg = fgRef.current;
    if (!fg) return;
    const was = new Map<string, [number, number, number]>();
    for (const n of fg.graphData().nodes as FNode[]) {
      if (n.x !== undefined) was.set(n.id, [n.x, n.y ?? 0, n.z ?? 0]);
    }
    if (layoutKey.current && was.size) {
      memoryRef.current.delete(layoutKey.current);
      memoryRef.current.set(layoutKey.current, was);
      while (memoryRef.current.size > 4) memoryRef.current.delete(memoryRef.current.keys().next().value!);
    }
    const grouping = groupingRef.current;
    const { nodes, links } = toVisual(graphRef.current, openRef.current, grouping) as { nodes: FNode[]; links: FLink[] };
    layoutKey.current = `${grouping}#${nodes.map((n) => n.id).join("|")}#${links.length}`;
    const saved = memoryRef.current.get(layoutKey.current) ?? (carry ? was : null);
    if (saved) {
      for (const n of nodes) {
        const at = saved.get(n.id);
        const near = at ?? (n.parent ? saved.get(n.parent) : undefined);
        if (!near) continue;
        const j = at ? 0 : 6;
        n.x = near[0] + (Math.random() - 0.5) * j;
        n.y = near[1] + (Math.random() - 0.5) * j;
        n.z = near[2] + (Math.random() - 0.5) * j;
        if (at) [n.fx, n.fy, n.fz] = at;
      }
    }
    // Which area each node is drawn in: a repo's (its apps, and in Repos what hangs off only them),
    // or in Categories, an outside service's or resource's category. Layers has none.
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const areaOf = (n: FNode | undefined): string | null => {
      if (!n || grouping === "layers") return null;
      if (n.kind === "repo" || n.kind === "category") return n.id;
      if (n.kind === "service") return n.region;
      if (grouping === "categories" && (n.kind === "tool" || n.kind === "resource")) return `cat:${n.category}`;
      return null;
    };
    areasRef.current.clear();
    for (const n of nodes) {
      n.area = areaOf(n) ?? (n.satellite && n.parent ? areaOf(byId.get(n.parent)) : null);
      if (n.area) areasRef.current.set(n.area, [...(areasRef.current.get(n.area) ?? []), n.id]);
    }
    hubsRef.current =
      grouping === "layers"
        ? new Set()
        : new Set(links.filter((l) => !l.tie && !l.rung).flatMap((l) => [endId(l.source), endId(l.target)]).filter((id) => byId.get(id)?.kind === "repo"));
    // Layers: dagMode puts each node a row below what links to it (rungs keep it on its row at
    // least), top down; loops (an app calling an app that calls it) are let be. A link within a row
    // would still push a node down a row, so on the first tick each node is put on its own row.
    fg.dagMode((grouping === "layers" ? "td" : null) as never).dagLevelDistance(ROW_GAP);
    // Leaving Layers, three-forcegraph lets go of every node's height; nodes put back where they
    // were (back to a grouping shown before) keep theirs.
    fg.dagNodeFilter((grouping === "layers" ? () => true : (n: FNode) => n.fx === undefined) as never);
    rowsFor.current = grouping === "layers" ? nodes : null;
    markComponents(nodes, links);
    areaLayerRef.current?.replaceChildren();
    relight.current = true;
    partsRef.current.clear();
    linksRef.current.clear();
    hoveredRef.current = null;
    fittedRef.current = false;
    settledRef.current = false;
    heightBias.current = 1;
    fg.graphData({ nodes, links });
    // Frame it as soon as the warm-up layout exists; it's framed again once the physics settles.
    window.clearTimeout(fitTimer.current);
    fitTimer.current = window.setTimeout(() => {
      fitView(900);
      fittedRef.current = true;
    }, 300);
  };

  /** Shows the satellites folded into a node's "+N" chip. */
  const openChip = (parent: string) => {
    openRef.current.add(parent);
    load(true);
  };

  // Create the engine once.
  useEffect(() => {
    let cancelled = false;
    const box = containerRef.current;
    let followTimer: number | undefined;
    // The wheel zooms (the controls'), except on a page that scrolls, where it's the page's.
    const onZoom = () => {
      if (!embeddedRef.current) userZoomed.current = true;
    };
    // Names are measured once, as they're first drawn: measure them again once a web font loads, or
    // one measured in the fallback font would be placed with too small a box.
    const remeasure = () => {
      for (const part of partsRef.current.values()) part.lw = 0;
    };
    document.fonts?.addEventListener("loadingdone", remeasure);
    // Two fingers zoom: the controls', or on a page that scrolls (where the controls don't zoom) here.
    let spread = 0;
    const apart = (t: TouchList) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
    const onPinch = (e: TouchEvent) => {
      if (e.touches.length < 2) return;
      if (!embeddedRef.current) userZoomed.current = true;
      else spread = apart(e.touches);
    };
    const onPinchMove = (e: TouchEvent) => {
      if (!embeddedRef.current || e.touches.length < 2 || !spread) return;
      const d = apart(e.touches);
      zoomBy(d / spread, 0);
      spread = d;
    };
    // On a page that scrolls the wheel is the page's, but a trackpad's pinch (the wheel with Ctrl) zooms.
    const onPinchWheel = (e: WheelEvent) => {
      if (!embeddedRef.current || !e.ctrlKey) return;
      e.preventDefault();
      zoomBy(Math.exp(-e.deltaY * 0.01), 0);
    };
    let ro: ResizeObserver | undefined;
    let offTheme: (() => void) | undefined;
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const onMotion = () => (reducedRef.current = motion.matches);
    onMotion();
    motion.addEventListener("change", onMotion);
    // 3d-force-graph fires a synthetic pointerup after a node drag; OrbitControls throws on it,
    // and the real pointerup that follows already resets the controls. Drop the synthetic one.
    const dropSynthetic = (e: PointerEvent) => {
      if (!e.isTrusted) e.stopImmediatePropagation();
    };
    document.addEventListener("pointerup", dropSynthetic, true);
    const onScheme = () => {
      clearTextures();
      paletteRef.current = readPalette(schemeRef.current);
      (dotsRef.current?.points.material as THREE.PointsMaterial | undefined)?.color.set(paletteRef.current.focus);
      load();
    };
    restyleRef.current = onScheme;

    // Clicks and hovers, picked on screen. A press that moves more than a few px is an orbit or a drag.
    let down: { x: number; y: number; at: number } | null = null;
    let tapped = 0;
    const local = (e: PointerEvent) => {
      const r = box!.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };
    const onMove = (e: PointerEvent) => {
      pointerRef.current = e.pointerType === "touch" ? null : local(e);
    };
    const onLeave = () => (pointerRef.current = null);
    const onDown = (e: PointerEvent) => {
      if (e.button !== 0) return;
      down = { ...local(e), at: performance.now() };
      draggingRef.current = false;
    };
    const onUp = (e: PointerEvent) => {
      if (!e.isTrusted || !down) return;
      const p = local(e);
      const click = !draggingRef.current && Math.hypot(p.x - down.x, p.y - down.y) < 6 && performance.now() - down.at < 800;
      down = null;
      draggingRef.current = false;
      if (!click) return;
      if (e.pointerType === "touch") tapped = performance.now();
      // A mouse click picks what's pointed at (magnified, its name on top), so what's clicked is
      // what's shown; a tap has no hover, so it's picked here.
      // Inside a category's area, away from its services, picks the category, as its box does in the grid.
      const id = (e.pointerType !== "touch" ? hoveredRef.current : null) ?? pick(p.x, p.y) ?? areaAt(p.x, p.y);
      if (id && isChip(id)) {
        // A "+N" chip opens: the services in it take its place, and everything else stays put.
        const chip = partsRef.current.get(id);
        if (chip?.node.parent) openChip(chip.node.parent);
      } else if (id) {
        pause();
        onSelectRef.current(fromArea(id));
      } else {
        onSelectRef.current(null);
      }
    };
    // A tap opens the details sheet under the finger; the click the browser sends after it would land
    // on whatever the sheet shows there (another node's link), so it's cancelled.
    const onTouchEnd = (e: TouchEvent) => {
      if (performance.now() - tapped < 400) e.preventDefault();
    };
    box?.addEventListener("pointermove", onMove);
    box?.addEventListener("pointerleave", onLeave);
    box?.addEventListener("pointerdown", onDown);
    box?.addEventListener("pointerup", onUp);
    box?.addEventListener("touchend", onTouchEnd, { passive: false });

    (async () => {
      const [{ default: ForceGraph3D }, THREE, { CSS2DRenderer, CSS2DObject }] = await Promise.all([
        import("3d-force-graph"),
        import("three"),
        import("three/examples/jsm/renderers/CSS2DRenderer.js"),
      ]);
      const el = containerRef.current;
      if (cancelled || !el) return;
      threeRef.current = THREE;
      paletteRef.current = readPalette(schemeRef.current);
      // Labels as HTML, scaled and faded with depth (and magnified under the pointer) just before
      // each frame is drawn. This pass also records where every node is on screen, for picking.
      const labels = new CSS2DRenderer();
      const drawLabels = labels.render.bind(labels);
      let lastFrame = performance.now();
      labels.render = (scene: THREE.Scene, camera: THREE.Camera) => {
        // When nodes are rebuilt the engine drops their objects, but three.js leaves the labels' HTML behind.
        if (labelsRef.current.size > partsRef.current.size - areasRef.current.size) {
          for (const entry of labelsRef.current) {
            let root: THREE.Object3D = entry.label;
            while (root.parent) root = root.parent;
            if (root !== scene) {
              entry.box.remove();
              labelsRef.current.delete(entry);
            }
          }
        }
        const now = performance.now();
        const dt = Math.min(100, now - lastFrame);
        lastFrame = now;
        const view = currentView();
        const parts = [...partsRef.current.values()];
        if (!view) {
          drawLabels(scene, camera);
          return;
        }
        if (relight.current && parts.length) {
          relight.current = false;
          highlight(partsRef.current, linksRef.current, selectedRef.current, markedRef.current, paletteRef.current?.accent ?? "#28b44b");
        }
        // The view's middle eases to the middle of the space beside a details panel (or back).
        const cam = camera as THREE.PerspectiveCamera;
        const off = offsetNow.current;
        const goal = offsetGoal.current;
        const shift = reducedRef.current ? 1 : 1 - Math.exp(-dt / 90);
        const ox = Math.abs(goal.x - off.x) < 0.3 ? goal.x : off.x + (goal.x - off.x) * shift;
        const oy = Math.abs(goal.y - off.y) < 0.3 ? goal.y : off.y + (goal.y - off.y) * shift;
        if (ox !== off.x || oy !== off.y || off.W !== view.W || off.H !== view.H) {
          offsetNow.current = { x: ox, y: oy, W: view.W, H: view.H };
          if (Math.abs(ox) < 0.3 && Math.abs(oy) < 0.3) cam.clearViewOffset();
          else cam.setViewOffset(view.W, view.H, ox, oy, view.W, view.H);
          view.cx = view.W / 2 - ox;
          view.cy = view.H / 2 - oy;
        }
        const free = freeRef.current ?? [0, 0, view.W, view.H];
        const p = projector(view);
        const ref = Math.hypot(view.pos[0] - view.target[0], view.pos[1] - view.target[1], view.pos[2] - view.target[2]) || 1;
        for (const part of parts) part.depth = ref / Math.max(1, camera.position.distanceTo(part.group.position));
        if (!userZoomed.current) tileRef.current = tileScale(ref, view.H, view.fovDeg);
        const tile = tileRef.current;
        // On small panels only the nearest nodes keep their labels, so the text stays legible.
        const cutoff = labelCutoff(
          parts,
          parts.map((x) => x.depth),
          free[2] - free[0],
          free[3] - free[1],
        );

        // What's under the pointer: it holds the orbit and grows; the cursor becomes a hand. Its
        // full name shows (apps' names keep their repo's name in front; repos their owner).
        const busy = draggingRef.current || orbitingRef.current;
        const pointer = busy ? null : pointerRef.current;
        const hovered = busy ? hoveredRef.current : pointer ? pick(pointer.x, pointer.y) : null;
        if (hovered !== hoveredRef.current) {
          const before = hoveredRef.current ? partsRef.current.get(hoveredRef.current) : null;
          if (before) {
            before.sprite.renderOrder = SPRITE_ORDER;
            (before.sprite.material as THREE.SpriteMaterial).depthTest = true;
            before.text.textContent = before.kind === "chip" ? "" : before.node.label;
            before.text.style.maxWidth = "";
            before.lw = 0;
          }
          hoveredRef.current = hovered;
          const now = hovered ? partsRef.current.get(hovered) : null;
          if (now) {
            // Nothing in the scene covers the node being pointed at.
            now.sprite.renderOrder = HOVER_ORDER;
            (now.sprite.material as THREE.SpriteMaterial).depthTest = false;
            now.text.textContent = now.node.full;
            now.text.style.maxWidth = "none";
            now.lw = 0;
          }
          if (hovered) pause();
          else if (!draggingRef.current) scheduleResume(RESUME_AFTER_HOVER_MS);
        }

        const ease = reducedRef.current ? 1 : 1 - Math.exp(-dt / GROW_EASE_MS);
        let cover: Box | null = null;
        for (const part of parts) {
          const n = part.node;
          const c = p(n.x ?? 0, n.y ?? 0, n.z ?? 0);
          part.sx = c.x;
          part.sy = c.y;
          part.front = c.depth > 0;
          if (!part.lw && part.text.isConnected) {
            part.lw = part.text.offsetWidth;
            part.lh = part.text.offsetHeight;
          }
          // An area's name is placed with its area, below.
          if (anchorKind(part.kind)) continue;
          // Dock-style: the node under the pointer to 1.5×, and a wave of up to 1.15× around it.
          const id = n.id;
          let goal = 1;
          if (id === hovered) goal = HOVER_GROW;
          else if (pointer && !reducedRef.current) {
            const d = Math.hypot(pointer.x - c.x, pointer.y - c.y);
            if (d < WAVE_RADIUS) goal = 1 + WAVE_GROW * Math.cos(((d / WAVE_RADIUS) * Math.PI) / 2) ** 2;
          }
          part.mag = Math.abs(goal - part.mag) < 0.002 ? goal : part.mag + (goal - part.mag) * ease;

          const s = part.depth;
          const k = Math.round(part.grow * tile * Math.min(1, MAX_GROW / s) * part.mag * 1000) / 1000;
          if (k !== part.applied) {
            part.applied = k;
            part.sprite.scale.set(part.base * k, part.base * k, 1);
          }
          if (part.labelObj && part.tile !== tile) {
            part.tile = tile;
            part.labelObj.position.y = labelBelow(n) * tile;
          }
          part.half = ((part.base * k * ICON_ONLY_FRACTION) / 2) * c.k;
          const shown = id === hovered || nameShown(part, s, cutoff, (part.half * 2) / part.mag);
          const sc = labelScale(s) * part.mag;
          const scale = `scale(${sc.toFixed(3)})`;
          part.want = !shown ? 0 : id === hovered ? 1 : part.dim ? 0.1 : Math.min(1, Math.max(0.4, (s - 0.6) / 0.45));
          part.label = shown && part.front ? labelBox(part, p(n.x ?? 0, (n.y ?? 0) + labelBelow(n) * tile, n.z ?? 0), sc) : null;
          if (id === hovered) cover = [c.x - part.half, c.y - part.half, c.x + part.half, c.y + part.half];
          if (scale !== part.scale) part.text.style.transform = part.scale = scale;
        }

        // Repos' areas: round their members' icons and names, with the repo's name on the top edge.
        const pal = paletteRef.current!;
        const areas: { shape: ReturnType<typeof areaShape>; anchor: NodeParts; lines: boolean; depth: number }[] = [];
        const drawnAreas: Box[] = [];
        areaBoundsRef.current = drawnAreas;
        const categoryShapes: { id: string; points: [number, number][]; depth: number }[] = [];
        categoryShapesRef.current = categoryShapes;
        for (const [id, members] of areaParts()) {
          const anchor = partsRef.current.get(id);
          if (!anchor) continue;
          const boxes: Box[] = [];
          let depth = 0;
          let seen = 0;
          for (const m of members) {
            if (!m.front) continue;
            depth += m.depth;
            seen++;
            if (m === anchor) boxes.push([m.sx - 5, m.sy - 5, m.sx + 5, m.sy + 5]);
            else {
              boxes.push([m.sx - m.half, m.sy - m.half, m.sx + m.half, m.sy + m.half]);
              if (m.label) boxes.push(m.label);
            }
          }
          if (!boxes.length) {
            anchor.label = null;
            anchor.want = 0;
            continue;
          }
          const shape = areaShape(boxes, AREA_PAD);
          anchor.label = labelBox(anchor, shape.top, 1);
          // A long name near a side slides along the top edge to stay on screen (it doesn't step back).
          const slide = anchor.label[0] < 0 ? -anchor.label[0] : anchor.label[2] > view.W ? view.W - anchor.label[2] : 0;
          if (slide) anchor.label = [anchor.label[0] + slide, anchor.label[1], anchor.label[2] + slide, anchor.label[3]];
          anchor.want = id === hovered || !anchor.dim ? 1 : 0.35;
          const t = `translate(${Math.round(anchor.label[0])}px, ${Math.round(anchor.label[1])}px)`;
          if (t !== anchor.scale) anchor.box.style.transform = anchor.scale = t;
          areas.push({ shape, anchor, lines: hubsRef.current.has(id), depth: depth / seen });
          drawnAreas.push(shape.bounds);
          if (anchor.kind === "category") categoryShapes.push({ id, points: shape.points, depth: depth / seen });
        }
        // A hand over what a click would pick: a node, a name, or a category's area.
        const cursor = hovered || (pointer && areaAt(pointer.x, pointer.y)) ? "pointer" : "";
        if (el.style.cursor !== cursor) el.style.cursor = cursor;
        // Layers: no areas, so a repo is its name on its row.
        for (const part of parts) {
          if (part.kind !== "repo" || areasRef.current.has(part.node.id)) continue;
          if (!part.front) {
            part.label = null;
            part.want = 0;
            continue;
          }
          part.label = labelBox(part, { x: part.sx, y: part.sy }, 1);
          part.want = part.node.id === hovered || !part.dim ? 1 : 0.35;
          const t = `translate(${Math.round(part.label[0])}px, ${Math.round(part.label[1])}px)`;
          if (t !== part.scale) part.box.style.transform = part.scale = t;
        }
        const canvas = areaCanvasRef.current;
        const g = canvas?.getContext("2d");
        if (canvas && g) {
          const dpr = Math.min(2, window.devicePixelRatio || 1);
          if (canvas.width !== Math.round(view.W * dpr) || canvas.height !== Math.round(view.H * dpr)) {
            canvas.width = Math.round(view.W * dpr);
            canvas.height = Math.round(view.H * dpr);
          }
          g.setTransform(dpr, 0, 0, dpr, 0, 0);
          g.clearRect(0, 0, view.W, view.H);
          const selected = selectedRef.current;
          // Back to front: where areas line up on screen, the nearer one's edge shows over the farther one.
          areas.sort((a, b) => a.depth - b.depth);
          for (const a of areas) {
            const id = a.anchor.node.id;
            const on = id === hovered || id === selected || (selected ? partsRef.current.get(selected)?.node.area === id : false);
            const dim = a.anchor.dim && !on;
            g.beginPath();
            a.shape.points.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
            if (a.shape.points.length === 1) g.lineTo(a.shape.points[0][0], a.shape.points[0][1]);
            g.closePath();
            g.lineJoin = "round";
            g.lineCap = "round";
            // Padded and rounded: a wide stroke in the border's colour, a narrower one and the fill on top.
            g.lineWidth = 2 * AREA_PAD + 2;
            g.strokeStyle = on ? pal.edgeStrong : dim ? mix(pal.ground, pal.line, 0.45) : pal.line;
            g.stroke();
            const fill = dim ? mix(pal.ground, pal.surface, 0.3) : mix(pal.ground, pal.surface, pal.dark ? 0.9 : 0.5);
            g.lineWidth = 2 * AREA_PAD;
            g.strokeStyle = fill;
            g.stroke();
            g.fillStyle = fill;
            g.fill();
            // Lines from the repo itself (what it uses that none of its apps does) meet at a small square.
            if (a.lines && a.anchor.front) {
              g.fillStyle = dim ? pal.line : pal.ink;
              g.fillRect(Math.round(a.anchor.sx) - 3, Math.round(a.anchor.sy) - 3, 6, 6);
            }
          }
        }

        // Names don't pile up (placeNames), just as framing plans for them. One that would still
        // stick out past the drawing area steps back too (unless pointed at or selected).
        const inside = (b: Box) => b[0] >= -1 && b[1] >= -1 && b[2] <= view.W + 1 && b[3] <= view.H + 1;
        const named = parts.filter(
          (part) => part.label && part.want > 0 && (inside(part.label) || part.node.id === hovered || part.node.id === selectedRef.current),
        );
        const kept = placeNames(
          named.map((part) => ({ part, box: part.label! })),
          hovered,
          selectedRef.current,
        );
        for (const part of parts) {
          if (part.label && !kept.has(part)) {
            part.want = 0;
            part.label = null;
          }
        }

        // Names that would cover the hovered node's icon step back while it's pointed at.
        for (const part of parts) {
          let o = part.want;
          const l = part.label;
          if (cover && l && part.node.id !== hovered && l[0] < cover[2] && l[2] > cover[0] && l[1] < cover[3] && l[3] > cover[1]) {
            o = Math.min(o, 0.12);
          }
          const opacity = o.toFixed(2);
          if (opacity !== part.opacity) part.text.style.opacity = part.opacity = opacity;
        }
        // Traffic: dots along the selected node's lines (a repo's: its apps' too; a category's: its
        // services') that carry it, in the
        // direction it flows: from an app to what it calls, from a service to the app it sends
        // webhooks to; both ways when both. None on structural lines. Same speed and spacing
        // everywhere; with reduced motion they stand still.
        const dots = dotsRef.current;
        if (dots) {
          const lines: { link: string; from: string; to: string; at: [number, number, number][] }[] = [];
          let count = 0;
          const selected = selectedRef.current;
          if (selected) {
            const group = selectionGroup(parts, selected);
            const travelled = reducedRef.current ? DOT_GAP / 2 : ((now / 1000) * DOT_SPEED) % DOT_GAP;
            for (const { link } of linksRef.current.values()) {
              const s = link.source as FNode;
              const t = link.target as FNode;
              if (typeof s !== "object" || typeof t !== "object" || !(group.has(s.id) || group.has(t.id))) continue;
              for (const [on, a, b] of [
                [link.forward, s, t],
                [link.backward, t, s],
              ] as const) {
                if (!on) continue;
                const dx = (b.x ?? 0) - (a.x ?? 0);
                const dy = (b.y ?? 0) - (a.y ?? 0);
                const dz = (b.z ?? 0) - (a.z ?? 0);
                const len = Math.hypot(dx, dy, dz) || 1;
                const at: [number, number, number][] = [];
                for (let d = travelled; d < len && count < MAX_DOTS; d += DOT_GAP) {
                  const k = d / len;
                  const p: [number, number, number] = [(a.x ?? 0) + dx * k, (a.y ?? 0) + dy * k, (a.z ?? 0) + dz * k];
                  dots.positions.set(p, count * 3);
                  at.push(p);
                  count++;
                }
                lines.push({ link: link.id, from: a.id, to: b.id, at });
              }
            }
          }
          const geometry = dots.points.geometry;
          (geometry.getAttribute("position") as THREE.BufferAttribute).needsUpdate = true;
          geometry.setDrawRange(0, count);
          geometry.computeBoundingSphere();
          dots.points.visible = count > 0;
          dotLinesRef.current = lines;
        }

        drawLabels(scene, camera);
        // The hovered node's name draws on top of every other name.
        if (hovered) {
          const h = partsRef.current.get(hovered);
          if (h) h.box.style.zIndex = "100000";
        }
      };
      const fg = new ForceGraph3D(el, {
        controlType: "orbit",
        rendererConfig: { antialias: true, alpha: true },
        extraRenderers: [labels as unknown as THREE.WebGLRenderer],
      }) as unknown as ForceGraph3DInstance<FNode, FLink>;
      fgRef.current = fg;
      // Repos' areas are drawn on a canvas behind the scene; their names in a layer above it,
      // under the other names.
      const areaCanvas = document.createElement("canvas");
      areaCanvas.className = "pointer-events-none absolute inset-0 -z-10 h-full w-full";
      areaCanvas.setAttribute("aria-hidden", "true");
      el.prepend(areaCanvas);
      areaCanvasRef.current = areaCanvas;
      const areaLayer = document.createElement("div");
      areaLayer.className = "pointer-events-none absolute inset-0 overflow-hidden";
      labels.domElement.before(areaLayer);
      areaLayerRef.current = areaLayer;
      // Traffic dots: round points of a fixed size on screen, drawn over the lines.
      const dotCanvas = document.createElement("canvas");
      dotCanvas.width = dotCanvas.height = 32;
      const dg = dotCanvas.getContext("2d")!;
      dg.beginPath();
      dg.arc(16, 16, 14, 0, Math.PI * 2);
      dg.fillStyle = "#fff";
      dg.fill();
      const dotPositions = new Float32Array(MAX_DOTS * 3);
      const dotGeometry = new THREE.BufferGeometry();
      dotGeometry.setAttribute("position", new THREE.BufferAttribute(dotPositions, 3));
      dotGeometry.setDrawRange(0, 0);
      const dotPoints = new THREE.Points(
        dotGeometry,
        new THREE.PointsMaterial({
          size: DOT_PX * Math.min(2, window.devicePixelRatio || 1),
          sizeAttenuation: false,
          color: paletteRef.current!.focus,
          map: new THREE.CanvasTexture(dotCanvas),
          transparent: true,
          alphaTest: 0.5,
          depthWrite: false,
        }),
      );
      dotPoints.renderOrder = DOT_ORDER;
      dotPoints.frustumCulled = false;
      dotPoints.visible = false;
      fg.scene().add(dotPoints);
      dotsRef.current = { points: dotPoints, positions: dotPositions };

      // Lines don't write depth and are drawn before dots and icons (DOT_ORDER, SPRITE_ORDER), so every
      // icon covers them, as in 2D and the grid.
      const lineMaterial = (confirmed: boolean, p: Palette) =>
        confirmed
          ? new THREE.LineBasicMaterial({ color: p.edgeStrong, transparent: true, opacity: 0.85, depthWrite: false })
          : new THREE.LineDashedMaterial({ color: p.edge, dashSize: 2.6, gapSize: 2, transparent: true, opacity: 0.9, depthWrite: false });

      fg.backgroundColor("rgba(0,0,0,0)")
        .showNavInfo(false)
        .width(el.clientWidth)
        .height(el.clientHeight)
        .nodeId("id")
        .nodeLabel(() => "")
        .nodeThreeObject((node: FNode) => {
          const p = paletteRef.current!;
          const group = new THREE.Group();
          if (node.kind === "rung") return group; // a hidden guide (Layers): nothing to draw or pick
          const repo = anchorKind(node.kind);
          // Repos are areas (drawn behind the scene) named at the top; the sprite in the middle is
          // invisible and only catches drags. Everything else is its icon tile.
          // alphaTest: a tile's corners show what's behind it.
          const material = repo
            ? new THREE.SpriteMaterial({ transparent: true, opacity: 0, depthWrite: false })
            : new THREE.SpriteMaterial({ map: nodeTexture(node, p), transparent: true, alphaTest: 0.06 });
          const sprite = new THREE.Sprite(material);
          sprite.renderOrder = SPRITE_ORDER;
          const base = repo ? UNIT * 0.6 : (UNIT * node.size) / ICON_ONLY_FRACTION;
          sprite.scale.set(base, base, 1);
          group.add(sprite);

          const box = document.createElement("div");
          const text = document.createElement("span");
          text.textContent = node.kind === "chip" ? "" : node.label;
          box.appendChild(text);
          let label: CSS2DObject | null = null;
          if (repo) {
            // Placed each frame at the top of the area (or, for a repo in Layers, on the node).
            box.className = "absolute left-0 top-0";
            box.dataset.area = node.id;
            // A repo's name is marked with a small square, a repo's shape (apps are circles, services logos).
            text.className =
              node.kind === "category"
                ? "block whitespace-nowrap rounded-[2px] bg-ground px-1 font-mono text-[10px] uppercase leading-[1.5] tracking-[0.12em] text-ink-3 transition-opacity duration-300"
                : "block whitespace-nowrap rounded-[2px] bg-ground px-1 text-[11px] font-medium leading-[1.4] text-ink-2 transition-opacity duration-300 before:mr-[5px] before:inline-block before:size-[7px] before:bg-ink before:align-[1px] before:content-['']";
            areaLayerRef.current?.appendChild(box);
          } else {
            text.className = `block max-w-[11rem] origin-top truncate rounded-[2px] bg-ground/80 px-1 text-[11px] font-medium leading-[1.4] transition-opacity duration-300 ${node.kind === "resource" ? "text-ink-2" : "text-ink"}`;
            label = new CSS2DObject(box) as CSS2DObject;
            label.center.set(0.5, 0);
            label.position.set(0, labelBelow(node), 0);
            group.add(label);
            labelsRef.current.add({ label, box });
          }

          partsRef.current.set(node.id, {
            node,
            group,
            kind: node.kind,
            sprite,
            box,
            text,
            labelObj: label,
            satellite: node.satellite,
            base,
            tile: 1,
            grow: 1,
            mag: 1,
            applied: 1,
            dim: false,
            keep: repo || node.kind === "service" || node.twin,
            near: false,
            depth: 1,
            scale: "",
            opacity: "",
            want: 0,
            lw: 0,
            lh: 0,
            sx: -1e4,
            sy: -1e4,
            half: 0,
            label: null,
            front: false,
          });
          return group;
        })
        .linkThreeObject((link: FLink) => {
          const p = paletteRef.current!;
          const geometry = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]);
          const line = new THREE.Line(geometry, lineMaterial(link.confirmed, p));
          linksRef.current.set(link.id, { line, link });
          return line;
        })
        .linkPositionUpdate((obj: THREE.Object3D, { start, end }: { start: THREE.Vector3Like; end: THREE.Vector3Like }) => {
          const line = obj as THREE.Line;
          const pos = line.geometry.getAttribute("position") as THREE.BufferAttribute;
          pos.setXYZ(0, start.x, start.y, start.z);
          pos.setXYZ(1, end.x, end.y, end.z);
          pos.needsUpdate = true;
          line.geometry.computeBoundingSphere();
          if ((line.material as THREE.Material).type === "LineDashedMaterial") line.computeLineDistances();
          return true;
        })
        // Repo → app ties hold an area together; being inside it shows them, so they aren't drawn.
        .linkVisibility((l: FLink) => !l.tie && !l.rung)
        // Loops in Layers (an app calling an app that calls it) are let be: the rows are by kind.
        .onDagError(() => undefined)
        .warmupTicks(40)
        .cooldownTime(5000)
        // Clicks are picked on screen (pointerup above), so names and small tiles count too.
        .onNodeClick(() => undefined)
        .onBackgroundClick(() => undefined)
        .onNodeDrag(() => {
          draggingRef.current = true;
          pause();
        })
        .onNodeDragEnd((node) => {
          draggingRef.current = false;
          // Layers: a node dragged off its row goes back onto it.
          const n = node as FNode;
          if (groupingRef.current === "layers" && n.kind !== "rung") n.fy = rowY(n.layer);
          scheduleResume();
        })
        .onEngineTick(() => {
          // Only once the engine has these nodes (new data is taken in a moment after it's given).
          const rows = rowsFor.current;
          if (!rows || fg.graphData().nodes !== rows) return;
          rowsFor.current = null;
          for (const n of rows) if (n.kind !== "rung") n.fy = rowY(n.layer);
        })
        .onEngineStop(() => {
          // Nodes put back where they were are held only until the physics settles. In Layers
          // every node stays held on its row (dagMode's too), or a click would let rows drift.
          const layers = groupingRef.current === "layers";
          for (const n of fg.graphData().nodes) {
            delete n.fx;
            if (!layers) delete n.fy;
            delete n.fz;
          }
          // Once the physics settles after loading, frame it again.
          if (!settledRef.current) {
            settledRef.current = true;
            fittedRef.current = true;
            fitView(700);
          }
        });

      const shapeFor = () =>
        heightRatioFor(
          el.clientWidth,
          el.clientHeight,
          elevationFor(el.clientWidth / Math.max(1, el.clientHeight), groupingRef.current),
          nameRoom(partsRef.current.values()),
        );
      // Forces. Spacing that suits labelled tiles in 3D; repulsion with a limited reach, so pieces
      // that aren't linked to the rest drift in instead of out. Satellites sit close to their node
      // and barely push; apps are tied close to their repo's middle.
      const satellite = (end: string | FNode) => typeof end !== "string" && end.satellite;
      let counted: FLink[] | null = null;
      const count = new Map<string, number>();
      fg.d3Force("charge")
        ?.strength((n: FNode) => (n.kind === "rung" ? 0 : n.satellite ? SATELLITE_CHARGE : CHARGE))
        .distanceMax(CHARGE_RANGE);
      fg.d3Force("link")
        ?.distance((l: FLink) => (l.tie ? TIE_DISTANCE : satellite(l.source) || satellite(l.target) ? SATELLITE_DISTANCE : LINK_DISTANCE))
        .strength((l: FLink, _i: number, all: FLink[]) => {
          if (counted !== all) {
            counted = all;
            count.clear();
            for (const x of all) for (const end of [endId(x.source), endId(x.target)]) count.set(end, (count.get(end) ?? 0) + 1);
          }
          if (l.rung) return 0;
          if (l.tie) return 0.9;
          if (satellite(l.source) || satellite(l.target)) return groupingRef.current === "categories" ? 0.2 : 1;
          // Categories: lines between the apps and their services' clusters pull less, so the clusters hold.
          return (groupingRef.current === "categories" ? 0.3 : 1) / Math.min(count.get(endId(l.source)) ?? 1, count.get(endId(l.target)) ?? 1);
        });
      let simNodes: FNode[] = [];
      // Shape: an ellipsoid round the vertical axis, as wide as tall as the drawing area asks
      // (heightRatioFor). Whichever axis is too long is squeezed; small pieces of the graph are
      // pulled toward the middle (harder the smaller they are); anything outside the main piece's
      // ellipsoid is brought back to its edge, so no straggler sets the camera's distance.
      const shape = Object.assign(
        (alpha: number) => {
          const n = simNodes.length;
          if (!n) return;
          // Once framed, steer the shape by what's on screen: a footprint taller than the panel's
          // shape flattens the layout a little, a wider one raises it.
          const view = fittedRef.current && performance.now() > tweenUntil.current ? currentView() : null;
          if (view) {
            const free = freeRef.current ?? [0, 0, view.W, view.H];
            const fw = free[2] - free[0];
            const fh = free[3] - free[1];
            const [x0, y0, x1, y1] = footprint([...partsRef.current.values()], view, tileRef.current, areaParts(), [fw, fh], selectedRef.current).all;
            const q = (x1 - x0) / fw / ((y1 - y0) / fh);
            if (Number.isFinite(q) && q > 0) heightBias.current = Math.min(2.5, Math.max(0.35, heightBias.current * q ** 0.015));
          }
          const ratio = shapeFor() * heightBias.current;
          let main = 0;
          for (const s of simNodes) main = Math.max(main, s.compSize ?? 1);
          let cx = 0,
            cy = 0,
            cz = 0,
            m = 0;
          for (const s of simNodes) {
            if (s.compSize !== main) continue;
            cx += s.x ?? 0;
            cy += s.y ?? 0;
            cz += s.z ?? 0;
            m++;
          }
          cx /= m;
          cy /= m;
          cz /= m;
          let xx = 0,
            zz = 0,
            xz = 0,
            v2 = 0;
          for (const s of simNodes) {
            if (s.compSize !== main) continue;
            const dx = (s.x ?? 0) - cx;
            const dz = (s.z ?? 0) - cz;
            xx += dx * dx;
            zz += dz * dz;
            xz += dx * dz;
            v2 += ((s.y ?? 0) - cy) ** 2;
          }
          const rmsH = Math.sqrt((xx + zz) / m) || 1;
          const rmsV = Math.sqrt(v2 / m) || 1;
          // Round seen from above: squeeze the long way across (the covariance's main axis) until
          // it's as wide as the short way, so the graph is as wide from every side.
          const tr = (xx + zz) / 2;
          const gap = Math.sqrt(((xx - zz) / 2) ** 2 + xz * xz);
          const long = tr + gap;
          const short = Math.max(1e-6, tr - gap);
          const theta = 0.5 * Math.atan2(2 * xz, xx - zz);
          const ux = Math.cos(theta);
          const uz = Math.sin(theta);
          const kr = long / short > 1.04 ? 0.6 * (1 - Math.sqrt(short / long)) : 0;
          // For a filled ellipsoid with semi-axes a (across) and c (up): rms across = a√(2/5), up = c√(1/5).
          const now = (Math.SQRT2 * rmsV) / rmsH;
          const ky = now > ratio ? 0.9 * (1 - ratio / now) : 0;
          const kh = now < ratio ? 0.9 * (1 - now / ratio) : 0;
          const a = rmsH * Math.sqrt(5 / 2) * 1.05;
          const c = a * ratio;
          for (const s of simNodes) {
            const dx = (s.x ?? 0) - cx;
            const dy = (s.y ?? 0) - cy;
            const dz = (s.z ?? 0) - cz;
            const small = s.compSize === main ? 0 : 1 - (s.compSize ?? 1) / n;
            const pull = 0.06 * small * small;
            const rho = Math.sqrt((dx * dx + dz * dz) / (a * a) + (dy * dy) / (c * c));
            const edge = rho > 1 ? (1 - 1 / rho) * 0.6 : 0;
            const along = (dx * ux + dz * uz) * kr;
            s.vx = (s.vx ?? 0) - (dx * (kh + pull + edge) + ux * along) * alpha;
            s.vy = (s.vy ?? 0) - dy * (ky + pull + edge) * alpha;
            s.vz = (s.vz ?? 0) - (dz * (kh + pull + edge) + uz * along) * alpha;
          }
        },
        { initialize: (ns: FNode[]) => (simNodes = ns.filter((x) => x.kind !== "rung")) },
      );
      fg.d3Force("shape", shape as never);

      // Collision: tiles (with a little room for their names) don't sit on top of each other, so
      // the busy middle spreads out instead of piling up. A grid keeps it cheap on big graphs.
      // Satellites have no names to make room for; a repo's middle is only a point. Apps are drawn
      // small but keep the room of a service-sized tile: their names always show.
      const radius = (s: FNode) =>
        s.kind === "rung" ? 0 : anchorKind(s.kind) ? 4 : (UNIT * (s.kind === "service" ? APP_ROOM : layoutSize(s))) / 2 + (s.satellite ? 2 : 9);
      const collide = Object.assign(
        () => {
          const n = simNodes.length;
          if (n < 2) return;
          let rMax = 0;
          for (const s of simNodes) rMax = Math.max(rMax, radius(s));
          const cell = rMax * 2;
          const grid = new Map<string, FNode[]>();
          const key = (x: number, y: number, z: number) => `${Math.floor(x / cell)},${Math.floor(y / cell)},${Math.floor(z / cell)}`;
          for (const s of simNodes) {
            const k = key(s.x ?? 0, s.y ?? 0, s.z ?? 0);
            const list = grid.get(k);
            if (list) list.push(s);
            else grid.set(k, [s]);
          }
          for (const s of simNodes) {
            const gx = Math.floor((s.x ?? 0) / cell);
            const gy = Math.floor((s.y ?? 0) / cell);
            const gz = Math.floor((s.z ?? 0) / cell);
            const ri = radius(s);
            for (let i = -1; i <= 1; i++)
              for (let j = -1; j <= 1; j++)
                for (let k = -1; k <= 1; k++) {
                  for (const o of grid.get(`${gx + i},${gy + j},${gz + k}`) ?? []) {
                    if (o.id <= s.id) continue; // each pair once
                    const dx = (s.x ?? 0) - (o.x ?? 0);
                    const dy = (s.y ?? 0) - (o.y ?? 0);
                    const dz = (s.z ?? 0) - (o.z ?? 0);
                    const r = ri + radius(o);
                    const d2 = dx * dx + dy * dy + dz * dz;
                    if (d2 >= r * r) continue;
                    const d = Math.sqrt(d2) || 0.01;
                    const f = ((r - d) / d) * 0.35;
                    s.vx = (s.vx ?? 0) + dx * f;
                    s.vy = (s.vy ?? 0) + dy * f;
                    s.vz = (s.vz ?? 0) + dz * f;
                    o.vx = (o.vx ?? 0) - dx * f;
                    o.vy = (o.vy ?? 0) - dy * f;
                    o.vz = (o.vz ?? 0) - dz * f;
                  }
                }
          }
        },
        { initialize: (ns: FNode[]) => (simNodes = ns.filter((x) => x.kind !== "rung")) },
      );
      fg.d3Force("collide", collide as never);

      // Areas: a repo's apps (and what hangs off only them) keep together; each area keeps clear of
      // the others (the smaller one gives way more), and nodes that aren't in an area (services
      // apps of several repos share) are kept out of them, so they sit between areas.
      const areas = Object.assign(
        (alpha: number) => {
          const groups = new Map<string, FNode[]>();
          for (const s of simNodes) {
            if (!s.area) continue;
            const g = groups.get(s.area);
            if (g) g.push(s);
            else groups.set(s.area, [s]);
          }
          const list = [...groups.values()].map((g) => {
            let x = 0,
              y = 0,
              z = 0;
            for (const s of g) {
              x += s.x ?? 0;
              y += s.y ?? 0;
              z += s.z ?? 0;
            }
            x /= g.length;
            y /= g.length;
            z /= g.length;
            let r = 0;
            for (const s of g) {
              const dx = (s.x ?? 0) - x;
              const dy = (s.y ?? 0) - y;
              const dz = (s.z ?? 0) - z;
              r = Math.max(r, Math.hypot(dx, dy, dz) + (UNIT * layoutSize(s)) / 2);
              s.vx = (s.vx ?? 0) - dx * 0.05 * alpha;
              s.vy = (s.vy ?? 0) - dy * 0.05 * alpha;
              s.vz = (s.vz ?? 0) - dz * 0.05 * alpha;
            }
            return { g, x, y, z, r: r + AREA_GAP / 2 };
          });
          for (let i = 0; i < list.length; i++)
            for (let j = i + 1; j < list.length; j++) {
              const a = list[i];
              const b = list[j];
              const dx = a.x - b.x;
              const dy = a.y - b.y;
              const dz = a.z - b.z;
              const d = Math.hypot(dx, dy, dz) || 0.01;
              const overlap = a.r + b.r - d;
              if (overlap <= 0) continue;
              const f = (overlap / d) * 0.12 * alpha;
              const fa = (f * b.g.length) / (a.g.length + b.g.length);
              const fb = f - fa;
              for (const s of a.g) {
                s.vx = (s.vx ?? 0) + dx * fa;
                s.vy = (s.vy ?? 0) + dy * fa;
                s.vz = (s.vz ?? 0) + dz * fa;
              }
              for (const s of b.g) {
                s.vx = (s.vx ?? 0) - dx * fb;
                s.vy = (s.vy ?? 0) - dy * fb;
                s.vz = (s.vz ?? 0) - dz * fb;
              }
            }
          // Categories: each category's area is pulled out to a ring round the apps, which keep to the middle.
          if (groupingRef.current === "categories") {
            for (const s of simNodes) {
              const x = s.x ?? 0;
              const z = s.z ?? 0;
              if (s.kind === "category") {
                const r = Math.hypot(x, z) || 0.01;
                const f = ((CATEGORY_RING - r) / r) * 0.1 * alpha;
                s.vx = (s.vx ?? 0) + x * f;
                s.vz = (s.vz ?? 0) + z * f;
              } else if (s.kind === "service" || s.kind === "repo") {
                s.vx = (s.vx ?? 0) - x * 0.04 * alpha;
                s.vz = (s.vz ?? 0) - z * 0.04 * alpha;
              }
            }
          }
          for (const s of simNodes) {
            if (s.area) continue;
            const room = (UNIT * layoutSize(s)) / 2 + AREA_GAP / 2;
            for (const a of list) {
              const dx = (s.x ?? 0) - a.x;
              const dy = (s.y ?? 0) - a.y;
              const dz = (s.z ?? 0) - a.z;
              const d = Math.hypot(dx, dy, dz) || 0.01;
              const inside = a.r + room - d;
              if (inside <= 0) continue;
              const f = (inside / d) * 0.3 * alpha;
              s.vx = (s.vx ?? 0) + dx * f;
              s.vy = (s.vy ?? 0) + dy * f;
              s.vz = (s.vz ?? 0) + dz * f;
            }
          }
        },
        { initialize: (ns: FNode[]) => (simNodes = ns.filter((x) => x.kind !== "rung")) },
      );
      fg.d3Force("areas", areas as never);

      const c = controls();
      if (c && embeddedRef.current) {
        // In a page that scrolls: the wheel and vertical swipes are the page's (a horizontal drag
        // still turns the graph), and nodes stay where the layout puts them.
        // (touch-action is the container's class: the controls reset the canvas's own style.)
        c.enableZoom = false;
        c.enablePan = false;
        fg.enableNodeDrag(false);
      }
      if (c) {
        c.autoRotate = autoRotateRef.current;
        c.autoRotateSpeed = ROTATE_SPEED;
        c.enableDamping = true;
        // Each frame, right after the controls move the camera and before it's drawn, ease the framing.
        const update = c.update.bind(c);
        let last = performance.now();
        c.update = (deltaTime) => {
          const moved = update(deltaTime);
          const now = performance.now();
          follow(Math.min(100, now - last));
          last = now;
          return moved;
        };
        c.addEventListener("start", () => {
          orbitingRef.current = true;
          pause();
        });
        c.addEventListener("end", () => {
          orbitingRef.current = false;
          scheduleResume();
        });
      }

      const cam = fg.camera() as THREE.PerspectiveCamera;
      cam.fov = fovFor(el.clientWidth / Math.max(1, el.clientHeight));
      cam.updateProjectionMatrix();
      followTimer = window.setInterval(() => {
        aim();
        reportZoom();
      }, FOLLOW_MS);
      el.addEventListener("wheel", onZoom, { passive: true });
      el.addEventListener("wheel", onPinchWheel, { passive: false });
      el.addEventListener("touchstart", onPinch, { passive: true });
      el.addEventListener("touchmove", onPinchMove, { passive: true });
      let shapeOf = shapeFor();
      ro = new ResizeObserver(() => {
        // The stage grows or shrinks (sidebar collapsed, window resized): resize, keep the field of
        // view right for the new shape, and frame the graph again so it fills the space. A much
        // wider or taller stage reshapes the layout to match, from where it is now.
        fg.width(el.clientWidth).height(el.clientHeight);
        const camera = fg.camera() as THREE.PerspectiveCamera;
        const aspect = el.clientWidth / Math.max(1, el.clientHeight);
        camera.fov = fovFor(aspect);
        camera.updateProjectionMatrix();
        const want = shapeFor();
        if (settledRef.current && Math.abs(Math.log(want / shapeOf)) > 0.2) {
          shapeOf = want;
          settledRef.current = false;
          fg.d3ReheatSimulation();
        }
        window.clearTimeout(fitTimer.current);
        fitTimer.current = window.setTimeout(() => {
          fitView(300);
          fittedRef.current = true; // this can replace load()'s first framing, which says so too
        }, 150);
      });
      ro.observe(el);
      offTheme = onTheme(onScheme);
      // Lets browser tests find node positions, the areas drawn, and the categories' outlines.
      Object.assign(el, {
        __ow3d: fg,
        __ow3dAreas: () => areaBoundsRef.current,
        __ow3dGroups: () => categoryShapesRef.current,
        __ow3dDots: () => dotLinesRef.current,
      });
      load();
    })();
    return () => {
      cancelled = true;
      document.removeEventListener("pointerup", dropSynthetic, true);
      motion.removeEventListener("change", onMotion);
      box?.removeEventListener("pointermove", onMove);
      box?.removeEventListener("pointerleave", onLeave);
      box?.removeEventListener("pointerdown", onDown);
      box?.removeEventListener("touchend", onTouchEnd);
      box?.removeEventListener("pointerup", onUp);
      window.clearTimeout(resumeTimer.current);
      window.clearTimeout(fitTimer.current);
      window.clearInterval(followTimer);
      box?.removeEventListener("wheel", onZoom);
      box?.removeEventListener("wheel", onPinchWheel);
      document.fonts?.removeEventListener("loadingdone", remeasure);
      box?.removeEventListener("touchstart", onPinch);
      box?.removeEventListener("touchmove", onPinchMove);
      ro?.disconnect();
      offTheme?.();
      fgRef.current?._destructor();
      fgRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- created once; later changes flow through the effects below
  }, []);

  // New graph data.
  const signature = `${graph.nodes.map((n) => `${n.id}:${n.status}${n.meta.Unused ? ":u" : ""}`).join("|")}#${graph.edges.length}`;
  useEffect(() => {
    graphRef.current = graph;
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- signature captures the graph's shape
  }, [signature]);

  // The page switched between light and dark itself: colours read again, the layout kept.
  useEffect(() => {
    if (schemeRef.current === scheme) return;
    schemeRef.current = scheme;
    restyleRef.current?.();
  }, [scheme]);

  // Another grouping: laid out afresh (or as it was, if it was shown before).
  useEffect(() => {
    if (groupingRef.current === grouping) return;
    groupingRef.current = grouping;
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- load reads refs only
  }, [grouping]);

  // Rotation on/off (reduced motion, or the parent turning it off).
  useEffect(() => {
    autoRotateRef.current = autoRotate;
    const c = controls();
    if (c) c.autoRotate = autoRotate && !selectedRef.current && !hoveredRef.current;
  }, [autoRotate]);

  // Selection: highlight the node and its neighbours; dim the rest; hold the rotation while something
  // is open. A service folded into a "+N" chip is shown first. The graph moves into the space beside
  // the details panel, keeping the selected node in view.
  useEffect(() => {
    const selected = toArea(selectedId);
    selectedRef.current = selected;
    markedRef.current = marked;
    if (selected) pause();
    else scheduleResume();
    if (selected && !partsRef.current.has(selected)) {
      const chip = [...partsRef.current.values()].find((p) => p.node.members.includes(selected));
      if (chip?.node.parent) openChip(chip.node.parent);
    }
    highlight(partsRef.current, linksRef.current, selected, marked, paletteRef.current?.accent ?? "#28b44b");
    const frame = requestAnimationFrame(reframe);
    return () => cancelAnimationFrame(frame);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- pause/scheduleResume/reframe read refs only
  }, [selectedId, signature, marked]);

  useEffect(() => {
    if (!handleRef) return;
    handleRef.current = {
      fit: () => fitView(500),
      zoomBy,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- fitView reads refs only
  }, [handleRef]);

  // isolate: the HTML labels stack inside this box, under the graph's buttons.
  return (
    <div
      ref={containerRef}
      className={embedded ? "absolute inset-0 isolate [&_canvas]:touch-pan-y!" : "absolute inset-0 isolate"}
      aria-label="3D graph of your systems"
      role="img"
    />
  );
}
