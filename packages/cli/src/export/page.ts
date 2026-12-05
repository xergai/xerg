import type { GraphScope } from "@/lib/graph/projection";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { THEME_SCRIPT } from "@/lib/theme";
import { plural } from "@/lib/graph/view";
import { isApp } from "@/lib/graph/apps";
import logoData from "../../assets/logos.json";
import type { Graph } from "@/lib/graph/types";
import type { Snapshot } from "../store";
import { COMMAND } from "../version";
import { gridSvg } from "./grid-svg";
import { inventory, type Row } from "./inventory";
import { logoUrl, type BundledLogo } from "./logo-svg";

/**
 * The viewer's page, for `xerg view` (scripts and CSS served beside it) and `xerg export --html` (all
 * of it in one file). Either way the graph is in the page, so the page needs no request, and its
 * Content-Security-Policy allows none: scripts only by hash or from the same server, images and
 * fonts only from data:, no connect-src at all. For printing, the page also carries a cover, the
 * graph as SVG (the grid layout) and the inventory, shown only on paper.
 */

/** The logos Xerg bundles, by service: assets/logos.json, which scripts/logos.ts writes from the catalog. */
export const LOGOS = (logoData as unknown as { icons: Record<string, BundledLogo> }).icons;

const here = dirname(fileURLToPath(import.meta.url));
/** The viewer's built files: beside dist/xerg.js once bundled. */
export const VIEWER_DIR = join(here, "viewer");

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const sha = (s: string) => `'sha256-${createHash("sha256").update(s, "utf8").digest("base64")}'`;
/** JSON safe inside a <script> element: nothing in it can close the element or start a comment. */
const scriptJson = (v: unknown) => JSON.stringify(v).replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");

/** The bundled logo of each outside service on the graph, as a data: URL. A service without one shows its initials. */
export function logoUrls(graph: Graph, logos: Record<string, BundledLogo> = LOGOS): Record<string, string> {
  const out: Record<string, string> = {};
  for (const node of graph.nodes) {
    const id = node.kind === "tool" ? node.id.replace(/^tool:/, "") : "";
    if (id && Object.hasOwn(logos, id)) out[id] = logoUrl(logos[id]);
  }
  return out;
}

/** What the page gets: the graph, its repos and commits, never where the checkouts are on this machine. */
export function viewerData(snap: Snapshot, scope?: GraphScope) {
  return {
    scope,
    name: snap.name,
    at: snap.at,
    cli: snap.cli,
    repos: snap.repos.map((r) => ({ name: r.name, ...(r.commit ? { commit: r.commit } : {}), ...(r.dirty ? { dirty: true } : {}) })),
    graph: snap.graph,
    logos: logoUrls(snap.graph),
  };
}

const PRINT_CSS = `
.xerg-print { display: none; }
@media print {
  @page { size: landscape; margin: 12mm; }
  html, body { height: auto !important; overflow: visible !important; background: #fff !important; color: #0c0c0c !important; }
  #xerg { display: none !important; }
  .xerg-print { display: block; font-family: "Azeret Mono", ui-monospace, Menlo, monospace; font-size: 9pt; color: #0c0c0c; }
  .xerg-print h1 { font-size: 20pt; font-weight: 500; margin: 0 0 4mm; }
  .xerg-print h2 { font-size: 12pt; font-weight: 500; margin: 6mm 0 2mm; break-after: avoid; }
  .xerg-print .cover { break-after: page; }
  .xerg-print .graph { break-after: page; }
  .xerg-print .graph svg { width: 100%; max-height: 170mm; }
  .xerg-print table { width: 100%; border-collapse: collapse; margin: 2mm 0 4mm; table-layout: fixed; }
  .xerg-print table.nodes col.name { width: 17%; }
  .xerg-print table.nodes col.type { width: 11%; }
  .xerg-print table.nodes col.status { width: 10%; }
  .xerg-print table.nodes col.repos { width: 16%; }
  .xerg-print table.nodes col.found { width: 32%; }
  .xerg-print table.nodes col.owners { width: 14%; }
  .xerg-print th, .xerg-print td { text-align: left; vertical-align: top; border-bottom: 0.5pt solid #cecece; padding: 1.2mm 2mm 1.2mm 0; overflow-wrap: anywhere; }
  .xerg-print th { font-weight: 500; color: #2d2d2d; }
  .xerg-print tr { break-inside: avoid; }
  .xerg-print .muted { color: #8a8a8a; }
}`;

/** The cover, the graph and the inventory, for paper. */
export function printSection(snap: Snapshot): string {
  const rows = inventory(snap.graph);
  const date = snap.at.slice(0, 10);
  const groups = new Map<string, typeof rows>();
  const titles: Record<Exclude<Row["kind"], "outside service">, string> = {
    repo: "Repos", app: "Apps", "configured agent": "Configured agents", "MCP server": "MCP servers", "cloud resource": "Cloud resources",
  };
  for (const r of rows) {
    const key = r.kind === "outside service" ? `Outside services: ${r.category}` : titles[r.kind];
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  const agents = rows.filter((r) => r.kind === "configured agent").length;
  const servers = rows.filter((r) => r.kind === "MCP server").length;
  const td = (v: string | string[]) => `<td>${esc(Array.isArray(v) ? v.join(", ") : v) || '<span class="muted">–</span>'}</td>`;
  return `<section class="xerg-print" aria-hidden="true">
<div class="cover">
<h1>${esc(snap.name)}</h1>
<p>${agents || servers ? "What this code uses and configures" : "Everything this code runs on and calls"}: ${plural(rows.filter((r) => r.kind === "repo").length, "repo")}, ${plural(snap.graph.nodes.filter(isApp).length, "app")}, ${plural(rows.filter((r) => r.kind === "outside service").length, "outside service")}, ${plural(rows.filter((r) => r.kind === "cloud resource").length, "cloud resource")}${agents ? `, ${plural(agents, "configured agent")}` : ""}${servers ? `, ${plural(servers, "MCP server")}` : ""}. Scanned by Xerg on ${esc(date)}, from code on this machine. Nothing was sent anywhere; no secret values were kept.</p>
${agents || servers ? "<p>MCP entries describe configuration; access, permissions, reachability and runtime activity have not been verified.</p>" : ""}
<h2>Repos</h2>
<table><thead><tr><th>Repo</th><th>Commit</th></tr></thead><tbody>${snap.repos.map((r) => `<tr>${td(r.name)}${td(r.commit ? `${r.commit.slice(0, 12)}${r.dirty ? " (with changes not yet committed)" : ""}` : "no commit (read without git)")}</tr>`).join("")}</tbody></table>
<p class="muted">${esc(COMMAND)} ${esc(snap.cli)} · xerg.ai</p>
</div>
<div class="graph"><h2>The graph</h2>${gridSvg(snap.graph, LOGOS)}</div>
${[...groups].map(([title, of]) => `<h2>${esc(title)}</h2><table class="nodes"><colgroup><col class="name"><col class="type"><col class="status"><col class="repos"><col class="found"><col class="owners"></colgroup><thead><tr><th>Name</th><th>Type</th><th>Status</th><th>Repos</th><th>Found in</th><th>Owners</th></tr></thead><tbody>${of.map((r) => `<tr>${td(r.domain ? `${r.name} (${r.domain})` : r.name)}${td(r.type)}${td(r.status)}${td(r.repos)}${td(r.foundIn)}${td(r.owners)}</tr>`).join("")}</tbody></table>`).join("\n")}
</section>`;
}

/**
 * The page. `inline`: one file with everything in it (export). Otherwise the script and CSS are
 * served beside it (view), and `csp` is what the server sends.
 */
export function viewerPage(snap: Snapshot, opts: { inline: boolean; scope?: GraphScope }): { html: string; csp: string } {
  const data = `<script type="application/json" id="xerg-graph">${scriptJson(viewerData(snap, opts.scope))}</script>`;
  const theme = THEME_SCRIPT;
  const js = opts.inline ? readFileSync(join(VIEWER_DIR, "viewer.js"), "utf8").replace(/<\/script/gi, "<\\/script") : "";
  const css = opts.inline ? readFileSync(join(VIEWER_DIR, "viewer.css"), "utf8") : "";
  const csp = opts.inline
    ? `default-src 'none'; script-src ${sha(theme)} ${sha(js)}; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; base-uri 'none'; form-action 'none'`
    : `default-src 'none'; script-src 'self' ${sha(theme)}; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src data:; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
${opts.inline ? `<meta http-equiv="Content-Security-Policy" content="${csp}">` : ""}
<meta name="referrer" content="no-referrer">
<meta name="generator" content="${esc(COMMAND)} ${esc(snap.cli)}">
<title>Xerg: ${esc(snap.name)}</title>
<script>${theme}</script>
${opts.inline ? `<style>${css}</style>` : '<link rel="stylesheet" href="assets/viewer.css">'}
<style>${PRINT_CSS}</style>
</head>
<body>
<div id="xerg"></div>
${printSection(snap)}
${data}
${opts.inline ? `<script>${js}</script>` : '<script src="assets/viewer.js"></script>'}
</body>
</html>
`;
  return { html, csp };
}
