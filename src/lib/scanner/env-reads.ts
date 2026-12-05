import { unique } from "./parsers";
import { isGeneratedOrMinified } from "./source";

/**
 * Env variable names from where teams declare and read them, beside example env files: env schema
 * files (src/env.ts), reads in source files (process.env.NAME), Dockerfiles (ARG and ENV), Compose
 * files ("environment" entries) and Kubernetes or Helm YAML. Names only. A value is never kept, and
 * nothing here opens a real .env file (paths.ts never selects one).
 */

// As teams write them: capitals, digits and underscores, three characters or more.
const NAME = "[A-Z][A-Z0-9_]{2,}";
const isName = (s: string) => new RegExp(`^${NAME}$`).test(s);

// Names every machine, runtime or image build has. They say nothing about what an app depends on.
const SYSTEM =
  /^(PATH|HOME|USER|SHELL|PWD|TERM|LANG|LANGUAGE|LC_[A-Z_]+|HOSTNAME|TMPDIR|TMP|TEMP|NODE_ENV|NODE_OPTIONS|NODE_PATH|DEBIAN_FRONTEND|(TARGET|BUILD)(PLATFORM|OS|ARCH|VARIANT))$/;

const names = (found: Iterable<string>) => unique([...found].filter((n) => isName(n) && !SYSTEM.test(n)));

const MAX_LINE = 1_000; // longer lines are data or minified code

/** A file's lines without whole-line comments and trailing ones, so a name in a comment isn't taken for a read. */
function codeLines(content: string, hash: boolean): string[] {
  const out: string[] = [];
  let block = false; // inside /* … */
  for (let line of content.split(/\r?\n/)) {
    if (line.length > MAX_LINE) continue;
    if (!hash) {
      // As source.ts reads them: a block comment is one that opens at the start of a line.
      if (block) {
        const end = line.indexOf("*/");
        if (end === -1) continue;
        block = false;
        line = line.slice(end + 2);
      } else if (line.trimStart().startsWith("/*")) {
        const end = line.indexOf("*/");
        if (end === -1) {
          block = true;
          continue;
        }
        line = line.slice(end + 2);
      }
    }
    const rest = line.trimStart();
    if (rest.startsWith("//") || rest.startsWith("*") || (hash && rest.startsWith("#"))) continue;
    out.push(line.replace(hash ? /\s#.*$/ : /(^|\s)\/\/.*$/, ""));
  }
  return out;
}

type Lang = "js" | "py" | "go" | "rb" | null;

function language(path: string): Lang {
  const ext = path.slice(path.lastIndexOf(".") + 1).toLowerCase();
  if (/^(m?[jt]sx?|c[jt]s|vue|svelte|astro)$/.test(ext)) return "js";
  return ext === "py" ? "py" : ext === "go" ? "go" : ext === "rb" ? "rb" : null;
}

// What each language reads its environment with. Every pattern captures the name alone.
const READS: Record<Exclude<Lang, null>, RegExp[]> = {
  js: [
    new RegExp(`\\benv(?:\\(\\))?\\??\\.(${NAME})\\b`, "g"), // process.env.X, import.meta.env.X, Bun.env.X, c.env.X, env.X, env().X
    new RegExp(`\\benv(?:\\(\\))?\\??\\.?\\[\\s*["'\`](${NAME})["'\`]\\s*\\]`, "g"), // process.env["X"]
    new RegExp(`\\benv\\.get\\(\\s*["'\`](${NAME})["'\`]`, "g"), // Deno.env.get("X")
  ],
  py: [
    new RegExp(`\\benviron(?:\\.get\\(|\\[)\\s*["'](${NAME})["']`, "g"), // os.environ["X"], os.environ.get("X")
    new RegExp(`\\bgetenv\\(\\s*["'](${NAME})["']`, "g"), // os.getenv("X")
    new RegExp(`\\benv(?:\\.\\w+)?\\(\\s*["'](${NAME})["']`, "g"), // django-environ: env("X"), env.str("X")
  ],
  go: [
    new RegExp(`\\bos\\.(?:Getenv|LookupEnv)\\(\\s*"(${NAME})"`, "g"),
    new RegExp(`\\benv(?:config)?:"(${NAME})[",]`, "g"), // struct tags: \`env:"X"\`, \`envconfig:"X"\`
  ],
  rb: [new RegExp(`\\bENV(?:\\.fetch\\(|\\[)\\s*["'](${NAME})["']`, "g")],
};

// const { A, B: alias, C = "x" } = process.env
const JS_DESTRUCTURED = /\{([^{}]*)\}\s*=\s*(?:process\.env|import\.meta\.env)\b/g;

/**
 * The env variable names a source file reads, in the languages source.ts handles: JavaScript and
 * TypeScript, Python, Go and Ruby. Empty for generated or minified files, and for other languages.
 */
export function envReads(path: string, content: string): string[] {
  const lang = language(path);
  if (!lang || isGeneratedOrMinified(content)) return [];
  const found: string[] = [];
  const text = codeLines(content, lang === "py" || lang === "rb").join("\n");
  for (const re of READS[lang]) for (const m of text.matchAll(re)) found.push(m[1]);
  if (lang === "js") for (const m of text.matchAll(JS_DESTRUCTURED)) for (const part of m[1].split(",")) found.push(part.trim().split(/[\s:=]/)[0]);
  return names(found);
}

/**
 * The names an env schema file declares (src/env.ts, env.mjs, env/server.ts): the keys of its
 * schema, as zod, t3-env and envalid write them (`NAME: z.string()`), and whatever it reads directly.
 */
export function envSchemaNames(path: string, content: string): string[] {
  if (isGeneratedOrMinified(content)) return [];
  const found = envReads(path, content);
  const key = new RegExp(`^\\s*["']?(${NAME})["']?\\s*:`);
  for (const line of codeLines(content, false)) {
    const m = line.match(key);
    if (m) found.push(m[1]);
  }
  return names(found);
}

/** Words on a Dockerfile line, with quoted values kept whole (they are dropped, not read). */
function words(text: string): string[] {
  return text.match(/(?:[^\s"']+|"(?:\\.|[^"\\])*"|'[^']*')+/g) ?? [];
}

/** The names a Dockerfile declares with ARG and ENV, across continued lines. Values are dropped. */
export function dockerfileEnvNames(content: string): string[] {
  const found: string[] = [];
  const logical = content.replace(/\\[ \t]*\r?\n/g, " ").split(/\r?\n/);
  for (const line of logical) {
    const m = line.match(/^\s*(ARG|ENV)\s+(.+)$/i);
    if (!m) continue;
    const parts = words(m[2]);
    // ENV NAME value (the old form) names one variable; ENV A=1 B=2 and ARG A=1 B name several.
    if (m[1].toUpperCase() === "ENV" && parts[0] && !parts[0].includes("=")) found.push(parts[0]);
    else for (const part of parts) found.push(part.split("=")[0]);
  }
  return names(found);
}

const indentOf = (line: string) => line.length - line.trimStart().length;

/** The names under a Compose file's "environment" keys: `- NAME=value`, `- NAME` and `NAME: value`. */
export function composeEnvNames(content: string): string[] {
  const found: string[] = [];
  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const head = lines[i].match(/^(\s*)environment:\s*(.*)$/);
    if (!head) continue;
    const inline = head[2].replace(/\s+#.*$/, "").trim();
    if (inline.startsWith("{") || inline.startsWith("[")) {
      for (const part of inline.replace(/^[{[]|[}\]]$/g, "").split(",")) found.push(part.trim().replace(/^["']/, "").split(/[=:"']/)[0].trim());
      continue;
    }
    if (inline && !inline.startsWith("&")) continue; // a scalar, or an alias to a block elsewhere
    const base = head[1].length;
    for (let j = i + 1; j < lines.length; j++) {
      const line = lines[j];
      if (!line.trim() || line.trimStart().startsWith("#")) continue;
      // A list may sit at its key's own indentation; anything else that far left ends the block.
      if (indentOf(line) < base || (indentOf(line) === base && !line.trimStart().startsWith("-"))) break;
      const entry = line.trim().replace(/^-\s*/, "").replace(/^["']/, "");
      found.push(entry.split(/[=:"'\s]/)[0]);
    }
  }
  return names(found);
}

// Keys whose children are a container's environment: Kubernetes' own, and the ones charts' values use.
const ENV_KEY = /^(env|extraEnv|extraEnvs|extraEnvVars|envVars)$/;
const REF_KEY = /^(secretKeyRef|configMapKeyRef)$/;
const unquote = (s: string) => s.replace(/^["']|["']$/g, "");

/**
 * The env variable names in a Kubernetes manifest or a Helm chart's values.yaml and templates, taken
 * only from where a variable is named:
 * - under `env` (and `extraEnv`, `extraEnvVars`, `envVars`): `- name: NAME` entries, or NAME keys when it holds keys and not a list;
 * - `key: NAME` under `secretKeyRef` or `configMapKeyRef`;
 * - the NAME keys of a ConfigMap's or Secret's `data` and `stringData`, which `envFrom` hands to a container.
 * Never another key, a comment, a template action, or the text of a file or script kept in a block
 * scalar. Never a value.
 */
export function kubernetesEnvNames(content: string): string[] {
  const found: string[] = [];
  for (const doc of content.split(/^---.*$/m)) {
    const lines = doc.split(/\r?\n/);
    const kind = lines.map((l) => l.match(/^kind:\s*["']?(\w+)/)?.[1]).find(Boolean);
    const holdsEnv = kind === "ConfigMap" || kind === "Secret";
    // The blocks a line can be inside whose children name variables, innermost last.
    const open: { at: number; what: "env" | "data" | "ref"; child?: number }[] = [];
    let scalar = -1; // inside a block scalar opened at this indentation: its lines are text, not YAML
    for (const raw of lines) {
      if (raw.length > MAX_LINE || !raw.trim()) continue;
      const indent = indentOf(raw);
      if (scalar >= 0) {
        if (indent > scalar) continue;
        scalar = -1;
      }
      const text = raw.trim();
      if (text.startsWith("#") || text.startsWith("{{")) continue;
      const dashes = text.match(/^(-\s+)+/)?.[0].length ?? 0;
      const column = indent + dashes; // where the key itself starts: after a list entry's dash
      // Leave the blocks this line isn't inside. A list may sit at its key's own indentation.
      while (open.length && !(indent > open[open.length - 1].at || (dashes > 0 && indent === open[open.length - 1].at))) open.pop();
      const m = text.slice(dashes).match(/^["']?([A-Za-z_][\w.-]*)["']?\s*:(?:\s+(.*))?$/);
      if (!m) {
        if (/^[|>][+-]?\d*$/.test(text.slice(dashes))) scalar = indent;
        continue;
      }
      const key = m[1];
      const rest = (m[2] ?? "").replace(/\s+#.*$/, "").trim();
      if (/^[|>][+-]?\d*$/.test(rest)) scalar = indent;

      const inside = open[open.length - 1];
      if (inside) {
        const direct = inside.child === undefined || column === inside.child;
        inside.child ??= column;
        if (inside.what === "ref") {
          if (key === "key") found.push(unquote(rest));
        } else if (inside.what === "env" && key === "name") found.push(unquote(rest));
        else if (direct) found.push(key);
      }

      // valueFrom: { secretKeyRef: { name: s, key: NAME } }, written on one line
      for (const ref of rest.matchAll(/\b(?:secretKeyRef|configMapKeyRef)\s*:\s*\{[^{}]*?\bkey:\s*["']?([A-Za-z_][A-Za-z0-9_]*)/g)) found.push(ref[1]);

      if (ENV_KEY.test(key)) {
        if (!rest) open.push({ at: column, what: "env" });
        else if (rest.startsWith("{")) for (const part of rest.slice(1, rest.lastIndexOf("}")).split(",")) found.push(unquote(part.split(":")[0].trim()));
        else if (rest.startsWith("[")) for (const named of rest.matchAll(/\bname:\s*["']?([A-Za-z_][A-Za-z0-9_]*)/g)) found.push(named[1]);
      } else if (REF_KEY.test(key)) {
        if (!rest) open.push({ at: column, what: "ref" });
        else for (const keyed of rest.matchAll(/\bkey:\s*["']?([A-Za-z_][A-Za-z0-9_]*)/g)) found.push(keyed[1]);
      } else if (holdsEnv && column === 0 && (key === "data" || key === "stringData") && !rest) {
        open.push({ at: column, what: "data" });
      }
    }
  }
  return names(found);
}
