import type { EvidenceSignal } from "../graph/types";
import { TOOLS, matchesPackage, type ToolSignature } from "./catalog";

/**
 * Source files, read narrowly (docs-site/what-xerg-reads.mdx): imports, API hostnames and a few
 * explicit SDK calls matched against the catalog. What comes out is a tool, line number and signal.
 * Never code, and never the hostname itself (a hostname can carry a project or account id).
 */

export interface SourceHit {
  tool: ToolSignature;
  signal?: EvidenceSignal;
  line: number; // 1-based
  via: "import" | "host" | "api-call";
}

/** Names that belong to the repo itself, so its own code isn't taken for an outside service. */
export interface LocalNames {
  npm: Set<string>; // package.json names (workspace packages)
  python: Set<string>; // top-level Python packages and modules
  go: string[]; // go.mod module paths
  self: Set<string>; // the repo's owner and name, squashed: a vendor's own repo isn't calling an outside service
}

type Lang = "js" | "py" | "go" | "rb" | "other";

function language(path: string): Lang {
  const ext = path.slice(path.lastIndexOf(".") + 1).toLowerCase();
  if (/^(m?[jt]sx?|c[jt]s|vue|svelte|astro)$/.test(ext)) return "js";
  if (ext === "py") return "py";
  if (ext === "go") return "go";
  if (ext === "rb") return "rb";
  return "other";
}

const MAX_LINE = 1_000; // longer lines are data or minified code

/** Generated (says so in its first lines) or minified (very long lines on average): skip the file. */
export function isGeneratedOrMinified(content: string): boolean {
  const head = content.split("\n", 6).join("\n");
  if (/@generated|code generated|do not edit|auto-?generated|automatically generated|this file (is|was) generated/i.test(head)) return true;
  const lines = content.split("\n").length;
  return content.length > 5_000 && content.length / lines > 250;
}

// ---- API hostnames ----

interface HostRule {
  tool: ToolSignature;
  host: string; // "api.x.com", or ".x.com" for any subdomain
  path?: string;
}

const RULES: HostRule[] = TOOLS.flatMap((tool) =>
  (tool.hosts ?? []).map((h) => {
    const slash = h.indexOf("/");
    return slash === -1 ? { tool, host: h } : { tool, host: h.slice(0, slash), path: h.slice(slash) };
  }),
);

// Subdomains that are a vendor's website, not its product (a docs link isn't a call).
const SITE_SUBDOMAIN = /^(www|docs?|blog|help|support|status|community|forum|learn|developers?|changelog|academy)\./;

/** The catalog tool an API hostname (and URL path) belongs to. The most specific rule wins. */
export function toolForHost(host: string, path = ""): ToolSignature | undefined {
  let best: HostRule | undefined;
  for (const r of RULES) {
    const ok = r.host.startsWith(".") ? host.endsWith(r.host) && !SITE_SUBDOMAIN.test(host) : host === r.host;
    if (!ok || (r.path && !path.startsWith(r.path))) continue;
    if (!best || r.host.length + (r.path?.length ?? 0) > best.host.length + (best.path?.length ?? 0)) best = r;
  }
  return best?.tool;
}

// scheme://[user[:pass]@]host[/path]: covers https, wss and database or queue URLs.
const URL_HOST = /\b[a-z][a-z0-9+.-]*:\/\/(?:[^\s/@'"`]*@)?([a-z0-9-]+(?:\.[a-z0-9-]+)+)(\/[^\s'"`)]*)?/gi;
// A hostname alone in quotes, e.g. api_host: "us.i.posthog.com".
const QUOTED_HOST = /["'`]([a-z0-9-]+(?:\.[a-z0-9-]+)+)["'`]/gi;
// Template parts like ${region} or {region}. Before a dot they stand for one label
// (https://${region}.ingest.sentry.io); anywhere else they end the hostname (https://api.x.com${path}).
const PLACEHOLDER = /\$\{[^}]*\}|#\{[^}]*\}|\{[\w.]*\}/g;
const LABEL_PLACEHOLDER = /(\$\{[^}]*\}|#\{[^}]*\}|\{[\w.]*\})(?=\.[a-z])/gi;

/** Hostnames on one line: from URLs (with their path) and quoted bare hostnames. */
export function hostsIn(line: string): { host: string; path: string; url: boolean }[] {
  const text = line.replace(LABEL_PLACEHOLDER, "x").replace(PLACEHOLDER, "/");
  const out: { host: string; path: string; url: boolean }[] = [];
  for (const m of text.matchAll(URL_HOST)) out.push({ host: m[1].toLowerCase(), path: m[2] ?? "", url: true });
  for (const m of text.matchAll(QUOTED_HOST)) out.push({ host: m[1].toLowerCase(), path: "", url: false });
  return out;
}

// ---- Import lines ----

const JS_IMPORT = [
  /^\s*(?:import|export)\b[^"'`]*?\bfrom\s*["']([^"']+)["']/, // import x from "y", export * from "y"
  /^\s*import\s*["']([^"']+)["']/, // import "y"
  /^\s*\}\s*from\s*["']([^"']+)["']/, // } from "y", the end of a multi-line import
];
const JS_CALL = /\b(?:require|import)\s*\(\s*["']([^"']+)["']\s*\)/g;
// Package CDNs Deno and the browser import from: esm.sh/stripe@14, cdn.jsdelivr.net/npm/x, …
const PACKAGE_CDN = /^https?:\/\/(?:esm\.sh|esm\.run|cdn\.skypack\.dev|unpkg\.com|cdn\.jsdelivr\.net\/npm|ga\.jspm\.io\/npm:)\/?(?:v\d+\/)?(.+)$/;

/** The npm package a JS import specifier names, or undefined for relative paths, aliases and builtins. */
export function npmPackage(specifier: string): string | undefined {
  let s = specifier.trim();
  if (/^(npm|jsr):/.test(s)) s = s.slice(4).replace(/^\//, "");
  else if (/^https?:\/\//.test(s)) {
    const m = s.match(PACKAGE_CDN);
    if (!m) return undefined;
    s = m[1];
  }
  if (/^([./~#$]|@\/|[a-z]+:)/.test(s)) return undefined; // relative, alias, node:, bun:, virtual: …
  const parts = s.split(/[/?]/);
  const name = s.startsWith("@") ? `${parts[0]}/${parts[1] ?? ""}` : parts[0];
  return name.replace(/(.)@.*$/, "$1") || undefined; // drop @version (not the scope's @)
}

// Python modules whose package is named differently (only catalog packages matter).
const PY_ALIASES: Record<string, string> = {
  discord: "discord.py",
  "segment.analytics": "segment-analytics-python",
  "snowflake.connector": "snowflake-connector-python",
  hubspot: "hubspot-api-client",
  auth0: "auth0-python",
  ldclient: "launchdarkly-server-sdk",
  kafka: "kafka-python",
  MySQLdb: "mysqlclient",
  digitalocean: "python-digitalocean",
  github: "PyGithub",
  atlassian: "atlassian-python-api",
  telegram: "python-telegram-bot",
  telebot: "pyTelegramBotAPI",
  clickhouse_connect: "clickhouse-connect",
  clickhouse_driver: "clickhouse-driver",
  tavily: "tavily-python",
  exa_py: "exa-py",
  deepgram: "deepgram-sdk",
  fireworks: "fireworks-ai",
  xai_sdk: "xai-sdk",
};
const pyName = (s: string) => s.toLowerCase().replace(/[_.]+/g, "-");

/** Package names a Python module path could come from: google.cloud.storage -> google-cloud-storage, google-cloud, google. */
function pyCandidates(module: string): string[] {
  const segs = module.split(".");
  const out: string[] = [];
  for (let k = segs.length; k > 0; k--) {
    const prefix = segs.slice(0, k).join(".");
    if (PY_ALIASES[prefix]) out.push(PY_ALIASES[prefix]);
    out.push(segs.slice(0, k).join("-"));
  }
  return out.map(pyName);
}

/** Module paths a Python import line names. "from a import b" may be the submodule a.b. */
function pyModules(line: string): string[] {
  const ident = (s: string) => s.trim().split(/\s+as\s+/)[0].trim();
  const valid = (s: string) => /^[A-Za-z_][\w.]*$/.test(s);
  const from = line.match(/^\s*from\s+([A-Za-z_][\w.]*)\s+import\s+(.+)$/);
  if (from) {
    const names = from[2].replace(/[()\\]/g, "").split(",").map(ident).filter((n) => /^\w+$/.test(n));
    return [...names.map((n) => `${from[1]}.${n}`), from[1]];
  }
  const imp = line.match(/^\s*import\s+(.+)$/);
  return imp ? imp[1].split(",").map(ident).filter(valid) : [];
}

function toolsForPackage(name: string, field: "npm" | "gems"): ToolSignature[] {
  return TOOLS.filter((t) => matchesPackage(name, t[field]));
}

function toolsForPyModule(module: string): ToolSignature[] {
  const candidates = pyCandidates(module);
  return TOOLS.filter((t) => candidates.some((c) => matchesPackage(c, t.pypi?.map(pyName))));
}

// ---- Explicit hosted SDK calls ----

interface JsToken {
  value: string;
  kind: "name" | "string" | "punct";
  line: number;
}

/** A narrow lexer for import bindings and calls, never evaluating source or keeping arguments. */
function jsCallTokens(content: string): JsToken[] {
  const tokens: JsToken[] = [];
  let i = 0, line = 1;
  type JsxMode = { tag: boolean; closing?: boolean };
  let jsx: JsxMode | undefined;
  const jsxReturns: (JsxMode | undefined)[] = [];
  const jsxExpressions: { braces: number; resume: JsxMode }[] = [];
  const advance = () => { if (content[i] === "\n") line++; i++; };
  const regexEnd = (start: number) => {
    let inClass = false;
    for (let j = start + 1; j < content.length && content[j] !== "\n"; j++) {
      if (content[j] === "\\") { j++; continue; }
      if (content[j] === "[") inClass = true;
      if (content[j] === "]") inClass = false;
      if (content[j] === "/" && !inClass) return j + 1;
    }
    return start;
  };
  const skipLiteral = (quote: string) => {
    const stack: ({ quote: string } | { braces: number })[] = [{ quote }];
    i++;
    while (stack.length && i < content.length) {
      const frame = stack[stack.length - 1], c = content[i], next = content[i + 1];
      if ("quote" in frame) {
        if (c === "\\") { advance(); if (i < content.length) advance(); }
        else if (c === frame.quote) { stack.pop(); advance(); }
        else if (frame.quote === "`" && c === "$" && next === "{") { stack.push({ braces: 1 }); i += 2; }
        else advance();
      } else if (c === "'" || c === '"' || c === "`") { stack.push({ quote: c }); i++; }
      else if (c === "/" && next === "/") { while (i < content.length && content[i] !== "\n") advance(); }
      else if (c === "/" && next === "*") {
        i += 2;
        while (i < content.length && !(content[i] === "*" && content[i + 1] === "/")) advance();
        i += 2;
      } else if (c === "/" && regexEnd(i) > i) i = regexEnd(i);
      else {
        if (c === "{") frame.braces++;
        if (c === "}" && --frame.braces === 0) stack.pop();
        advance();
      }
    }
  };
  while (i < content.length) {
    const c = content[i], next = content[i + 1];
    // JSX text and tag attributes are data; only {...} spans contain JavaScript. Recognize
    // paired tags (or a self-closing tag), avoiding TypeScript's ordinary <T> parameters.
    const tag = c === "<" ? content.slice(i).match(/^<([A-Za-z][$\w.:-]*|)(?=[\s/>])/) : null;
    if (!jsx && tag && (content.includes(`</${tag[1]}`, i + tag[0].length) || /^<[^\n>]*\/>/.test(content.slice(i)))) {
      jsxReturns.push(undefined);
      jsx = { tag: true };
    }
    if (jsx) {
      if (c === "{") {
        jsxExpressions.push({ braces: 1, resume: jsx });
        jsx = undefined;
        tokens.push({ value: "{", kind: "punct", line });
        advance();
      } else if (jsx.tag) {
        if (c === "'" || c === '"') skipLiteral(c);
        else if (c === ">") {
          const selfClosing = /\/\s*$/.test(content.slice(0, i));
          jsx = jsx.closing || selfClosing ? jsxReturns.pop() : { tag: false };
          advance();
        } else advance();
      } else if (c === "<" && next === "/") { jsx = { tag: true, closing: true }; advance(); }
      else if (tag) { jsxReturns.push(jsx); jsx = { tag: true }; advance(); }
      else advance();
      continue;
    }
    if (/\s/.test(c)) { advance(); continue; }
    if (c === "/" && next === "/") {
      while (i < content.length && content[i] !== "\n") advance();
      continue;
    }
    if (c === "/" && next === "*") {
      i += 2;
      while (i < content.length && !(content[i] === "*" && content[i + 1] === "/")) advance();
      i += 2;
      continue;
    }
    if (c === "'" || c === '"' || c === "`") {
      const start = i + 1, at = line;
      skipLiteral(c);
      // Only plain quoted module names matter. Template contents, including interpolations,
      // are deliberately opaque rather than guessing where executable expressions start.
      tokens.push({ value: content.slice(start, i - 1), kind: "string", line: at });
      continue;
    }
    if (c === "/" && regexEnd(i) > i) {
      // Slash-delimited text may be a regex. Prefer missing an ambiguous division expression
      // over treating a regex's contents as executable calls.
      i = regexEnd(i);
      tokens.push({ value: "", kind: "string", line });
      continue;
    }
    const name = content.slice(i).match(/^[$A-Z_a-z][$\w]*/)?.[0];
    if (name) {
      tokens.push({ value: name, kind: "name", line });
      i += name.length;
    } else {
      const value = content.slice(i, i + 2);
      const punct = value === "?." || value === "=>" ? value : c;
      tokens.push({ value: punct, kind: "punct", line });
      i += punct.length;
      const expression = jsxExpressions[jsxExpressions.length - 1];
      if (expression) {
        if (punct === "{") expression.braces++;
        if (punct === "}" && --expression.braces === 0) { jsx = expression.resume; jsxExpressions.pop(); }
      }
    }
  }
  return tokens;
}

/** expo-notifications also works locally; only its Expo token registration call proves Expo Push. */
function expoPushCallLines(content: string): number[] {
  if (!content.includes("expo-notifications") || !content.includes("getExpoPushTokenAsync")) return [];
  const tokens = jsCallTokens(content);
  const longLines = new Set(content.split(/\r?\n/).flatMap((line, i) => line.length > MAX_LINE ? [i + 1] : []));
  const imports = new Set<number>();
  const bindings = new Map<string, "namespace" | "named">();
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i].value !== "import" || tokens[i + 1]?.value === "(" || tokens[i + 1]?.value === "type") continue;
    let end = i + 1;
    while (end < tokens.length && tokens[end].value !== ";" && tokens[end].value !== "from" && tokens[end].kind !== "string") end++;
    if (tokens[end]?.value !== "from" || tokens[end + 1]?.kind !== "string" || tokens[end + 1].value !== "expo-notifications") continue;
    if (tokens.slice(i, end + 2).some((t) => longLines.has(t.line))) continue;
    for (let j = i; j <= end + 1; j++) imports.add(j);
    let named = false;
    for (let j = i + 1; j < end; j++) {
      if (tokens[j].value === "{") named = true;
      if (tokens[j].value === "}") named = false;
      if (tokens[j].value === "*" && tokens[j + 1]?.value === "as" && tokens[j + 2]?.kind === "name")
        bindings.set(tokens[j + 2].value, "namespace");
      if (named && tokens[j].value === "getExpoPushTokenAsync" && ["{", ","].includes(tokens[j - 1]?.value)) {
        const alias = tokens[j + 1]?.value === "as" ? tokens[j + 2] : tokens[j];
        if (alias?.kind === "name") bindings.set(alias.value, "named");
      }
    }
  }
  const lines: number[] = [];
  for (const [name, kind] of bindings) {
    const calls: number[] = [];
    let ambiguous = false;
    for (let i = 0; i < tokens.length; i++) {
      if (imports.has(i) || tokens[i].kind !== "name" || tokens[i].value !== name) continue;
      const previous = tokens[i - 1]?.value, next = tokens[i + 1]?.value;
      if (previous === "." || previous === "?.") continue; // another object's property, not this binding
      // Declared names, parameters, assignments and aliases are deliberately conservative:
      // without scope/type resolution, any ambiguous use invalidates this binding for the file.
      if (["function", "class", "namespace", "new", "*"].includes(previous) ||
        (kind === "namespace" ? next !== "." && next !== "?." : next !== "(")) {
        ambiguous = true;
        break;
      }
      if (kind === "namespace") {
        if (tokens[i + 2]?.value !== "getExpoPushTokenAsync") continue;
        if (tokens[i + 3]?.value !== "(") { ambiguous = true; break; }
      } else {
        // A same-named method declaration is not a call of the imported function.
        let depth = 1, end = i + 2;
        while (end < tokens.length && depth) {
          if (tokens[end].value === "(") depth++;
          if (tokens[end].value === ")") depth--;
          end++;
        }
        if (tokens[end]?.value === "{" || tokens[end]?.value === "=>") { ambiguous = true; break; }
      }
      // Quoted examples and adjacent identifiers aren't call expressions.
      const before = tokens[i - 1];
      const expression = !before || imports.has(i - 1) || (before.kind !== "string" && ![">", "<", "/"].includes(previous) &&
        (before.kind !== "name" || ["await", "return", "yield", "void", "typeof"].includes(previous)));
      if (expression && !longLines.has(tokens[i].line)) calls.push(tokens[i].line);
    }
    if (!ambiguous) lines.push(...calls);
  }
  return lines.sort((a, b) => a - b);
}

// ---- Reading a file ----

const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

function isSelf(tool: ToolSignature, self: Set<string>): boolean {
  const names = [squash(tool.id), squash(tool.label), squash(tool.domain?.split(".")[0] ?? "")];
  return names.some((n) => n && self.has(n));
}

/** owner/name -> the squashed forms a vendor's own repo goes by (getsentry -> sentry, PostHog -> posthog). */
export function selfNames(fullName: string): Set<string> {
  const out = new Set<string>();
  // host/group/name (GitLab and the rest): the host isn't the vendor.
  const parts = fullName.split("/");
  for (const part of parts.length > 2 && parts[0].includes(".") ? parts.slice(1) : parts) {
    const s = squash(part);
    if (!s) continue;
    out.add(s);
    out.add(s.replace(/^(get|use)/, "").replace(/(hq|inc|labs|team|app|dev|io)$/, ""));
  }
  return out;
}

/**
 * A file that names the API hosts of this many different services is a list of them (a catalog, an
 * SDK's providers, an allowlist), not code calling them: its hosts don't count, its imports still do.
 */
export const HOST_LIST_MIN = 8;

/**
 * The catalog tools one source file imports or calls, each with the first line it appears on.
 * Comments, docstrings and very long lines are skipped. Null for generated or minified files.
 * Pass `hosts` to also collect every URL hostname and path seen (scripts/audit-catalog.ts lists the unknown ones).
 */
export function scanSource(
  path: string,
  content: string,
  local: LocalNames,
  hosts?: { host: string; path: string }[],
): SourceHit[] | null {
  if (isGeneratedOrMinified(content)) return null;
  const lang = language(path);
  const hashComments = lang === "py" || lang === "rb" || /\.(exs?|php)$/.test(path);
  const hits: SourceHit[] = [];
  const seen = new Set<string>();
  const add = (tool: ToolSignature, line: number, via: SourceHit["via"], signal?: EvidenceSignal) => {
    const key = `${tool.id}|${signal ?? via}`;
    if (seen.has(key)) return;
    seen.add(key);
    hits.push({ tool, line, via, signal: signal ?? (via === "import" ? "import" : via === "api-call" ? "api-call" : "api-endpoint") });
  };

  const expoPush = TOOLS.find((tool) => tool.id === "expo-push");
  if (lang === "js" && expoPush && !local.npm.has("expo-notifications") && !isSelf(expoPush, local.self)) {
    for (const line of expoPushCallLines(content)) add(expoPush, line, "api-call");
  }

  const calledUrls = new Set<string>();
  if (lang === "js") {
    const tokens = jsCallTokens(content);
    const posthog = TOOLS.find(t=>t.id==="posthog");
    for (let k=0;k<tokens.length-5;k++) {
      if (posthog && !isSelf(posthog,local.self) && tokens.slice(k,k+6).map(t=>t.value).join(" ") === "window . posthog . init (") add(posthog,tokens[k].line,"api-call");
    }
    const constants = new Map<string,string>();
    for (let k=0;k<tokens.length-3;k++) {
      if (tokens[k].value === "const" && tokens[k+1].kind === "name" && tokens[k+2].value === "=" && tokens[k+3].kind === "string") constants.set(tokens[k+1].value,tokens[k+3].value);
    }
    for (let k=0;k<tokens.length-2;k++) {
      if (tokens[k].value !== "fetch" || tokens[k+1].value !== "(" || tokens[k-1]?.value === ".") continue;
      const argument = tokens[k+2];
      const url = argument.kind === "string" ? argument.value : constants.get(argument.value);
      if (url && (tokens[k+3]?.value === "," || tokens[k+3]?.value === ")")) calledUrls.add(url);
    }
  }
  let blockComment = false; // /* … */ opened at the start of a line
  let tripleQuote: "doc" | "string" | null = null; // inside a Python """…""": a docstring, or a string value
  let goImports = false; // inside a Go import ( … ) block
  const seenHosts: { host: string; path: string }[] = [];
  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i];
    const n = i + 1;
    if (line.length > MAX_LINE) continue;
    const trimmed = line.trimStart();

    if (lang === "py") {
      const quotes = (line.match(/"""|'''/g) ?? []).length;
      if (tripleQuote) {
        const was = tripleQuote;
        if (quotes % 2 === 1) tripleQuote = null;
        if (was === "doc") continue;
      } else if (quotes % 2 === 1) {
        tripleQuote = /^[rRbBuUfF]{0,2}("""|''')/.test(trimmed) ? "doc" : "string";
        if (tripleQuote === "doc") continue;
      } else if (quotes && /^[rRbBuUfF]{0,2}("""|''')/.test(trimmed)) continue; // a one-line docstring
    } else if (lang !== "rb") {
      if (blockComment) {
        const end = line.indexOf("*/");
        if (end === -1) continue;
        blockComment = false;
        line = line.slice(end + 2);
      } else if (trimmed.startsWith("/*")) {
        const end = line.indexOf("*/");
        if (end === -1) {
          blockComment = true;
          continue;
        }
        line = line.slice(end + 2);
      }
    }
    const rest = line.trimStart();
    if (rest.startsWith("//") || rest.startsWith("*") || rest.startsWith("<!--") || (hashComments && rest.startsWith("#"))) continue;
    // Drop a trailing comment ("https://" is safe: its "//" follows a colon, not a space).
    line = line.replace(hashComments ? /\s#.*$/ : /(^|\s)\/\/.*$/, "");

    // Import lines
    if (lang === "js") {
      const specs = JS_IMPORT.map((re) => line.match(re)?.[1]).filter((s): s is string => Boolean(s));
      for (const m of line.matchAll(JS_CALL)) specs.push(m[1]);
      for (const spec of specs) {
        const pkg = npmPackage(spec);
        if (pkg && !local.npm.has(pkg)) for (const t of toolsForPackage(pkg, "npm")) add(t, n, "import");
      }
    } else if (lang === "py") {
      for (const mod of pyModules(line)) {
        if (local.python.has(mod.split(".")[0])) continue;
        for (const t of toolsForPyModule(mod)) add(t, n, "import");
      }
    } else if (lang === "go") {
      let spec: string | undefined;
      if (/^\s*import\s*\(\s*$/.test(line)) goImports = true;
      else if (goImports && /^\s*\)/.test(line)) goImports = false;
      else spec = (goImports ? line.match(/^\s*(?:[\w.]+\s+)?"([^"]+)"/) : line.match(/^\s*import\s+(?:[\w.]+\s+)?"([^"]+)"/))?.[1];
      if (spec && !local.go.some((m) => spec === m || spec.startsWith(m + "/")))
        for (const t of TOOLS) if (t.go?.some((p) => spec.startsWith(p))) add(t, n, "import");
    } else if (lang === "rb") {
      const spec = line.match(/^\s*require\s*\(?\s*["']([^"']+)["']/)?.[1];
      if (spec) for (const t of toolsForPackage(spec.split("/")[0], "gems")) add(t, n, "import");
    }

    // API hostnames
    for (const h of hostsIn(line)) {
      if (h.url) seenHosts.push(h);
      let tool = toolForHost(h.host, h.path);
      const navigation = /\[\s*["'](?:Open|Visit|Go to|Manage|Create|Read)\b[^"']*["']\s*,|\b(?:href|helpUrl|dashboardUrl|docsUrl|consoleUrl|guideUrl|manageUrl|help|dashboard)\s*[:=]|window\.open\s*\(/i.test(line);
      const asset = /<(?:img|script)\b|\b(?:src|icon|logo)\s*[:=]/i.test(line);
      const call = [...calledUrls].some(url => line.includes(url)) || lang !== "js" && /\b(?:fetch|axios(?:\.(?:get|post|put|delete|patch))?|requests\.(?:get|post|put|delete)|http\.(?:Get|Post))\s*\(/.test(line);
      // A machine token exchange is an Azure API operation, not user sign-in.
      if (tool?.id === "microsoft-oauth" && /grant_type\s*:\s*["']client_credentials["']/.test(lines.slice(i,i+10).join("\n"))) tool = TOOLS.find(t => t.id === "azure");
      if (tool && !isSelf(tool, local.self)) add(tool, n, "host", navigation ? "navigation" : asset ? "asset-load" : call ? "api-call" : "api-endpoint");
    }
  }
  const byHost = new Set(hits.filter((h) => h.via === "host").map((h) => h.tool.id));
  if (byHost.size >= HOST_LIST_MIN) return hits.filter((h) => h.via !== "host" || h.signal === "api-call" || h.signal === "asset-load" || h.signal === "navigation");
  hosts?.push(...seenHosts);
  return hits;
}
