import type { Evidence, Graph, GraphNode } from "./types";
import { repositoryEvidence } from "./repository-evidence";
import { STATUS_LABEL } from "./view";
import { ownersOf } from "../agent/tools";

/** Prefer a concrete source location to a package or example variable name. */
export function evidenceRank(ev: Evidence): number {
  if (ev.signal === "navigation" || ev.signal === "oauth-config" || ev.signal === "api-endpoint") return 6;
  if (ev.kind === "source") return 0;
  if (ev.kind === "webhook" && /^webhook (route|handler)/.test(ev.detail)) return 1;
  if (["terraform", "config", "workflow", "compose", "schema", "dns"].includes(ev.kind)) return 2;
  if (ev.kind === "dependency") return 3;
  if (ev.kind === "api") return 4;
  return 5;
}

export function rankedEvidence(evidence: Evidence[]): Evidence[] {
  return [...evidence].sort((a, b) => evidenceRank(a) - evidenceRank(b) || a.path.localeCompare(b.path));
}

export interface EvidenceGroup {
  repo: string;
  kind: Evidence["kind"];
  detail: string;
  /** Each file it was found in, once. */
  locations: Evidence[];
}

/** Retain every location, but collapse repeated references within the same repo and kind. */
export function groupEvidence(evidence: Evidence[]): EvidenceGroup[] {
  const groups = new Map<string, EvidenceGroup>();
  for (const ev of rankedEvidence(evidence)) {
    const key = JSON.stringify([ev.repo, ev.kind, ev.detail]);
    const group = groups.get(key) ?? { repo: ev.repo, kind: ev.kind, detail: ev.detail, locations: [] };
    if (!group.locations.some((at) => at.path === ev.path)) group.locations.push(ev);
    groups.set(key, group);
  }
  return [...groups.values()];
}

/** Only known GitHub repository URLs become links. API evidence and local paths stay text. */
export function evidenceLink(graph: Graph, ev: Evidence): { href: string; note: string } | null {
  if (ev.kind === "api" || !ev.path || ev.path.startsWith("/") || ev.path.includes("\\") || ev.path.split("/").some((p) => p === ".." || p === ".")) return null;
  const repo = graph.repos.find((r) => r.fullName === ev.repo);
  if (!repo) return null;
  let url: URL;
  try { url = new URL(repo.url); } catch { return null; }
  if (url.protocol !== "https:" || url.hostname !== "github.com" || url.port || url.username || url.password) return null;
  const parts = url.pathname.replace(/\/$/, "").replace(/\.git$/, "").split("/").filter(Boolean);
  if (parts.length !== 2 || parts.some((part) => !/^[A-Za-z0-9_.-]+$/.test(part))) return null;
  const pinned = !repo.dirty && repo.commit && /^[a-f0-9]{40}$/i.test(repo.commit) ? repo.commit : null;
  const ref = pinned ?? repo.defaultBranch;
  if (!ref) return null;
  const line = ev.kind === "source" ? ev.detail.match(/\bline (\d+)\b/)?.[1] : null;
  return {
    href: `https://github.com/${parts.join("/")}/blob/${encodeURIComponent(ref)}/${ev.path.split("/").map(encodeURIComponent).join("/")}${line && Number(line) > 0 ? `#L${line}` : ""}`,
    note: pinned ? "Open the scanned commit on GitHub" : "Open the current branch on GitHub; the file may have changed since scanning",
  };
}

/** Dashboard destinations are fixed, never derived from arbitrary graph metadata. */
const DASHBOARDS: Record<string, string> = {
  stripe: "https://dashboard.stripe.com/",
  cloudflare: "https://dash.cloudflare.com/",
  vercel: "https://vercel.com/dashboard",
  aws: "https://console.aws.amazon.com/",
  supabase: "https://supabase.com/dashboard",
  neon: "https://console.neon.tech/",
  sentry: "https://sentry.io/",
};

export function providerDashboard(node: GraphNode): string | null {
  return node.kind === "tool" && !node.mcp && node.status === "connected" ? (DASHBOARDS[node.id.replace(/^tool:/, "")] ?? null) : null;
}

/**
 * Something done in a node's details, for the hosted app to count when Analytics is allowed. Kinds
 * only: which kind of node, which action, which explanation. Never a node's id, its name or a repo:
 * there is no field here that could carry one. The events keep the names they are counted under.
 */
export type NodeUse =
  | { event: "item_opened"; kind: GraphNode["kind"]; status: GraphNode["status"] }
  | {
      event: "item_action";
      action: "connect" | "refresh" | "scan_again" | "show_dependencies" | "ask" | "copy_context" | "disconnect" | "remove" | "open_tab";
      tab?: "links" | "evidence" | "account" | "details" | "history";
    }
  | { event: "info_opened"; topic: "status" | "no_usage" | "dependencies" | "mcp" | "code_owners" | "env_names" | "scans" | "found_in" };

/** When a connected account was last read. Connectors record it as "2026-10-30 14:05 UTC". */
export function accountCheckedAt(node: GraphNode): string | null {
  const said = /^(\d{4}-\d\d-\d\d) (\d\d:\d\d) UTC$/.exec(node.meta["Last refreshed"] ?? "");
  return said ? `${said[1]}T${said[2]}:00.000Z` : null;
}

/**
 * Where an evidence source saw a repo deployed, and which commits were serving. The app reads these
 * from the workspace's sources; a local graph and an example have none.
 */
export interface DeploymentSeen {
  repo: string;
  environment: string;
  /** The domain the source checks, when it checks one. */
  domain: string | null;
  commits: string[];
  observedAt: string;
}

export interface Scan {
  repo: string;
  /** The commit that was scanned, when it was recorded. */
  revision: string | null;
  dirty: boolean;
  scannedAt: string | null;
  /** What the scan couldn't read: findings may be missing. */
  limitations: string[];
  /** `matches` says whether the scanned commit was one of those serving (null: one of the two isn't known). */
  seen: (DeploymentSeen & { matches: boolean | null })[];
}

/** One scan for each repo a node was found in: what was read, when, what wasn't, and where a source saw it deployed. */
export function scansOf(graph: Graph, node: GraphNode, deployments: DeploymentSeen[] = []): Scan[] {
  return graph.repos
    .filter((r) => node.repos.includes(r.fullName))
    .map((repo) => {
      const evidence = repositoryEvidence(repo);
      return {
        repo: repo.fullName,
        revision: evidence.revision,
        dirty: Boolean(repo.dirty),
        scannedAt: evidence.scanCompletedAt,
        limitations: evidence.limitations,
        seen: deployments
          .filter((d) => d.repo.toLowerCase() === repo.fullName.toLowerCase())
          .map((d) => ({ ...d, matches: evidence.revision && d.commits.length ? d.commits.includes(evidence.revision) : null })),
      };
    });
}

/** The same, as sentences for a handoff. A deployment is reported only as a source saw it, never assumed. */
export function observationNotes(graph: Graph, node: GraphNode, deployments: DeploymentSeen[] = []): string[] {
  const notes: string[] = [];
  for (const repo of graph.repos.filter((r) => node.repos.includes(r.fullName))) {
    const evidence = repositoryEvidence(repo);
    const seen = deployments.filter((d) => d.repo.toLowerCase() === repo.fullName.toLowerCase());
    const deployed = seen.length ? "" : "; production deployment not verified";
    notes.push(`${repo.fullName}: ${evidence.observationTime === "recorded" ? `snapshot read ${evidence.observedAt} to ${evidence.scanCompletedAt}` : "snapshot observation time unknown; refresh to record it"}.`);
    if (evidence.revision) notes.push(`${repo.fullName}: repository commit ${evidence.revision.slice(0, 12)}${repo.dirty ? " with uncommitted changes" : ""}${deployed}.`);
    else notes.push(`${repo.fullName}: repository revision${seen.length ? " not recorded" : " and production deployment not verified"}.`);
    for (const d of seen)
      notes.push(
        `${repo.fullName}: ${d.domain ?? d.environment} was serving ${d.commits.length ? `commit ${d.commits.map((c) => c.slice(0, 12)).join(", ")}` : "a commit the source could not name"} when a source checked at ${d.observedAt}${
          evidence.revision && d.commits.length && !d.commits.includes(evidence.revision) ? ", which is not the scanned commit" : ""
        }. That is what was seen then, not a statement about now.`,
      );
    notes.push(...evidence.limitations.map((note) => `${repo.fullName}: ${note[0].toLowerCase()}${note.slice(1)}`));
  }
  return notes;
}

export function nodeQuestion(node: GraphNode): string {
  return `What depends on ${node.label} (node ID: ${node.id}), and what should I check before changing it? Distinguish code evidence from verified account facts.`;
}

/** A user-requested handoff, with evidence and uncertainty rather than instructions to remediate. */
export function nodeContext(graph: Graph, node: GraphNode, deployments: DeploymentSeen[] = []): string {
  const owners = [...ownersOf(graph, node).owners.keys()];
  const peers = new Map(graph.nodes.map((n) => [n.id, n]));
  const links = graph.edges.filter((e) => e.source === node.id || e.target === node.id).map((e) =>
    `${peers.get(e.source)?.label ?? e.source} → ${e.kind} → ${peers.get(e.target)?.label ?? e.target} (${e.mcp ? "configuration; access unverified" : e.confidence})`);
  return [
    `${node.label} (${node.id})`,
    `Graph generated: ${graph.generatedAt}`,
    `Status: ${STATUS_LABEL[node.status].toLowerCase()}${node.mcp ? "; MCP access not verified" : ""}`,
    `Code owners: ${owners.join(", ") || "No CODEOWNERS match found"}`,
    "Links are evidence of dependencies, not measured traffic or a guarantee of impact.",
    ...links,
    "Evidence:",
    ...node.evidence.map((e) => `${e.repo} / ${e.path}: ${e.detail} [${e.kind}]`),
    ...observationNotes(graph, node, deployments),
    "Variable names do not establish that secret values are identical. Review the evidence before changing or removing anything.",
  ].join("\n");
}
