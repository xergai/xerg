// What the scanner finds and what the graph draws, without a server: Workers as apps, Tiingo, a file
// that lists many services' hosts, apps left from a repo no longer scanned, a service's cloud resources
// folding into one chip, the marks (twins' names, initials, app size), the grid layout's boxes, and
// hiding a repo. Run: npx tsx tests/e2e/graph-logic.ts
import { APP_SIZE, drawing, initialsOf, logoCompany } from "../../src/components/graph/drawing";
import { gridLayout } from "../../src/components/graph/grid-layout";
import { mergeGraphs, withoutRepo } from "../../src/lib/graph/merge";
import { resourceCounts, resourceVendors } from "../../src/lib/graph/resources";
import { summarize, withoutRepos } from "../../src/lib/graph/view";
import { countAppsByRepo } from "../../src/lib/graph/apps";
import type { Evidence, Graph, GraphLink, GraphNode, RepoFile } from "../../src/lib/graph/types";
import { evidenceLink, groupEvidence, nodeContext, observationNotes, providerDashboard } from "../../src/lib/graph/node-details";
import { scanRepo } from "../../src/lib/scanner/scan";
import { HOST_LIST_MIN } from "../../src/lib/scanner/source";

let pass = 0, fail = 0;
const check = (ok: unknown, msg: string) => { console.log(`${ok ? "PASS" : "FAIL"} ${msg}`); if (ok) pass++; else fail++; };
const meta = { fullName: "acme/cap", defaultBranch: "main", url: "", private: true, filesScanned: 0, truncated: false };
const scan = (files: RepoFile[]) => scanRepo(meta, files);
const apps = (g: Graph) => g.nodes.filter((n) => n.kind === "service").map((n) => n.id.split(":").pop()).sort().join(",");

// ---- Cloudflare Workers are apps ----
let g = scan([
  { path: "package.json", content: '{"name":"cap","private":true,"workspaces":["apps/*","workers/*"],"devDependencies":{"wrangler":"^4"}}' },
  { path: "apps/web/package.json", content: '{"name":"web","scripts":{"dev":"react-router dev"},"dependencies":{"react-router":"^7"}}' },
  { path: "apps/web/wrangler.toml", content: 'name = "cap-www"\nmain = "./workers/app.ts"' },
  { path: "workers/cms/wrangler.toml", content: 'name = "cap-cms"\n[[d1_databases]]\nbinding = "DB"\ndatabase_name = "cap_public"\ndatabase_id = "1111"' },
  { path: "workers/cms/.dev.vars.example", content: "TIINGO_API_KEY=\n" },
  { path: "workers/cms/src/index.ts", content: 'export default { fetch: () => fetch("https://api.tiingo.com/tiingo/daily/aapl") };' },
  { path: "workers/jobs/package.json", content: '{"name":"@cap/jobs","scripts":{"deploy":"wrangler deploy"}}' },
  { path: "workers/jobs/wrangler.jsonc", content: '{ "name": "cap-jobs", // the jobs Worker\n "r2_buckets": [{ "binding": "OUT", "bucket_name": "cap-exports" }] }' },
]);
check(apps(g) === "apps/web,workers/cms,workers/jobs", `a folder with a wrangler config is an app (${apps(g)})`);
const cms = g.nodes.find((n) => n.id === "svc:acme/cap:workers/cms");
check(cms?.label === "cap-cms" && cms.subtitle === "Cloudflare Worker", `named after its Worker, with no package.json (${cms?.label}, ${cms?.subtitle})`);
check(g.nodes.find((n) => n.id === "svc:acme/cap:apps/web")?.subtitle === "React Router", "an app with its own manifest keeps its framework");
const linked = (s: string, kind: string, t: string) => g.edges.some((e) => e.source === s && e.kind === kind && e.target === t);
check(linked("svc:acme/cap:workers/cms", "deploys-to", "cf:worker:cap-cms") && linked("svc:acme/cap:workers/jobs", "deploys-to", "cf:worker:cap-jobs"), "each app deploys to its Worker, not the repo");

// ---- Root apps count once even though their repo node represents them ----
const rootApps = [
  ["backend", "@nestjs/core"], ["frontend", "next"], ["mobile", "expo"],
].map(([name, dependency]) => scanRepo({ ...meta, fullName: `acme/${name}` }, [
  { path: "package.json", content: JSON.stringify({ name, dependencies: { [dependency]: "1.0.0" } }) },
]));
const schemaOnly = scanRepo({ ...meta, fullName: "acme/schema" }, []);
const rootAppGraph = [...rootApps, schemaOnly].reduce(mergeGraphs);
const rootCounts = countAppsByRepo(rootAppGraph);
check(summarize(rootAppGraph).apps === 3 && summarize(rootAppGraph).services === 0,
  "NestJS, Next.js and Expo root repos count as three apps without creating separate app nodes");
check(["backend", "frontend", "mobile"].every((name) => rootCounts.get(`acme/${name}`) === 1) && (rootCounts.get("acme/schema") ?? 0) === 0,
  "per-repo counts give each root app one and a schema-only repo zero");
const combinedApps = summarize(mergeGraphs(rootAppGraph, g));
check(combinedApps.apps === 6 && combinedApps.services === 3 && countAppsByRepo(g).get("acme/cap") === 3,
  "root apps and nested monorepo apps count once each; the monorepo container adds no app");
check(summarize(scan([{ path: "requirements.txt", content: "" }])).apps === 1,
  "a root app with only language metadata is counted too");
const rootAndNested = scan([
  { path: "package.json", content: '{"dependencies":{"next":"1.0.0"}}' },
  { path: "apps/api/package.json", content: '{"dependencies":{"@nestjs/core":"1.0.0"}}' },
]);
check(summarize(rootAndNested).apps === 2 && summarize(rootAndNested).services === 2 && countAppsByRepo(rootAndNested).get(meta.fullName) === 2,
  "a repo with both a root app and a nested app counts each once, without adding the repo container");
check(summarize(withoutRepos(rootAppGraph, new Set(["repo:acme/mobile"]))).apps === 2,
  "app counts follow a graph with a root repo filtered out");

// ---- Scanning a repo again drops apps that are gone (a deleted folder, or one setup leaves out) ----
const fewer = scan([
  { path: "package.json", content: '{"name":"cap","private":true,"workspaces":["apps/*","workers/*"]}' },
  { path: "apps/web/package.json", content: '{"name":"web","scripts":{"dev":"react-router dev"},"dependencies":{"react-router":"^7"}}' },
]);
const again = mergeGraphs(withoutRepo(g, "acme/cap"), fewer);
check(apps(again) === "apps/web", `scanned again without its Workers, the repo keeps only the app still there (${apps(again)})`);
const live = { ...g, nodes: [...g.nodes, { id: "tool:openai", kind: "tool" as const, label: "OpenAI", category: "ai" as const, status: "connected" as const, repos: [], evidence: [], meta: {} }] };
check(withoutRepo(live, "acme/cap").nodes.some((x) => x.id === "tool:openai"), "a connected account's service stays");

// ---- Tiingo ----
const tiingo = g.nodes.find((n) => n.id === "tool:tiingo");
check(tiingo?.status === "detected" && tiingo.label === "Tiingo" && !g.nodes.some((n) => n.id === "unknown:tiingo"), "Tiingo is recognized, not unrecognized");
check(tiingo?.evidence.some((e) => e.kind === "source") && tiingo.evidence.some((e) => e.kind === "env"), "from its API host in source and its env name");
check(linked("svc:acme/cap:workers/cms", "calls", "tool:tiingo"), "the Worker that calls it is linked to it");

// ---- Which service each resource belongs to ----
const vendors = resourceVendors(g);
check(vendors.get("cf:d1:1111") === "tool:cloudflare" && vendors.get("cf:r2:cap-exports") === "tool:cloudflare", "a Worker's database and bucket are Cloudflare's");
check(resourceCounts(g).get("tool:cloudflare") === 5, `Cloudflare has 5 resources (${resourceCounts(g).get("tool:cloudflare")})`);

// ---- Folding resources into a chip ----
const node = (id: string, kind: GraphNode["kind"], category: GraphNode["category"] = "hosting"): GraphNode =>
  ({ id, kind, label: id.split(":").pop()!, category, status: "detected", repos: ["acme/x"], evidence: [], meta: {} });
let n = 0;
const link = (source: string, target: string, kind: GraphLink["kind"]): GraphLink => ({ id: `e${n++}`, source, target, kind, confidence: "inferred" });
const graph: Graph = {
  repos: [],
  generatedAt: "",
  nodes: [
    node("repo:acme/x", "repo", "code"), node("svc:acme/x:api", "service", "code"), node("svc:acme/x:web", "service", "code"),
    node("tool:cloudflare", "tool"), node("tool:stripe", "tool", "payments"), node("tool:aws", "tool", "cloud"),
    node("cf:worker:api", "resource"), node("cf:worker:web", "resource"), node("cf:d1:db", "resource", "database"),
    node("aws:s3:one", "resource", "storage"), node("orphan:thing", "resource"),
  ],
  edges: [
    link("repo:acme/x", "svc:acme/x:api", "contains"), link("repo:acme/x", "svc:acme/x:web", "contains"),
    link("svc:acme/x:api", "cf:worker:api", "deploys-to"), link("svc:acme/x:web", "cf:worker:web", "deploys-to"),
    link("cf:worker:api", "tool:cloudflare", "runs-on"), link("cf:worker:web", "tool:cloudflare", "runs-on"),
    link("cf:worker:api", "cf:d1:db", "stores-data-in"), link("svc:acme/x:api", "tool:stripe", "uses"),
    link("aws:s3:one", "tool:aws", "runs-on"), link("svc:acme/x:web", "aws:s3:one", "stores-data-in"), link("svc:acme/x:api", "orphan:thing", "uses"),
  ],
};
let d = drawing(graph);
const drawn = (id: string) => d.nodes.some((x) => x.id === id);
const line = (a: string, b: string) => d.links.find((l) => (l.source === a && l.target === b) || (l.source === b && l.target === a));
const chip = d.nodes.find((x) => x.id === "chip:tool:cloudflare");
check(chip && chip.kind === "chip" && chip.label === "+3" && chip.parent === "tool:cloudflare", `Cloudflare's 3 resources fold into a "+3" chip beside it (${chip?.label})`);
check(chip?.members.sort().join(",") === "cf:d1:db,cf:worker:api,cf:worker:web" && /^3 cloudflare resources: /.test(chip?.full ?? ""), `the chip lists them on hover (${chip?.full})`);
check(!drawn("cf:worker:api") && !drawn("cf:d1:db") && !drawn("cf:worker:web"), "the folded resources aren't drawn");
check(line("svc:acme/x:api", "tool:cloudflare")?.kinds.includes("deploys-to") && line("svc:acme/x:web", "tool:cloudflare"), "lines to them go to Cloudflare instead");
check(!d.links.some((l) => l.source === l.target) && d.links.filter((l) => line(l.source, l.target) === l).length === d.links.length, "no line to itself, and one line per pair");
const cf = d.nodes.find((x) => x.id === "tool:cloudflare");
check(cf && !cf.satellite && cf.shared, "Cloudflare stays a full node, used by two apps");
check(drawn("aws:s3:one") && !drawn("chip:tool:aws"), "a service with one resource keeps it drawn");
check(drawn("orphan:thing"), "a resource that runs on nothing known stays drawn");
check(drawn("tool:stripe") && line("svc:acme/x:api", "tool:stripe"), "outside services are unchanged");
d = drawing(graph, new Set(["tool:cloudflare"]));
check(drawn("cf:worker:api") && drawn("cf:d1:db") && !d.nodes.some((x) => x.kind === "chip"), "opened, Cloudflare's resources are drawn again");
check(graph.nodes.length === 11 && graph.edges.length === 11, "the graph itself is unchanged");

// ---- Marks: twins (one company, several nodes) are named; initials for services with no logo ----
check(logoCompany("google-analytics") === "google.com" && logoCompany("google-oauth") === "google.com" && logoCompany("stripe") === "stripe.com",
  `a logo's company is its domain without subdomains (${logoCompany("google-analytics")}, ${logoCompany("stripe")})`);
check(initialsOf("Slack") === "SL" && initialsOf("Google Analytics") === "GA" && initialsOf("q-runner") === "QR" && initialsOf("tb_ingest") === "TI",
  `initials: ${["Slack", "Google Analytics", "q-runner", "tb_ingest"].map(initialsOf).join(", ")}`);
const twins: Graph = {
  ...graph,
  nodes: [
    node("repo:acme/x", "repo", "code"), node("svc:acme/x:api", "service", "code"),
    node("tool:google-oauth", "tool", "auth"), node("tool:google-analytics", "tool", "analytics"), node("tool:stripe", "tool", "payments"),
  ],
  edges: [
    link("repo:acme/x", "svc:acme/x:api", "contains"), link("svc:acme/x:api", "tool:google-oauth", "uses"),
    link("svc:acme/x:api", "tool:google-analytics", "uses"), link("svc:acme/x:api", "tool:stripe", "uses"),
  ],
};
d = drawing(twins);
const twin = (id: string) => d.nodes.find((x) => x.id === id)?.twin;
check(twin("tool:google-oauth") && twin("tool:google-analytics") && !twin("tool:stripe"), "Google sign-in and Google Analytics are twins (named always); Stripe isn't");
check(d.nodes.find((x) => x.id === "svc:acme/x:api")?.size === APP_SIZE && APP_SIZE < 1.1, `an app is drawn smaller than a service (${APP_SIZE} vs 1.1)`);
d = drawing({ ...twins, nodes: twins.nodes.filter((x) => x.id !== "tool:google-analytics"), edges: twins.edges.filter((e) => e.target !== "tool:google-analytics") });
check(!twin("tool:google-oauth"), "alone on the graph, Google sign-in isn't a twin");

// ---- A file that names many services' API hosts is a list, not calls ----
const HOSTS = ["api.openai.com", "api.anthropic.com", "api.stripe.com", "api.mapbox.com", "api.tiingo.com", "api.vercel.com", "api.resend.com", "api.cloudflare.com"];
const listFile = (hosts: string[]) =>
  ["import Stripe from 'stripe';", "export const HOSTS = {", ...hosts.map((h, i) => `  s${i}: "https://${h}/v1",`), "};"].join("\n");
const viaHost = (gr: Graph) => gr.nodes.filter((x) => x.kind === "tool" && x.evidence.some((e) => e.kind === "source" && e.detail.startsWith("API URL"))).length;
const pkg = { path: "package.json", content: '{"name":"hub","scripts":{"dev":"next dev"},"dependencies":{"next":"15","stripe":"17"}}' };
g = scan([pkg, { path: "src/lib/catalog.ts", content: listFile(HOSTS) }]);
check(HOSTS.length === HOST_LIST_MIN && viaHost(g) === 0, `a file with ${HOSTS.length} services' API hosts is a list: none of them counts as called (${viaHost(g)})`);
check(g.nodes.find((x) => x.id === "tool:stripe")?.evidence.some((e) => e.kind === "source" && e.path === "src/lib/catalog.ts"), "its imports still count");
g = scan([pkg, { path: "src/lib/clients.ts", content: listFile(HOSTS.slice(0, HOST_LIST_MIN - 1)) }]);
check(viaHost(g) === HOST_LIST_MIN - 1, `with ${HOST_LIST_MIN - 1}, they're references (${viaHost(g)})`);

// ---- Apps left from a repo that's no longer scanned come off with any later scan ----
const orphan: GraphNode = { id: "svc:acme/old:apps/admin", kind: "service", label: "admin", category: "code", status: "connected", repos: [], evidence: [], meta: { Path: "apps/admin" } };
const withOrphan = { ...fewer, nodes: [...fewer.nodes, orphan] };
check(!withoutRepo(withOrphan, "acme/cap").nodes.some((x) => x.id === orphan.id), "an app that belongs to no repo goes with any later scan");
check(apps(withoutRepo(withOrphan, "acme/other")) === "apps/web", "and the scanned repos' apps stay");

// ---- The grid ----
// (Every service a tile once, and boxes that never overlap, are checked over larger saved graphs elsewhere.)
const grid = gridLayout(graph);
check(JSON.stringify(grid.users.get("tool:cloudflare")?.sort()) === JSON.stringify(["svc:acme/x:api", "svc:acme/x:web"]), `a service's users include those of its folded resources (${grid.users.get("tool:cloudflare")})`);
const unrecognized: GraphNode = { id: "unknown:lob", kind: "tool", label: "LOB", category: "payments", status: "unrecognized", repos: ["acme/x"], evidence: [], meta: {} };
check(gridLayout({ ...graph, nodes: [...graph.nodes, unrecognized] }).groups.find((b) => b.tiles.some((t) => t.id === "unknown:lob"))?.category === "unknown", "unrecognized services go in the Unrecognized box, whatever their category");

// ---- Hiding a repo takes it, its apps and what only they use off the drawing ----
const two: Graph = {
  ...graph,
  nodes: [...graph.nodes, node("repo:acme/y", "repo", "code"), node("svc:acme/y:site", "service", "code"), node("tool:openai", "tool", "ai")],
  edges: [...graph.edges, link("repo:acme/y", "svc:acme/y:site", "contains"), link("svc:acme/y:site", "tool:openai", "uses"), link("svc:acme/y:site", "tool:stripe", "uses")],
};
const hid = withoutRepos(two, new Set(["repo:acme/y"]));
const has = (id: string) => hid.nodes.some((x) => x.id === id);
check(!has("repo:acme/y") && !has("svc:acme/y:site") && !has("tool:openai"), "hiding a repo leaves out the repo, its apps and what only they use");
check(has("tool:stripe") && has("repo:acme/x") && hid.edges.every((e) => has(e.source) && has(e.target)), "what other repos use stays, with no lines left dangling");

// ---- Details keep every location and link only to trusted source destinations ----
const ev = (path: string, kind: Evidence["kind"] = "env", detail = "STRIPE_SECRET_KEY"): Evidence => ({ repo: "acme/cap", path, kind, detail });
const many = Array.from({ length: 32 }, (_, i) => ev(`apps/app${i}/.env.example`));
const source = ev("apps/payments/pay bill.ts", "source", "import, line 42");
const detailGraph = scanRepo({ ...meta, url: "https://github.com/acme/cap", defaultBranch: "release/next", sourceSkipped: true }, [{ path: "package.json", content: '{"dependencies":{"stripe":"^1"}}' }]);
detailGraph.nodes.find((n) => n.kind === "repo")!.codeowners = [{ pattern: "*", owners: ["@acme/payments"] }];
const stripe = detailGraph.nodes.find((n) => n.id === "tool:stripe")!;
stripe.evidence = [...many, source];
const grouped = groupEvidence([...stripe.evidence, many[0]]);
check(grouped[0].kind === "source" && grouped.find((x) => x.kind === "env")?.locations.length === 32,
  "concrete source comes first; repeated names group without dropping any of 32 paths");
check(evidenceLink(detailGraph, source)?.href === "https://github.com/acme/cap/blob/release%2Fnext/apps/payments/pay%20bill.ts#L42",
  "source links encode branch and filename and preserve an observed line number");
const commit = "a".repeat(40);
const pinnedGraph = { ...detailGraph, repos: detailGraph.repos.map((r) => ({ ...r, commit, dirty: false })) };
check(evidenceLink(pinnedGraph, source)?.href.includes(`/blob/${commit}/`), "a clean checkout links to the scanned commit");
const dirtyGraph = { ...pinnedGraph, repos: pinnedGraph.repos.map((r) => ({ ...r, dirty: true })) };
check(evidenceLink(dirtyGraph, source)?.note.includes("may have changed"), "dirty checkout links disclose that the remote may differ");
check(["../secret", "/Users/person/file", "src/../secret", "C:\\secret"].every((path) => !evidenceLink(detailGraph, ev(path))) && !evidenceLink(detailGraph, ev("account", "api")),
  "local, traversing and API paths never become source links");
check(["https://evil.example/acme/cap", "https://github.com.evil.example/acme/cap", "https://user:pw@github.com/acme/cap", "javascript:alert(1)"].every((url) =>
  !evidenceLink({ ...detailGraph, repos: detailGraph.repos.map((r) => ({ ...r, url })) }, source)), "untrusted, lookalike and credential-bearing URLs never become source links");
check(providerDashboard(stripe) === null && providerDashboard({ ...stripe, status: "connected" }) === "https://dashboard.stripe.com/" &&
  providerDashboard({ ...stripe, id: "tool:made-up", status: "connected", meta: { url: "https://evil.example" } }) === null,
  "dashboard links come only from the supported static list for connected services");
const handoff = nodeContext(detailGraph, stripe);
check(handoff.includes("@acme/payments") && handoff.includes("app31/.env.example") && handoff.includes("source reading was off") && handoff.includes("not measured traffic"),
  "agent handoff retains owners, all evidence and uncertainty about scan coverage and traffic");
check(!observationNotes({ ...detailGraph, repos: detailGraph.repos.map((r) => ({ ...r, sourceSkipped: false, sourceFiles: 999999, checkout: true })) }, stripe).some((note) => note.includes("source reading was limited")),
  "a local checkout is not falsely labelled capped by the hosted source limit");

console.log(`${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
