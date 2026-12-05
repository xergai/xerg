import { edgePoint, gridLayout, TILE } from "@/components/graph/grid-layout";
import { initialsOf } from "@/components/graph/drawing";
import type { Graph } from "@/lib/graph/types";
import { nodeStatusLabel, plural } from "@/lib/graph/view";
import { isApp } from "@/lib/graph/apps";
import type { BundledLogo } from "./logo-svg";

/**
 * The graph as a picture: the app's grid layout (src/components/graph/grid-layout.ts, the same boxes
 * and tiles as the grid view) drawn as SVG, for printing. Vector only (no WebGL, nothing to fetch):
 * your code in the middle, a box per kind of service round it with a line saying how many apps use
 * it, and each service as a tile with its logo (bundled) or its initials.
 */

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const INK = "#0c0c0c";
const INK2 = "#2d2d2d";
const INK3 = "#8a8a8a";
const LINE = "#cecece";
const GROUND = "#f6f6f6";

export function gridSvg(graph: Graph, icons: Record<string, BundledLogo> = {}): string {
  const layout = gridLayout(graph, 1.5);
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const pad = 24;
  const b = layout.bounds;
  const parts: string[] = [];
  const text = (x: number, y: number, s: string, size: number, fill: string, extra = "") =>
    parts.push(`<text x="${x.toFixed(1)}" y="${y.toFixed(1)}" font-size="${size}" fill="${fill}"${extra}>${esc(s)}</text>`);

  // A line from your code to each box anyone uses, with how many apps use it.
  for (const g of layout.groups) {
    const users = new Set(g.tiles.flatMap((t) => layout.users.get(t.id) ?? []));
    if (!users.size) continue;
    const [ax, ay] = edgePoint(layout.core, g);
    const [bx, by] = edgePoint(g, layout.core);
    parts.push(`<line x1="${ax.toFixed(1)}" y1="${ay.toFixed(1)}" x2="${bx.toFixed(1)}" y2="${by.toFixed(1)}" stroke="${LINE}" stroke-width="1"/>`);
    const label = plural(users.size, "app");
    const w = label.length * 5.9 + 10;
    const mx = (ax + bx) / 2;
    const my = (ay + by) / 2;
    parts.push(`<rect x="${(mx - w / 2).toFixed(1)}" y="${(my - 7.5).toFixed(1)}" width="${w.toFixed(1)}" height="15" rx="2" fill="#fff" stroke="${LINE}"/>`);
    text(mx, my + 3.2, label, 9.5, INK2, ' text-anchor="middle"');
  }

  // Your code: repos and their apps.
  const c = layout.core;
  parts.push(`<rect x="${c.x}" y="${c.y}" width="${c.w}" height="${c.h}" rx="4" fill="${GROUND}" stroke="${LINE}"/>`);
  const repoCount = layout.repos.filter((r) => r.id).length;
  const appCount = graph.nodes.filter(isApp).length;
  text(c.x, c.y - 8, `YOUR CODE  ${plural(repoCount, "repo")} · ${plural(appCount, "app")}`, 10, INK2, ' letter-spacing="1.2"');
  for (const r of layout.repos) {
    if (r.id) parts.push(`<rect x="${r.x - 7}" y="${r.y - 7}" width="14" height="14" rx="2" fill="${INK}"/>`);
    text(r.x + 12, r.y + 4, r.label, 12, r.id ? INK : INK3, ' font-weight="500"');
    for (const a of r.apps) {
      parts.push(`<circle cx="${a.x}" cy="${a.y}" r="3" fill="none" stroke="${INK2}"/>`);
      text(a.x + 10, a.y + 4, a.label, 11, INK2);
    }
  }

  // A box per kind, with a tile per service.
  for (const g of layout.groups) {
    parts.push(`<rect x="${g.x}" y="${g.y}" width="${g.w}" height="${g.h}" rx="4" fill="#fff" stroke="${LINE}"/>`);
    text(g.x, g.y - 8, g.label.toUpperCase(), 10, INK2, ' letter-spacing="1.2"');
    for (const t of g.tiles) {
      const n = byId.get(t.id);
      const x = g.x + t.x;
      const y = g.y + t.y;
      const toolId = n?.kind === "tool" && n.status !== "unrecognized" ? t.id.replace(/^tool:/, "") : null;
      const icon = toolId ? icons[toolId] : undefined;
      const title = n?.mcp ? `${n.label}: ${nodeStatusLabel(n)}${n.mcp.role === "server" && !n.mcp.enabled ? "; access not verified" : ""}` : (n?.label ?? t.id);
      parts.push(`<g><title>${esc(title)}</title>`);
      parts.push(`<rect x="${x}" y="${y}" width="${TILE}" height="${TILE}" rx="5" fill="${icon ? "#fff" : "#e4e4e4"}" stroke="${LINE}"/>`);
      if (icon) {
        // The logo in a box 62% of the tile, centred: a glyph in its brand colour, a colour logo
        // as its set draws it (in its own <svg>, so it keeps its shape and its colours).
        const box = TILE * 0.62;
        const o = TILE * 0.19;
        if ("path" in icon) parts.push(`<path transform="translate(${(x + o).toFixed(2)} ${(y + o).toFixed(2)}) scale(${(box / 24).toFixed(4)})" d="${esc(icon.path)}" fill="#${icon.hex}"/>`);
        else parts.push(`<svg x="${(x + o).toFixed(2)}" y="${(y + o).toFixed(2)}" width="${box.toFixed(2)}" height="${box.toFixed(2)}" viewBox="${icon.left ?? 0} ${icon.top ?? 0} ${icon.width} ${icon.height}">${icon.body}</svg>`);
      } else text(x + TILE / 2, y + TILE / 2 + 3.5, initialsOf(n?.label ?? "?"), 9.5, INK2, ' text-anchor="middle" font-weight="600"');
      parts.push(`</g>`);
    }
  }

  // MCP paths join tiles, not apps. Draw them above the group boxes but stop short of
  // the tile faces. Static configuration lines must not imply verified access or traffic.
  const tileAt = new Map(layout.groups.flatMap((g) => g.tiles.map((t) => [t.id, { x: g.x + t.x, y: g.y + t.y }] as const)));
  let mcpLinks = 0;
  for (const link of graph.edges) {
    if (!link.mcp) continue;
    const source = layout.folded.get(link.source) ?? link.source;
    const target = layout.folded.get(link.target) ?? link.target;
    const a = tileAt.get(source);
    const z = tileAt.get(target);
    if (!a || !z || source === target) continue;
    const dx = z.x - a.x;
    const dy = z.y - a.y;
    const distance = Math.hypot(dx, dy);
    const inset = Math.min(TILE / 2 + 3, distance / 2) / (distance || 1);
    const label = `${byId.get(link.source)?.label ?? link.source} → ${byId.get(link.target)?.label ?? link.target}: ${link.mcp.enabled ? "configured" : "disabled in config"}; access not verified`;
    parts.push(`<line x1="${(a.x + TILE / 2 + dx * inset).toFixed(1)}" y1="${(a.y + TILE / 2 + dy * inset).toFixed(1)}" x2="${(z.x + TILE / 2 - dx * inset).toFixed(1)}" y2="${(z.y + TILE / 2 - dy * inset).toFixed(1)}" stroke="${link.mcp.enabled ? INK2 : INK3}" stroke-width="1" stroke-dasharray="${link.mcp.enabled ? "4 3" : "1 4"}" data-mcp-source="${esc(link.source)}" data-mcp-target="${esc(link.target)}" aria-label="${esc(label)}"><title>${esc(label)}</title></line>`);
    mcpLinks++;
  }
  if (mcpLinks) {
    text(b.x, b.y + b.h + 16, "MCP links: dashed = configured; dotted = disabled.", 9, INK2);
    text(b.x, b.y + b.h + 30, "Access and runtime use not verified.", 9, INK2);
  }

  const vb = [b.x - pad, b.y - pad, b.w + pad * 2, b.h + pad * 2 + (mcpLinks ? 30 : 0)].map((v) => v.toFixed(0)).join(" ");
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vb}" font-family="'Azeret Mono', ui-monospace, Menlo, monospace" role="img" aria-label="The graph, by kind">${parts.join("")}</svg>`;
}
