// Xerg names every app that reads a key. Over a made-up repo (fixtures/repos/harbor) that names two
// keys the way real repos do, Xerg's answer is checked against a plain text search of the same files
// (scripts/audit-env-names.ts): it fails if Xerg misses an app. The repo has the two shapes Xerg
// used to miss: an app with no example env file that declares its variables in src/env.ts, and a key
// named only in a Dockerfile and a Helm chart. Also: where names are taken from and where they never
// are, the limits on a chart's files, what an answer says first, which files' names can add an
// unrecognized service, and that a name from any other file links its app to one the graph already
// has. No server and no network.
// Run: npx tsx tests/e2e/env-names.ts
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { auditEnvNames, scanCheckout } from "../../scripts/audit-env-names";
import { LOCAL_TOOLS, localMcpInstructions, localTools, toolList } from "../../src/lib/agent/mcp";
import { runTool, type AgentContext } from "../../src/lib/agent/tools";
import { answerBasis } from "../../src/lib/graph/basis";
import { envNameUses } from "../../src/lib/graph/env-names";
import type { Graph } from "../../src/lib/graph/types";
import { composeEnvNames, dockerfileEnvNames, envReads, envSchemaNames, kubernetesEnvNames } from "../../src/lib/scanner/env-reads";
import { MAX_CHART_FILES, MAX_CHART_FILES_PER_REPO, MAX_FILES, isEnvSchema, isRealEnvFile, selectFiles } from "../../src/lib/scanner/paths";
import { scanRepo } from "../../src/lib/scanner/scan";

let pass = 0, fail = 0;
const check = (ok: unknown, msg: string) => { console.log(`${ok ? "PASS" : "FAIL"} ${msg}`); if (ok) pass++; else fail++; };
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

const FIXTURE = fileURLToPath(new URL("./fixtures/repos/harbor", import.meta.url));

// ---- 1. Against a text search: no app missed ----

const audit = auditEnvNames(FIXTURE);
const of = (name: string) => audit.names.find((n) => n.name === name)!;
const missed = audit.names.filter((n) => n.apps.missing.length).map((n) => `${n.name} (${n.apps.missing.join(", ")})`);
check(audit.total.names >= 5 && !missed.length, `Xerg names every app a text search finds each key in (${audit.total.apps.found} of ${audit.total.apps.of} across ${audit.total.names} names${missed.length ? `; missed: ${missed.join("; ")}` : ""})`);
check(same(of("RESEND_API_KEY").apps.found, ["jobs", "portal"]), `RESEND_API_KEY: jobs, which has no example env file and declares it in src/env.ts, and portal (${of("RESEND_API_KEY").apps.found})`);
check(same(of("TALLYHO_API_KEY").apps.found, ["gateway", "jobs", "portal"]), `TALLYHO_API_KEY: gateway too, which names it only in its Dockerfile (${of("TALLYHO_API_KEY").apps.found})`);
check(audit.names.every((n) => !n.apps.onlyXerg.length && !n.onlyXergFiles.length), "and Xerg names no app or file the text search doesn't find the name in");
const tallyho = of("TALLYHO_API_KEY");
check(tallyho.files.source.found === tallyho.files.source.of && tallyho.files["deploy config"].found === 3 && tallyho.files["deploy config"].of === 3,
  `every source file and deploy config that names it is listed (source ${tallyho.files.source.found}/${tallyho.files.source.of}, deploy config ${tallyho.files["deploy config"].found}/${tallyho.files["deploy config"].of})`);
check(same(tallyho.missingFiles, ["README.md", "apps/jobs/.env.test"]), `what isn't listed is the docs and the committed env file, which are never read (${tallyho.missingFiles})`);

// ---- 2. The graph: whose each name is, and from which files ----

const { graph } = scanCheckout(FIXTURE);
const uses = envNameUses(graph);
const files = (name: string) => [...(uses.get(name)?.files ?? [])].map((f) => f.replace(/^local\/harbor\//, "")).sort();
check(same(files("TALLYHO_API_KEY"), ["apps/gateway/Dockerfile", "apps/jobs/src/env.ts", "apps/jobs/src/send.ts", "apps/portal/.env.example", "charts/harbor/templates/gateway.yaml", "charts/harbor/values.yaml"]),
  `the key's files: the Dockerfile, the chart's values.yaml and its template, the env schema file, the file that reads it, and the example env file (${files("TALLYHO_API_KEY").length})`);
const node = (id: string) => graph.nodes.find((n) => n.id === id);
const jobs = node("svc:local/harbor:apps/jobs");
check(same(jobs?.envNames, ["DIGEST_BATCH_SIZE", "JOBS_QUEUE_URL", "RESEND_API_KEY", "TALLYHO_API_KEY"]), `jobs: the names src/env.ts declares and the one send.ts reads directly, and not one in a comment (${jobs?.envNames})`);
check(same(jobs?.envFiles?.RESEND_API_KEY, ["apps/jobs/src/env.ts", "apps/jobs/src/send.ts"]), "each name keeps the files it came from");
check(same(node("svc:local/harbor:apps/gateway")?.envNames, ["BUILD_REVISION", "GATEWAY_PORT", "TALLYHO_API_KEY"]), "gateway: its Dockerfile's ARG and ENV names");
check(same(node("repo:local/harbor")?.envNames, ["GATEWAY_PORT", "HARBOR_NOTES_URL", "HARBOR_REGION", "TALLYHO_API_KEY"]),
  `the chart is no app's: its names are the repo's, from env positions only (${node("repo:local/harbor")?.envNames})`);
const everything = JSON.stringify(graph);
check(!/ONLY_IN_ENV_TEST|HARBOR_COMMENT_ONLY|SCRIPT_ONLY_KEY|PULL_POLICY_NOT_ENV|DIGEST_HOUR_OLD/.test(everything),
  "nothing from the committed .env.test, a comment, a script kept in the chart, or a values key that isn't a variable");
check(!everything.includes("eu-west") && !everything.includes("harbor.example/notes") && !everything.includes("http://localhost:6000") && !/"test"/.test(JSON.stringify(graph.nodes.map((n) => n.envFiles))),
  "and never a value: not a chart's, a default's or an env file's");
check(graph.nodes.some((n) => n.id === "tool:resend") && graph.edges.some((e) => e.source === "svc:local/harbor:apps/jobs" && e.target === "tool:resend"), "jobs uses Resend on the graph");
const tallyhoNode = node("unknown:tallyho");
check(same(tallyhoNode?.evidence.map((e) => e.path).sort(), ["apps/gateway/Dockerfile", "apps/jobs/src/env.ts", "apps/jobs/src/send.ts", "apps/portal/.env.example", "charts/harbor/templates/gateway.yaml", "charts/harbor/values.yaml"])
  && same(graph.edges.filter((e) => e.target === "unknown:tallyho").map((e) => e.source).sort(), ["repo:local/harbor", "svc:local/harbor:apps/gateway", "svc:local/harbor:apps/jobs", "svc:local/harbor:apps/portal"]),
  "the service Xerg doesn't recognize is on the graph because portal's example env file names its key; the Dockerfile, the code and the chart that name the key link gateway, jobs and the repo to it");

// ---- 3. What an answer says first ----

const meta = graph.repos[0];
check(same(Object.entries(meta.namesFrom ?? {}).sort(), [["Dockerfiles", 1], ["Kubernetes and Helm files", 2], ["env schema files", 1], ["example env files", 1], ["source files", 2]]),
  `the scan records which kinds of file names came from, and how many files of each (${Object.entries(meta.namesFrom ?? {}).map(([k, v]) => `${k} ${v}`).join(", ")})`);
check(meta.envFilesNotRead === 1 && meta.sourceFilesRead === 5 && meta.sourceFiles === 5, `and that one committed env file wasn't read, with ${meta.sourceFilesRead} of ${meta.sourceFiles} source files read`);
const basis = answerBasis(graph);
check(basis.namesTakenFrom === "example env files (1), env schema files (1), source files (2), Dockerfiles (1), Kubernetes and Helm files (2)" && basis.sourceFilesRead === "5 of 5", `basis: ${basis.namesTakenFrom}; ${basis.sourceFilesRead}`);
check(/^Yes\. 1 committed env file that isn't an example was not read \(Xerg never reads them\)\./.test(basis.canBeIncomplete), "a repo with committed env files that aren't examples says so, and that the list can be incomplete");

const ctx: AgentContext = { workspace: { id: "t", name: "t" }, graph, updatedAt: null, updatedBy: null, connections: [], snapshotBefore: async () => null, historyStart: async () => null };
const call = async (name: string, input: Record<string, unknown>) => (await runTool(ctx, name, input)).result as Record<string, unknown>;

async function answers() {
  const used = await call("where_used", { name: "TALLYHO_API_KEY" });
  check(same(Object.keys(used), ["basis", "total", "results", "note"]) && same(used.basis, basis), "where_used: what it rests on first, then the count, then the list");
  const result = (used.results as { variable: string; usedBy: { name: string; kind: string }[]; belongsTo: string[] }[])[0];
  check(same(result.usedBy.filter((u) => u.kind === "app").map((u) => u.name).sort(), ["gateway", "jobs", "portal"]) && same(result.belongsTo, ["Tallyho"]), "where_used names the three apps, and whose key it is");
  const impact = await call("impact", { node: "unknown:tallyho" });
  check(Object.keys(impact)[0] === "basis" && same((impact.results as { name: string; hops: number }[]).filter((r) => r.hops === 1).map((r) => r.name).sort(), ["gateway", "harbor", "jobs", "portal"]),
    "impact: the same first, then the three apps that name the unrecognized service's key, and the repo, whose chart names it");
  const details = await call("get_node", { node: "unknown:tallyho" });
  const retire = await call("retirement_assessment", { node: "unknown:tallyho" });
  check(Object.keys(details)[0] === "basis" && Object.keys(retire)[0] === "basis", "get_node and retirement_assessment start with it too");

  // Graphs from before this, and ones read in part, say what that means for a list.
  const older: Graph = { ...graph, repos: [{ ...meta, namesFrom: undefined, envFilesNotRead: undefined, sourceFilesRead: undefined }] };
  const was = answerBasis(older);
  check(/^Yes\. This repo was last scanned before Xerg took names from source files and deploy files/.test(was.canBeIncomplete) && /scan again/.test(was.canBeIncomplete), "a graph scanned before this says its names are from example env files and CI only, and to scan again");
  const part = answerBasis({ ...graph, repos: [{ ...meta, sourceFiles: 2540, sourceFilesRead: 321, envFilesNotRead: undefined }] });
  check(part.sourceFilesRead === "321 of 2,540" && /^Yes\. 321 of 2,540 source files were read, so a variable or service used only in a file that wasn't read is missing\./.test(part.canBeIncomplete), "a repo read in part says how many source files were read, of how many");
  const off = answerBasis({ ...graph, repos: [{ ...meta, sourceSkipped: true, sourceFilesRead: 0, envFilesNotRead: undefined }] });
  check(/source reading is off for 1 repo/i.test(off.canBeIncomplete) && off.sourceFilesRead === "0 of 5", "source reading turned off says so");
  const charts = answerBasis({ ...graph, repos: [{ ...meta, chartFilesLeftOut: 11, envFilesNotRead: undefined }] });
  check(charts.canBeIncomplete.includes(`11 Helm chart files were left out (Xerg reads ${MAX_CHART_FILES} per chart and ${MAX_CHART_FILES_PER_REPO} per repo`), "chart files left out are said too");
  const whole = answerBasis({ ...graph, repos: [{ ...meta, envFilesNotRead: undefined }] });
  check(/^Unlikely from what is in the repos: every source file Xerg could read was read\./.test(whole.canBeIncomplete) && /outside the repos/.test(whole.canBeIncomplete), "a repo read in full says a miss is unlikely, and what never shows");
}

// ---- 4. Where names are taken from, and where they never are ----

check(same(envReads("a.ts", 'const a = process.env.ONE_KEY; // process.env.IN_COMMENT\nconst { TWO_KEY, THREE_KEY: three, FOUR_KEY = "d" } = process.env;\nimport.meta.env.VITE_FIVE; Deno.env.get("SIX_KEY"); process.env["SEVEN_KEY"]; env().EIGHT_KEY; c.env.NINE_KV; process.env.NODE_ENV; process.env.PATH;'),
  ["ONE_KEY", "VITE_FIVE", "EIGHT_KEY", "NINE_KV", "SEVEN_KEY", "SIX_KEY", "TWO_KEY", "THREE_KEY", "FOUR_KEY"]), "JavaScript and TypeScript: process.env, import.meta.env, env objects, brackets and destructuring; not comments or the system's own names");
check(same(envReads("a.py", 'A = os.environ["PY_ONE"]\nB = os.environ.get("PY_TWO", "x")\nC = os.getenv("PY_THREE")  # os.getenv("PY_COMMENT")\nD = env.str("PY_FOUR")'), ["PY_ONE", "PY_TWO", "PY_THREE", "PY_FOUR"]), "Python: os.environ, os.getenv and django-environ");
check(same(envReads("a.go", 'x := os.Getenv("GO_ONE")\ny, ok := os.LookupEnv("GO_TWO")\ntype C struct { Port string `env:"GO_PORT,required"` }'), ["GO_ONE", "GO_TWO", "GO_PORT"]), "Go: os.Getenv, os.LookupEnv and env struct tags");
check(same(envReads("a.rb", 'a = ENV["RB_ONE"]\nb = ENV.fetch("RB_TWO", nil)'), ["RB_ONE", "RB_TWO"]) && !envReads("a.java", 'System.getenv("JAVA_ONE")').length, "Ruby: ENV; a language the scanner doesn't read gives none");
check(same(envSchemaNames("src/env.ts", 'export const env = createEnv({ server: {\n  DATABASE_URL: z.string().url(),\n  "QUOTED_KEY": z.string(),\n  // OLD_KEY: z.string(),\n}, runtimeEnv: { DATABASE_URL: process.env.DATABASE_URL } });'), ["DATABASE_URL", "QUOTED_KEY"]), "an env schema file: the keys it declares, quoted or not, and not commented ones");
check(isEnvSchema("apps/jobs/src/env.ts") && isEnvSchema("env.mjs") && isEnvSchema("src/env/server.ts") && !isEnvSchema("src/environment.ts") && !isEnvSchema("tests/env.ts") && !isEnvSchema("src/env.test.ts"), "env schema files are src/env.ts, env.mjs, env/server.ts and the like, outside skipped folders");
check(same(dockerfileEnvNames('FROM node:22\nARG NPM_TOKEN\nARG VERSION=1.0 COMMIT\nENV LEGACY_FORM some value here\nENV A_KEY="has spaces = and equals" \\\n    B_KEY=plain \\\n    PATH=/x:$PATH\nRUN echo ENV NOT_AN_INSTRUCTION=1'),
  ["NPM_TOKEN", "VERSION", "COMMIT", "LEGACY_FORM", "A_KEY", "B_KEY"]), "a Dockerfile: ARG and ENV names across continued lines, never a value or a RUN line");
check(same(composeEnvNames('services:\n  api:\n    environment:\n      - LIST_ONE=1\n      - LIST_TWO\n      - "QUOTED_THREE=x"\n    ports: ["1:1"]\n  web:\n    environment:\n      KEYED_ONE: ${HOST_VALUE}\n      KEYED_TWO:\n    image: x\n  w:\n    environment: { INLINE_ONE: 1, INLINE_TWO: 2 }\n  z:\n    environment:\n    - SAME_INDENT=1\n    image: y'),
  ["LIST_ONE", "LIST_TWO", "QUOTED_THREE", "KEYED_ONE", "KEYED_TWO", "INLINE_ONE", "INLINE_TWO", "SAME_INDENT"]), 'a Compose file: its "environment" entries, as a list, as keys or inline, and nothing outside them');
const manifest = `kind: Deployment\nmetadata:\n  labels: { APP_LABEL: x }\nspec:\n  template:\n    spec:\n      containers:\n        - name: api\n          # - name: COMMENTED_OUT\n          env:\n            - name: PLAIN_ONE\n              value: "NOT_A_NAME"\n            - name: FROM_SECRET\n              valueFrom:\n                secretKeyRef:\n                  name: api-secrets\n                  key: SECRET_KEY_NAME\n            - name: FROM_CONFIG\n              valueFrom: { configMapKeyRef: { name: cm, key: CONFIG_KEY_NAME } }\n            {{- range $k, $v := .Values.env }}\n            - name: {{ $k }}\n            {{- end }}\n          envFrom:\n            - secretRef:\n                name: api-secrets\n          resources:\n            limits:\n              MEMORY_NOT_ENV: 1\n---\nkind: Secret\nstringData:\n  STRING_DATA_KEY: "v"\ndata:\n  DATA_KEY: dg==\n  lower.key: dg==\n---\nkind: ConfigMap\ndata:\n  CM_KEY: "1"\n  script.py: |\n    secret = {"data": {"INSIDE_SCRIPT_KEY": enc}}\n    os.environ["INSIDE_SCRIPT_READ"]\n  AFTER_SCRIPT_KEY: "2"\n---\nkind: Service\ndata:\n  NOT_A_CONFIGMAP_KEY: x\n`;
check(same(kubernetesEnvNames(manifest), ["PLAIN_ONE", "FROM_SECRET", "SECRET_KEY_NAME", "FROM_CONFIG", "CONFIG_KEY_NAME", "STRING_DATA_KEY", "DATA_KEY", "CM_KEY", "AFTER_SCRIPT_KEY"]),
  "Kubernetes and Helm YAML: env entries, secret and config key references, and the keys envFrom hands over; not a label, a limit, a comment, a template action, a value or a script's text");
check(same(kubernetesEnvNames("image:\n  UPPER_NOT_ENV: x\nenv:\n  KEYED_ONE: \"1\"\n  nested:\n    DEEPER_NOT_DIRECT: x\nweb:\n  extraEnvVars:\n  - name: SAME_INDENT_LIST\n    value: y\nworker:\n  env: { INLINE_A: 1 }\n  extraEnv: [{ name: FLOW_LIST_A, value: x }]\nsecrets:\n  API_TOKEN_NOT_ENV: x\n"),
  ["KEYED_ONE", "SAME_INDENT_LIST", "INLINE_A", "FLOW_LIST_A"]), "a values.yaml: only names under env keys, not every capitalised key");

// ---- 5. Which files are read: a chart's own, within limits, and never a real env file ----

const e = (path: string, size = 10) => ({ path, size });
const chosen = selectFiles([e("charts/app/Chart.yaml"), e("charts/app/values.yaml"), e("charts/app/templates/deploy.yaml"), e("charts/app/templates/_helpers.tpl"), e("charts/app/templates/NOTES.txt"), e("charts/app/templates/sub/deeper.yaml"),
  e("other/values.yaml"), e("other/templates/deploy.yaml"), e("templates/email.yaml"), e("apps/x/.env"), e("apps/x/.env.test"), e("apps/x/.env.production.local"), e("apps/x/.env.example"), e("package.json")]);
check(same(chosen.config, ["package.json", "apps/x/.env.example", "charts/app/Chart.yaml", "charts/app/values.yaml", "charts/app/templates/deploy.yaml"]) && chosen.chartFilesLeftOut === 0,
  "a chart's values.yaml and the YAML directly in its templates/ are read; templates/ elsewhere, a values.yaml with no Chart.yaml beside it, and real env files are not");
check(isRealEnvFile("apps/x/.env") && isRealEnvFile("apps/x/.env.test") && isRealEnvFile(".dev.vars") && !isRealEnvFile("apps/x/.env.example") && !isRealEnvFile("node_modules/x/.env"), "a committed env file that isn't an example is told from its name alone");
const big = [e("charts/big/Chart.yaml"), e("charts/big/values.yaml"), ...Array.from({ length: 30 }, (_, i) => e(`charts/big/templates/t${String(i).padStart(2, "0")}.yaml`))];
const one = selectFiles(big);
check(one.config.length === 1 + MAX_CHART_FILES && one.config.includes("charts/big/values.yaml") && one.chartFilesLeftOut === 11, `a chart gives at most ${MAX_CHART_FILES} files, its values.yaml first; the rest are counted as left out (${one.chartFilesLeftOut})`);
const many = Array.from({ length: 12 }, (_, c) => [e(`charts/c${c}/Chart.yaml`), e(`charts/c${c}/values.yaml`), ...Array.from({ length: 15 }, (_, i) => e(`charts/c${c}/templates/t${i}.yaml`))]).flat();
const lots = selectFiles(many);
const chartFiles = lots.config.filter((p) => !p.endsWith("Chart.yaml"));
check(chartFiles.length === MAX_CHART_FILES_PER_REPO && chartFiles.filter((p) => p.endsWith("values.yaml")).length === 12 && lots.chartFilesLeftOut === 12 * 16 - MAX_CHART_FILES_PER_REPO && lots.config.length < MAX_FILES,
  `many charts give at most ${MAX_CHART_FILES_PER_REPO} files in all, every values.yaml before any template, so charts can't use up the ${MAX_FILES} config files (${lots.chartFilesLeftOut} left out)`);
const full = selectFiles([...Array.from({ length: MAX_FILES }, (_, i) => e(`p${i}/package.json`)), e("deep/er/chart/Chart.yaml"), e("deep/er/chart/values.yaml"), e("deep/er/chart/templates/a.yaml")]);
check(full.config.length === MAX_FILES && full.truncated && full.chartFilesLeftOut === 2, "chart files count toward the config-file cap: past it they are left out, and counted");
const schemas = selectFiles([...Array.from({ length: 400 }, (_, i) => e(`src/stripe/file${i}.ts`)), e("apps/a/src/env.ts"), e("apps/b/env.mjs")]);
check(schemas.source.length === 302 && schemas.source[0] === "apps/b/env.mjs" && schemas.source[1] === "apps/a/src/env.ts" && schemas.sourceTotal === 402, "env schema files are read whatever the source-file cap, before the files it picks");
check(!selectFiles([e("apps/a/src/env.ts"), e("package.json")], { source: false }).source.length, "and not at all with source reading off");

// ---- 6. A checkout with a real env file: counted, never opened ----

const work = mkdtempSync(join(tmpdir(), "xerg-env-names-"));
cpSync(FIXTURE, join(work, "harbor"), { recursive: true });
writeFileSync(join(work, "harbor/apps/portal/.env"), "PORTAL_REAL_SECRET=do-not-read-this-value\n");
const local = scanCheckout(join(work, "harbor"));
rmSync(work, { recursive: true, force: true });
check(local.graph.repos[0].envFilesNotRead === 2 && !JSON.stringify(local.graph).includes("PORTAL_REAL_SECRET") && !JSON.stringify(local.graph).includes("do-not-read"), "a real .env beside the example is counted with the other and not read: no name and no value from it");

// ---- 7. The local server: only what a graph on one machine can answer ----

check(same([...LOCAL_TOOLS], ["overview", "search", "get_node", "impact", "owners", "what_changed", "where_used", "node_history", "change_reports", "retirement_assessment"]) && same(localTools(false), [...LOCAL_TOOLS]),
  "the local server offers ten tools for a plain graph: no documentation_context, verify_operation or production_context");
check(same(localTools(true), [...LOCAL_TOOLS, "production_context"]) && toolList(localTools(true)).length === 11 && toolList().length === 13, "production_context is offered with imported observations; the hosted server still has all 13");
check(!/production_context|documentation_context|verify_operation/.test(localMcpInstructions(false)) && /production_context lists them/.test(localMcpInstructions(true)) && !/documentation_context|verify_operation/.test(localMcpInstructions(true)),
  "its instructions name production_context only when it is offered");
check(/starts with basis/.test(localMcpInstructions(false)), "and say that an answer starts with what it rests on");

// ---- 8. Unrecognized services: added only by the files that named them before, linked from any ----

// A made-up repo that names a key of a service Xerg doesn't know in every kind of file names come from.
const shopMeta = { fullName: "acme/shop", defaultBranch: "main", url: "", private: true, filesScanned: 0, truncated: false };
const shopFiles = [
  { path: "apps/api/package.json", content: '{"name":"api","scripts":{"start":"node src/index.js"}}' },
  { path: "apps/jobs/package.json", content: '{"name":"jobs","scripts":{"start":"node src/run.js"}}' },
  // A deploy file that names Pinebox's key, read before turbo.json, the file that adds Pinebox.
  { path: "apps/jobs/Dockerfile", content: "FROM node:22\nARG PINEBOX_API_KEY\n" },
  // Where an unrecognized service came from before names were taken from code and deploy files.
  { path: "apps/api/.env.example", content: "LEDGERLY_API_KEY=\n" },
  { path: "turbo.json", content: '{"globalEnv":["PINEBOX_API_KEY"]}' },
  { path: ".github/workflows/deploy.yml", content: "env:\n  TOKEN: ${{ secrets.CRATEWORKS_TOKEN }}\n" },
  { path: "apps/edge/wrangler.toml", content: 'name = "edge"\n[vars]\nQUILLFORM_API_KEY = ""\n' },
  // The files names are also taken from now.
  { path: "apps/api/src/env.ts", content: "export const env = createEnv({ server: {\n  NIMBLEPAY_API_KEY: z.string(),\n  RESEND_API_KEY: z.string(),\n} });" },
  { path: "apps/api/src/pay.ts", content: "const key = process.env.OTTERMAIL_SECRET_KEY;\nconst hook = process.env.OTTERMAIL_WEBHOOK_SECRET;\nconst slack = process.env.SLACK_SIGNING_SECRET;\n" },
  { path: "apps/api/Dockerfile", content: "FROM node:22\nARG FERNBANK_TOKEN\n" },
  { path: "docker-compose.yml", content: "services:\n  api:\n    environment:\n      - GLASSWING_API_KEY=\n" },
  { path: "k8s/api.yaml", content: "kind: Deployment\nspec:\n  template:\n    spec:\n      containers:\n        - name: api\n          env:\n            - name: HOLLOWAY_API_KEY\n" },
  // An app that declares, in code, the key an example env file already names, and that service's signing secret.
  { path: "apps/jobs/src/env.ts", content: "export const env = createEnv({ server: {\n  LEDGERLY_API_KEY: z.string(),\n  LEDGERLY_WEBHOOK_SECRET: z.string(),\n} });" },
];
const shop = scanRepo(shopMeta, shopFiles);
const shopNode = (id: string) => shop.nodes.find((n) => n.id === id);
const unrecognized = shop.nodes.filter((n) => n.status === "unrecognized").map((n) => n.id).sort();
check(same(unrecognized, ["unknown:crateworks", "unknown:ledgerly", "unknown:pinebox", "unknown:quillform"]),
  `a key of a service Xerg doesn't know adds an unrecognized node from an example env file, a CI workflow, turbo.json and a Wrangler config, and from nowhere else: not an env schema file, a read in code, a Dockerfile, a Compose file or a Kubernetes manifest (${unrecognized})`);
const shopUses = envNameUses(shop);
const usedBy = (name: string) => [...(shopUses.get(name)?.usedBy.values() ?? [])].map((n) => n.label).sort();
check(same(shopNode("svc:acme/shop:apps/api")?.envNames, ["FERNBANK_TOKEN", "LEDGERLY_API_KEY", "NIMBLEPAY_API_KEY", "OTTERMAIL_SECRET_KEY", "OTTERMAIL_WEBHOOK_SECRET", "RESEND_API_KEY", "SLACK_SIGNING_SECRET"])
  && same(usedBy("NIMBLEPAY_API_KEY"), ["api"]) && same(usedBy("GLASSWING_API_KEY"), ["shop"]) && same(usedBy("HOLLOWAY_API_KEY"), ["shop"])
  && same([...(shopUses.get("FERNBANK_TOKEN")?.files ?? [])], ["acme/shop/apps/api/Dockerfile"]) && !shopUses.get("NIMBLEPAY_API_KEY")?.services.size,
  "those names are still listed on their app or repo, so where_used finds them: with their files, and no service to belong to");
const toOrFrom = (id: string) => shop.edges.filter((e) => e.target === id || e.source === id).map((e) => e.id).sort();
const paths = (id: string) => [...new Set(shopNode(id)?.evidence.map((e) => e.path))].sort();
check(shop.edges.some((e) => e.id === "svc:acme/shop:apps/api|uses|tool:resend") && shop.edges.some((e) => e.id === "tool:slack|sends-webhooks-to|svc:acme/shop:apps/api"),
  "a name Xerg recognizes still links its app to the service, and a recognized signing secret still marks a webhook");
check(same(toOrFrom("unknown:ledgerly"), ["svc:acme/shop:apps/api|uses|unknown:ledgerly", "svc:acme/shop:apps/jobs|uses|unknown:ledgerly", "unknown:ledgerly|sends-webhooks-to|svc:acme/shop:apps/jobs"])
  && same(paths("unknown:ledgerly"), ["apps/api/.env.example", "apps/jobs/src/env.ts"]) && same(usedBy("LEDGERLY_API_KEY"), ["api", "jobs"])
  && same(shop.edges.find((e) => e.id === "svc:acme/shop:apps/jobs|uses|unknown:ledgerly")?.evidence?.map((e) => `${e.path} ${e.detail}`)[0], "apps/jobs/src/env.ts LEDGERLY_API_KEY"),
  "a name read in code links its app to an unrecognized node the graph already has: jobs, which declares in src/env.ts the key api's example env file names, is linked to Ledgerly, with that file as where it was found");
check(same(toOrFrom("unknown:pinebox"), ["repo:acme/shop|uses|unknown:pinebox", "svc:acme/shop:apps/jobs|uses|unknown:pinebox"]) && same(paths("unknown:pinebox"), ["apps/jobs/Dockerfile", "turbo.json"]),
  "so does a name in a deploy file, whichever file is read first: jobs' Dockerfile comes before the turbo.json that adds Pinebox");
check(same(shop.edges.filter((e) => e.kind === "sends-webhooks-to" && e.source.startsWith("unknown:")).map((e) => e.id), ["unknown:ledgerly|sends-webhooks-to|svc:acme/shop:apps/jobs"]),
  "a signing secret read in code marks a webhook from an unrecognized service only when the graph already has it: Ledgerly's, not Ottermail's");
const backwards = scanRepo(shopMeta, [...shopFiles].reverse());
const unknownLinks = (g: Graph) => g.edges.filter((e) => e.source.startsWith("unknown:") || e.target.startsWith("unknown:")).map((e) => e.id).sort();
check(same(backwards.nodes.filter((n) => n.status === "unrecognized").map((n) => n.id).sort(), unrecognized) && same(unknownLinks(backwards), unknownLinks(shop)),
  "the same files read in the opposite order give the same unrecognized nodes and the same links to them");

void answers().then(() => {
  console.log(`${pass} passed, ${fail} failed`);
  if (fail) process.exit(1);
});
