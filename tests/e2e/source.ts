// Source files, read narrowly: import lines and API hostnames matched to the catalog, kept as file and
// line only. No server and no network. Run: npx tsx tests/e2e/source.ts
// (How the hosted app downloads those files from GitHub is checked in source-fetch.ts.)
import { scanRepo } from "../../src/lib/scanner/scan";
import { isSourceFile, pickSourceFiles, MAX_SOURCE_FILES } from "../../src/lib/scanner/paths";
import { npmPackage, toolForHost } from "../../src/lib/scanner/source";
import type { Graph, RepoFile } from "../../src/lib/graph/types";

let pass = 0, fail = 0;
const check = (ok: unknown, msg: string) => { console.log(`${ok ? "PASS" : "FAIL"} ${msg}`); if (ok) pass++; else fail++; };
const meta = (fullName = "acme/app") => ({ fullName, defaultBranch: "main", url: "", private: true, filesScanned: 0, truncated: false });
const scan = (files: RepoFile[], fullName?: string) => scanRepo(meta(fullName), files);
const tool = (g: Graph, id: string) => g.nodes.find((n) => n.id === `tool:${id}`);
const sourceEv = (g: Graph, id: string) => tool(g, id)?.evidence.filter((e) => e.kind === "source") ?? [];
const ids = (g: Graph) => g.nodes.filter((n) => n.kind === "tool").map((n) => n.id.slice(5)).sort();

// ---- PostHog called over plain HTTP: no SDK, no env name ----
const posthogFile = [
  "import { z } from 'zod';",
  "// Sends marketing events to PostHog without the SDK.",
  "const POSTHOG_CAPTURE_URL = 'https://us.i.posthog.com/i/v0/e/';",
  "export async function capture(key: string, event: string) {",
  "  await fetch(POSTHOG_CAPTURE_URL, { method: 'POST', body: JSON.stringify({ api_key: key, event }) });",
  "}",
].join("\n");
let g = scan([
  { path: "apps/api/package.json", content: '{"name":"@acme/api","dependencies":{"hono":"^4"},"scripts":{"dev":"wrangler dev"}}' },
  { path: "apps/api/src/lib/marketing-analytics.ts", content: posthogFile },
]);
check(tool(g, "posthog"), "PostHog called over plain HTTP is on the graph");
const ph = sourceEv(g, "posthog");
check(ph.length === 1 && ph[0].path === "apps/api/src/lib/marketing-analytics.ts" && ph[0].detail === "API URL, line 3", `evidence is the file and line (${JSON.stringify(ph)})`);
check(!JSON.stringify(g).includes("i/v0/e") && !JSON.stringify(g).includes("us.i.posthog") && !JSON.stringify(g).includes("POSTHOG_CAPTURE_URL"), "no code or hostname is stored");
check(g.edges.some((e) => e.source === "svc:acme/app:apps/api" && e.target === "tool:posthog" && e.kind === "calls"), "the app that calls it is linked to PostHog");

// ---- Imports, attributed to the app in a monorepo ----
g = scan([
  { path: "package.json", content: '{"name":"acme","workspaces":["apps/*"]}' },
  { path: "apps/web/package.json", content: '{"name":"web","dependencies":{"next":"15"}}' },
  { path: "apps/worker/package.json", content: '{"name":"worker","dependencies":{"hono":"4"},"scripts":{"dev":"x"}}' },
  { path: "apps/web/lib/pay.ts", content: 'import Stripe from "stripe";\nexport const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!);' },
  { path: "apps/worker/src/ai.ts", content: 'import {\n  generateText,\n} from "ai";\nimport { anthropic } from "@ai-sdk/anthropic";\nconst OpenAI = require("openai");\nconst m = await import("@sentry/node");' },
]);
check(g.edges.some((e) => e.source === "svc:acme/app:apps/web" && e.target === "tool:stripe"), "import in apps/web links that app to Stripe");
check(!g.edges.some((e) => e.source === "svc:acme/app:apps/worker" && e.target === "tool:stripe"), "…and not the other app");
check(sourceEv(g, "stripe")[0]?.detail === "import, line 1", "import evidence names the line");
check(["anthropic", "openai", "sentry"].every((t) => g.edges.some((e) => e.source === "svc:acme/app:apps/worker" && e.target === `tool:${t}`)), "ES import, require() and import() are all read");

// ---- Expo Push requires a call through an expo-notifications import ----
const expoCall = 'import * as Notifications from "expo-notifications";\nconst token = await Notifications.getExpoPushTokenAsync({ projectId: "private-project" });';
g = scan([
  { path: "apps/mobile/package.json", content: '{"name":"mobile","dependencies":{"expo":"57","expo-notifications":"57"}}' },
  { path: "apps/mobile/src/notifications.ts", content: expoCall },
]);
check(sourceEv(g, "expo-push")[0]?.detail === "API call, line 2", "Expo Push records the hosted token call's line, not just its import");
check(g.edges.some((e) => e.source === "svc:acme/app:apps/mobile" && e.target === "tool:expo-push" && e.kind === "calls"), "Expo Push is attributed to the app that registers the token");
check(!JSON.stringify(g).includes("private-project") && !JSON.stringify(g).includes("getExpoPushTokenAsync"), "Expo Push evidence keeps no source or call arguments");
for (const [label, content, line] of [
  ["namespace alias", 'import * as Push from "expo-notifications";\nawait Push.getExpoPushTokenAsync();', 2],
  ["named import", 'import { getExpoPushTokenAsync } from "expo-notifications";\nawait getExpoPushTokenAsync();', 2],
  ["multiline named alias", 'import {\n getDevicePushTokenAsync,\n getExpoPushTokenAsync as registerPush,\n} from "expo-notifications";\nconst token = await registerPush();', 5],
  ["multiline namespace import", 'import * as\n Push from\n "expo-notifications";\nawait Push.getExpoPushTokenAsync();', 4],
  ["semicolon-free import and call", 'import * as Notifications from "expo-notifications"\nNotifications.getExpoPushTokenAsync()', 2],
  ["call after a nested template", 'import * as Notifications from "expo-notifications";\nconst text = `${`an example`}`;\nawait Notifications.getExpoPushTokenAsync();', 3],
  ["JSX expression", 'import * as Notifications from "expo-notifications";\nconst example = <Text>{Notifications.getExpoPushTokenAsync()}</Text>;', 2],
  ["nested JSX expression", 'import { getExpoPushTokenAsync as registerPush } from "expo-notifications";\nconst example = <Text><Label>Push:</Label>{registerPush()}</Text>;', 2],
] as const) {
  const found = scan([{ path: "src/notifications.ts", content }]);
  check(sourceEv(found, "expo-push")[0]?.detail === `API call, line ${line}`, `Expo Push follows a ${label}`);
}
for (const [label, content] of [
  ["import alone", 'import * as Notifications from "expo-notifications";'],
  ["local notifications", 'import * as Notifications from "expo-notifications";\nNotifications.scheduleNotificationAsync({content: {title: "hello"}});'],
  ["native push token", 'import * as Notifications from "expo-notifications";\nNotifications.getDevicePushTokenAsync();'],
  ["native token aliased to the Expo method name", 'import { getDevicePushTokenAsync as getExpoPushTokenAsync } from "expo-notifications";\ngetExpoPushTokenAsync();'],
  ["default import named like the method", 'import getExpoPushTokenAsync from "expo-notifications";\ngetExpoPushTokenAsync();'],
  ["unrelated object", 'import * as Notifications from "expo-notifications";\nOther.getExpoPushTokenAsync();'],
  ["unrelated package", 'import * as Notifications from "./notifications";\nNotifications.getExpoPushTokenAsync();'],
  ["type-only import", 'import type { getExpoPushTokenAsync } from "expo-notifications";\ngetExpoPushTokenAsync();'],
  ["type-only specifier", 'import { type getExpoPushTokenAsync } from "expo-notifications";\ngetExpoPushTokenAsync();'],
  ["comments", 'import * as Notifications from "expo-notifications";\n/* Notifications.getExpoPushTokenAsync(); */\n// Notifications.getExpoPushTokenAsync();'],
  ["quoted strings", 'import * as Notifications from "expo-notifications";\nconst text = "Notifications.getExpoPushTokenAsync()";\nconst template = `Notifications.getExpoPushTokenAsync()`;'],
  ["nested template strings", 'import * as Notifications from "expo-notifications";\nconst template = `${`Notifications.getExpoPushTokenAsync()`}`;'],
  ["regex literal", 'import * as Notifications from "expo-notifications";\nconst pattern = /Notifications.getExpoPushTokenAsync()/;'],
  ["regex after a condition", 'import * as Notifications from "expo-notifications";\nif (ready) /Notifications.getExpoPushTokenAsync()/;'],
  ["JSX text", 'import * as Notifications from "expo-notifications";\nconst example = <Text>Notifications.getExpoPushTokenAsync()</Text>;'],
  ["JSX prose with punctuation", 'import * as Notifications from "expo-notifications";\nconst example = <Text>Example: (Notifications.getExpoPushTokenAsync())</Text>;'],
  ["named method in JSX prose", 'import { getExpoPushTokenAsync } from "expo-notifications";\nconst example = <Text>Call: getExpoPushTokenAsync()</Text>;'],
  ["namespace shadowed by a parameter", 'import * as Notifications from "expo-notifications";\nfunction run(Notifications) { Notifications.getExpoPushTokenAsync(); }'],
  ["named import shadowed by a parameter", 'import { getExpoPushTokenAsync } from "expo-notifications";\nconst run = (getExpoPushTokenAsync) => getExpoPushTokenAsync();'],
  ["named function declaration", 'import { getExpoPushTokenAsync } from "expo-notifications";\nfunction getExpoPushTokenAsync() {}\ngetExpoPushTokenAsync();'],
  ["same-named object method", 'import { getExpoPushTokenAsync } from "expo-notifications";\nconst other = { getExpoPushTokenAsync() {} };'],
  ["overwritten namespace method", 'import * as Notifications from "expo-notifications";\nNotifications.getExpoPushTokenAsync = other;\nNotifications.getExpoPushTokenAsync();'],
  ["generated source", `// @generated\n${expoCall}`],
  ["very long call line", `import * as Notifications from "expo-notifications";\n${" ".repeat(1_001)}Notifications.getExpoPushTokenAsync();`],
] as const) {
  check(!tool(scan([{ path: "src/notifications.ts", content }]), "expo-push"), `Expo Push ignores ${label}`);
}
check(!tool(scan([{ path: "package.json", content: '{"dependencies":{"expo":"57","expo-notifications":"57"}}' }]), "expo-push"), "Expo and local notification dependencies alone do not imply Expo Push");
check(!tool(scanRepo({ ...meta(), sourceSkipped: true }, [{ path: "src/notifications.ts", content: expoCall }]), "expo-push"), "source off: Expo token calls are not read");

// ---- Deno and CDN imports (Supabase edge functions) ----
check(npmPackage("https://esm.sh/stripe@14.1.0?target=deno") === "stripe", "esm.sh URL -> stripe");
check(npmPackage("npm:@supabase/supabase-js@2") === "@supabase/supabase-js" && npmPackage("jsr:@supabase/supabase-js@2.39") === "@supabase/supabase-js", "npm: and jsr: specifiers");
check(npmPackage("https://esm.sh/v135/@upstash/redis@1.28.0/nodejs") === "@upstash/redis", "esm.sh versioned build path");
check(npmPackage("./lib/stripe") === undefined && npmPackage("@/lib/x") === undefined && npmPackage("node:fs") === undefined && npmPackage("~/x") === undefined, "relative paths, aliases and builtins are not packages");
check(npmPackage("@sentry/nextjs/server") === "@sentry/nextjs" && npmPackage("lodash/get") === "lodash", "subpath imports name the package");
g = scan([{ path: "supabase/functions/checkout/index.ts", content: 'import Stripe from "https://esm.sh/stripe@14?target=deno";\nimport { createClient } from "npm:@supabase/supabase-js@2";' }]);
check(tool(g, "stripe") && tool(g, "supabase"), "edge function imports find Stripe and Supabase");

// ---- Python, Go, Ruby ----
g = scan([
  { path: "app/services/llm.py", content: 'from google import genai\nimport sentry_sdk\nfrom google.cloud import storage\nimport boto3 as aws\n' },
  { path: "app/main.go", content: 'package main\n\nimport (\n\t"fmt"\n\tstripe "github.com/stripe/stripe-go/v76"\n)\n' },
  { path: "lib/uploader.rb", content: 'require "aws-sdk-s3"\nrequire_relative "./x"\n' },
]);
check(["google-ai", "sentry", "gcp", "aws", "stripe"].every((t) => tool(g, t)), `Python and Go imports (${ids(g).join(", ")})`);
check(sourceEv(g, "aws").some((e) => e.path === "lib/uploader.rb"), "Ruby require");
g = scan([
  { path: "stripe/__init__.py", content: "" },
  { path: "stripe/api.py", content: "import stripe\nfrom stripe.models import Charge\n" },
]);
check(!tool(g, "stripe"), "a repo's own Python package isn't taken for the service");
g = scan([
  { path: "go.mod", content: "module github.com/stripe/stripe-go/v76\n" },
  { path: "client.go", content: 'package stripe\nimport "github.com/stripe/stripe-go/v76/form"\n' },
]);
check(!tool(g, "stripe"), "a repo's own Go module isn't taken for the service");

// ---- What isn't read ----
g = scan([
  { path: "src/notes.ts", content: "// Docs: https://api.openai.com/v1/chat\n/*\n * https://api.anthropic.com/v1/messages\n */\nconst x = 1; // https://hooks.slack.com/x" },
  { path: "src/notes.py", content: '"""\nCalls https://api.openai.com/v1 for completions.\n"""\n# https://api.anthropic.com\nx = 1  # https://hooks.slack.com/x\n' },
]);
check(ids(g).length === 0, `comments and docstrings are skipped (${ids(g).join(", ")})`);
g = scan([
  { path: "src/links.ts", content: 'const a = "https://docs.stripe.com/api";\nconst b = "https://posthog.com/docs";\nconst c = "https://www.twilio.com/en-us";\nconst d = "https://neon.tech/pricing";' },
]);
check(ids(g).length === 0, `docs and marketing sites aren't calls (${ids(g).join(", ")})`);
g = scan([{ path: "src/x.ts", content: 'fetch("https://api.unknown-vendor.io/v1");\nconst h = "api.another.dev";' }]);
check(g.nodes.length === 1, "hostnames that aren't in the catalog add nothing");
check(!isSourceFile("src/pay.test.ts") && !isSourceFile("web/a.clienttest.ts") && !isSourceFile("app/test_pay.py") && !isSourceFile("pay_test.go"), "test files are skipped");
check(!isSourceFile("node_modules/stripe/index.js") && !isSourceFile("vendor/x.go") && !isSourceFile("third_party/x.py") && !isSourceFile("public/js/app.min.js"), "vendored and minified files are skipped");
check(!isSourceFile("src/gen/api.pb.go") && !isSourceFile("api_pb2.py") && !isSourceFile("src/__generated__/schema.ts") && !isSourceFile("types/index.d.ts"), "generated code and type declarations are skipped");
check(!isSourceFile(".github/actions/x/index.js") && !isSourceFile("vitest.config.ts") && !isSourceFile("db/migrations/001.py"), "hidden folders, test configs and migrations are skipped");
check(isSourceFile("src/app/api/route.ts") && isSourceFile("app/models.py") && isSourceFile("cmd/server/main.go") && isSourceFile("src/Hero.svelte"), "ordinary source files are read");
g = scan([
  { path: "src/client.ts", content: "// @generated by openapi-typescript. DO NOT EDIT.\nconst base = 'https://api.stripe.com';" },
  { path: "src/bundle.js", content: `var a="https://api.openai.com";${"x=1;".repeat(3000)}` },
  { path: "src/data.ts", content: `export const big = "${"y".repeat(1200)} https://api.resend.com";\n` },
]);
check(ids(g).length === 0, `generated files, minified code and very long lines are skipped (${ids(g).join(", ")})`);
check(scan([{ path: "src/x.ts", content: "const x = 1;" }]).nodes[0].meta["Source files read"] === "1", "the repo says how many source files were read");

// ---- Hostnames ----
check(toolForHost("o12.ingest.us.sentry.io")?.id === "sentry" && toolForHost("xyz.supabase.co")?.id === "supabase", "subdomain rules");
check(toolForHost("generativelanguage.googleapis.com")?.id === "google-ai" && toolForHost("storage.googleapis.com")?.id === "gcp", "Google APIs are matched to the right service");
check(toolForHost("slack.com", "/api/chat.postMessage")?.id === "slack" && !toolForHost("slack.com", "/intl/en-gb"), "path rules: slack.com/api is Slack, its website isn't");
check(!toolForHost("api.openai.com.attacker.example") && !toolForHost("notstripe.com"), "lookalike hosts don't match");
check(toolForHost("challenges.cloudflare.com", "/turnstile/v0/siteverify")?.id === "cloudflare" && !toolForHost("challenges.cloudflare.com"), "Turnstile is a call; the bare challenge host isn't");
g = scan([
  { path: "src/sentry.ts", content: 'const dsn = "https://abc123def@o12345.ingest.us.sentry.io/678";\nconst url = `https://${region}.i.posthog.com/capture`;\nconst api = `https://api.clerk.com${path}`;' },
  { path: "src/db.py", content: 'url = f"https://{project}.supabase.co/rest/v1"\nr = redis.Redis(host="eu1-fit-ox.upstash.io")\n' },
]);
check(["sentry", "posthog", "clerk", "supabase", "upstash"].every((t) => tool(g, t)), `DSNs, template URLs and bare quoted hosts (${ids(g).join(", ")})`);
check(!JSON.stringify(g).includes("abc123def") && !JSON.stringify(g).includes("o12345") && !JSON.stringify(g).includes("eu1-fit-ox"), "keys and project ids in hostnames are never stored");
check(g.edges.some((e) => e.target === "tool:supabase" && e.kind === "references"), "a database API address alone is a reference, not storage proof");
g = scan([{ path: "src/domains.ts", content: 'await fetch("https://api.vercel.com/v10/projects");' }]);
check(g.edges.some((e) => e.target === "tool:vercel" && e.kind === "calls"), "calling a host's API is calls, not deploys-to");
g = scan([{ path: "src/track.ts", content: 'fetch("https://us.i.posthog.com/capture");' }], "PostHog/posthog");
check(!tool(g, "posthog"), "a vendor's own repo isn't calling an outside service");

// ---- Catalog entries added from the audit of public repos ----
g = scan([
  { path: ".env.example", content: "TINY_BIRD_API_KEY=\nNEXT_PRIVATE_PLAIN_API_KEY=\nNEXT_PRIVATE_MAILCHANNELS_API_KEY=\nTAVILY_API_KEY=\n" },
  { path: "docker-compose.yml", content: "services:\n  ch:\n    image: clickhouse/clickhouse-server:24.3\n" },
  { path: "src/lib/tinybird.ts", content: 'import { Tinybird } from "@chronark/zod-bird";' },
  { path: "src/lib/llm.ts", content: 'const base = "https://api.groq.com/openai/v1";\nimport { createMistral } from "@ai-sdk/mistral";' },
  { path: "src/lib/sso.ts", content: 'const issuer = `https://login.microsoftonline.com/${tenant}/v2.0`;' },
  { path: "src/lib/pixels.ts", content: 's.src = "https://connect.facebook.net/en_US/fbevents.js";' },
  { path: "app/notify.py", content: 'requests.post(f"https://api.telegram.org/bot{token}/sendMessage")\nfrom tavily import TavilyClient\n' },
]);
check(["tinybird", "plain", "mailchannels", "tavily", "clickhouse", "groq", "mistral", "microsoft-oauth", "meta-pixel", "telegram"].every((t) => tool(g, t)), `new catalog entries are found (${ids(g).join(", ")})`);
g = scan([{ path: "studio/queries.ts", content: 'import groq from "groq";\nexport const q = groq`*[_type == "post"]`;' }]);
check(!tool(g, "groq"), "Sanity's groq package isn't Groq");

// ---- Limits ----
g = scan(Array.from({ length: 30 }, (_, i) => ({ path: `src/f${i}.ts`, content: 'import Stripe from "stripe";' })));
check(sourceEv(g, "stripe").length === 20, `source evidence is capped per tool (${sourceEv(g, "stripe").length})`);
const many = Array.from({ length: 500 }, (_, i) => ({ path: `src/components/c${i}.tsx`, size: 2_000 }));
const picked = pickSourceFiles([...many, { path: "src/lib/stripe.ts", size: 3_000 }, { path: "src/big.ts", size: 500_000 }, { path: "src/x/analytics.ts", size: 1_000 }]);
check(picked.paths.length === MAX_SOURCE_FILES && picked.total === 502, `at most ${MAX_SOURCE_FILES} source files; very large files don't count (${picked.paths.length} of ${picked.total})`);
check(picked.paths[0] === "src/lib/stripe.ts" && picked.paths[1] === "src/x/analytics.ts", `files named for a service come first (${picked.paths.slice(0, 2).join(", ")})`);

console.log(`${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
