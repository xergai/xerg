import * as THREE from "three";
import { CATEGORY_LABELS, type Category, type Graph } from "@/lib/graph/types";
import { iconIsGlyph, toolIconUrl, toolIdOf } from "../tool-logo";
import { downwards, drawing, initialsOf, type DrawLink, type DrawNode, type Grouping, type Region } from "./drawing";

/**
 * What the 3D view draws for each node: a canvas picture (app circle, logo tile, initials tile,
 * resource diamond, "+N" chip) with its status, turned into a texture. Labels are HTML; repos are
 * areas, their names marked with a small square.
 * Status: connected (seen live in a connected account) is a green square on the node's top-right
 * corner, as in the grid; found in code is the node alone; unrecognized is a dotted tile with "?".
 */

const CATEGORIES: Category[] = [
  "code", "hosting", "cloud", "database", "queue", "storage", "payments", "observability",
  "analytics", "ai", "auth", "messaging", "devtools", "ci", "infra", "unknown",
];

export interface Palette {
  dark: boolean;
  cat: Record<Category, string>;
  hazard: string;
  ink: string;
  ink2: string;
  ground: string;
  surface: string;
  line: string;
  edge: string;
  edgeStrong: string;
  focus: string;
  accent: string;
}

/** The page's colours, from its CSS variables; light or dark as the page says (`scheme`), or as the app shows (src/lib/theme.ts). */
export function readPalette(scheme?: "light" | "dark"): Palette {
  const css = getComputedStyle(document.documentElement);
  const v = (name: string) => css.getPropertyValue(name).trim() || "#888";
  return {
    dark: scheme ? scheme === "dark" : document.documentElement.dataset.theme === "dark",
    cat: Object.fromEntries(CATEGORIES.map((c) => [c, v(`--cat-${c}`)])) as Record<Category, string>,
    hazard: v("--hazard"),
    ink: v("--ink"),
    ink2: v("--ink-2"),
    ground: v("--ground"),
    surface: v("--surface"),
    line: v("--line"),
    edge: v("--edge"),
    edgeStrong: v("--edge-strong"),
    focus: v("--focus"),
    accent: v("--accent"),
  };
}

export interface VisualNode extends Omit<DrawNode, "kind"> {
  /**
   * A "category" is the middle of a category's area (Categories); a "rung" is a hidden guide that
   * holds a row's nodes on their row (Layers). Neither is on the graph.
   */
  kind: DrawNode["kind"] | "category" | "rung";
  logo: string | null;
  /** The logo is a bare glyph, drawn smaller inside the white tile. */
  glyph: boolean;
  /** An outside service's two letters, on its tile when it has no logo (or until the logo loads). */
  initials: string;
}

export type VisualLink = DrawLink & {
  /** A tie to an area's middle (repo → app, or a service to its category): holds the area together, isn't drawn. */
  tie?: boolean;
  /** A rung's link (Layers): puts a node on its row, isn't drawn and doesn't pull. */
  rung?: boolean;
};

const hidden = (id: string, kind: "category" | "rung", label: string, category: Category = "unknown"): VisualNode => ({
  id,
  kind,
  label,
  full: label,
  status: "connected",
  unused: false,
  category,
  size: 1,
  satellite: false,
  twin: false,
  shared: false,
  region: null,
  parent: null,
  members: [],
  layer: 0,
  logo: null,
  glyph: false,
  initials: "",
});
const quiet = (id: string, source: string, target: string, extra: Partial<VisualLink>): VisualLink => ({
  id,
  source,
  target,
  kinds: [],
  confirmed: false,
  forward: false,
  backward: false,
  ...extra,
});

/**
 * The drawing (drawing.ts) with logos, for the 3D view, grouped. `open`: nodes whose "+N" chip was
 * opened.
 * - Repos: repo → app ties hold each repo's area together.
 * - Layers: no areas; repo → app lines are drawn; every line runs down the rows; hidden rungs, one
 *   per row below the top, link to their row's nodes so dagMode puts each node on its row at least.
 * - Categories: each outside service and resource is tied to its category's middle (an area named
 *   after it); apps keep their repos' areas, in the middle.
 */
export function toVisual(graph: Graph, open?: ReadonlySet<string>, grouping: Grouping = "repos"): { nodes: VisualNode[]; links: VisualLink[]; regions: Region[] } {
  const d = drawing(graph, open);
  const nodes = d.nodes.map((n): VisualNode => {
    const toolId = n.kind === "tool" && n.status !== "unrecognized" ? toolIdOf(n.id) : null;
    return {
      ...n,
      logo: toolId ? toolIconUrl(toolId, 128) : null,
      glyph: toolId ? iconIsGlyph(toolId) : false,
      initials: n.kind === "tool" ? (n.status === "unrecognized" ? "?" : initialsOf(n.label)) : "",
    };
  });
  if (grouping === "layers") {
    const links: VisualLink[] = [...downwards(d.links, d.nodes), ...d.ties];
    const rows = [1, 2, 3];
    for (const k of rows) {
      nodes.push(hidden(`rung:${k}`, "rung", ""));
      if (k < 3) links.push(quiet(`rung:${k}|rung:${k + 1}`, `rung:${k}`, `rung:${k + 1}`, { rung: true }));
    }
    for (const n of d.nodes) if (n.layer > 0) links.push(quiet(`rung:${n.layer}|${n.id}`, `rung:${n.layer}`, n.id, { rung: true }));
    return { nodes, links, regions: [] };
  }
  const links: VisualLink[] = [...d.links, ...d.ties.map((t) => ({ ...t, tie: true }))];
  if (grouping === "categories") {
    const categories = new Set<Category>();
    for (const n of d.nodes) {
      if (n.kind !== "tool" && n.kind !== "resource") continue;
      categories.add(n.category);
      links.push(quiet(`cat:${n.category}|${n.id}`, `cat:${n.category}`, n.id, { tie: true }));
    }
    for (const c of categories) nodes.push(hidden(`cat:${c}`, "category", CATEGORY_LABELS[c], c));
  }
  return { nodes, links, regions: d.regions };
}

// ---------- drawing ----------

const ICON = 168; // icon box, in texture pixels
const SQ = 196; // texture size: the icon plus room for its outline
/** Icon width / texture width: a sprite showing an icon of world size s is s / ICON_ONLY_FRACTION wide. */
export const ICON_ONLY_FRACTION = ICON / SQ;

const images = new Map<string, HTMLImageElement>();

function loadImage(url: string, onLoad: () => void): HTMLImageElement | null {
  let img = images.get(url);
  if (!img) {
    img = new Image();
    img.crossOrigin = "anonymous";
    img.referrerPolicy = "strict-origin-when-cross-origin";
    img.src = url;
    images.set(url, img);
  }
  if (img.complete && img.naturalWidth > 0) return img;
  img.addEventListener("load", onLoad, { once: true });
  return null;
}

function roundRect(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  g.beginPath();
  g.moveTo(x + r, y);
  g.arcTo(x + w, y, x + w, y + h, r);
  g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r);
  g.arcTo(x, y, x + w, y, r);
  g.closePath();
}

/** The connected mark (texture px): a green square about a quarter of the tile wide, as in the grid, with an edge in the page's colour. */
const CORNER = 40;
const CORNER_EDGE = 6;
/** A cloud resource's diamond: its middle to a corner. */
const DIAMOND = (ICON / 2) * 0.9;

/** A node's outline: an app's circle, a cloud resource's diamond, a repo's square (Layers only), or an outside service's tile. */
function shapePath(g: CanvasRenderingContext2D, n: VisualNode) {
  const cx = SQ / 2;
  const cy = SQ / 2;
  const half = ICON / 2;
  if (n.kind === "service") {
    g.beginPath();
    g.arc(cx, cy, half * 0.86, 0, Math.PI * 2);
  } else if (n.kind === "resource") {
    const r = DIAMOND;
    g.beginPath();
    g.moveTo(cx, cy - r);
    g.lineTo(cx + r, cy);
    g.lineTo(cx, cy + r);
    g.lineTo(cx - r, cy);
    g.closePath();
  } else {
    roundRect(g, cx - half, cy - half, ICON, ICON, n.kind === "repo" ? 10 : 28);
  }
}

/**
 * Connected: a green square on the top-right corner, as in the grid. On a tile it sits in the
 * texture's corner, just inside the tile's own; on a diamond, on the middle of its top-right side.
 */
function drawCorner(g: CanvasRenderingContext2D, n: VisualNode, p: Palette) {
  const [x, y] = n.kind === "resource" ? [SQ / 2 + DIAMOND / 2 - CORNER / 2, SQ / 2 - DIAMOND / 2 - CORNER / 2] : [SQ - CORNER, 0];
  g.fillStyle = p.ground;
  g.fillRect(x, y, CORNER, CORNER);
  g.fillStyle = p.accent;
  g.fillRect(x + CORNER_EDGE, y + CORNER_EDGE, CORNER - 2 * CORNER_EDGE, CORNER - 2 * CORNER_EDGE);
}

/** A "+N" chip: a round tile with the count, for satellites folded together. */
function drawChip(g: CanvasRenderingContext2D, n: VisualNode, p: Palette) {
  g.clearRect(0, 0, SQ, SQ);
  g.beginPath();
  g.arc(SQ / 2, SQ / 2, ICON / 2, 0, Math.PI * 2);
  g.fillStyle = p.surface;
  g.fill();
  g.lineWidth = 6;
  g.strokeStyle = p.edgeStrong;
  g.stroke();
  g.fillStyle = p.ink;
  g.font = `600 ${n.label.length > 3 ? 64 : 76}px "Azeret Mono", ui-monospace, monospace`;
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.fillText(n.label, SQ / 2, SQ / 2 + 4);
}

/** An outside service's tile without its logo: its initials (or "?" when unrecognized) on a plain tile. */
function drawInitials(g: CanvasRenderingContext2D, n: VisualNode, p: Palette) {
  g.fillStyle = p.surface;
  g.fill();
  g.fillStyle = n.status === "unrecognized" ? p.ink2 : p.ink;
  g.font = `600 ${n.initials.length > 1 ? 66 : 84}px "Azeret Mono", ui-monospace, monospace`;
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.fillText(n.initials, SQ / 2, SQ / 2 + 5);
}

function draw(g: CanvasRenderingContext2D, n: VisualNode, p: Palette, logo: HTMLImageElement | null) {
  if (n.kind === "chip") return drawChip(g, n, p);
  g.clearRect(0, 0, SQ, SQ);
  const unrecognized = n.status === "unrecognized";
  g.save();
  g.globalAlpha = n.unused ? 0.4 : unrecognized ? 0.7 : 1;

  shapePath(g, n);
  if (n.kind === "tool") {
    if (logo) {
      g.fillStyle = "#ffffff";
      g.fill();
      g.save();
      g.clip();
      const half = ICON / 2;
      const inset = n.glyph ? ICON * 0.18 : 0; // a bare logo gets a margin; an icon with a tile of its own fills the tile
      g.drawImage(logo, SQ / 2 - half + inset, SQ / 2 - half + inset, ICON - 2 * inset, ICON - 2 * inset);
      g.restore();
    } else {
      drawInitials(g, n, p);
    }
    // The tile's edge: a hairline, dotted when unrecognized.
    shapePath(g, n);
    g.lineCap = "round";
    g.setLineDash(unrecognized ? [2, 16] : []);
    g.lineWidth = unrecognized ? 10 : logo ? 4 : 6;
    g.strokeStyle = unrecognized ? p.hazard : logo ? p.edge : p.edgeStrong;
    g.stroke();
  } else {
    // Yours: an app's circle, a cloud resource's diamond (a repo's square in Layers), in plain ink.
    g.fillStyle = p.cat[n.category];
    g.fill();
  }

  // Repos and apps come from GitHub, so they have no connected mark.
  if (n.status === "connected" && (n.kind === "tool" || n.kind === "resource")) drawCorner(g, n, p);
  g.restore();
}

const textures = new Map<string, THREE.CanvasTexture>();

/** A cached icon texture for a node; redraws itself when its logo finishes loading. (Labels are HTML.) */
export function nodeTexture(n: VisualNode, p: Palette): THREE.CanvasTexture {
  const key = `${p.dark ? "d" : "l"}|${n.id}|${n.status}${n.unused ? "|unused" : ""}|${n.logo ?? ""}|${n.kind === "chip" ? n.label : ""}`;
  const cached = textures.get(key);
  if (cached) return cached;
  const canvas = document.createElement("canvas");
  canvas.width = SQ;
  canvas.height = SQ;
  const g = canvas.getContext("2d")!;
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  const redraw = () => {
    draw(g, n, p, n.logo ? loadImage(n.logo, redraw) : null);
    texture.needsUpdate = true;
  };
  redraw();
  textures.set(key, texture);
  return texture;
}

/** Frees textures that belong to a theme no longer in use. */
export function clearTextures() {
  for (const t of textures.values()) t.dispose();
  textures.clear();
}
