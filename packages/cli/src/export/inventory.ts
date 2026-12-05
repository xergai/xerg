import { nodeStatusLabel } from "@/lib/graph/view";
import { ownersOf } from "@/lib/agent/tools";
import type { Graph, GraphNode } from "@/lib/graph/types";
import { CATEGORY_LABELS } from "@/lib/graph/types";
import { TOOLS_BY_ID } from "@/lib/scanner/catalog";

/**
 * The inventory: one row per repo, app, configured agent, MCP server, outside service and cloud resource, with where each was found
 * and who owns it (CODEOWNERS). For security questionnaires and SOC 2 vendor lists. Names, files and
 * env variable names only: the graph never holds a secret's value, so neither does this.
 */

export interface Row {
  name: string;
  kind: "repo" | "app" | "configured agent" | "MCP server" | "outside service" | "cloud resource";
  category: string;
  type: string;
  status: string;
  repos: string[];
  foundIn: string[];
  envNames: string[];
  owners: string[];
  /** The vendor's website, for an outside service. */
  domain: string;
  /** MCP configuration only: these fields never attest to access or runtime activity. */
  mcpTransport?: string;
  mcpEndpointOrigin?: string;
}

const KIND: Record<GraphNode["kind"], Row["kind"]> = { repo: "repo", service: "app", tool: "outside service", resource: "cloud resource" };
const ORDER: Row["kind"][] = ["repo", "app", "configured agent", "MCP server", "outside service", "cloud resource"];
const MAX_PLACES = 12;
const ENV_NAME = /^[A-Z][A-Z0-9_]*$/;

function status(n: GraphNode): string {
  if (n.mcp?.role === "client") return "configured; activity not observed";
  if (n.mcp?.role === "server") return `${n.mcp.enabled ? "configured" : "disabled in config"}; access not verified`;
  return nodeStatusLabel(n).toLowerCase();
}

function endpointOrigin(value: string | undefined): string {
  if (!value) return "";
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:" ? url.origin : "";
  } catch { return ""; }
}

export function inventory(graph: Graph): Row[] {
  const rows = graph.nodes.map((n): Row => {
    const places = [...new Set(n.evidence.filter((e) => e.kind !== "api").map((e) => `${e.repo}: ${e.path}${e.detail ? ` (${e.detail})` : ""}`))];
    const owners = [...ownersOf(graph, n).owners.keys()];
    return {
      name: n.label,
      kind: n.mcp?.role === "client" ? "configured agent" : n.mcp?.role === "server" ? "MCP server" : KIND[n.kind],
      category: CATEGORY_LABELS[n.category] ?? n.category,
      type: n.subtitle ?? "",
      status: status(n),
      repos: n.repos,
      foundIn: places.length > MAX_PLACES ? [...places.slice(0, MAX_PLACES), `and ${places.length - MAX_PLACES} more`] : places,
      // Repos and apps list the names they use; a service's are in where it was found.
      envNames: n.envNames ?? [...new Set(n.evidence.filter((e) => (e.kind === "env" || e.kind === "webhook") && ENV_NAME.test(e.detail)).map((e) => e.detail))].sort(),
      owners,
      domain: n.kind === "tool" && !n.mcp ? (TOOLS_BY_ID[n.id.replace(/^tool:/, "")]?.domain ?? "") : "",
      ...(n.mcp?.role === "server" ? { mcpTransport: n.mcp.transport, mcpEndpointOrigin: endpointOrigin(n.mcp.endpointOrigin) } : {}),
    };
  });
  return rows.sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind) || a.category.localeCompare(b.category) || a.name.localeCompare(b.name));
}

const COLUMNS: [keyof Row, string][] = [
  ["name", "Name"],
  ["kind", "Kind"],
  ["category", "Category"],
  ["type", "Type"],
  ["status", "Status"],
  ["repos", "Repos"],
  ["foundIn", "Found in"],
  ["envNames", "Env variable names"],
  ["owners", "Owners (CODEOWNERS)"],
  ["domain", "Vendor website"],
];

/**
 * A CSV cell, quoted. Names come from other people's repos, so a cell a spreadsheet would run as a
 * formula (starting with =, or with +, -, @ and a call, pipe or reference) is defused with a '.
 * Plain owners like @acme/platform are left as they are.
 */
function cell(v: string | string[] | undefined): string {
  let s = Array.isArray(v) ? v.join("; ") : v ?? "";
  if (/^[=\t\r]/.test(s) || (/^[+\-@]/.test(s) && /[(|!]/.test(s))) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

export function toCsv(rows: Row[]): string {
  const columns: [keyof Row, string][] = rows.some((r) => r.kind === "MCP server")
    ? [...COLUMNS, ["mcpTransport", "MCP transport"], ["mcpEndpointOrigin", "MCP endpoint origin"]]
    : COLUMNS;
  return `${[columns.map(([, h]) => cell(h)).join(","), ...rows.map((r) => columns.map(([k]) => cell(r[k])).join(","))].join("\r\n")}\r\n`;
}

const md = (v: string | string[]) => (Array.isArray(v) ? v.join(", ") : v).replace(/\\/g, "\\\\").replace(/\|/g, "\\|").replace(/[\r\n]+/g, " ") || "–";

export function toMarkdown(rows: Row[], meta: { name: string; at: string; repos: { name: string; commit?: string; dirty?: boolean }[] }): string {
  const out = [
    `# ${meta.name}: systems and outside services`,
    "",
    `Scanned by Xerg from code on ${meta.at.slice(0, 10)}. Names, files and env variable names only; no secret values.`,
    "",
    "| Repo | Commit |",
    "| --- | --- |",
    ...meta.repos.map((r) => `| ${md(r.name)} | ${r.commit ? `${r.commit.slice(0, 12)}${r.dirty ? " (with changes not yet committed)" : ""}` : "–"} |`),
  ];
  if (rows.some((r) => r.kind === "configured agent" || r.kind === "MCP server")) {
    out.push("", "MCP entries describe repository configuration. Access, permissions, reachability and runtime activity have not been verified. Endpoint origins exclude credentials, paths and queries.");
  }
  const sections: [string, Row[]][] = [];
  for (const kind of ORDER) {
    const of = rows.filter((r) => r.kind === kind);
    if (!of.length) continue;
    if (kind === "outside service") {
      for (const cat of [...new Set(of.map((r) => r.category))]) sections.push([`Outside services: ${cat}`, of.filter((r) => r.category === cat)]);
    } else sections.push([{ repo: "Repos", app: "Apps", "configured agent": "Configured agents", "MCP server": "MCP servers", "cloud resource": "Cloud resources" }[kind as Exclude<Row["kind"], "outside service">], of]);
  }
  for (const [title, of] of sections) {
    const mcp = of[0].kind === "MCP server";
    out.push("", `## ${title}`, "", `| Name | Type | Status | Repos | Found in | Owners |${mcp ? " Transport | Endpoint origin |" : ""}`, `| --- | --- | --- | --- | --- | --- |${mcp ? " --- | --- |" : ""}`);
    for (const r of of) out.push(`| ${md(r.name)}${r.domain ? ` (${md(r.domain)})` : ""} | ${md(r.type)} | ${md(r.status)} | ${md(r.repos)} | ${md(r.foundIn)} | ${md(r.owners)} |${mcp ? ` ${md(r.mcpTransport ?? "")} | ${md(r.mcpEndpointOrigin ?? "")} |` : ""}`);
  }
  return `${out.join("\n")}\n`;
}
