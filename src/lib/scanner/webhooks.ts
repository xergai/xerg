import { TOOLS, normalizeEnvName, type ToolSignature } from "./catalog";
import { isSourceFile } from "./paths";

/**
 * Webhooks an app receives: an outside service calling in, the other way round from the calls an
 * app makes. Found without reading more source:
 * - env variable names for the secret a webhook is checked with: STRIPE_WEBHOOK_SECRET,
 *   CLERK_WEBHOOK_SIGNING_SECRET, SLACK_SIGNING_SECRET, QSTASH_CURRENT_SIGNING_KEY…
 *   (STRIPE_WEBHOOK_URL-style names are the other way round: a URL the app posts to);
 * - route file paths with a "webhook" folder or file next to a service's name:
 *   app/api/webhooks/stripe/route.ts, pages/api/stripe/webhook.ts, routes/webhooks.clerk.tsx.
 */

const SECRET = /(^|_)WEBHOOKS?_(SECRET|SIGNING|TOKEN|KEY)|(^|_)SIGNING_SECRET|(^|_)(CURRENT|NEXT)_SIGNING_KEY|(^|_)ENDPOINT_SECRET/;

/** An env variable name for the secret an incoming webhook is checked with. */
export function isWebhookSecret(name: string): boolean {
  const n = normalizeEnvName(name);
  return SECRET.test(n) && !/WEBHOOKS?_URL/.test(n);
}

const WEBHOOK = /^web-?hooks?$/;
/** Names that aren't a service's in a webhook route. */
const NOT_A_SERVICE = new Set(["api", "app", "src", "route", "routes", "index", "handler", "handlers", "server", "v1", "v2", "pages", "lib"]);
/** Route names that differ from a service's id or label. */
const ALIASES: Record<string, string> = { github: "github-api", lemonsqueezy: "lemonsqueezy", ls: "lemonsqueezy" };

const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
let byName: Map<string, ToolSignature> | null = null;
function serviceNamed(word: string): ToolSignature | undefined {
  if (!byName) {
    byName = new Map();
    for (const t of TOOLS) {
      for (const name of [t.id, t.id.replace(/-/g, ""), squash(t.label)]) if (!byName.has(name)) byName.set(name, t);
    }
    for (const [alias, id] of Object.entries(ALIASES)) {
      const t = TOOLS.find((x) => x.id === id);
      if (t) byName.set(alias, t);
    }
  }
  return byName.get(squash(word));
}

/**
 * The service a webhook route file receives from, if the path says so, and the route's URL path
 * as far as it can be told ("/api/webhooks/stripe"; empty outside a route folder), for matching
 * against a service's list of webhook endpoints.
 */
export function webhookRoute(path: string): { tool: ToolSignature; url: string[] } | null {
  if (!isSourceFile(path) || /(^|\/)(__tests__|tests?|spec|e2e|fixtures|mocks?)\//i.test(path) || /\.(test|spec)\.[a-z]+$/i.test(path)) return null;
  // Folders, then the file name without its extension; flat route names split on dots (webhooks.stripe.tsx).
  const parts = path.split("/");
  const file = parts.pop()!.replace(/\.[a-z]+$/i, "");
  const segs = [...parts, ...file.split(".")].map((s) => s.toLowerCase());
  for (let i = 0; i < segs.length; i++) {
    if (!WEBHOOK.test(segs[i])) continue;
    for (const j of [i + 1, i - 1]) {
      const word = segs[j];
      if (!word || NOT_A_SERVICE.has(word) || word.startsWith("[") || word.startsWith("(")) continue;
      const tool = serviceNamed(word);
      if (tool) {
        // The URL path: from the route folder (app, pages, routes) on, without "route"/"index".
        // Outside a route folder it's a handler, and its URL can't be told.
        const start = Math.max(...["app", "pages", "routes"].map((r) => segs.lastIndexOf(r) + 1));
        const url = start ? segs.slice(start).filter((s) => s && !/^(route|index|page)$/.test(s) && !s.startsWith("(")) : [];
        return { tool, url };
      }
    }
  }
  return null;
}

/**
 * Whether a webhook endpoint a service lists (its URL's host and path, as "host/path") is the route
 * found in code: its path ends with the route's URL path, or names the same service next to a
 * "webhook" segment.
 */
export function endpointMatches(endpoint: string, route: { vendor: string; url: string[] }): boolean {
  const segs = endpoint
    .replace(/^[a-z]+:\/\//i, "")
    .split(/[/?#]/)
    .slice(1)
    .map((s) => s.toLowerCase())
    .filter(Boolean);
  if (route.url.length && segs.length >= route.url.length && route.url.every((s, i) => segs[segs.length - route.url.length + i] === s)) return true;
  const named = segs.some((s) => serviceNamed(s)?.id === route.vendor);
  return named && segs.some((s) => WEBHOOK.test(s));
}
