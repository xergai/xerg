import type { Category, LinkKind, Evidence, EvidenceKind, Graph, GraphLink, GraphNode, NameSource, RepoFile, RepoMeta } from "../graph/types";
import {
  TOOLS,
  TOOLS_BY_ID,
  matchesPackage,
  normalizeEnvName,
  titleCase,
  toolsForEnvName,
  unrecognizedServiceFromEnv,
  type ToolSignature,
} from "./catalog";
import {
  detectGoFramework,
  detectJsFramework,
  detectPyFramework,
  matchesImage,
  parseComposeImages,
  parseDrizzleDialect,
  parseEnvNames,
  parseGemfile,
  parseGoMod,
  parsePackageJson,
  parseAppJson,
  parsePrismaProvider,
  parsePyproject,
  parseRequirements,
  parseTerraform,
  parseWrangler,
  type WranglerInfo,
  parseTurboEnv,
  parseWorkflow,
  parseGitlabCi,
  parseBitbucketPipelines,
  type PipelineInfo,
  unique,
  type Dep,
  type TfResource,
} from "./parsers";
import { basename, chartDirOf, dirname, isDocsConfig, isEnvExample, isEnvSchema, isRealEnvFile, isSourceFile } from "./paths";
import { composeEnvNames, dockerfileEnvNames, envReads, envSchemaNames, kubernetesEnvNames } from "./env-reads";
import { scanSource, selfNames, type LocalNames } from "./source";
import { codeownersPaths, defaultOwners, parseCodeowners } from "../agent/codeowners";
import { hostLabel, repoShortName } from "./repo-id";
import { NOTABLE_RESOURCES, engineToolId, moduleLabel } from "./terraform-types";
import { isWebhookSecret, webhookRoute } from "./webhooks";
import { scanMcp } from "./mcp";
import {scanInstructions} from "./instructions";
import {scanAzureGateway} from "./azure-gateway";

interface ServiceRoot {
  dir: string;
  name: string;
  framework?: string;
  language?: string;
  containerized: boolean;
}

interface ToolHit {
  evidence: Evidence[];
  owners: Map<string, Set<LinkKind>>;
}

const NON_SERVICE_DIRS = new Set([
  "docker",
  ".docker",
  "deploy",
  "deployment",
  "deployments",
  "infra",
  "infrastructure",
  "ops",
  ".ops",
  "scripts",
  "tools",
  "ci",
  ".github",
  "terraform",
  "k8s",
  "kubernetes",
  "helm",
  "charts",
  "devops",
  ".ci",
  "hack",
  "dev",
  "development",
  "local",
]);

/** Monorepo folders that hold shared libraries rather than apps. */
const LIBRARY_DIR = /^(packages|libs?|shared|modules|internal|pkg)(\/|$)/;

const DB_TOOL_IDS = new Set(["postgres", "mysql", "supabase", "neon", "planetscale", "mongodb", "turso", "firebase"]);

const LINK_PRIORITY: LinkKind[] = ["deploys-to", "stores-data-in", "built-by", "runs-on", "hosts", "calls", "uses", "references"];

/** Source evidence kept per tool and repo: enough to say where it's used, without bloating the graph. */
const MAX_SOURCE_EVIDENCE = 20;
/** Evidence kept per webhook (one service calling into one app). */
const MAX_WEBHOOK_EVIDENCE = 5;
/** Files kept for one env name of one app: enough to say where it's read, without bloating the graph. */
const MAX_ENV_FILES = 40;
/**
 * The files whose names may add a service Xerg doesn't recognize: the ones names came from before
 * code and deploy files were read for them (env-reads.ts). In code and deploy files a key-shaped
 * name is as often the app's own (HEADER_TOKEN, SOURCE_TOKEN), so there it is listed on its app
 * and links to a service the catalog knows, or to an unrecognized one these files already added.
 * It never adds one.
 */
const UNRECOGNIZED_FROM: ReadonlySet<NameSource> = new Set<NameSource>(["example env files", "CI workflows", "build and deploy configs"]);
/** An API address for one of these in the code means it's called, not deployed to. */


function linkKindFor(tool: ToolSignature, deploy: boolean): LinkKind {
  switch (tool.category) {
    case "ci":
      return "built-by";
    case "hosting":
      return deploy ? "deploys-to" : "uses";
    case "database":
    case "storage":
      return "stores-data-in";
    case "infra":
      return tool.id === "kubernetes" ? "deploys-to" : "uses";
    case "cloud":
      return deploy ? "deploys-to" : "uses";
    default:
      return "uses";
  }
}

function stripScope(name: string | undefined): string | undefined {
  if (!name) return undefined;
  return name.startsWith("@") ? name.split("/")[1] : name;
}

/** CI files belong to the whole repo, not the app whose folder they sit in. */
const isCiFile = (path: string) =>
  /^\.(github|circleci|gitlab)\//.test(path) || /^(\.gitlab-ci|bitbucket-pipelines)\.ya?ml$/.test(path);

/** A GitLab CI file: .gitlab-ci.yml, a *.gitlab-ci.yml it includes, or YAML under .gitlab/. */
const isGitlabCi = (path: string) => /(^|\/|\.)gitlab-ci\.ya?ml$/.test(path) || /^\.gitlab\/.+\.ya?ml$/.test(path);

/**
 * One repo's graph from the files read. `paths` is every file in the repo (names only): webhook
 * routes are found from their paths, without reading them.
 */
export function scanRepo(
  meta: RepoMeta,
  files: RepoFile[],
  opts: { generatedAt?: string; paths?: readonly string[] } = {},
): Graph {
  const { generatedAt, paths = [] } = opts;
  const repo = meta.fullName;
  const repoId = `repo:${repo}`;
  const shortName = repoShortName(repo);

  // ---- 1. Find the deployable units (services) inside the repo ----
  const services = new Map<string, ServiceRoot>();
  const upsert = (dir: string, patch: Partial<ServiceRoot>) => {
    const existing = services.get(dir);
    const name = patch.name ?? existing?.name ?? (basename(dir) || shortName);
    services.set(dir, {
      dir,
      name,
      framework: existing?.framework ?? patch.framework,
      language: existing?.language ?? patch.language,
      containerized: Boolean(existing?.containerized || patch.containerized),
    });
  };

  const dockerDirs: string[] = [];
  const workerDirs: { dir: string; name?: string }[] = [];
  const rootFiles = new Set(files.filter((f) => !f.path.includes("/")).map((f) => f.path));
  const monorepoRoot = ["pnpm-workspace.yaml", "turbo.json", "lerna.json", "nx.json"].some((n) => rootFiles.has(n));
  const inHelperDir = (dir: string) => dir.split("/").some((seg) => NON_SERVICE_DIRS.has(seg.toLowerCase()));
  for (const f of files) {
    const name = basename(f.path);
    const dir = dirname(f.path);
    if (inHelperDir(dir) && !/^Dockerfile|\.Dockerfile$/.test(name)) continue;
    if (name === "package.json") {
      const pkg = parsePackageJson(f.content);
      if (!pkg) continue;
      const framework = detectJsFramework(pkg.deps);
      if (!framework && (pkg.hasWorkspaces || (dir === "" && monorepoRoot))) continue; // monorepo root, not an app
      if (!framework && LIBRARY_DIR.test(dir)) continue; // shared packages, not deployable apps
      if (pkg.hasBin && !framework) continue; // command-line tools are not hosted applications
      const runnable = Boolean(framework) || ["start", "dev", "serve"].some((s) => s in pkg.scripts);
      if (!runnable) continue;
      upsert(dir, { name: stripScope(pkg.name) ?? (basename(dir) || shortName), framework, language: "JavaScript" });
    } else if (isDocsConfig(f.path) && isMintlifyConfig(f.content)) {
      upsert(dir, { framework: "Mintlify", name: basename(dir) || shortName });
    } else if (name === "vercel.json" && paths.includes(dir ? `${dir}/index.html` : "index.html")) {
      upsert(dir, { framework: "Static site", name: basename(dir) || shortName });
    } else if (name === "pyproject.toml" || name === "requirements.txt" || name === "Pipfile") {
      const deps = name === "pyproject.toml" ? parsePyproject(f.content).deps : parseRequirements(f.content);
      const framework = detectPyFramework(deps);
      if (framework || dir === "") upsert(dir, { framework, language: "Python" });
    } else if (name === "go.mod") {
      if (LIBRARY_DIR.test(dir)) continue;
      const mod = parseGoMod(f.content);
      upsert(dir, {
        name: mod.module?.split("/").pop() ?? (basename(dir) || shortName),
        framework: detectGoFramework(mod.deps),
        language: "Go",
      });
    } else if (name === "Gemfile") {
      const gems = parseGemfile(f.content).map((g) => g.name);
      const framework = gems.includes("rails") ? "Rails" : gems.includes("sinatra") ? "Sinatra" : undefined;
      if (framework || dir === "") upsert(dir, { framework, language: "Ruby" });
    } else if (/^Dockerfile(\.[\w-]+)?$/.test(name) || name.endsWith(".Dockerfile")) {
      dockerDirs.push(dir);
    } else if (/^wrangler\.(toml|json|jsonc)$/.test(name) && !LIBRARY_DIR.test(dir)) {
      workerDirs.push({ dir, name: parseWrangler(f.content, !name.endsWith(".toml"))[0]?.name });
    }
  }
  // A Worker's folder is an app even without a runnable package.json; its own manifest, when it
  // has one, names it.
  for (const { dir, name } of workerDirs) {
    if (!services.has(dir)) upsert(dir, { name: name ?? (basename(dir) || shortName), framework: "Cloudflare Worker", language: "JavaScript" });
  }
  // A Dockerfile marks its service as containerized. A Dockerfile in a helper
  // folder like docker/ belongs to the nearest service above it.
  let repoContainerized = false;
  for (const dir of dockerDirs) {
    if (services.has(dir)) {
      upsert(dir, { containerized: true });
      continue;
    }
    const parent = nearestServiceDir(dir);
    if (parent !== undefined) {
      upsert(parent, { containerized: true });
    } else if (dir !== "" && !inHelperDir(dir) && !LIBRARY_DIR.test(dir)) {
      upsert(dir, { containerized: true });
    } else {
      repoContainerized = true;
    }
  }

  function nearestServiceDir(path: string): string | undefined {
    let best: string | undefined;
    for (const dir of services.keys()) {
      if (dir === "" || path === dir || path.startsWith(dir + "/")) {
        if (best === undefined || dir.length > best.length) best = dir;
      }
    }
    return best;
  }

  // A repo that is a single app at its root is drawn as one node, not repo + service.
  const collapsed = services.size === 1 && services.has("");
  const serviceId = (dir: string) => `svc:${repo}:${dir || "."}`;
  const ownerFor = (path: string): string => {
    if (collapsed) return repoId;
    const dir = nearestServiceDir(path);
    return dir === undefined ? repoId : serviceId(dir);
  };

  // ---- 2. Collect evidence for external tools ----
  const hits = new Map<string, ToolHit>(); // keyed by node id
  const envByOwner = new Map<string, Set<string>>();
  const pseudoNodes = new Map<string, { label: string; category: Category; status: GraphNode["status"] }>();

  const hit = (nodeId: string, owner: string | null, kind: LinkKind | null, ev: Evidence) => {
    let h = hits.get(nodeId);
    if (!h) {
      h = { evidence: [], owners: new Map() };
      hits.set(nodeId, h);
    }
    if (!h.evidence.some((e) => e.path === ev.path && e.detail === ev.detail)) h.evidence.push(ev);
    if (owner && kind) {
      const kinds = h.owners.get(owner) ?? new Set<LinkKind>();
      kinds.add(kind);
      h.owners.set(owner, kinds);
    }
  };
  const toolHit = (tool: ToolSignature, owner: string | null, ev: Evidence, deploy = false) =>
    hit(`tool:${tool.id}`, owner, owner ? (ev.kind === "env" && /(?:CLIENT_ID|CLIENT_SECRET)$/.test(ev.detail) ? "references" : linkKindFor(tool, deploy)) : null, ev.kind === "env" && /(?:CLIENT_ID|CLIENT_SECRET)$/.test(ev.detail) ? { ...ev, signal: "oauth-config" } : ev);
  // Webhooks: service node id -> app (or repo) it calls into -> where that was found.
  const webhooks = new Map<string, Map<string, Evidence[]>>();
  const webhook = (nodeId: string, owner: string, ev: Evidence) => {
    hit(nodeId, null, null, ev);
    const into = webhooks.get(nodeId) ?? new Map<string, Evidence[]>();
    const evs = into.get(owner) ?? [];
    if (evs.length < MAX_WEBHOOK_EVIDENCE && !evs.some((e) => e.path === ev.path && e.detail === ev.detail)) evs.push(ev);
    into.set(owner, evs);
    webhooks.set(nodeId, into);
  };

  const evidence = (path: string, kind: EvidenceKind, detail: string): Evidence => ({ repo, path, kind, detail });

  const handleDeps = (deps: Dep[], path: string, field: "npm" | "pypi" | "go" | "gems") => {
    const owner = ownerFor(path);
    for (const dep of deps) {
      for (const tool of TOOLS) {
        const patterns = tool[field];
        const matched =
          field === "go" ? Boolean(patterns?.some((p) => dep.name.startsWith(p))) : matchesPackage(dep.name, patterns);
        if (matched) toolHit(tool, owner, evidence(path, "dependency", dep.version ? `${dep.name} ${dep.version}` : dep.name));
      }
    }
  };

  // Names read in code and deploy files that look like an unrecognized service's key. Each links its
  // app to that service once every file is read, and only if a file in UNRECOGNIZED_FROM added it.
  const linksToUnrecognized: { id: string; link: () => void }[] = [];
  // Which kinds of file had names in them, and for each owner's names, the files they came from.
  const namesFrom = new Map<NameSource, Set<string>>();
  const envFilesByOwner = new Map<string, Map<string, Set<string>>>();
  const handleEnv = (names: string[], path: string, kind: EvidenceKind, owner: string, from: NameSource) => {
    if (!names.length) return;
    namesFrom.set(from, (namesFrom.get(from) ?? new Set<string>()).add(path));
    const set = envByOwner.get(owner) ?? new Set<string>();
    names.forEach((n) => set.add(n));
    envByOwner.set(owner, set);
    const filesOf = envFilesByOwner.get(owner) ?? new Map<string, Set<string>>();
    for (const n of names) filesOf.set(n, (filesOf.get(n) ?? new Set<string>()).add(path));
    envFilesByOwner.set(owner, filesOf);
    for (const name of names) {
      const norm = normalizeEnvName(name);
      const tools = toolsForEnvName(name);
      // A webhook's secret means the service calls in, not that the app calls it.
      const incoming = isWebhookSecret(name);
      if (tools.length) {
        for (const tool of tools) {
          if (incoming) webhook(`tool:${tool.id}`, owner, evidence(path, "webhook", name));
          else toolHit(tool, owner, evidence(path, kind, name));
        }
        continue;
      }
      if (/^(DATABASE|DB)_(URL|HOST|URI)$|^DATABASE_URL_/.test(norm)) {
        pseudoNodes.set("tool:database", { label: "SQL database", category: "database", status: "detected" });
        hit("tool:database", owner, "stores-data-in", evidence(path, kind, name));
        continue;
      }
      const unknown = unrecognizedServiceFromEnv(name);
      if (unknown && !TOOLS_BY_ID[unknown.toLowerCase()]) {
        const id = `unknown:${unknown.toLowerCase()}`;
        const link = () => (incoming ? webhook(id, owner, evidence(path, "webhook", name)) : hit(id, owner, "uses", evidence(path, kind, name)));
        if (UNRECOGNIZED_FROM.has(from)) {
          pseudoNodes.set(id, { label: titleCase(unknown), category: "unknown", status: "unrecognized" });
          link();
        } else linksToUnrecognized.push({ id, link });
      }
    }
  };

  const wranglers: { w: WranglerInfo; path: string }[] = [];
  /** A GitLab or Bitbucket pipeline: its pipes and deploy steps as deploys, its variable names as env names. */
  const pipeline = (p: PipelineInfo, path: string) => {
    for (const pipe of p.pipes)
      for (const tool of TOOLS) if (tool.pipes?.some((re) => re.test(pipe))) toolHit(tool, repoId, evidence(path, "workflow", pipe), true);
    for (const id of p.deployCommands) {
      const tool = TOOLS_BY_ID[id];
      const detail = id === "npm" ? "publishes packages to npm" : `deploy step (${tool?.label})`;
      if (tool) toolHit(tool, repoId, evidence(path, "workflow", detail), true);
    }
    handleEnv(p.vars, path, "workflow", repoId, "CI workflows");
  };
  const tfResources: { res: TfResource; path: string }[] = [];
  const tfModules: { name: string; source: string; path: string }[] = [];
  const tfProviders = new Map<string, string[]>(); // provider -> paths
  let tfBackend: string | undefined;
  let hasWorkflows = false;
  const ci = new Set<string>(); // CI systems besides GitHub Actions, as the repo's details name them
  // The folders of the Helm charts read: a values.yaml or a template is a chart's only inside one.
  const chartDirs = new Set(files.filter((f) => basename(f.path) === "Chart.yaml").map((f) => dirname(f.path)));

  for (const f of files) {
    const name = basename(f.path);
    const path = f.path;

    // File-presence signals (vercel.json, fly.toml, workflows, Helm charts...)
    for (const tool of TOOLS) {
      if (tool.files?.some((re) => re.test(path))) {
        const owner = isCiFile(path) ? repoId : ownerFor(path);
        toolHit(tool, owner, evidence(path, "config", name), true);
      }
    }

    // Mintlify docs: docs.json or mint.json, recognized by content (other tools use the same names).
    if (isDocsConfig(path) && isMintlifyConfig(f.content))
      toolHit(TOOLS_BY_ID.mintlify, ownerFor(path), evidence(path, "config", name));

    if (name === "package.json") {
      const pkg = parsePackageJson(f.content);
      if (pkg) handleDeps(pkg.deps, path, "npm");
    } else if (name === "app.json") {
      const app = parseAppJson(f.content);
      if (app.easUpdate) toolHit(TOOLS_BY_ID["eas-update"], ownerFor(path), evidence(path, "config", "Expo updates URL (EAS Update)"));
      if (app.heroku) toolHit(TOOLS_BY_ID.heroku, ownerFor(path), evidence(path, "config", "Heroku app configuration"), true);
    } else if (name === "requirements.txt" || /(^|\/)requirements\/[^/]+\.txt$/.test(path) || name === "Pipfile") {
      handleDeps(parseRequirements(name === "Pipfile" ? pipfilePackages(f.content) : f.content), path, "pypi");
    } else if (name === "pyproject.toml") {
      handleDeps(parsePyproject(f.content).deps, path, "pypi");
    } else if (name === "go.mod") {
      handleDeps(parseGoMod(f.content).deps, path, "go");
    } else if (name === "Gemfile") {
      handleDeps(parseGemfile(f.content), path, "gems");
    } else if (isEnvExample(path)) {
      handleEnv(parseEnvNames(f.content), path, "env", ownerFor(path), "example env files");
    } else if (name === "turbo.json") {
      handleEnv(parseTurboEnv(f.content), path, "config", ownerFor(path), "build and deploy configs");
    } else if (/^Dockerfile(\.[\w-]+)?$/.test(name) || name.endsWith(".Dockerfile")) {
      // ARG and ENV names: what the image is built and started with. Values are dropped.
      handleEnv(dockerfileEnvNames(f.content), path, "env", ownerFor(path), "Dockerfiles");
    } else if (chartDirs.has(chartDirOf(path) ?? "\0") || /(^|\/)(k8s|kubernetes)\/[^/]+\.ya?ml$/.test(path)) {
      // A Helm chart's values.yaml and templates, and Kubernetes manifests: the names given to containers.
      handleEnv(kubernetesEnvNames(f.content), path, "env", ownerFor(path), "Kubernetes and Helm files");
    } else if (/^\.github\/workflows\//.test(path)) {
      hasWorkflows = true;
      const wf = parseWorkflow(f.content);
      for (const uses of wf.uses) {
        if (uses.startsWith("actions/") || uses.startsWith("./")) continue;
        for (const tool of TOOLS) {
          if (tool.actions?.some((re) => re.test(uses))) toolHit(tool, repoId, evidence(path, "workflow", uses), true);
        }
      }
      for (const id of wf.deployCommands) {
        const tool = TOOLS_BY_ID[id];
        const detail = id === "npm" ? "publishes packages to npm" : `deploy step (${tool?.label})`;
        if (tool) toolHit(tool, repoId, evidence(path, "workflow", detail), true);
      }
      handleEnv(wf.secrets, path, "workflow", repoId, "CI workflows");
    } else if (isGitlabCi(path)) {
      ci.add("GitLab CI");
      const p = parseGitlabCi(f.content);
      pipeline(p, path);
      if (p.pages) toolHit(TOOLS_BY_ID["gitlab-pages"], repoId, evidence(path, "workflow", "pages job (GitLab Pages)"), true);
    } else if (/^bitbucket-pipelines\.ya?ml$/.test(path)) {
      ci.add("Bitbucket Pipelines");
      pipeline(parseBitbucketPipelines(f.content), path);
    } else if (/(^|\/)(docker-)?compose(\.[\w-]+)?\.ya?ml$/.test(path)) {
      const owner = ownerFor(path);
      for (const image of parseComposeImages(f.content)) {
        for (const tool of TOOLS) {
          if (matchesImage(image, tool.images)) toolHit(tool, owner, evidence(path, "compose", image));
        }
      }
      handleEnv(composeEnvNames(f.content), path, "env", owner, "Compose files");
    } else if (path.endsWith(".tf")) {
      const tf = parseTerraform(f.content);
      for (const p of tf.providers) tfProviders.set(p, [...(tfProviders.get(p) ?? []), path]);
      for (const res of tf.resources) tfResources.push({ res, path });
      for (const mod of tf.modules) tfModules.push({ ...mod, path });
      tfBackend ??= tf.backend;
    } else if (/^wrangler\.(toml|json|jsonc)$/.test(name)) {
      for (const w of parseWrangler(f.content, !name.endsWith(".toml"))) {
        wranglers.push({ w, path });
        handleEnv(w.vars, path, "config", ownerFor(path), "build and deploy configs");
      }
    } else if (name === "schema.prisma") {
      const provider = parsePrismaProvider(f.content);
      const id = provider === "postgresql" || provider === "cockroachdb" ? "postgres" : provider;
      const tool = id ? TOOLS_BY_ID[id] : undefined;
      if (tool) toolHit(tool, ownerFor(path), evidence(path, "schema", `Prisma datasource: ${provider}`));
    } else if (name.startsWith("drizzle.config.")) {
      const dialect = parseDrizzleDialect(f.content);
      const id = dialect === "postgresql" || dialect === "pg" ? "postgres" : dialect === "turso" ? "turso" : dialect;
      const tool = id ? TOOLS_BY_ID[id] : undefined;
      if (tool) toolHit(tool, ownerFor(path), evidence(path, "schema", `Drizzle dialect: ${dialect}`));
    }
  }

  // ---- 2a. Webhook routes, from the paths of every file (none of them read) ----
  for (const path of paths) {
    const route = webhookRoute(path);
    if (route) webhook(`tool:${route.tool.id}`, ownerFor(path), evidence(path, "webhook", route.url.length ? `webhook route /${route.url.join("/")}` : "webhook handler"));
  }

  // ---- 2b. Source files: import lines and API hostnames matched to the catalog (source.ts) ----
  // Evidence is the file and line only, never code.
  const local = localNames(files, repo);
  const sourceKept = new Map<string, number>(); // tool id -> source evidence kept
  let sourceRead = 0;
  for (const f of files) {
    if (!isSourceFile(f.path) || meta.sourceSkipped) continue; // config files only: not even config written as code
    const found = scanSource(f.path, f.content, local);
    if (!found) continue; // generated or minified
    sourceRead++;
    const owner = ownerFor(f.path);
    // The env variable names the file declares (an env schema file) or reads. Names only.
    if (isEnvSchema(f.path)) handleEnv(envSchemaNames(f.path, f.content), f.path, "env", owner, "env schema files");
    else handleEnv(envReads(f.path, f.content), f.path, "env", owner, "source files");
    for (const h of found) {
      const kind: LinkKind = h.signal === "navigation" || h.signal === "api-endpoint" || h.signal === "oauth-config" ? "references" : h.via === "import" ? "uses" : h.signal === "asset-load" ? "uses" : "calls";
      const kept = sourceKept.get(h.tool.id) ?? 0;
      const ev: Evidence = { ...evidence(f.path, "source", `${h.via === "import" ? "import" : h.via === "api-call" ? "API call" : "API URL"}, line ${h.line}`), signal: h.signal };
      if (kept < MAX_SOURCE_EVIDENCE) {
        hit(`tool:${h.tool.id}`, owner, kind, ev);
        sourceKept.set(h.tool.id, kept + 1);
      } else {
        const known = hits.get(`tool:${h.tool.id}`)!;
        known.owners.set(owner, (known.owners.get(owner) ?? new Set<LinkKind>()).add(kind));
      }
    }
  }

  // ---- 2c. Names from code and deploy files, linked to the unrecognized services the graph has ----
  for (const { id, link } of linksToUnrecognized) if (pseudoNodes.has(id)) link();

  // ---- 3. Terraform: providers, notable resources, registry modules ----
  const resourceNodes: GraphNode[] = [];
  const resourceLinks: GraphLink[] = [];
  const otherResourceCounts = new Map<string, number>();
  const providerTool = (provider: string) => TOOLS.find((t) => t.tfProviders?.includes(provider));

  for (const { res, path } of tfResources) {
    const provider = res.type.split("_")[0];
    const tool = providerTool(provider);
    const friendly = NOTABLE_RESOURCES[res.type];
    if (!friendly) {
      if (tool) otherResourceCounts.set(tool.id, (otherResourceCounts.get(tool.id) ?? 0) + 1);
      continue;
    }
    const id = `res:${repo}:${res.type}.${res.name}`;
    const label =
      res.attrs.name ??
      res.attrs.bucket ??
      res.attrs.function_name ??
      res.attrs.identifier ??
      res.attrs.zone ??
      res.attrs.cluster_id ??
      res.attrs.replication_group_id ??
      res.attrs.domain_name ??
      res.name;
    const attrs: Record<string, string> = { "Terraform address": `${res.type}.${res.name}` };
    if (res.attrs.engine) attrs.Engine = res.attrs.engine;
    if (res.attrs.database_version) attrs.Version = res.attrs.database_version;
    resourceNodes.push({
      id,
      kind: "resource",
      label,
      subtitle: friendly,
      category: tool?.category ?? "cloud",
      status: "detected",
      repos: [repo],
      evidence: [evidence(path, "terraform", `${res.type}.${res.name}`)],
      meta: attrs,
    });
    resourceLinks.push(linkBetween(repoId, id, "defines"));
    if (tool) {
      toolHit(tool, null, evidence(path, "terraform", `${res.type}.${res.name}`));
      resourceLinks.push(linkBetween(id, `tool:${tool.id}`, "runs-on"));
    }
    const engine = engineToolId(res.type, res.attrs);
    if (engine && TOOLS_BY_ID[engine]) {
      toolHit(TOOLS_BY_ID[engine], null, evidence(path, "terraform", `${res.type}.${res.name}`));
      resourceLinks.push(linkBetween(id, `tool:${engine}`, "hosts"));
    }
  }

  for (const mod of tfModules) {
    const info = moduleLabel(mod.source);
    if (!info) continue;
    const tool = providerTool(info.provider);
    const id = `res:${repo}:module.${mod.name}`;
    resourceNodes.push({
      id,
      kind: "resource",
      label: mod.name,
      subtitle: info.label,
      category: tool?.category ?? "cloud",
      status: "detected",
      repos: [repo],
      evidence: [evidence(mod.path, "terraform", `module.${mod.name} (${mod.source})`)],
      meta: { "Terraform address": `module.${mod.name}`, Source: mod.source },
    });
    resourceLinks.push(linkBetween(repoId, id, "defines"));
    if (tool) {
      toolHit(tool, null, evidence(mod.path, "terraform", `module.${mod.name}`));
      resourceLinks.push(linkBetween(id, `tool:${tool.id}`, "runs-on"));
    }
  }

  // A provider with no notable resources still gets a direct link from the repo.
  for (const [provider, paths] of tfProviders) {
    const tool = providerTool(provider);
    if (!tool) continue;
    const hasResources = resourceLinks.some((e) => e.kind === "runs-on" && e.target === `tool:${tool.id}`);
    toolHit(tool, hasResources ? null : repoId, evidence(paths[0], "terraform", `provider "${provider}"`));
  }
  // ---- 3b. Cloudflare Workers and what they're bound to, from wrangler configs ----
  // Ids match the live Cloudflare connector's, so connecting Cloudflare later confirms these nodes.
  const cfNodes = new Map<string, GraphNode>();
  const cf = (
    id: string,
    label: string,
    subtitle: string,
    category: Category,
    path: string,
    detail: string,
    meta: Record<string, string> = {},
  ): string => {
    const existing = cfNodes.get(id);
    if (existing) {
      if (!existing.evidence.some((e) => e.path === path && e.detail === detail))
        existing.evidence.push(evidence(path, "config", detail));
      Object.assign(existing.meta, meta);
      return id;
    }
    cfNodes.set(id, {
      id,
      kind: "resource",
      label,
      subtitle,
      category,
      status: "detected",
      repos: [repo],
      evidence: [evidence(path, "config", detail)],
      meta: { "Resource type": `Cloudflare ${subtitle}`, ...meta },
    });
    return id;
  };
  const workerOwners = new Set<string>();
  for (const { w, path } of wranglers) {
    if (!w.name) continue;
    const owner = ownerFor(path);
    const worker = cf(`cf:worker:${w.name}`, w.name, "Worker", "hosting", path, `Worker "${w.name}"`, {
      "Wrangler config": path,
      ...(w.crons.length ? { Schedule: w.crons.join(", ") } : {}),
      ...(w.assets ? { "Static assets": "yes" } : {}),
    });
    workerOwners.add(owner);
    resourceLinks.push(linkBetween(owner, worker, "deploys-to"), linkBetween(worker, "tool:cloudflare", "runs-on"));
    toolHit(TOOLS_BY_ID.cloudflare, null, evidence(path, "config", `Worker "${w.name}"`));
    const bind = (b?: string) => (b ? ` (binding ${b})` : "");

    for (const host of w.hosts)
      resourceLinks.push(
        linkBetween(
          cf(`domain:${host}`, host, "Domain", "hosting", path, `route ${host}`, { Type: "Worker route" }),
          worker,
          "points-to",
        ),
      );
    for (const d of w.d1) {
      const id = cf(
        d.id ? `cf:d1:${d.id}` : `cf:d1:${w.name}:${d.name ?? d.binding}`,
        d.name ?? d.binding ?? "D1 database",
        "D1 database",
        "database",
        path,
        `D1${bind(d.binding)}`,
      );
      resourceLinks.push(linkBetween(worker, id, "stores-data-in"));
    }
    for (const b of w.r2)
      resourceLinks.push(
        linkBetween(worker, cf(`cf:r2:${b.bucket}`, b.bucket, "R2 bucket", "storage", path, `R2${bind(b.binding)}`), "stores-data-in"),
      );
    for (const k of w.kv) {
      const id = cf(
        k.id ? `cf:kv:${k.id}` : `cf:kv:${w.name}:${k.binding}`,
        k.binding ?? "KV namespace",
        "KV namespace",
        "database",
        path,
        `KV${bind(k.binding)}`,
      );
      resourceLinks.push(linkBetween(worker, id, "stores-data-in"));
    }
    for (const q of w.queues) {
      resourceLinks.push(linkBetween(worker, cf(`cf:queue:${q.queue}`, q.queue, "Queue", "queue", path, `queue ${q.role}`), "uses"));
    }
    for (const d of w.durableObjects) {
      const id = cf(
        `cf:do:${d.scriptName ?? w.name}:${d.className}`,
        d.className,
        "Durable Object",
        "database",
        path,
        `Durable Object${bind(d.name)}`,
      );
      resourceLinks.push(linkBetween(worker, id, "stores-data-in"));
    }
    for (const wf of w.workflows)
      resourceLinks.push(
        linkBetween(worker, cf(`cf:workflow:${wf.name}`, wf.name, "Workflow", "queue", path, `Workflow${bind(wf.binding)}`), "uses"),
      );
    for (const h of w.hyperdrive) {
      const id = cf(
        `cf:hyperdrive:${h.id ?? h.binding}`,
        h.binding ?? "Hyperdrive",
        "Hyperdrive",
        "database",
        path,
        `Hyperdrive${bind(h.binding)}`,
      );
      resourceLinks.push(linkBetween(worker, id, "stores-data-in"));
    }
    for (const v of w.vectorize)
      resourceLinks.push(
        linkBetween(
          worker,
          cf(`cf:vectorize:${v.index}`, v.index, "Vectorize index", "database", path, `Vectorize${bind(v.binding)}`),
          "stores-data-in",
        ),
      );
    if (w.ai || w.vars.includes("AI_GATEWAY_ID")) {
      const id = cf(
        "cf:ai",
        "Workers AI",
        "AI models",
        "ai",
        path,
        w.ai ? "AI binding" : "AI Gateway",
        w.vars.includes("AI_GATEWAY_ID") ? { "AI Gateway": "yes" } : {},
      );
      resourceLinks.push(linkBetween(worker, id, "calls"));
    }
    for (const svc of w.services) {
      const target = cf(
        `cf:worker:${svc.service}`,
        svc.service,
        "Worker",
        "hosting",
        path,
        `service binding${bind(svc.binding)}`,
      );
      resourceLinks.push(linkBetween(worker, target, "calls"));
    }
  }
  // A Worker stands between an app and Cloudflare, so the app's own link to Cloudflare goes.
  const cfHit = hits.get("tool:cloudflare");
  if (cfHit) for (const o of workerOwners) cfHit.owners.delete(o);
  resourceNodes.push(...cfNodes.values());

  const tfCloud = tfBackend === "remote" || tfBackend === "hcp";
  if (tfCloud) toolHit(TOOLS_BY_ID["terraform-cloud"], repoId, evidence("*.tf", "terraform", `backend "${tfBackend}"`));

  // ---- 4. Clean-up: drop the generic SQL node where a specific database is known ----
  const generic = hits.get("tool:database");
  if (generic) {
    for (const owner of [...generic.owners.keys()]) {
      const hasSpecific = [...hits.entries()].some(([id, h]) => DB_TOOL_IDS.has(id.replace("tool:", "")) && h.owners.has(owner));
      if (hasSpecific) generic.owners.delete(owner);
    }
    if (generic.owners.size === 0) hits.delete("tool:database");
  }

  // ---- 5. Build nodes and links ----
  const nodes: GraphNode[] = [];
  const links: GraphLink[] = [...resourceLinks];

  const root = services.get("");
  const repoMeta: Record<string, string> = {
    Repository: repo,
    "Default branch": meta.defaultBranch,
    "Files read": String(meta.filesScanned),
  };
  // Scanned from a checkout: where it's hosted and which commit was read.
  if (meta.checkout) {
    repoMeta.Host = meta.host && meta.hostKind ? hostLabel(meta.host, meta.hostKind) : "None (no remote)";
    if (meta.limits) repoMeta["Read limits"] = meta.limits;
  }
  if (meta.commit) repoMeta.Commit = `${meta.commit.slice(0, 12)}${meta.dirty ? ", with changes not yet committed" : ""}`;
  if (meta.truncated) repoMeta["Note"] = "Large repo: the scan read the first files only";
  if (sourceRead || meta.sourceFiles) {
    // The reader's own count where it kept one, so this and what answers say they rest on agree.
    const read = meta.sourceFilesRead ?? sourceRead;
    const total = Math.max(meta.sourceFiles ?? 0, read);
    repoMeta["Source files read"] = total > read ? `${read} of ${total.toLocaleString("en-US")}` : String(read);
  }
  if (meta.sourceSkipped) repoMeta["Source files read"] = "None: setup reads config files only";
  if (meta.leftOut?.length) repoMeta["Left out by setup"] = meta.leftOut.join(", ");
  if (meta.sourceLimited)
    repoMeta["Source note"] = "GitHub's hourly limit was close, so some source files weren't read. Scan this repo again later.";
  if (tfResources.length || tfModules.length) repoMeta["Infrastructure as code"] = "Terraform";
  if (tfBackend) repoMeta["Terraform state"] = tfBackend;
  if (files.some((f) => /^\.circleci\/config\.ya?ml$/.test(f.path))) ci.add("CircleCI");
  if (files.some((f) => /(^|\/)azure-pipelines\.ya?ml$/.test(f.path))) ci.add("Azure Pipelines");
  if (hasWorkflows || ci.size) repoMeta.CI = [...(hasWorkflows ? ["GitHub Actions"] : []), ...ci].join(", ");
  if (repoContainerized) repoMeta.Container = "Dockerfile";
  if (collapsed && root) {
    if (root.framework) repoMeta.Framework = root.framework;
    if (root.language) repoMeta.Language = root.language;
    if (root.containerized) repoMeta.Container = "Dockerfile";
  }
  // The host reads the first CODEOWNERS it finds, in its own order.
  const ownersFile = codeownersPaths(meta.hostKind).map((p) => files.find((f) => f.path === p)).find(Boolean);
  const codeowners = ownersFile ? parseCodeowners(ownersFile.content) : undefined;
  if (ownersFile && codeowners) {
    const owners = defaultOwners(codeowners);
    repoMeta["Code owners"] = owners.length
      ? `${owners.join(", ")}${codeowners.length > 1 ? ` (+${codeowners.length - 1} more rules)` : ""}`
      : `${codeowners.length} rules in ${ownersFile.path}`;
  }

  /** For each of an owner's env names, the files it came from: at most MAX_ENV_FILES each, sorted. */
  function envFilesOf(owner: string): { envFiles?: Record<string, string[]> } {
    const filesOf = envFilesByOwner.get(owner);
    if (!filesOf) return {};
    return { envFiles: Object.fromEntries([...filesOf].sort((a, b) => a[0].localeCompare(b[0])).map(([n, ps]) => [n, [...ps].sort().slice(0, MAX_ENV_FILES)])) };
  }

  nodes.push({
    id: repoId,
    kind: "repo",
    label: shortName,
    subtitle:
      collapsed && root
        ? `${root.framework ?? root.language ?? "App"} repo`
        : services.size === 0 && tfResources.length
          ? "Terraform repo"
          : "Repository",
    category: "code",
    status: "connected",
    repos: [repo],
    evidence: [],
    meta: repoMeta,
    envNames: envByOwner.has(repoId) ? [...envByOwner.get(repoId)!].sort() : undefined,
    ...envFilesOf(repoId),
    ...(codeowners ? { codeowners } : {}),
  });

  if (!collapsed) {
    for (const svc of services.values()) {
      const id = serviceId(svc.dir);
      const m: Record<string, string> = { Path: svc.dir || "(repo root)" };
      if (svc.framework) m.Framework = svc.framework;
      if (svc.language) m.Language = svc.language;
      if (svc.containerized) m.Container = "Dockerfile";
      nodes.push({
        id,
        kind: "service",
        label: svc.dir === "" ? shortName : svc.name,
        subtitle: svc.framework ?? (svc.language ? `${svc.language} service` : "Service"),
        category: "code",
        status: "connected",
        repos: [repo],
        evidence: [],
        meta: m,
        envNames: envByOwner.has(id) ? [...envByOwner.get(id)!].sort() : undefined,
        ...envFilesOf(id),
      });
      links.push(linkBetween(repoId, id, "contains", "confirmed"));
    }
  }

  for (const [id, h] of hits) {
    const toolId = id.startsWith("tool:") ? id.slice(5) : undefined;
    const sig = toolId ? TOOLS_BY_ID[toolId] : undefined;
    const pseudo = pseudoNodes.get(id);
    const m: Record<string, string> = {};
    if (sig && otherResourceCounts.get(sig.id)) {
      m["Other Terraform resources"] = String(otherResourceCounts.get(sig.id));
    }
    nodes.push({
      id,
      kind: "tool",
      label: sig?.label ?? pseudo?.label ?? id,
      subtitle: sig ? undefined : pseudo?.status === "unrecognized" ? "Unrecognized service" : undefined,
      category: sig?.category ?? pseudo?.category ?? "unknown",
      status: pseudo?.status ?? "detected",
      repos: [repo],
      evidence: h.evidence,
      meta: m,
      connectable: sig?.connectable,
    });
    for (const [owner, kinds] of h.owners) {
      const best = LINK_PRIORITY.find((k) => kinds.has(k)) ?? "uses";
      links.push({ ...linkBetween(owner, id, best), evidence: h.evidence.filter(ev => ownerFor(ev.path) === owner) });
    }
    for (const [owner, evs] of webhooks.get(id) ?? []) links.push({ ...linkBetween(id, owner, "sends-webhooks-to"), evidence: evs });
  }

  nodes.push(...resourceNodes);
  // MCP configuration is its own chain, never an app's proven use of a vendor account.
  // Share catalog vendor nodes with ordinary code evidence without collapsing configured servers.
  const mcp = scanMcp(repo, files);
  const byId = new Map(nodes.map((n) => [n.id, n]));
  for (const node of mcp.nodes) {
    const existing = byId.get(node.id);
    if (existing) {
      for (const ev of node.evidence)
        if (!existing.evidence.some((e) => e.path === ev.path && e.detail === ev.detail)) existing.evidence.push(ev);
    } else { nodes.push(node); byId.set(node.id, node); }
  }
  links.push(...mcp.edges);
  const instructions=scanInstructions(meta,files,nodes);
  nodes.push(...instructions.nodes);links.push(...instructions.edges);
  const gateway=scanAzureGateway(meta,files);nodes.push(...gateway.nodes);links.push(...gateway.edges);
  // What the scan's lists of names rest on: which kinds of file had names in them, and whether the
  // repo has env files that are never read (told from their paths alone).
  const unread = paths.filter(isRealEnvFile).length;
  const scanned: RepoMeta = {
    ...meta,
    namesFrom: Object.fromEntries([...namesFrom].map(([from, where]) => [from, where.size])),
    ...(unread ? { envFilesNotRead: unread } : {}),
  };
  return { nodes, edges: dedupeLinks(links), repos: [scanned], generatedAt: generatedAt ?? new Date().toISOString() };
}

export function linkBetween(
  source: string,
  target: string,
  kind: LinkKind,
  confidence: GraphLink["confidence"] = "inferred",
): GraphLink {
  return { id: `${source}|${kind}|${target}`, source, target, kind, confidence };
}

function dedupeLinks(links: GraphLink[]): GraphLink[] {
  const seen = new Map<string, GraphLink>();
  for (const e of links) if (!seen.has(e.id)) seen.set(e.id, e);
  return [...seen.values()];
}

/** The repo's own package, module and repo names, so source scanning doesn't take them for outside services. */
function localNames(files: RepoFile[], fullName: string): LocalNames {
  const local: LocalNames = { npm: new Set(), python: new Set(), go: [], self: selfNames(fullName) };
  for (const f of files) {
    const name = basename(f.path);
    if (name === "package.json") {
      const pkg = parsePackageJson(f.content)?.name;
      if (pkg) local.npm.add(pkg);
    } else if (name === "go.mod") {
      const mod = parseGoMod(f.content).module;
      if (mod) local.go.push(mod);
    } else if (f.path.endsWith(".py")) {
      // Top-level packages: the first folder (or the one under src/), or a module at the root.
      const segs = f.path.split("/");
      const top = segs[0] === "src" && segs.length > 2 ? segs[1] : segs[0];
      local.python.add(segs.length === 1 ? top.replace(/\.py$/, "") : top);
    }
  }
  return local;
}

/** Pipfile [packages] / [dev-packages] -> requirements-style lines. */
function pipfilePackages(content: string): string {
  const out: string[] = [];
  let inPackages = false;
  for (const line of content.split(/\r?\n/)) {
    const header = line.match(/^\s*\[([^\]]+)\]/);
    if (header) {
      inPackages = header[1] === "packages" || header[1] === "dev-packages";
      continue;
    }
    const m = inPackages ? line.match(/^\s*"?([A-Za-z0-9._-]+)"?\s*=/) : null;
    if (m) out.push(m[1]);
  }
  return unique(out).join("\n");
}

/** True for Mintlify's docs.json (it declares Mintlify's schema) or its older mint.json shape. */
export function isMintlifyConfig(content: string): boolean {
  try {
    const j = JSON.parse(content) as Record<string, unknown>;
    if (typeof j.$schema === "string" && /mintlify\.com/i.test(j.$schema)) return true;
    return Boolean(j.name && j.navigation && (j.colors || j.theme));
  } catch {
    return false;
  }
}
