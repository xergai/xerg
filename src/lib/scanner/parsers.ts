// Small parsers for the config files the scanner reads (smol-toml for TOML; the rest by hand).
// They aim to be forgiving: a malformed file yields an empty result, never a throw.

import { parse as parseToml } from "smol-toml";

export interface Dep {
  name: string;
  version?: string;
}

// ---------- JavaScript ----------

export interface PackageJsonInfo {
  name?: string;
  deps: Dep[];
  scripts: Record<string, string>;
  hasWorkspaces: boolean;
  hasBin: boolean;
}

export function parsePackageJson(content: string): PackageJsonInfo | null {
  try {
    const pkg = JSON.parse(content) as Record<string, unknown>;
    const deps: Dep[] = [];
    for (const field of ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"]) {
      const block = pkg[field];
      if (block && typeof block === "object") {
        for (const [name, version] of Object.entries(block as Record<string, unknown>)) {
          deps.push({ name, version: typeof version === "string" ? version : undefined });
        }
      }
    }
    const scripts =
      pkg.scripts && typeof pkg.scripts === "object" ? (pkg.scripts as Record<string, string>) : {};
    return {
      name: typeof pkg.name === "string" ? pkg.name : undefined,
      deps,
      scripts,
      hasWorkspaces: Boolean(pkg.workspaces),
      hasBin: typeof pkg.bin === "string" || Boolean(pkg.bin && typeof pkg.bin === "object"),
    };
  } catch {
    return null;
  }
}

const JS_FRAMEWORKS: [string, string][] = [
  ["next", "Next.js"],
  ["nuxt", "Nuxt"],
  ["@remix-run/node", "Remix"],
  ["@remix-run/react", "Remix"],
  ["react-router", "React Router"],
  ["@sveltejs/kit", "SvelteKit"],
  ["astro", "Astro"],
  ["@tanstack/react-start", "TanStack Start"],
  ["@nestjs/core", "NestJS"],
  ["express", "Express"],
  ["fastify", "Fastify"],
  ["hono", "Hono"],
  ["koa", "Koa"],
  ["elysia", "Elysia"],
  ["expo", "Expo"],
  ["react-native", "React Native"],
  ["electron", "Electron"],
  ["gatsby", "Gatsby"],
  ["vite", "Vite"],
  ["react-scripts", "Create React App"],
];

export function detectJsFramework(deps: Dep[]): string | undefined {
  const names = new Set(deps.map((d) => d.name));
  for (const [dep, label] of JS_FRAMEWORKS) if (names.has(dep)) return label;
  return undefined;
}

/** app.json is shared by unrelated tools. Return service identities, never config values. */
export function parseAppJson(content: string): { easUpdate: boolean; heroku: boolean } {
  const none = { easUpdate: false, heroku: false };
  const object = (v: unknown): Record<string, unknown> | undefined =>
    v !== null && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : undefined;
  try {
    const app = object(JSON.parse(content));
    if (!app) return none;
    // Even a disabled or malformed Expo config must never become a Heroku manifest.
    if (Object.hasOwn(app, "expo")) {
      const updates = object(object(app.expo)?.updates);
      if (!updates || (updates.enabled !== undefined && updates.enabled !== true) || typeof updates.url !== "string") return none;
      const url = new URL(updates.url);
      return { easUpdate: url.protocol === "https:" && url.hostname === "u.expo.dev", heroku: false };
    }
    const heroku = (typeof app.stack === "string" && /^heroku-\d+$/.test(app.stack)) ||
      (Array.isArray(app.buildpacks) && app.buildpacks.some((pack: unknown) => {
        const url = object(pack)?.url;
        return typeof url === "string" && /^(heroku\/|https:\/\/github\.com\/heroku\/)\S+/.test(url);
      }));
    return { easUpdate: false, heroku };
  } catch {
    return none;
  }
}

// ---------- Python ----------

function pyName(spec: string): string | null {
  const m = spec.trim().match(/^([A-Za-z0-9][A-Za-z0-9._-]*)(\[[^\]]*\])?/);
  return m ? m[1].toLowerCase().replace(/_/g, "-") : null;
}

export function parseRequirements(content: string): Dep[] {
  const deps: Dep[] = [];
  for (const raw of content.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, "").trim();
    if (!line || line.startsWith("-")) continue;
    const name = pyName(line);
    if (name) deps.push({ name, version: line.slice(name.length).trim() || undefined });
  }
  return deps;
}

export function parsePyproject(content: string): { name?: string; deps: Dep[] } {
  const deps: Dep[] = [];
  let name: string | undefined;
  const nameMatch = content.match(/^\s*name\s*=\s*["']([^"']+)["']/m);
  if (nameMatch) name = nameMatch[1];

  const sections = content.split(/^\s*\[/m);
  const addFromArray = (body: string) => {
    for (const s of body.matchAll(/["']([^"']+)["']/g)) {
      const n = pyName(s[1]);
      if (n && !/^\d/.test(n)) deps.push({ name: n });
    }
  };
  for (const section of sections) {
    // PEP 621: [project] dependencies = [ "x>=1", ... ]
    if (/^project\]/.test(section)) {
      const m = section.match(/^\s*dependencies\s*=\s*\[([\s\S]*?)\]/m);
      if (m) addFromArray(m[1]);
    }
    // Optional groups: every array in these sections is a dependency list.
    if (/^(project\.optional-dependencies|dependency-groups)\]/.test(section)) {
      for (const m of section.matchAll(/=\s*\[([\s\S]*?)\]/g)) addFromArray(m[1]);
    }
    // Poetry: [tool.poetry.dependencies] name = "^1.0"
    if (/^tool\.poetry\.(group\.[\w-]+\.)?(dev-)?dependencies\]/.test(section)) {
      for (const line of section.split(/\r?\n/).slice(1)) {
        const m = line.match(/^\s*([A-Za-z0-9][A-Za-z0-9._-]*)\s*=/);
        if (m && m[1].toLowerCase() !== "python") deps.push({ name: m[1].toLowerCase() });
      }
    }
  }
  return { name, deps: dedupeDeps(deps) };
}

const PY_FRAMEWORKS: [string, string][] = [
  ["django", "Django"],
  ["fastapi", "FastAPI"],
  ["flask", "Flask"],
  ["starlette", "Starlette"],
  ["celery", "Celery worker"],
  ["streamlit", "Streamlit"],
  ["gradio", "Gradio"],
];

export function detectPyFramework(deps: Dep[]): string | undefined {
  const names = new Set(deps.map((d) => d.name));
  for (const [dep, label] of PY_FRAMEWORKS) if (names.has(dep)) return label;
  return undefined;
}

// ---------- Go ----------

export function parseGoMod(content: string): { module?: string; deps: Dep[] } {
  const modulePath = content.match(/^module\s+(\S+)/m)?.[1];
  const deps: Dep[] = [];
  const block = content.match(/require\s*\(([\s\S]*?)\)/);
  const lines = block ? block[1].split(/\r?\n/) : [];
  for (const m of content.matchAll(/^require\s+(\S+)\s+(\S+)/gm)) deps.push({ name: m[1], version: m[2] });
  for (const line of lines) {
    const m = line.trim().match(/^(\S+)\s+(\S+)/);
    if (m && !m[1].startsWith("//")) deps.push({ name: m[1], version: m[2] });
  }
  return { module: modulePath, deps };
}

const GO_FRAMEWORKS: [string, string][] = [
  ["github.com/gin-gonic/gin", "Gin"],
  ["github.com/labstack/echo", "Echo"],
  ["github.com/gofiber/fiber", "Fiber"],
  ["github.com/go-chi/chi", "Chi"],
];

export function detectGoFramework(deps: Dep[]): string | undefined {
  for (const [prefix, label] of GO_FRAMEWORKS) if (deps.some((d) => d.name.startsWith(prefix))) return label;
  return undefined;
}

// ---------- Ruby ----------

export function parseGemfile(content: string): Dep[] {
  const deps: Dep[] = [];
  for (const m of content.matchAll(/^\s*gem\s+["']([^"']+)["']/gm)) deps.push({ name: m[1] });
  return deps;
}

// ---------- Env files (names only) ----------

export function parseEnvNames(content: string): string[] {
  const names: string[] = [];
  for (const raw of content.split(/\r?\n/)) {
    const m = raw.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/);
    if (m) names.push(m[1]);
  }
  return unique(names);
}

/** turbo.json lists env names under globalEnv and per-task env arrays. */
export function parseTurboEnv(content: string): string[] {
  try {
    const json = JSON.parse(stripJsonComments(content)) as Record<string, unknown>;
    const names: string[] = [];
    const collect = (arr: unknown) => {
      if (Array.isArray(arr)) for (const v of arr) if (typeof v === "string" && /^[A-Z_][A-Z0-9_]*$/.test(v)) names.push(v);
    };
    collect(json.globalEnv);
    collect(json.globalPassThroughEnv);
    for (const key of ["tasks", "pipeline"]) {
      const tasks = json[key];
      if (tasks && typeof tasks === "object") {
        for (const t of Object.values(tasks as Record<string, Record<string, unknown>>)) {
          collect(t?.env);
          collect(t?.passThroughEnv);
        }
      }
    }
    return unique(names);
  } catch {
    return [];
  }
}

// ---------- GitHub Actions ----------

export interface WorkflowInfo {
  uses: string[];
  secrets: string[];
  scheduled: boolean;
  deployCommands: string[];
}

const DEPLOY_COMMANDS: [RegExp, string][] = [
  [/\bvercel\b[^\n]*\b(deploy|--prod)\b/, "vercel"],
  [/\bflyctl\b[^\n]*\bdeploy\b|\bfly deploy\b/, "fly"],
  [/\bwrangler\b[^\n]*\b(deploy|publish)\b/, "cloudflare"],
  [/\bnetlify\b[^\n]*\bdeploy\b/, "netlify"],
  [/\baws\s+(ecs|s3|lambda|cloudformation|eks|ecr)\b/, "aws"],
  [/\bgcloud\s+(run|functions|app|builds)\b/, "gcp"],
  [/\baz\s+(webapp|containerapp|functionapp)\b/, "azure"],
  [/\bkubectl\s+(apply|rollout|set)\b|\bhelm\s+(upgrade|install)\b/, "kubernetes"],
  [/\brailway\s+up\b/, "railway"],
  [/registry\.npmjs\.org|\b(npm|pnpm|yarn)\s+publish\b|\bchangeset\s+publish\b/, "npm"],
];

export function parseWorkflow(content: string): WorkflowInfo {
  const uses = unique(
    [...content.matchAll(/^\s*-?\s*uses:\s*["']?([^\s"'#]+)/gm)].map((m) => m[1].split("@")[0]),
  );
  const secrets = unique(
    [...content.matchAll(/\$\{\{\s*(?:secrets|vars)\.([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g)]
      .map((m) => m[1])
      .filter((s) => s !== "GITHUB_TOKEN"),
  );
  const scheduled = /^\s*schedule:\s*$/m.test(content) || /\bcron:\s*["']/.test(content);
  const deployCommands = unique(DEPLOY_COMMANDS.filter(([re]) => re.test(content)).map(([, id]) => id));
  return { uses, secrets, scheduled, deployCommands };
}

// ---------- GitLab CI and Bitbucket Pipelines ----------

export interface PipelineInfo {
  /** Bitbucket pipes (`atlassian/aws-s3-deploy`), without their version: Bitbucket's GitHub actions. */
  pipes: string[];
  deployCommands: string[];
  /** Names of the variables the pipeline defines or uses (never their values), the host's own left out. */
  vars: string[];
  /** GitLab: a `pages` job, which publishes the site to GitLab Pages. */
  pages: boolean;
}

// The host's own variables, and the shell's, aren't anyone's service.
const HOST_VARS = /^(CI|CI_.*|GITLAB_.*|FF_.*|CHAT_.*|BITBUCKET_.*|DOCKER_(HOST|TLS_CERTDIR|DRIVER|BUILDKIT|AUTH_CONFIG)|HOME|PATH|PWD|USER|SHELL|HOSTNAME|TERM|LANG|TMPDIR|KUBECONFIG|TRIGGER_PAYLOAD)$/;

/** Variable names a pipeline uses: `$NAME` and `${NAME}` in it, and the keys of its `variables:` blocks. */
function pipelineVars(content: string): string[] {
  const used = [...content.matchAll(/(?<!\$)\$\{?([A-Z][A-Z0-9_]*[A-Z0-9])\b/g)].map((m) => m[1]);
  const defined: string[] = [];
  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const head = /^(\s*)variables:\s*$/.exec(lines[i]);
    if (!head) continue;
    const indent = head[1].length;
    for (let j = i + 1; j < lines.length; j++) {
      if (!lines[j].trim() || /^\s*#/.test(lines[j])) continue;
      const m = /^(\s*)([A-Za-z_][A-Za-z0-9_]*)\s*:/.exec(lines[j]);
      if (!m || m[1].length <= indent) break;
      defined.push(m[2]);
    }
  }
  return unique([...defined, ...used]).filter((v) => !HOST_VARS.test(v));
}

/** `.gitlab-ci.yml` and the files it includes: deploy steps, variable names and Pages. */
export function parseGitlabCi(content: string): PipelineInfo {
  return {
    pipes: [],
    deployCommands: unique(DEPLOY_COMMANDS.filter(([re]) => re.test(content)).map(([, id]) => id)),
    vars: pipelineVars(content),
    pages: /^pages\s*:/m.test(content),
  };
}

/** `bitbucket-pipelines.yml`: pipes, deploy steps and variable names. */
export function parseBitbucketPipelines(content: string): PipelineInfo {
  return {
    pipes: unique([...content.matchAll(/^\s*-?\s*pipe:\s*["']?([^\s"'#]+)/gm)].map((m) => m[1].split(":")[0])),
    deployCommands: unique(DEPLOY_COMMANDS.filter(([re]) => re.test(content)).map(([, id]) => id)),
    vars: pipelineVars(content),
    pages: false,
  };
}

// ---------- Docker ----------

export function parseComposeImages(content: string): string[] {
  return unique([...content.matchAll(/^\s*image:\s*["']?([^\s"'#]+)/gm)].map((m) => m[1]));
}

/** "docker.io/library/postgres:16-alpine" -> "postgres" */
export function normalizeImage(image: string): string {
  let name = image.toLowerCase().split("@")[0];
  const lastSlash = name.lastIndexOf("/");
  const colon = name.lastIndexOf(":");
  if (colon > lastSlash) name = name.slice(0, colon);
  name = name.replace(/^docker\.io\//, "").replace(/^library\//, "");
  return name;
}

export function matchesImage(image: string, patterns: string[] | undefined): boolean {
  if (!patterns) return false;
  const name = normalizeImage(image);
  return patterns.some((p) => name === p || name.startsWith(p + "/"));
}

// ---------- Terraform ----------

export interface TfResource {
  type: string;
  name: string;
  attrs: Record<string, string>;
}

export interface TfInfo {
  providers: string[];
  resources: TfResource[];
  modules: { name: string; source: string }[];
  backend?: string;
}

function blockBody(content: string, openBraceIndex: number): string {
  let depth = 0;
  for (let i = openBraceIndex; i < content.length; i++) {
    const c = content[i];
    if (c === "{") depth++;
    else if (c === "}") {
      depth--;
      if (depth === 0) return content.slice(openBraceIndex + 1, i);
    }
  }
  return content.slice(openBraceIndex + 1);
}

function topLevelAttrs(body: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  let depth = 0;
  for (const line of body.split(/\r?\n/)) {
    if (depth === 0) {
      const m = line.match(/^\s*([a-z_][a-z0-9_]*)\s*=\s*"([^"]*)"/);
      if (m) attrs[m[1]] = m[2];
    }
    for (const c of line) {
      if (c === "{") depth++;
      else if (c === "}") depth = Math.max(0, depth - 1);
    }
  }
  return attrs;
}

export function parseTerraform(content: string): TfInfo {
  const text = content.replace(/^\s*#.*$/gm, "").replace(/\/\/.*$/gm, "");
  const providers = new Set<string>();
  for (const m of text.matchAll(/provider\s+"([a-z0-9-]+)"\s*\{/g)) providers.add(m[1]);
  for (const m of text.matchAll(/source\s*=\s*"(?:registry\.terraform\.io\/)?[\w-]+\/([a-z0-9-]+)"/g)) {
    // required_providers entries like source = "hashicorp/aws"
    providers.add(m[1]);
  }

  const resources: TfResource[] = [];
  const resRe = /resource\s+"([a-z0-9_]+)"\s+"([A-Za-z0-9_-]+)"\s*\{/g;
  for (const m of text.matchAll(resRe)) {
    const body = blockBody(text, (m.index ?? 0) + m[0].length - 1);
    resources.push({ type: m[1], name: m[2], attrs: topLevelAttrs(body) });
    providers.add(m[1].split("_")[0] === "google" ? "google" : m[1].split("_")[0]);
  }

  const modules: { name: string; source: string }[] = [];
  const modRe = /module\s+"([A-Za-z0-9_-]+)"\s*\{/g;
  for (const m of text.matchAll(modRe)) {
    const body = blockBody(text, (m.index ?? 0) + m[0].length - 1);
    const source = body.match(/source\s*=\s*"([^"]+)"/)?.[1];
    if (source) modules.push({ name: m[1], source });
  }

  const backend = text.match(/backend\s+"([a-z0-9]+)"/)?.[1] ?? (/\bcloud\s*\{/.test(text) ? "hcp" : undefined);
  // Module source strings also matched the provider regex; drop anything that isn't a real provider name.
  const cleaned = [...providers].filter((p) => !p.includes("terraform") && p.length < 30);
  return { providers: cleaned, resources, modules, backend };
}

// ---------- Prisma / Drizzle ----------

export function parsePrismaProvider(content: string): string | undefined {
  const ds = content.match(/datasource\s+\w+\s*\{([\s\S]*?)\}/);
  return ds?.[1].match(/provider\s*=\s*"([^"]+)"/)?.[1];
}

export function parseDrizzleDialect(content: string): string | undefined {
  return content.match(/dialect\s*:\s*["']([a-z]+)["']/)?.[1] ?? content.match(/driver\s*:\s*["']([a-z-]+)["']/)?.[1];
}

// ---------- helpers ----------

export function unique<T>(arr: T[]): T[] {
  return [...new Set(arr)];
}

function dedupeDeps(deps: Dep[]): Dep[] {
  const seen = new Set<string>();
  return deps.filter((d) => (seen.has(d.name) ? false : (seen.add(d.name), true)));
}

/** JSONC to JSON: drops line and block comments outside strings, and trailing commas. */
function stripJsonComments(s: string): string {
  let out = "";
  let inString = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inString) {
      out += c;
      if (c === "\\") out += s[++i] ?? "";
      else if (c === '"') inString = false;
    } else if (c === '"') {
      inString = true;
      out += c;
    } else if (c === "/" && s[i + 1] === "/") {
      while (i < s.length && s[i] !== "\n") i++;
      out += "\n";
    } else if (c === "/" && s[i + 1] === "*") {
      i += 2;
      while (i < s.length && !(s[i] === "*" && s[i + 1] === "/")) i++;
      i++;
    } else {
      out += c;
    }
  }
  return out.replace(/,(\s*[}\]])/g, "$1");
}

// ---------- Cloudflare Workers (wrangler.toml / wrangler.json / wrangler.jsonc) ----------

export interface WranglerInfo {
  name?: string;
  /** Hostnames the Worker answers on (routes and custom domains). */
  hosts: string[];
  crons: string[];
  /** Names under [vars]: plain config, but the names say which services the Worker talks to. */
  vars: string[];
  d1: { binding?: string; name?: string; id?: string }[];
  r2: { binding?: string; bucket: string }[];
  kv: { binding?: string; id?: string }[];
  queues: { queue: string; role: "producer" | "consumer" }[];
  durableObjects: { name?: string; className: string; scriptName?: string }[];
  workflows: { name: string; binding?: string }[];
  hyperdrive: { binding?: string; id?: string }[];
  vectorize: { binding?: string; index: string }[];
  services: { binding?: string; service: string }[];
  ai: boolean;
  assets: boolean;
}

type Obj = Record<string, unknown>;
const asObj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const asArr = (v: unknown): Obj[] => (Array.isArray(v) ? v.map(asObj) : []);
const str = (v: unknown): string | undefined => (typeof v === "string" && v ? v : undefined);

/**
 * Reads a Worker config: the top level, plus a production environment when one is defined
 * (wrangler deploy --env production), each as its own Worker. Staging and preview are skipped.
 */
export function parseWrangler(content: string, json: boolean): WranglerInfo[] {
  let cfg: Obj;
  try {
    cfg = asObj(json ? JSON.parse(stripJsonComments(content)) : parseToml(content));
  } catch {
    return [];
  }
  const out = [wranglerSection(cfg, str(cfg.name))];
  for (const [env, section] of Object.entries(asObj(cfg.env))) {
    if (!/^(prod|production|live)$/i.test(env)) continue;
    const s = asObj(section);
    out.push(wranglerSection(s, str(s.name) ?? (str(cfg.name) ? `${str(cfg.name)}-${env}` : undefined)));
  }
  return out;
}

const PLACEHOLDER_ID = /^0+(-0+)*$/;

function wranglerSection(cfg: Obj, name: string | undefined): WranglerInfo {
  const hosts: string[] = [];
  const addHost = (pattern: string | undefined) => {
    if (!pattern) return;
    const host = pattern.replace(/^https?:\/\//, "").split("/")[0].replace(/^\*\.?/, "").replace(/\*$/, "");
    if (host && host.includes(".")) hosts.push(host.toLowerCase());
  };
  const routes = cfg.routes ?? (cfg.route ? [cfg.route] : []);
  for (const r of Array.isArray(routes) ? routes : []) addHost(typeof r === "string" ? r : str(asObj(r).pattern));
  const queues = asObj(cfg.queues);
  const durable = asObj(cfg.durable_objects);
  return {
    name,
    hosts: unique(hosts),
    crons: (Array.isArray(asObj(cfg.triggers).crons) ? (asObj(cfg.triggers).crons as unknown[]) : []).filter(
      (c): c is string => typeof c === "string",
    ),
    vars: Object.keys(asObj(cfg.vars)).filter((k) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(k)),
    d1: asArr(cfg.d1_databases).map((d) => {
      const id = str(d.database_id);
      return { binding: str(d.binding), name: str(d.database_name), id: id && !PLACEHOLDER_ID.test(id) ? id : undefined };
    }),
    r2: asArr(cfg.r2_buckets)
      .map((b) => ({ binding: str(b.binding), bucket: str(b.bucket_name) ?? "" }))
      .filter((b) => b.bucket),
    kv: asArr(cfg.kv_namespaces).map((k) => {
      const id = str(k.id);
      return { binding: str(k.binding), id: id && !PLACEHOLDER_ID.test(id) ? id : undefined };
    }),
    queues: [
      ...asArr(queues.producers).map((q) => ({ queue: str(q.queue) ?? "", role: "producer" as const })),
      ...asArr(queues.consumers).map((q) => ({ queue: str(q.queue) ?? "", role: "consumer" as const })),
    ].filter((q) => q.queue),
    durableObjects: asArr(durable.bindings)
      .map((d) => ({ name: str(d.name), className: str(d.class_name) ?? "", scriptName: str(d.script_name) }))
      .filter((d) => d.className),
    workflows: asArr(cfg.workflows)
      .map((w) => ({ name: str(w.name) ?? "", binding: str(w.binding) }))
      .filter((w) => w.name),
    hyperdrive: asArr(cfg.hyperdrive).map((h) => ({ binding: str(h.binding), id: str(h.id) })),
    vectorize: asArr(cfg.vectorize)
      .map((v) => ({ binding: str(v.binding), index: str(v.index_name) ?? "" }))
      .filter((v) => v.index),
    services: asArr(cfg.services)
      .map((v) => ({ binding: str(v.binding), service: str(v.service) ?? "" }))
      .filter((v) => v.service),
    ai: Boolean(cfg.ai),
    assets: Boolean(cfg.assets || cfg.site),
  };
}
