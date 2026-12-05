import { CODEOWNERS_PATHS } from "../agent/codeowners";
import { inLeftOut } from "../setup";
import { TOOLS } from "./catalog";
import { mcpClientForPath } from "./mcp";
import {isInstructionFile} from "./instructions";

// Which files in a repo the scanner reads. Everything else is skipped,
// and real .env files are never read: only example/template env files,
// and from those only the variable names.

const IGNORED_DIR =
  /(^|\/)(node_modules|vendor|dist|build|out|\.next|\.git|\.turbo|\.vercel|coverage|__pycache__|\.venv|venv|target|bower_components|\.yarn|fixtures?|__fixtures__|__tests__|__mocks__|tests?|e2e|cypress|examples?|samples?|templates?|docs?|\.devcontainer)\//i;

/** Config files read wherever they are (outside the skipped folders). Listed in the docs, "What Xerg reads". */
export const EXACT_NAMES = new Set([
  "package.json",
  "app.json",
  "requirements.txt",
  "pyproject.toml",
  "Pipfile",
  "go.mod",
  "Gemfile",
  "vercel.json",
  "netlify.toml",
  "wrangler.toml",
  "wrangler.json",
  "wrangler.jsonc",
  "fly.toml",
  "render.yaml",
  "render.yml",
  "railway.json",
  "railway.toml",
  "Procfile",
  "firebase.json",
  "serverless.yml",
  "serverless.yaml",
  "cdk.json",
  "amplify.yml",
  "amplify.yaml",
  "cloudbuild.yaml",
  "cloudbuild.yml",
  "turbo.json",
  "pnpm-workspace.yaml",
  "lerna.json",
  "nx.json",
  "schema.prisma",
  "drizzle.config.ts",
  "drizzle.config.js",
  "drizzle.config.mjs",
  "Chart.yaml",
  "kustomization.yaml",
  ".sentryclirc",
  ".gitlab-ci.yml",
  "azure-pipelines.yml",
  "doppler.yaml",
  "doppler.yml",
]);

// Includes Cloudflare's .dev.vars templates (the local secrets file for Workers).
const ENV_EXAMPLE =
  /^(\.env\.(example|sample|template|dist|defaults|tmpl|schema)|\.env\.[\w.-]*\.(example|sample|template)|\.env-(example|sample)|\.(example|sample|template)\.env|example\.env|env\.example|sample\.env|\.dev\.vars\.(example|sample|template)|\.dev\.vars\.[\w.-]*\.(example|sample|template))$/i;

const PATTERNS: RegExp[] = [
  /^\.xerg\/azure-gateway\.json$/,
  /(^|\/)Dockerfile(\.[\w-]+)?$/,
  /(^|\/)[\w-]+\.Dockerfile$/,
  /(^|\/)(docker-)?compose(\.[\w-]+)?\.ya?ml$/,
  /\.tf$/,
  /^\.github\/workflows\/[^/]+\.ya?ml$/,
  /^\.circleci\/config\.ya?ml$/,
  /^bitbucket-pipelines\.ya?ml$/,
  /^\.gitlab\/.+\.ya?ml$/, // GitLab CI files a .gitlab-ci.yml includes, by convention under .gitlab/
  /(^|\/)[\w.-]+\.gitlab-ci\.ya?ml$/,
  /(^|\/)sentry\.(client|server|edge)\.config\.(t|j)s$/,
  /(^|\/)supabase\/config\.toml$/,
  /(^|\/)requirements\/[^/]+\.txt$/,
  /(^|\/)(k8s|kubernetes)\/[^/]+\.ya?ml$/,
  /(^|\/)\.do\/(app|deploy\.template)\.ya?ml$/, // DigitalOcean App Platform spec
];

export function basename(path: string): string {
  const i = path.lastIndexOf("/");
  return i === -1 ? path : path.slice(i + 1);
}

export function dirname(path: string): string {
  const i = path.lastIndexOf("/");
  return i === -1 ? "" : path.slice(0, i);
}

export function isEnvExample(path: string): boolean {
  return ENV_EXAMPLE.test(basename(path));
}

/** A docs-site config (Mintlify's docs.json or mint.json). It lives in docs/ folders, which are otherwise skipped. */
export function isDocsConfig(path: string): boolean {
  return /(^|\/)(docs|mint)\.json$/.test(path) && !/(^|\/)(node_modules|vendor|dist|build|out|\.next|\.git)\//.test(path);
}

export function isInteresting(path: string): boolean {
  if(isInstructionFile(path)&&!/(^|\/)(node_modules|vendor|dist|build|\.git)\//.test(path))return true;
  // Who owns which paths (read for ownership questions; GitHub's three locations and GitLab's).
  if (CODEOWNERS_PATHS.includes(path)) return true;
  if (isDocsConfig(path)) return true;
  // GitLab's folder: its CI files (CI images' Dockerfiles in there aren't apps).
  if (path.startsWith(".gitlab/")) return /\.ya?ml$/.test(path);
  // .github is a hidden dir we do want; other ignored dirs are skipped.
  if (IGNORED_DIR.test(path) && !path.startsWith(".github/")) return false;
  if (mcpClientForPath(path)) return true;
  const name = basename(path);
  if (EXACT_NAMES.has(name)) return true;
  if (isEnvExample(path)) return true;
  return PATTERNS.some((p) => p.test(path));
}

export const MAX_FILES = 300;
export const MAX_FILE_BYTES = 400_000;

// ---- A Helm chart's own files, read for env variable names (env-reads.ts) ----

/** Read from each chart: values.yaml first, then its templates by name. */
export const MAX_CHART_FILES = 20;
/** Read from all of a repo's charts together, within MAX_FILES: a third of it, so charts can't use it up. */
export const MAX_CHART_FILES_PER_REPO = 100;

/**
 * The folder of the chart a file would belong to, from its path alone: a values.yaml is its
 * folder's, and a YAML file directly inside templates/ is the folder above's. Null for anything
 * else. Whether that folder is a chart (has a Chart.yaml that is read) is for the caller to say.
 */
export function chartDirOf(path: string): string | null {
  const name = basename(path);
  const dir = dirname(path);
  if (/^values\.ya?ml$/.test(name)) return dir;
  if (/\.ya?ml$/.test(name) && basename(dir) === "templates") return dirname(dir);
  return null;
}

/**
 * The chart files to read, given the Chart.yaml files that are read: for each chart, its values.yaml
 * and the YAML directly inside its templates/ folder, up to MAX_CHART_FILES a chart and
 * MAX_CHART_FILES_PER_REPO in all (every chart's values.yaml before any template, shallow charts
 * first). templates/ is a skipped folder everywhere else. `leftOut` counts the files beyond a limit.
 */
function chartFiles(entries: { path: string; size?: number }[], charts: readonly string[], maxBytes: number): { paths: string[]; leftOut: number } {
  const dirs = new Set(charts.map(dirname));
  const byChart = new Map<string, string[]>();
  for (const e of entries) {
    const dir = chartDirOf(e.path);
    if (dir === null || !dirs.has(dir) || (e.size ?? 0) > maxBytes) continue;
    byChart.set(dir, [...(byChart.get(dir) ?? []), e.path]);
  }
  const template = (p: string) => (basename(dirname(p)) === "templates" ? 1 : 0);
  const within: string[] = [];
  let all = 0;
  for (const files of byChart.values()) {
    all += files.length;
    within.push(...files.sort((a, b) => template(a) - template(b) || a.localeCompare(b)).slice(0, MAX_CHART_FILES));
  }
  const paths = within.sort((a, b) => template(a) - template(b) || a.split("/").length - b.split("/").length || a.localeCompare(b)).slice(0, MAX_CHART_FILES_PER_REPO);
  return { paths, leftOut: all - paths.length };
}

/** Shallow files first so the root of a repo always fits under the cap. */
export function prioritize(paths: string[]): string[] {
  return [...paths].sort((a, b) => {
    const da = a.split("/").length;
    const db = b.split("/").length;
    return da - db || a.localeCompare(b);
  });
}

// ---- Source files, read narrowly for import lines and API hostnames (see source.ts) ----

const SOURCE_EXT = /\.(m?[jt]sx?|c[jt]s|vue|svelte|astro|py|go|rb|php|java|kt|rs|cs|ex|exs)$/i;
// On top of the config skips: hidden folders, vendored copies, generated code, static bundles,
// migrations, mocks, stories and acceptance tests.
const SOURCE_SKIP_DIR =
  /(^|\/)(\.[^/]+|third[_-]party|external|extern|Pods|site-packages|generated|__generated__|gen|public|static|migrations?|stories|mocks?|stubs?|benchmarks?|acceptance|__snapshots__)\//i;
// Tests and test-runner configs, type declarations, minified or bundled files, and generated code
// (protobuf and the like).
const SOURCE_SKIP_FILE =
  /(^|\/)(vitest|jest|playwright|cypress|karma)[\w.-]*\.config\.[^/]+$|\.([\w-]*test|spec|stories|story|e2e|d)\.[^/]+$|\.min\.[^/]+$|[.-](bundle|chunk)\.[^/]+$|[._](generated|gen)\.[^/]+$|(^|\/)(test_[^/]+|conftest)\.py$|_test\.(go|py)$|_spec\.rb$|_pb2(_grpc)?\.py$|\.pb(\.gw)?\.go$|_pb\.[jt]s$|(Tests?|Spec)\.(java|kt|cs)$/;

// The values come from measuring real repos; measure others with `scripts/audit-catalog.ts --caps=…`.
export const MAX_SOURCE_FILES = 300;
export const MAX_SOURCE_BYTES = 100_000;

export function isSourceFile(path: string): boolean {
  return SOURCE_EXT.test(path) && !IGNORED_DIR.test(path) && !SOURCE_SKIP_DIR.test(path) && !SOURCE_SKIP_FILE.test(path);
}

// ---- Env schema files: where an app declares the variables it reads (env-reads.ts) ----

// src/env.ts, env.mjs, env.server.ts, config/env.ts, and the files of an env/ folder (env/server.ts).
const ENV_SCHEMA = /(^|\/)env(\.(server|client|shared))?\.(m?[jt]s|c[jt]s)$|(^|\/)env\/(server|client|shared|index|schema)\.(m?[jt]s|c[jt]s)$/;
/** Read for names whatever else is read: a repo with more of them than this is not declaring variables in them. */
export const MAX_ENV_SCHEMA_FILES = 100;

/** A source file that declares an app's env variables. Read for their names, outside the source-file cap. */
export function isEnvSchema(path: string): boolean {
  return ENV_SCHEMA.test(path) && isSourceFile(path);
}

// A committed env file that isn't an example: .env, .env.test, .env.production, .dev.vars. Never read.
const REAL_ENV = /^(\.env(\.[\w.-]+)?|\.dev\.vars(\.[\w.-]+)?)$/;

/** An env file with real values in it, by its name alone. Xerg never opens one; it can say a repo has them. */
export function isRealEnvFile(path: string): boolean {
  const name = basename(path);
  return REAL_ENV.test(name) && !isEnvExample(path) && !/(^|\/)(node_modules|vendor|dist|build|out|\.next|\.git)\//.test(path);
}

// Words in a path that usually mean the file talks to an outside service. Read those files first:
// a service's own name (stripe.ts, mixpanelClient.ts, betterstack/client.ts), then words like these.
const GENERIC_NAME = new Set(
  "api ai io com ci cloud hub oauth actions developer teams gateway workspace meta short plain bird together insight".split(" "),
);
const SERVICES = new Set(
  TOOLS.flatMap((t) => [...t.id.split("-"), t.label.toLowerCase().replace(/[^a-z0-9]/g, "")]).filter(
    (w) => w.length > 2 && !GENERIC_NAME.has(w),
  ),
);
const LIKELY = new Set(
  ("analytics telemetry tracking track metrics monitoring observability sentry posthog segment email mail mailer " +
    "notification notify sms slack discord webhook payment billing checkout stripe subscription oauth sso storage " +
    "upload s3 bucket queue job cron ai llm openai anthropic gpt embedding vector search integration provider client " +
    "sdk external captcha http fetch").split(" "),
);
const MAYBE = new Set("api service lib util config server env db database redis cache auth worker handler".split(" "));

function likelihood(path: string): number {
  const words = path
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/);
  const among = (set: Set<string>) => words.some((w) => set.has(w) || (w.endsWith("s") && set.has(w.slice(0, -1))));
  return among(SERVICES) ? 3 : among(LIKELY) ? 2 : among(MAYBE) ? 1 : 0;
}

/**
 * The source files to read, from a repo's file list: at most MAX_SOURCE_FILES, none over
 * MAX_SOURCE_BYTES (very large files are generated or data), likely service code first, then shallow.
 */
export function pickSourceFiles(
  entries: { path: string; size?: number }[],
  cap = MAX_SOURCE_FILES,
  maxBytes = MAX_SOURCE_BYTES,
): { paths: string[]; total: number } {
  const eligible = entries.filter((e) => (e.size ?? 0) <= maxBytes && isSourceFile(e.path)).map((e) => e.path);
  const score = new Map(eligible.map((p) => [p, likelihood(p)]));
  const paths = eligible
    .sort((a, b) => score.get(b)! - score.get(a)! || a.split("/").length - b.split("/").length || a.localeCompare(b))
    .slice(0, cap);
  return { paths, total: eligible.length };
}

// ---- Which of a repo's files are read, wherever they come from ----

/** How much of a repo is read. The hosted app always uses HOSTED_LIMITS; the CLI can raise them. */
export interface ReadLimits {
  maxFiles: number;
  maxFileBytes: number;
  maxSourceFiles: number;
  maxSourceBytes: number;
}

export const HOSTED_LIMITS: ReadLimits = {
  maxFiles: MAX_FILES,
  maxFileBytes: MAX_FILE_BYTES,
  maxSourceFiles: MAX_SOURCE_FILES,
  maxSourceBytes: MAX_SOURCE_BYTES,
};

/**
 * The files to read from a repo's file list, by the same rules for every reader (GitHub's API in the
 * app, a checkout on disk in the CLI): config files (shallow ones first, up to maxFiles, none over
 * maxFileBytes), then source files: env schema files first, whatever the cap (isEnvSchema), then
 * the rest up to it (pickSourceFiles). A Helm chart's values.yaml and templates are config files
 * too, within their own limits (chartFiles), and count toward maxFiles. Folders setup leaves out are
 * dropped first, so nothing in them is listed or read. `paths` is every file left, which the scanner
 * uses to find webhook routes and committed env files without reading them. `chartFilesLeftOut`
 * counts chart files not read: over a chart limit, or past maxFiles.
 */
export function selectFiles(
  entries: { path: string; size?: number }[],
  opts: { source?: boolean; skip?: readonly string[]; limits?: ReadLimits } = {},
): { paths: string[]; config: string[]; source: string[]; sourceTotal: number; truncated: boolean; chartFilesLeftOut: number } {
  const limits = opts.limits ?? HOSTED_LIMITS;
  const skip = opts.skip ?? [];
  const kept = skip.length ? entries.filter((e) => !inLeftOut(e.path, skip)) : entries;
  const interesting = kept.filter((e) => (e.size ?? 0) <= limits.maxFileBytes && isInteresting(e.path)).map((e) => e.path);
  const already = new Set(interesting);
  const charts = chartFiles(kept.filter((e) => !already.has(e.path)), interesting.filter((p) => basename(p) === "Chart.yaml"), limits.maxFileBytes);
  const candidates = [...interesting, ...charts.paths];
  const config = prioritize(candidates).slice(0, limits.maxFiles);
  const taken = new Set(config);
  let source: { paths: string[]; total: number } = { paths: [], total: 0 };
  if (opts.source !== false) {
    const rest = kept.filter((e) => !taken.has(e.path));
    const schemas = prioritize(rest.filter((e) => (e.size ?? 0) <= limits.maxSourceBytes && isEnvSchema(e.path)).map((e) => e.path)).slice(0, MAX_ENV_SCHEMA_FILES);
    const first = new Set(schemas);
    const picked = pickSourceFiles(rest.filter((e) => !first.has(e.path)), limits.maxSourceFiles, limits.maxSourceBytes);
    source = { paths: [...schemas, ...picked.paths], total: picked.total + schemas.length };
  }
  return {
    paths: kept.map((e) => e.path),
    config,
    source: source.paths,
    sourceTotal: source.total,
    truncated: candidates.length > limits.maxFiles,
    chartFilesLeftOut: charts.leftOut + charts.paths.filter((p) => !taken.has(p)).length,
  };
}
