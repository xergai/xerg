import { TRAFFIC_LINKS, type Category, type LinkKind, type Graph, type GraphNode } from "@/lib/graph/types";
import { resourceVendors } from "@/lib/graph/resources";
import { isUnused } from "@/lib/graph/unused";
import { TOOLS_BY_ID } from "@/lib/scanner/catalog";
import { repoOwner, repoShortName } from "@/lib/scanner/repo-id";

/**
 * What the graph draws, shared by the 3D and 2D views. The graph's data stays as it is (Ask and MCP
 * read it); only the drawing is simplified:
 * - Repos are areas round their apps, not nodes: no repo → app lines, and the area is named with the
 *   repo's short name (no owner when every repo shares one).
 * - A repo → service line is left out when one of the repo's apps already has a line to that service.
 * - What each node is shows in its mark: a repo is a small square (beside its name), an app a small
 *   circle, an outside service its logo (or its initials on a tile), a cloud resource a small
 *   diamond, an unrecognized service a dotted tile with "?". Repos and apps are white or black; the
 *   colour on the graph is outside companies' logos.
 * - Services are one size, a little bigger when two or more apps use them; apps' labels lose their
 *   repo's name in front ("acme-shop-pilot-api" in acme-shop shows as "pilot-api").
 * - A logo whose company has another node on the graph (Google sign-in and Google Analytics) is a
 *   twin: its name shows as an app's does, satellite or not, since the logo alone doesn't say which
 *   product it is.
 * - Services with one line are satellites: small, next to their node, named only when asked.
 * - On graphs of over FOLD_OVER nodes, each node's satellites fold into one "+N" chip until opened.
 * - An outside service's cloud resources (two or more) fold into one "+N" chip beside it until
 *   opened, on every graph; lines to them go to the service.
 * - Two nodes linked more than once (an app calls Stripe, and Stripe sends it webhooks) get one
 *   line, which knows which way traffic flows along it.
 */

/**
 * How the graph is grouped: repos as areas round their apps (the default); in rows by Layers (repos,
 * apps, outside services, cloud and hosting); or outside services clustered by Categories round
 * the apps.
 */
export type Grouping = "repos" | "layers" | "categories";
export const GROUPINGS: readonly Grouping[] = ["repos", "layers", "categories"];

/** The rows of Layers, top to bottom. */
export const LAYERS = ["Repos", "Apps", "Outside services", "Cloud and hosting"] as const;

/** Over this many nodes, satellites fold into "+N" chips. */
export const FOLD_OVER = 150;

/** Satellites are drawn this much smaller than a service. */
export const SATELLITE_SIZE = 0.62;
/** An app's circle, relative: small next to a service's logo (1.1), so the logos carry the graph. */
export const APP_SIZE = 0.7;

/**
 * The company behind a service's logo: its logo domain without subdomains ("analytics.google.com"
 * → "google.com"), so Google sign-in and Google Analytics count as one company. Null without a logo.
 */
export function logoCompany(toolId: string): string | null {
  const domain = TOOLS_BY_ID[toolId]?.domain;
  return domain ? domain.split(".").slice(-2).join(".") : null;
}

/** Two letters for a service with no logo: "Slack" → "SL", "Google Analytics" → "GA", "q-runner" → "QR". */
export function initialsOf(label: string): string {
  const words = label.split(/[\s\-_./:@]+/).filter((w) => /[a-z0-9]/i.test(w));
  if (!words.length) return "?";
  const letters = words.length > 1 ? words[0][0] + words[1][0] : words[0].replace(/[^a-z0-9]/gi, "").slice(0, 2);
  return letters.toUpperCase();
}

export type DrawKind = GraphNode["kind"] | "chip";

export interface DrawNode {
  id: string;
  /** What the drawing shows: a repo's short name, an app without its repo's name in front. */
  label: string;
  /** The full name, for hover. */
  full: string;
  kind: DrawKind;
  status: GraphNode["status"];
  /** Setup's "find services the code no longer uses" marked it (src/lib/graph/unused.ts): drawn faded. */
  unused: boolean;
  category: Category;
  /** Icon size, relative: apps 0.7 (APP_SIZE), services 1.1 (less as satellites; shared ones the same size), resources 0.8. */
  size: number;
  /** An outside service with one line: small, close to the node it hangs off, named only when asked. */
  satellite: boolean;
  /** An outside service whose logo's company has another node on the graph: named as an app is, satellite or not. */
  twin: boolean;
  /** A service used by two or more apps. */
  shared: boolean;
  /** For apps: the repo whose area they're in. */
  region: string | null;
  /** For a satellite or a chip: the node it hangs off. */
  parent: string | null;
  /** For a chip: the satellites or cloud resources folded into it. */
  members: string[];
  /** Its row in Layers (LAYERS): repos 0, apps 1, outside services 2, cloud and hosting 3. */
  layer: number;
}

export interface DrawLink {
  id: string;
  source: string;
  target: string;
  /** The links between these two nodes, in either direction. */
  kinds: LinkKind[];
  confirmed: boolean;
  /** Traffic flows from source to target (calls, stores data in, sends webhooks to). */
  forward: boolean;
  /** Traffic flows from target to source (the other link of a pair). */
  backward: boolean;
}

/** A repo's area: its apps, and the satellites that hang off it or its apps. */
export interface Region {
  /** The repo's node id. */
  id: string;
  label: string;
  full: string;
  apps: string[];
}

export interface Drawing {
  nodes: DrawNode[];
  /** Lines drawn. */
  links: DrawLink[];
  /** Repo → app ties: not drawn (being inside the area shows it), but they hold an area together. */
  ties: DrawLink[];
  regions: Region[];
}

const repoName = (id: string) => id.slice("repo:".length);

/** "acme-shop-pilot-api" in acme-shop → "pilot-api"; anything else stays as it is. */
export function trimLabel(label: string, repo: string) {
  const name = repo.slice(repo.lastIndexOf("/") + 1).toLowerCase();
  if (!name || label.length <= name.length + 1 || !label.toLowerCase().startsWith(name)) return label;
  const rest = label.slice(name.length);
  return /^[-_./ ]/.test(rest) && rest.length > 2 ? rest.slice(1) : label;
}

const chipId = (parent: string) => `chip:${parent}`;
export const isChip = (id: string) => id.startsWith("chip:");

/** On a page that scrolls (the homepage), how far the views zoom, as a share of the framed view. */
export const EMBEDDED_ZOOM: readonly [number, number] = [0.75, 2];

/** The node and its direct neighbours, with the links between them: what Isolate shows. */
export function neighbourhood(graph: Graph, id: string): Graph {
  const keep = new Set([id]);
  for (const e of graph.edges) {
    if (e.source === id) keep.add(e.target);
    if (e.target === id) keep.add(e.source);
  }
  return {
    ...graph,
    nodes: graph.nodes.filter((n) => keep.has(n.id)),
    edges: graph.edges.filter((e) => keep.has(e.source) && keep.has(e.target)),
  };
}

/**
 * The drawing for a graph. `open` lists nodes whose "+N" chip was opened; `fold` says whether to fold
 * satellites into chips (by default, on graphs of over FOLD_OVER nodes).
 */
export function drawing(graph: Graph, open: ReadonlySet<string> = new Set(), fold = graph.nodes.length > FOLD_OVER): Drawing {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const joined = graph.edges.filter((e) => byId.has(e.source) && byId.has(e.target) && e.source !== e.target);
  const kindOf = (id: string): DrawKind => (isChip(id) ? "chip" : byId.get(id)!.kind);

  // Which repo each app is in.
  const repoOf = new Map<string, string>();
  for (const e of joined) {
    if (e.kind === "contains" && kindOf(e.source) === "repo" && kindOf(e.target) === "service" && !repoOf.has(e.target)) {
      repoOf.set(e.target, e.source);
    }
  }
  const appsOf = new Map<string, string[]>();
  for (const [app, repo] of repoOf) appsOf.set(repo, [...(appsOf.get(repo) ?? []), app]);
  const touches = new Map<string, Set<string>>();
  const touch = (a: string, b: string) => {
    if (!touches.has(a)) touches.set(a, new Set());
    touches.get(a)!.add(b);
  };
  for (const e of joined) {
    touch(e.source, e.target);
    touch(e.target, e.source);
  }

  // Lines: no repo → app ties, no repo → service line an app of the repo already shows.
  const links: DrawLink[] = [];
  const ties: DrawLink[] = [];
  const throughApp = (repo: string, other: string) => (appsOf.get(repo) ?? []).some((a) => a !== other && touches.get(a)?.has(other));
  const pairs = new Map<string, DrawLink>();
  for (const e of joined) {
    const traffic = !e.mcp && TRAFFIC_LINKS.has(e.kind);
    if (e.kind === "contains" && repoOf.get(e.target) === e.source) {
      ties.push({ id: e.id, source: e.source, target: e.target, kinds: [e.kind], confirmed: true, forward: false, backward: false });
      continue;
    }
    if (kindOf(e.source) === "repo" && repoOf.get(e.target) !== e.source && throughApp(e.source, e.target)) continue;
    if (kindOf(e.target) === "repo" && repoOf.get(e.source) !== e.target && throughApp(e.target, e.source)) continue;
    const key = e.source < e.target ? `${e.source}\n${e.target}` : `${e.target}\n${e.source}`;
    const line = pairs.get(key);
    if (!line) {
      const link: DrawLink = { id: e.id, source: e.source, target: e.target, kinds: [e.kind], confirmed: e.confidence === "confirmed", forward: traffic, backward: false };
      pairs.set(key, link);
      links.push(link);
      continue;
    }
    line.kinds.push(e.kind);
    line.confirmed ||= e.confidence === "confirmed";
    if (traffic && e.source === line.source) line.forward = true;
    if (traffic && e.source !== line.source) line.backward = true;
  }

  // Each outside service's cloud resources (two or more) fold into one "+N" chip beside it, until
  // it's opened; lines to them go to the service instead.
  const inChip = new Map<string, string>(); // resource → its service
  const byVendor = new Map<string, string[]>();
  for (const [res, vendor] of resourceVendors(graph)) {
    if (byId.has(vendor) && byId.has(res)) byVendor.set(vendor, [...(byVendor.get(vendor) ?? []), res]);
  }
  for (const [vendor, list] of byVendor) if (list.length >= 2 && !open.has(vendor)) for (const r of list) inChip.set(r, vendor);
  if (inChip.size) {
    const rep = (id: string) => inChip.get(id) ?? id;
    const kept = new Map<string, DrawLink>();
    for (const l of links) {
      const source = rep(l.source);
      const target = rep(l.target);
      if (source === target) continue;
      const key = source < target ? `${source}\n${target}` : `${target}\n${source}`;
      const line = kept.get(key);
      if (!line) {
        kept.set(key, source === l.source && target === l.target ? l : { ...l, source, target, kinds: [...l.kinds] });
        continue;
      }
      for (const k of l.kinds) if (!line.kinds.includes(k)) line.kinds.push(k);
      line.confirmed ||= l.confirmed;
      const same = line.source === source;
      line.forward ||= same ? l.forward : l.backward;
      line.backward ||= same ? l.backward : l.forward;
    }
    links.splice(0, links.length, ...kept.values());
    for (const vendor of new Set(inChip.values())) {
      links.push({ id: `${chipId(vendor)}:link`, source: vendor, target: chipId(vendor), kinds: ["runs-on"], confirmed: false, forward: false, backward: false });
    }
  }

  // What each node is drawn next to, by the lines drawn.
  const around = new Map<string, Set<string>>();
  const near = (a: string, b: string) => {
    if (!around.has(a)) around.set(a, new Set());
    around.get(a)!.add(b);
  };
  for (const l of links) {
    near(l.source, l.target);
    near(l.target, l.source);
  }

  // Repos' short names: without the owner when every repo shares one.
  const repos = graph.nodes.filter((n) => n.kind === "repo");
  const owners = new Set(repos.map((r) => repoOwner(repoName(r.id))));
  const shortName = (id: string) => (owners.size === 1 ? repoShortName(repoName(id)) || repoName(id) : repoName(id));

  // Logos whose company has two or more nodes on the graph (folded ones count too).
  const companies = new Map<string, number>();
  const companyOfNode = (n: GraphNode) => (n.kind === "tool" && n.status !== "unrecognized" && n.id.startsWith("tool:") ? logoCompany(n.id.slice(5)) : null);
  for (const n of graph.nodes) {
    const c = companyOfNode(n);
    if (c) companies.set(c, (companies.get(c) ?? 0) + 1);
  }

  const nodes: DrawNode[] = graph.nodes.filter((n) => !inChip.has(n.id)).map((n) => {
    const others = [...(around.get(n.id) ?? [])];
    const satellite = n.kind === "tool" && others.length === 1;
    // Used by two or more apps (or repos, or resources): everything but other services counts.
    const shared = n.kind === "tool" && others.filter((o) => kindOf(o) !== "tool").length >= 2;
    const region = n.kind === "service" ? (repoOf.get(n.id) ?? null) : null;
    const label = n.kind === "repo" ? shortName(n.id) : region ? trimLabel(n.label, repoName(region)) : n.label;
    const company = companyOfNode(n);
    const size =
      n.kind === "repo" ? 1 : n.kind === "service" ? APP_SIZE : n.kind === "tool" ? 1.1 * (satellite ? SATELLITE_SIZE : 1) : 0.8;
    const layer = n.kind === "repo" ? 0 : n.kind === "service" ? 1 : n.kind === "resource" || n.category === "hosting" || n.category === "cloud" ? 3 : 2;
    return {
      id: n.id,
      layer,
      label,
      full: n.kind === "repo" ? repoName(n.id) : n.label,
      kind: n.kind,
      status: n.status,
      unused: isUnused(n),
      category: n.category,
      size,
      satellite,
      twin: company !== null && (companies.get(company) ?? 0) > 1,
      shared,
      region,
      parent: satellite ? others[0] : null,
      members: [],
    };
  });

  const chipped = new Map<string, string[]>();
  for (const [res, vendor] of inChip) chipped.set(vendor, [...(chipped.get(vendor) ?? []), res]);
  for (const [vendor, members] of chipped) {
    const names = members.map((m) => byId.get(m)!.label);
    nodes.push({
      id: chipId(vendor),
      label: `+${members.length}`,
      full: `${members.length} ${byId.get(vendor)!.label} resources: ${names.slice(0, 6).join(", ")}${names.length > 6 ? `, and ${names.length - 6} more` : ""}`,
      kind: "chip",
      status: "connected",
      unused: false,
      category: byId.get(vendor)!.category,
      size: 0.95,
      satellite: true,
      twin: false,
      shared: false,
      region: null,
      parent: vendor,
      members,
      layer: 3,
    });
  }

  const regions: Region[] = repos.map((r) => ({ id: r.id, label: shortName(r.id), full: repoName(r.id), apps: appsOf.get(r.id) ?? [] }));

  if (!fold) return { nodes, links, ties, regions };

  // Fold each node's satellites (two or more) into a "+N" chip, unless it was opened.
  const satellitesOf = new Map<string, DrawNode[]>();
  for (const n of nodes) if (n.satellite && n.parent && n.kind !== "chip") satellitesOf.set(n.parent, [...(satellitesOf.get(n.parent) ?? []), n]);
  const folded = new Set<string>();
  const chips: DrawNode[] = [];
  const chipLinks: DrawLink[] = [];
  for (const [parent, sats] of satellitesOf) {
    if (sats.length < 2 || open.has(parent)) continue;
    for (const s of sats) folded.add(s.id);
    const id = chipId(parent);
    // A service whose resources are already in a chip: its satellites join it.
    const own = nodes.find((n) => n.id === id);
    if (own) {
      own.members.push(...sats.map((s) => s.id));
      own.label = `+${own.members.length}`;
      own.full = `${own.members.length} more: ${own.members.map((m) => byId.get(m)?.label ?? m).join(", ")}`;
      continue;
    }
    chips.push({
      id,
      label: `+${sats.length}`,
      full: `${sats.length} more: ${sats.map((s) => s.full).join(", ")}`,
      kind: "chip",
      status: "connected",
      unused: false,
      category: "unknown",
      size: 0.95,
      satellite: true,
      twin: false,
      shared: false,
      region: null,
      parent,
      members: sats.map((s) => s.id),
      layer: 2,
    });
    // The chip's line carries what its services' lines did, in the same directions.
    const folds = links.filter((l) => (l.source === parent && sats.some((s) => s.id === l.target)) || (l.target === parent && sats.some((s) => s.id === l.source)));
    chipLinks.push({
      id: `${id}:link`,
      source: parent,
      target: id,
      kinds: [...new Set(folds.flatMap((l) => l.kinds))],
      confirmed: false,
      forward: folds.some((l) => (l.source === parent ? l.forward : l.backward)),
      backward: folds.some((l) => (l.source === parent ? l.backward : l.forward)),
    });
  }
  return {
    nodes: [...nodes.filter((n) => !folded.has(n.id)), ...chips],
    links: [...links.filter((l) => !folded.has(l.source) && !folded.has(l.target)), ...chipLinks],
    ties,
    regions,
  };
}

/** The repo whose area holds a node: an app's repo, a satellite's (through what it hangs off), or the repo itself. */
export function regionOf(d: Drawing, id: string): string | null {
  const byId = new Map(d.nodes.map((n) => [n.id, n]));
  let n = byId.get(id);
  for (let hops = 0; n && hops < 3; hops++) {
    if (n.kind === "repo") return n.id;
    if (n.region) return n.region;
    n = n.parent ? byId.get(n.parent) : undefined;
  }
  return null;
}

/**
 * Lines for Layers, each running from the upper row to the lower (a webhook's line flips, with its
 * traffic's direction kept), so the rows read top to bottom.
 */
export function downwards(links: DrawLink[], nodes: DrawNode[]): DrawLink[] {
  const layer = new Map(nodes.map((n) => [n.id, n.layer]));
  return links.map((l) =>
    (layer.get(l.source) ?? 0) > (layer.get(l.target) ?? 0)
      ? { ...l, source: l.target, target: l.source, forward: l.backward, backward: l.forward }
      : l,
  );
}
