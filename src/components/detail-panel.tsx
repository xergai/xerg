"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import type { LinkKind, Evidence, EvidenceKind, Graph, GraphLink, GraphNode } from "@/lib/graph/types";
import { CATEGORY_LABELS, TRAFFIC_LINKS } from "@/lib/graph/types";
import { UNUSED_KEY, isUnused } from "@/lib/graph/unused";
import { nodeStatusLabel, linksOf, statusExplanation } from "@/lib/graph/view";
import { ConnectPanel, useConnection, type WorkspaceRef } from "./connect-panel";
import { NodeIcon } from "./tool-logo";
import { accountCheckedAt, evidenceLink, groupEvidence, nodeContext, providerDashboard, rankedEvidence, scansOf, type DeploymentSeen, type NodeUse } from "@/lib/graph/node-details";
import { ownersOf } from "@/lib/agent/tools";
import { ConfirmDialog } from "./ui/dialogs";
import { Info } from "./ui/info";
import { RowMenu, type MenuItem } from "./ui/row-menu";
import { Notice, StatusChip, ToneMark } from "./ui/status";
import { RelativeTime, ShortId } from "./ui/values";

const DOCS = "https://xerg.ai/docs";
/** Account data older than this is flagged: it is read only when someone presses Refresh. */
const ACCOUNT_DATA_IS_OLD_AFTER_DAYS = 7;

type Tab = "links" | "evidence" | "more" | "tools";

const OUT_PHRASE: Record<LinkKind, string> = {
  references: "References",
  contains: "Contains",
  uses: "Uses",
  "deploys-to": "Deploys to",
  "stores-data-in": "Stores data in",
  "built-by": "Built by",
  defines: "Defines",
  "runs-on": "Runs on",
  hosts: "Runs the database",
  calls: "Calls",
  "points-to": "Points to",
  "sends-webhooks-to": "Sends webhooks to",
};

const IN_PHRASE: Record<LinkKind, string> = {
  references: "Referenced by",
  contains: "Part of",
  uses: "Used by",
  "deploys-to": "Hosts",
  "stores-data-in": "Holds data for",
  "built-by": "Builds",
  defines: "Defined in",
  "runs-on": "Runs",
  hosts: "Hosted on",
  calls: "Called by",
  "points-to": "Reached at",
  "sends-webhooks-to": "Receives webhooks from",
};

const EVIDENCE_LABEL: Record<EvidenceKind, string> = {
  dependency: "Package",
  env: "Env variable name",
  config: "Config file",
  terraform: "Terraform",
  workflow: "CI workflow",
  compose: "Docker Compose",
  schema: "Database schema",
  dns: "DNS record",
  source: "Source file",
  webhook: "Webhook",
  api: "Account observation",
};

/** Traffic, as said from this node's side: what it calls and what calls it (webhooks included). */
const TRAFFIC_OUT: Partial<Record<LinkKind, string>> = {
  uses: "Uses",
  calls: "Calls",
  "stores-data-in": "Stores data in",
  "sends-webhooks-to": "Sends webhooks to",
};
const TRAFFIC_IN: Partial<Record<LinkKind, string>> = {
  uses: "Used by",
  calls: "Called by",
  "stores-data-in": "Holds data for",
  "sends-webhooks-to": "Receives webhooks from",
};

/**
 * Where a link was found: its own evidence (webhooks), or the service's evidence in the app's
 * folder (or anywhere in the repo, for a repo).
 */
function whereFound(e: GraphLink, byId: Map<string, GraphNode>): Evidence[] {
  // A webhook's route first, then its secret's env name, then what the live account said.
  if (e.evidence?.length) return rankedEvidence(e.evidence);
  const owner = byId.get(e.source);
  const used = byId.get(e.target);
  if (!owner || !used) return [];
  const repo = owner.repos[0];
  const dir = owner.kind === "service" && owner.meta.Path && owner.meta.Path !== "(repo root)" ? `${owner.meta.Path}/` : "";
  if (owner.kind !== "service" && owner.kind !== "repo") return [];
  return rankedEvidence(used.evidence.filter((ev) => ev.repo === repo && ev.path.startsWith(dir)));
}

/**
 * A node's history and tools. The hosted app fills this in: they read and save through the
 * workspace's API, which this panel (shared with `xerg view`) may not. `actions` are offered in the
 * panel's menu; picking one opens History at that tool (`open` is a new object each time it's picked).
 */
export interface NodeToolsSlot {
  actions: string[];
  render: (node: GraphNode, open: { name: string } | null) => React.ReactNode;
}

export function DetailPanel({
  graph,
  node,
  onSelect,
  onClose,
  onConnected,
  onDisconnected,
  workspace,
  readOnly = false,
  note,
  onScanAgain,
  scanning = false,
  onRemove,
  onShowDependencies,
  onAsk,
  deployments,
  accountChecked,
  onUse,
  tools,
}: {
  graph: Graph;
  node: GraphNode;
  workspace?: WorkspaceRef | null;
  /** Examples and sample data: no connect step, wording that doesn't say "your code". */
  readOnly?: boolean;
  /** Shown at the top of the panel, e.g. that this is an example or sample data. */
  note?: React.ReactNode;
  /** Scans one repo again (repo nodes only). */
  onScanAgain?: (fullName: string) => void;
  scanning?: boolean;
  /** Takes a service added by hand, and never connected, off the graph. */
  onRemove?: (id: string) => void;
  onSelect: (id: string) => void;
  onClose: () => void;
  onConnected?: (vendor: string, graph: Graph) => void;
  onDisconnected?: (vendor: string) => void;
  onShowDependencies?: () => void;
  /** Only provided for the current writable workspace when Ask is permitted. */
  onAsk?: () => void;
  /** Where the workspace's evidence sources saw repos deployed (the hosted app only). */
  deployments?: DeploymentSeen[];
  /** When the node's account was last read, when `node` is a view of it that leaves its account details out. */
  accountChecked?: string | null;
  /** What was done here, by kind, for the app to count (it sends nothing unless Analytics is allowed). */
  onUse?: (use: NodeUse) => void;
  /** The node's history and what can be done to it, as a History tab (the hosted app only). */
  tools?: NodeToolsSlot;
}) {
  const [tab, setTab] = useState<Tab>("links");
  const [tool, setTool] = useState<{ name: string } | null>(null); // the tool History was last asked to open at
  // Counted once for each opening: a page shown again after being hidden runs its effects again.
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current) return;
    opened.current = true;
    onUse?.({ event: "item_opened", kind: node.kind, status: node.status });
  }, [onUse, node.kind, node.status]);
  const did = (action: Extract<NodeUse, { event: "item_action" }>["action"], on?: Extract<NodeUse, { event: "item_action" }>["tab"]) => onUse?.({ event: "item_action", action, ...(on ? { tab: on } : {}) });
  const read = (topic: Extract<NodeUse, { event: "info_opened" }>["topic"]) => () => onUse?.({ event: "info_opened", topic });
  const [copyState, setCopyState] = useState<"idle" | "copied" | "manual">("idle");
  const [asking, setAsking] = useState<"disconnect" | "remove" | null>(null);
  const connection = useConnection(readOnly || node.mcp ? null : node, workspace, onConnected ?? (() => undefined), onDisconnected ?? (() => undefined));
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const { outgoing, incoming } = linksOf(graph, node.id);

  // Traffic (calls, data, webhooks) with where each was found; the rest (contains, deploys to…) as other links.
  const traffic = new Map<string, { peer: GraphNode; where: Evidence[]; confirmed: boolean }[]>();
  const groups = new Map<string, GraphNode[]>();
  const configured: { peer: GraphNode; how: string; link: GraphLink; where: Evidence[] }[] = [];
  for (const [list, out] of [
    [outgoing, true],
    [incoming, false],
  ] as const) {
    for (const e of list) {
      const peer = byId.get(out ? e.target : e.source);
      if (!peer) continue;
      if (e.mcp) {
        configured.push({ peer, link: e, where: whereFound(e, byId), how: out ? "Configured to use" : "Configured for" });
      } else if (TRAFFIC_LINKS.has(e.kind)) {
        const verb = (out ? TRAFFIC_OUT : TRAFFIC_IN)[e.kind]!;
        traffic.set(verb, [...(traffic.get(verb) ?? []), { peer, where: whereFound(e, byId), confirmed: e.confidence === "confirmed" }]);
      } else {
        const phrase = (out ? OUT_PHRASE : IN_PHRASE)[e.kind];
        groups.set(phrase, [...(groups.get(phrase) ?? []), peer]);
      }
    }
  }

  const metaEntries = Object.entries(node.meta).filter(([k]) => k !== UNUSED_KEY); // shown with the status
  const evidenceGroups = groupEvidence(node.evidence);
  const ownership = ownersOf(graph, node);
  const scans = scansOf(graph, node, deployments);
  const limited = scans.some((s) => s.limitations.length > 0);
  const dashboard = providerDashboard(node);
  const related = new Set([...incoming.map((e) => e.source), ...outgoing.map((e) => e.target)]);
  const checkedAt = accountChecked ?? (node.status === "connected" ? accountCheckedAt(node) : null);
  const generatedAt = Number.isFinite(Date.parse(graph.generatedAt)) ? graph.generatedAt : null;
  const connects = !readOnly && !node.mcp && node.kind === "tool"; // has a connection to say something about
  // The workspace's stored key and the graph can disagree: a key is stored but the account hasn't been
  // read onto the graph yet, or the graph still has the account's data and the key is gone.
  const notReadYet = Boolean(connection?.stored && node.status !== "connected");
  const keyGone = Boolean(connection && !connection.stored && node.status === "connected");
  const removable = Boolean(onRemove && !readOnly && node.kind === "tool" && node.meta.Added && node.evidence.length === 0 && node.status !== "connected");
  const outside = node.kind === "tool" || node.kind === "resource"; // lives in an account, not in the code
  const tabs: { id: Tab; label: string; count?: number }[] = [
    { id: "links", label: "Links", count: related.size },
    ...(node.evidence.length > 0 || scans.length > 0 ? [{ id: "evidence" as const, label: "Evidence", count: evidenceGroups.length }] : []),
    ...(connects || metaEntries.length > 0 || dashboard ? [{ id: "more" as const, label: outside ? "Account" : "Details" }] : []),
    ...(tools ? [{ id: "tools" as const, label: "History" }] : []),
  ];
  const shown = tabs.some((t) => t.id === tab) ? tab : "links";
  const open = (to: Tab) => {
    // Which tab was opened is counted, by the tab's name alone. Which of History's tools was used is not.
    if (to !== shown) did("open_tab", tabs.find((t) => t.id === to)?.label.toLowerCase() as "links" | "evidence" | "account" | "details" | "history");
    setTab(to);
  };

  async function copyContext() {
    did("copy_context");
    try {
      await navigator.clipboard.writeText(nodeContext(graph, node, deployments));
      setCopyState("copied");
    } catch {
      setCopyState("manual");
    }
  }
  // Less-used and irreversible actions, behind one button.
  const more: MenuItem[] = [
    { label: "Copy context for agent", onSelect: () => void copyContext() },
    ...(tools?.actions ?? []).map((name) => ({
      label: name,
      onSelect: () => {
        setTool({ name });
        open("tools");
      },
    })),
    ...(connection?.canDisconnect ? [{ label: "Disconnect", danger: true, onSelect: () => setAsking("disconnect") }] : []),
    ...(removable ? [{ label: "Remove from graph", danger: true, onSelect: () => setAsking("remove") }] : []),
  ];
  const quiet = "rounded-[2px] border border-line px-2.5 py-1.5 text-[12px] text-ink transition-colors duration-150 hover:border-ink disabled:opacity-50";
  const filled = "rounded-[2px] bg-ink px-2.5 py-1.5 text-[12px] font-medium text-surface transition-opacity duration-150 hover:opacity-90 disabled:opacity-50";
  const heading = "flex items-center gap-1.5 font-mono text-[11px] uppercase tracking-[0.12em] text-ink-2";

  return (
    <aside aria-label={`Details for ${node.label}`} className="flex h-full w-full flex-col overflow-hidden bg-surface">
      <header className="flex items-start gap-3 px-4 pb-2 pt-4">
        <NodeIcon node={node} size={28} />
        <div className="min-w-0 flex-1">
          <h2 className="break-words text-[18px] font-medium leading-tight tracking-[-0.04em] text-ink">{node.label}</h2>
          <p className="text-[12px] text-ink-2">
            {node.category === "code"
              ? node.subtitle
              : [node.subtitle, CATEGORY_LABELS[node.category].toLowerCase()].filter(Boolean).join(", ")}
          </p>
        </div>
        <RowMenu label={node.label} items={more} className="-mr-1" />
        <button
          type="button"
          onClick={onClose}
          className="-mr-1 shrink-0 rounded-[2px] p-2 text-ink-3 hover:bg-surface-2 hover:text-ink"
          aria-label="Close details"
        >
          <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
            <path d="M6 6l12 12M18 6L6 18" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
          </svg>
        </button>
      </header>

      <div className="flex-1 overflow-y-auto">
        <div className="space-y-2.5 px-4 pb-3">
          {note && <p className="rounded-[2px] border border-line bg-surface-2 px-3 py-2 font-prose text-[12px] text-ink-2">{note}</p>}

          {/* What it is now: a word or two each, with what they mean one press away. */}
          <section aria-label="Status" className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
            <StatusChip tone={connection?.stored || node.status === "connected" ? "ok" : "neutral"}>{connection?.stored ? "Account connected" : nodeStatusLabel(node)}</StatusChip>
            <Info about="this status" href={`${DOCS}/graph/shapes-and-lines#status`} onOpen={read("status")}>
              {notReadYet ? `A key or token for ${connection?.label} is stored for this workspace, but nothing from the account is on the graph yet. Refresh reads it.` : statusExplanation(node, !readOnly)}
            </Info>
            {keyGone && <StatusChip tone="warn">Reconnect needed</StatusChip>}
            {isUnused(node) && (
              <>
                <StatusChip tone="warn">No usage found</StatusChip>
                <Info about="no usage found" href={`${DOCS}/graph/traffic-and-webhooks#code-owners-and-evidence`} onOpen={read("no_usage")}>
                  {node.meta[UNUSED_KEY]} This does not prove it is safe to remove.
                </Info>
              </>
            )}
            {limited && (
              <button type="button" onClick={() => open("evidence")} title="See what the scan couldn't read" className="rounded-[2px]">
                <StatusChip tone="warn">Scan limited</StatusChip>
              </button>
            )}
            {connection?.canRefresh && (
              <button
                type="button"
                onClick={() => {
                  did("refresh");
                  void connection.refresh();
                }}
                disabled={connection.busy}
                className={`${quiet} ml-auto`}
              >
                {connection.busy ? "Refreshing…" : "Refresh"}
              </button>
            )}
            {node.kind === "repo" && onScanAgain && !readOnly && (
              <button
                type="button"
                disabled={scanning}
                onClick={() => {
                  did("scan_again");
                  onScanAgain(node.id.slice("repo:".length));
                }}
                className={`${quiet} ml-auto`}
              >
                {scanning ? "Scanning…" : "Scan this repo again"}
              </button>
            )}
            {(generatedAt || checkedAt) && (
              <p className="flex w-full flex-wrap items-center gap-x-1.5 text-[12px] text-ink-3">
                {generatedAt && (
                  <span className="inline-flex items-center gap-1">
                    Graph updated <RelativeTime at={generatedAt} />
                  </span>
                )}
                {generatedAt && checkedAt && <span aria-hidden="true">·</span>}
                {checkedAt && <AccountAge at={checkedAt} />}
              </p>
            )}
          </section>
          {connection?.error && <Notice tone="danger">{connection.error}</Notice>}

          <section aria-label="Actions" className="flex flex-wrap gap-2">
            {/* The way to the connect step, which is on the Account tab; not shown once there. */}
            {connection?.canConnect && shown !== "more" && (
              <button
                type="button"
                className={filled}
                onClick={() => {
                  did("connect");
                  setTab("more");
                }}
              >
                Connect {connection.label}
              </button>
            )}
            {onShowDependencies && related.size > 0 && <button type="button" className={quiet} onClick={() => { did("show_dependencies"); onShowDependencies(); }}>Show dependencies</button>}
            {!readOnly && onAsk && <button type="button" className={quiet} onClick={() => { did("ask"); onAsk(); }}>Ask about this</button>}
            {copyState === "copied" && <p role="status" className="w-full text-[12px] text-ink-2">Context copied. Review it before sharing with an agent.</p>}
            {copyState === "manual" && <label className="w-full text-[12px] text-ink-2">Copy this context manually<textarea readOnly aria-label="Context for agent" className="mt-1 h-32 w-full border border-line bg-surface p-2 font-mono text-[12px] text-ink" value={nodeContext(graph, node, deployments)} onFocus={(e) => e.currentTarget.select()} /></label>}
          </section>
        </div>

        <div role="tablist" aria-label="Details" className="sticky top-0 z-10 flex gap-4 border-b border-line bg-surface px-4">
          {tabs.map((t, i) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              id={`node-tab-${t.id}`}
              aria-selected={shown === t.id}
              aria-controls={`node-panel-${t.id}`}
              tabIndex={shown === t.id ? 0 : -1}
              onClick={() => open(t.id)}
              onKeyDown={(e) => {
                const to = e.key === "ArrowRight" ? tabs[(i + 1) % tabs.length] : e.key === "ArrowLeft" ? tabs[(i - 1 + tabs.length) % tabs.length] : null;
                if (!to) return;
                e.preventDefault();
                open(to.id);
                document.getElementById(`node-tab-${to.id}`)?.focus();
              }}
              className={`-mb-px border-b-2 py-2 text-[13px] transition-colors duration-150 ${shown === t.id ? "border-ink text-ink" : "border-transparent text-ink-2 hover:text-ink"}`}
            >
              {t.label}
              {t.count !== undefined && <span className="text-ink-3"> {t.count}</span>}
            </button>
          ))}
        </div>

        {shown === "links" && (
          <div role="tabpanel" id="node-panel-links" aria-labelledby="node-tab-links" className="space-y-4 px-4 py-4">
            {related.size === 0 && <p className="font-prose text-[13px] text-ink-2">Nothing is linked to this yet.</p>}

            {traffic.size > 0 && (
              <section aria-label="Dependencies">
                <div className={`${heading} mb-2`}>
                  <h3>Dependencies</h3>
                  <Info about="dependencies" href={`${DOCS}/graph/traffic-and-webhooks#dependencies`} onOpen={read("dependencies")}>
                    From code and account configuration, not measured runtime traffic.
                  </Info>
                </div>
                <dl className="space-y-2.5">
                  {[...traffic.entries()].map(([verb, linked]) => (
                    <div key={verb}>
                      <dt className="text-[12px] text-ink-3">{verb}</dt>
                      <dd className="mt-1 divide-y divide-line rounded-[2px] border border-line">
                        {linked.map(({ peer, where, confirmed }) => (
                          <div key={peer.id} className="flex items-baseline gap-2 px-2 py-1">
                            <button
                              type="button"
                              onClick={() => onSelect(peer.id)}
                              className="flex shrink-0 items-center gap-1 text-[12px] text-ink hover:underline"
                            >
                              <NodeIcon node={peer} size={14} />
                              {peer.label}
                            </button>
                            <code
                              className="min-w-0 flex-1 truncate text-right font-mono text-[12px] text-ink-3"
                              title={where.map((w) => `${w.path}: ${w.detail}`).join("\n")}
                            >
                              {where[0] ? (where[0].kind === "api" ? `${where[0].repo} (account)` : where[0].path) : ""}
                              {where.length > 1 ? ` +${where.length - 1}` : ""}
                              {confirmed && where[0]?.kind !== "api" ? " · account evidence" : ""}
                            </code>
                          </div>
                        ))}
                      </dd>
                    </div>
                  ))}
                </dl>
              </section>
            )}

            {configured.length > 0 && (
              <section aria-label="MCP configuration">
                <div className={`${heading} mb-2`}>
                  <h3>MCP configuration</h3>
                  <Info about="MCP configuration" href={`${DOCS}/graph/mcp-servers`} onOpen={read("mcp")}>
                    Found in configuration. Access, tool permissions, and runtime use have not been verified.
                  </Info>
                </div>
                <ul className="divide-y divide-line rounded-[2px] border border-line">
                  {configured.map(({ peer, how, link, where }) => (
                    <li key={link.id} className="px-2.5 py-2 text-[12px]">
                      <span className="text-ink-3">{how} </span>
                      <button type="button" onClick={() => onSelect(peer.id)} className="text-ink hover:underline">{peer.label}</button>
                      <span className="block text-[12px] text-ink-2">{link.mcp?.enabled ? "Access not verified" : "Disabled in config · access not verified"}</span>
                      {where.map((ev, i) => <code key={i} className="block break-words font-mono text-[12px] text-ink-3">{ev.path}: {ev.detail}</code>)}
                    </li>
                  ))}
                </ul>
              </section>
            )}

            {groups.size > 0 && (
              <section>
                <h3 className={`${heading} mb-2`}>Other links</h3>
                <dl className="space-y-2.5">
                  {[...groups.entries()].map(([phrase, linked]) => (
                    <div key={phrase}>
                      <dt className="text-[12px] text-ink-3">{phrase}</dt>
                      <dd className="mt-1 flex flex-wrap gap-1.5">
                        {linked.map((t) => (
                          <button
                            key={t.id}
                            type="button"
                            onClick={() => onSelect(t.id)}
                            className="flex items-center gap-1 rounded-[2px] border border-line bg-surface px-1.5 py-0.5 text-[12px] text-ink hover:border-ink"
                          >
                            <NodeIcon node={t} size={16} />
                            {t.label}
                          </button>
                        ))}
                      </dd>
                    </div>
                  ))}
                </dl>
              </section>
            )}

            {node.repos.length > 0 && (
              <section aria-label="Code owners">
                <div className={`${heading} mb-1.5`}>
                  <h3>Code owners</h3>
                  <Info about="code owners" href={`${DOCS}/graph/traffic-and-webhooks#code-owners-and-evidence`} onOpen={read("code_owners")}>
                    From the last code scan. These owners may not administer the connected account.
                  </Info>
                </div>
                {ownership.owners.size ? <ul className="space-y-1 text-[12px]">
                  {[...ownership.owners.entries()].map(([owner, paths]) => <li key={owner}><span className="font-medium">{owner}</span><span className="text-ink-3"> · {paths.size} matching {paths.size === 1 ? "location" : "locations"}</span></li>)}
                </ul> : <p className="text-[12px] text-ink-2">No CODEOWNERS match found.</p>}
              </section>
            )}

            {node.envNames && node.envNames.length > 0 && (
              <section>
                <div className={`${heading} mb-1.5`}>
                  <h3>Environment variables</h3>
                  <Info about="environment variables" href={`${DOCS}/what-xerg-reads#env-variables-names-never-values`} onOpen={read("env_names")}>
                    Names only. Values are not kept.
                  </Info>
                </div>
                <ul className="flex flex-wrap gap-1">
                  {node.envNames.map((name) => (
                    <li key={name} className="rounded-[2px] bg-surface-2 px-1.5 py-0.5 font-mono text-[12px] text-ink-2">
                      {name}
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </div>
        )}

        {shown === "evidence" && (
          <div role="tabpanel" id="node-panel-evidence" aria-labelledby="node-tab-evidence" className="space-y-4 px-4 py-4">
            {scans.length > 0 && (
              <section aria-label="Scans">
                <div className={`${heading} mb-2`}>
                  <h3>Scans</h3>
                  <Info about="scans" href={`${DOCS}/production-context`} onOpen={read("scans")}>
                    A scan reads a repo&rsquo;s files at one commit. It doesn&rsquo;t show what is deployed: an evidence source does, when one checks this repo.
                  </Info>
                </div>
                <ul className="divide-y divide-line rounded-[2px] border border-line">
                  {scans.map((scan) => (
                    <li key={scan.repo} className="space-y-1 px-2.5 py-2 text-[12px]">
                      <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                        <span className="min-w-0 break-words font-mono text-ink">{scan.repo}</span>
                        {scan.revision && <ShortId value={scan.revision} label="commit" />}
                        {scan.dirty && <span className="text-ink-2">with uncommitted changes</span>}
                        <span className="inline-flex items-center gap-1 text-ink-3">
                          {scan.scannedAt ? <>scanned <RelativeTime at={scan.scannedAt} /></> : "scan time not recorded"}
                        </span>
                      </p>
                      {scan.seen.map((seen) => (
                        <p key={`${seen.environment}:${seen.domain}`} className={`flex flex-wrap items-center gap-x-1.5 ${seen.matches === false ? "text-warn" : "text-ink-2"}`}>
                          {seen.matches === false && <ToneMark tone="warn" />}
                          <span>
                            {seen.domain ?? seen.environment} was serving{" "}
                            {seen.commits.length === 0 ? "a commit the source couldn\u2019t name" : seen.matches ? "this commit" : seen.matches === false ? "another commit" : "commit"}
                          </span>
                          {!seen.matches && seen.commits.map((c) => <ShortId key={c} value={c} label="commit" />)}
                          <RelativeTime at={seen.observedAt} />
                        </p>
                      ))}
                      {scan.limitations.map((limit) => (
                        <p key={limit} className="flex items-start gap-1.5 text-ink-2">
                          <span className="mt-[3px] text-warn"><ToneMark tone="warn" /></span>
                          {limit}
                        </p>
                      ))}
                    </li>
                  ))}
                </ul>
              </section>
            )}

            {node.evidence.length > 0 && (
              <section aria-label="References">
                <div className={`${heading} mb-2`}>
                  <h3>Found in</h3>
                  <Info about="where it was found" href={`${DOCS}/what-xerg-reads`} onOpen={read("found_in")}>
                    Where it was found. Expand a reference to see every file. Links may open a newer revision than the scan.
                  </Info>
                </div>
                <ul className="divide-y divide-line rounded-[2px] border border-line px-2.5">
                  {evidenceGroups.map((group) => {
                    const locations = <ul className="mt-1 space-y-1">{group.locations.map((ev) => {
                      const link = evidenceLink(graph, ev);
                      return <li key={ev.path} className="break-words font-mono text-[12px] text-ink-2">{link
                        ? <a href={link.href} target="_blank" rel="noopener noreferrer" title={link.note} className="underline decoration-line-strong underline-offset-2 hover:text-ink">{ev.path} ↗</a>
                        : ev.path || "Account observation"}</li>;
                    })}</ul>;
                    return <li key={JSON.stringify([group.repo, group.kind, group.detail])} className="py-2">
                      <p className="mb-1 break-words text-[12px] text-ink-3">{group.repo} · {EVIDENCE_LABEL[group.kind]}</p>
                      {group.locations.length > 1 ? <details>
                        <summary className="cursor-pointer break-words font-mono text-[12px] text-ink">{group.detail} <span className="text-ink-3">· {group.locations.length} files</span></summary>
                        {locations}
                      </details> : <><p className="break-words font-mono text-[12px] text-ink">{group.detail}</p>{locations}</>}
                    </li>;
                  })}
                </ul>
              </section>
            )}
          </div>
        )}

        {shown === "more" && (
          <div role="tabpanel" id="node-panel-more" aria-labelledby="node-tab-more" className="space-y-4 px-4 py-4">
            {connects && <ConnectPanel key={node.id} node={node} workspace={workspace} onConnected={onConnected ?? (() => undefined)} />}
            {dashboard && (
              <a className={`${quiet} inline-block`} href={dashboard} target="_blank" rel="noopener noreferrer" title="Opens the provider dashboard. The provider controls your access.">
                Open {node.label} dashboard ↗
              </a>
            )}
            {metaEntries.length > 0 && (
              <section>
                <h3 className={`${heading} mb-2`}>Details</h3>
                <dl className="grid grid-cols-[minmax(0,auto)_1fr] gap-x-4 gap-y-1 text-[12px]">
                  {metaEntries.map(([k, v]) => (
                    <div key={k} className="contents">
                      <dt className="text-ink-3">{k}</dt>
                      <dd className="min-w-0 break-words text-ink">{v}</dd>
                    </div>
                  ))}
                </dl>
              </section>
            )}
          </div>
        )}

        {shown === "tools" && tools && (
          <div role="tabpanel" id="node-panel-tools" aria-labelledby="node-tab-tools" className="space-y-4 px-4 py-4">
            {tools.render(node, tool)}
          </div>
        )}
      </div>

      <ConfirmDialog
        open={asking === "disconnect"}
        title={`Disconnect ${connection?.label ?? node.label}?`}
        confirmLabel="Disconnect"
        danger
        busy={connection?.busy}
        onCancel={() => setAsking(null)}
        onConfirm={() => {
          did("disconnect");
          void connection?.disconnect().then(() => setAsking(null));
        }}
      >
        Xerg deletes the key or token it stored for this workspace, and what the account reported comes off the graph. What was found in code stays. To be sure, also revoke the key in {connection?.label ?? node.label}&rsquo;s own settings.
      </ConfirmDialog>
      <ConfirmDialog
        open={asking === "remove"}
        title={`Remove ${node.label} from the graph?`}
        confirmLabel="Remove from graph"
        danger
        onCancel={() => setAsking(null)}
        onConfirm={() => {
          did("remove");
          setAsking(null);
          onRemove?.(node.id);
        }}
      >
        It was added by hand, so nothing in your code brings it back. It comes off the graph for everyone in the workspace.
      </ConfirmDialog>
    </aside>
  );
}

/** How long ago the account was read. Flagged once it's old: nothing reads it again until someone presses Refresh. */
function AccountAge({ at }: { at: string }): ReactNode {
  // The clock is read once, when the panel opens.
  const [old] = useState(() => Date.now() - Date.parse(at) > ACCOUNT_DATA_IS_OLD_AFTER_DAYS * 86_400_000);
  const said = (
    <span className="inline-flex items-center gap-1">
      Account checked <RelativeTime at={at} />
    </span>
  );
  return old ? <StatusChip tone="warn">{said}</StatusChip> : said;
}
