"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Category, Graph, GraphNode } from "@/lib/graph/types";
import { CATEGORY_LABELS } from "@/lib/graph/types";
import { resourceVendors } from "@/lib/graph/resources";
import { isUnused } from "@/lib/graph/unused";
import { plural, nodeStatusLabel } from "@/lib/graph/view";


type SortKey = "name" | "used" | "status";
type Sort = { key: SortKey; asc: boolean };
/** Repos, apps, one per outside-service category, cloud resources, unrecognized. */
type SectionKey = string;

const STATUS_ORDER = { unrecognized: 0, detected: 1, connected: 2 } as const;
const OPEN_KEY = "xerg:inventory-open";
const BY_NAME: Sort = { key: "name", asc: true };

/** Which section a node is listed in. Unrecognized services have their own, whatever they'd be. */
export function sectionOf(n: GraphNode): SectionKey {
  if (n.mcp?.role === "client") return "agents";
  if (n.mcp?.role === "server") return "mcp";
  if (n.status === "unrecognized") return "unrecognized";
  if (n.kind === "repo") return "repos";
  if (n.kind === "service") return "apps";
  if (n.kind === "resource") return "resources";
  return `category:${n.category}`;
}

function recallOpen(): Set<SectionKey> {
  try {
    const v = JSON.parse(window.localStorage.getItem(OPEN_KEY) ?? "[]");
    return new Set(Array.isArray(v) ? v.filter((k): k is string => typeof k === "string") : []);
  } catch {
    return new Set();
  }
}

function rememberOpen(open: Set<SectionKey>) {
  try {
    window.localStorage.setItem(OPEN_KEY, JSON.stringify([...open]));
  } catch {
    // per-device convenience only
  }
}

/**
 * Everything on the graph, by section: repos, apps, each outside-service category (largest first),
 * cloud resources and unrecognized. Each header gives its count and what isn't connected, and opens
 * or closes the section; they start closed, so the inventory opens as an overview. Which are open is
 * remembered per device. A search or highlight opens the sections with matches (shown in green), and
 * a node selected on the graph opens its section and scrolls to it.
 */
export function Inventory({
  graph,
  selectedId,
  onSelect,
  highlight = null,
}: {
  graph: Graph;
  selectedId: string | null;
  onSelect: (id: string) => void;
  highlight?: Set<string> | null;
}) {
  const [open, setOpen] = useState<Set<SectionKey>>(() => (typeof window === "undefined" ? new Set() : recallOpen()));
  const [sorts, setSorts] = useState<Record<SectionKey, Sort>>({});
  const rows = useRef(new Map<string, HTMLLIElement>());
  const scrollTo = useRef<string | null>(selectedId);

  const usedBy = useMemo(() => {
    const label = new Map(graph.nodes.map((n) => [n.id, n.label]));
    const users = new Map<string, string[]>();
    for (const e of graph.edges) {
      const source = graph.nodes.find(n => n.id === e.source);
      if (!source || (source.kind !== "repo" && source.kind !== "service") || e.kind === "references" || e.kind === "contains") continue;
      const name = label.get(e.source);
      if (!name || e.source === e.target) continue;
      const list = users.get(e.target) ?? [];
      if (!list.includes(name)) list.push(name);
      users.set(e.target, list);
    }
    return users;
  }, [graph]);

  const vendors = useMemo(() => resourceVendors(graph),[graph]);
  const resourceSummary = (n: GraphNode) => n.kind === "resource"
    ? `Hosted on: ${graph.nodes.find(p => p.id === vendors.get(n.id))?.label ?? "unknown"}`
    : n.kind === "tool" ? [...vendors].filter(([,v])=>v===n.id).map(([id])=>graph.nodes.find(p=>p.id===id)?.label).filter(Boolean).join(", ") : "";
  // A repo isn't used by anything; anything else, by what links to it, else the repos it's in.
  const used = (n: GraphNode) => (n.kind === "repo" ? [] : (usedBy.get(n.id) ?? [])).join(", ");

  const sections = useMemo(() => {
    const groups = new Map<SectionKey, GraphNode[]>();
    for (const n of graph.nodes) {
      const key = sectionOf(n);
      groups.set(key, [...(groups.get(key) ?? []), n]);
    }
    const categories = [...groups.keys()]
      .filter((k) => k.startsWith("category:"))
      .sort((a, b) => groups.get(b)!.length - groups.get(a)!.length || label(a).localeCompare(label(b)));
    return ["repos", "apps", "agents", "mcp", ...categories, "resources", "unrecognized"]
      .filter((k) => groups.has(k))
      .map((key) => ({ key, label: label(key), nodes: groups.get(key)! }));
  }, [graph]);

  const sorted = (key: SectionKey, nodes: GraphNode[]) => {
    const sort = sorts[key] ?? BY_NAME;
    const value = (n: GraphNode): string | number =>
      sort.key === "name" ? n.label.toLowerCase() : sort.key === "used" ? (usedBy.get(n.id) ?? []).length : STATUS_ORDER[n.status];
    return [...nodes].sort((a, b) => {
      const va = value(a);
      const vb = value(b);
      const cmp = va < vb ? -1 : va > vb ? 1 : a.label.localeCompare(b.label);
      return sort.asc ? cmp : -cmp;
    });
  };

  const change = (next: Set<SectionKey>) => {
    setOpen(next);
    rememberOpen(next);
  };
  const toggle = (key: SectionKey) => {
    const next = new Set(open);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    change(next);
  };

  // A search or highlight opens the sections with matches.
  useEffect(() => {
    if (!highlight?.size) return;
    const keys = graph.nodes.filter((n) => highlight.has(n.id)).map(sectionOf);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- follows the highlight
    setOpen((cur) => (keys.every((k) => cur.has(k)) ? cur : new Set([...cur, ...keys])));
  }, [highlight, graph]);

  // Something selected (on the graph, or from the details panel): open its section and scroll to it.
  useEffect(() => {
    const node = selectedId ? graph.nodes.find((n) => n.id === selectedId) : null;
    if (!node) return;
    scrollTo.current = node.id;
    const key = sectionOf(node);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- follows the selection
    setOpen((cur) => (cur.has(key) ? cur : new Set([...cur, key])));
  }, [selectedId, graph]);
  useLayoutEffect(() => {
    const id = scrollTo.current;
    const row = id ? rows.current.get(id) : null;
    if (!row) return;
    scrollTo.current = null;
    row.scrollIntoView({ block: "nearest" });
  });

  if (sections.length === 0) return <p className="font-prose p-4 text-[12px] text-ink-2">Nothing on this graph yet.</p>;

  // Phones: one column (the name, then what uses it and its status). Tablets and up: three.
  const grid = "md:grid md:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)_145px] md:gap-x-3";
  const allOpen = sections.every((s) => open.has(s.key));
  const noneOpen = sections.every((s) => !open.has(s.key));
  return (
    <section aria-label="Inventory" className="absolute inset-0 overflow-auto text-[12px]">
      <div className="sticky top-0 z-20 flex h-9 items-center justify-between gap-3 border-b border-line bg-surface px-3.5 text-ink-2">
        <span className="truncate">{plural(sections.length, "section")}</span>
        <span className="flex shrink-0 gap-3">
          <button type="button" onClick={() => change(new Set(sections.map((s) => s.key)))} disabled={allOpen} className="hover:text-ink disabled:text-ink-3">
            expand all
          </button>
          <button type="button" onClick={() => change(new Set())} disabled={noneOpen} className="hover:text-ink disabled:text-ink-3">
            collapse all
          </button>
        </span>
      </div>
      {sections.map(({ key, label: name, nodes }) => {
        const isOpen = open.has(key);
        const waiting = nodes.filter((n) => n.status === "detected" && !n.meta.Added).length;
        const listId = `inventory-${key.replace(/[^a-z0-9]+/gi, "-")}`;
        const sort = sorts[key] ?? BY_NAME;
        const header = (k: SortKey, text: string) => (
          <button
            type="button"
            onClick={() => setSorts((s) => ({ ...s, [key]: { key: k, asc: sort.key === k ? !sort.asc : true } }))}
            aria-label={`Sort ${name} by ${text.toLowerCase()}${sort.key === k ? (sort.asc ? ", ascending" : ", descending") : ""}`}
            className="flex items-center gap-1 text-left uppercase hover:text-ink"
          >
            {text}
            {sort.key === k && <span aria-hidden="true">{sort.asc ? "↑" : "↓"}</span>}
          </button>
        );
        return (
          <div key={key} className="border-b border-line">
            <h3 className="sticky top-9 z-10 bg-surface">
              <button
                type="button"
                aria-expanded={isOpen}
                aria-controls={listId}
                onClick={() => toggle(key)}
                className="flex h-10 w-full items-center gap-2 px-3.5 text-left transition-colors duration-150 hover:bg-surface-2"
              >
                <Chevron open={isOpen} />
                <span className="font-medium text-ink">{name}</span>
                <span className="text-ink-3">{nodes.length}</span>
                {waiting > 0 && <span className="ml-auto truncate pl-2 text-ink-2">{key === "agents" ? `${waiting} configured` : key === "mcp" ? "Access not verified" : `${waiting} found in code`}</span>}
              </button>
            </h3>
            {isOpen && (
              <div className="pb-1.5">
                <div className={`${grid} flex h-8 items-center gap-4 px-3.5 pl-9 font-mono text-[11px] tracking-[0.12em] text-ink-2`}>
                  {header("name", "Name")}
                  <span className="hidden md:block">{header("used", "Used by")}</span>
                  {header("status", "Status")}
                </div>
                <ul id={listId} aria-label={name}>
                  {sorted(key, nodes).map((n) => {
                    const on = highlight?.has(n.id) ?? false;
                    const current = selectedId === n.id;
                    const type = n.mcp?.role === "server" ? n.mcp.transport : n.kind === "resource" ? n.subtitle : null;
                    // The whole row opens its details; the name is the button, for the keyboard.
                    return (
                      <li
                        key={n.id}
                        ref={(el) => {
                          if (el) rows.current.set(n.id, el);
                          else rows.current.delete(n.id);
                        }}
                        onClick={() => onSelect(n.id)}
                        aria-current={current ? "true" : undefined}
                        className={`${grid} block min-h-9 w-full cursor-pointer items-center px-3.5 py-2 pl-9 text-left transition-colors duration-150 md:py-1.5 ${
                          current ? "bg-accent-quiet shadow-[inset_3px_0_0_var(--color-accent)]" : "hover:bg-surface-2"
                        }`}
                      >
                        <span className="min-w-0">
                          <span className="flex min-w-0 items-baseline gap-1.5">
                            <button type="button" className={`min-w-0 truncate text-left ${on ? "font-medium text-ok" : current ? "font-medium text-ink" : "text-ink"}`}>
                              {n.label}
                            </button>
                            {type && <span className="shrink-0 text-ink-3">{type}</span>}
                          </span>
                        </span>
                        <span className="hidden text-ink-2 md:block"><span className="block truncate">{used(n) || (n.kind === "resource" ? "No repo link established" : "")}</span>{resourceSummary(n) && <span className="block truncate">{n.kind === "tool" ? "Resources: " : ""}{resourceSummary(n)}</span>}</span>
                        {/* On phones the status comes first, then what uses it (cut short if it must be). */}
                        <span className="flex min-w-0 items-baseline gap-x-1 whitespace-nowrap md:block md:whitespace-normal">
                          {n.mcp ? (
                            <span className="text-ink-2">{nodeStatusLabel(n).toLowerCase()}</span>
                          ) : n.status === "connected" ? (
                            <span className="inline-flex items-center gap-1 text-ok">
                              <CheckIcon />
                              {nodeStatusLabel(n).toLowerCase()}
                            </span>
                          ) : n.status === "detected" ? (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onSelect(n.id);
                              }}
                              className="link text-ink"
                            >
                              {nodeStatusLabel(n).toLowerCase()}
                            </button>
                          ) : (
                            <span className="text-ink-3">{nodeStatusLabel(n).toLowerCase()}</span>
                          )}
                          {isUnused(n) && <span className="text-ink-3"> · no usage found</span>}
                          {used(n) && <span className="min-w-0 truncate text-ink-3 md:hidden">· {used(n) || (n.kind === "resource" ? "No repo link established" : "")}</span>}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
          </div>
        );
      })}
    </section>
  );
}

function label(key: SectionKey): string {
  if (key === "repos") return "Repos";
  if (key === "apps") return "Apps";
  if (key === "agents") return "Configured agents";
  if (key === "mcp") return "MCP servers";
  if (key === "resources") return "Cloud resources";
  if (key === "unrecognized") return "Unrecognized";
  return CATEGORY_LABELS[key.slice("category:".length) as Category] ?? key;
}

function Chevron({ open }: { open: boolean }) {
  return (
    <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true" className={`shrink-0 text-ink-2 transition-transform duration-150 ${open ? "rotate-90" : ""}`}>
      <path d="M3.5 2 6.5 5 3.5 8" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function CheckIcon() {
  return (
    <svg width="11" height="11" viewBox="0 0 12 12" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M2.5 6.4l2.4 2.4 4.6-5.2" />
    </svg>
  );
}
