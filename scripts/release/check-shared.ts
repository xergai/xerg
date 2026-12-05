// The modules the CLI shares with the app must bundle without anything hosted-only: no Next.js, Better
// Auth, Stripe, Postgres, PostHog or Vercel, and none of the app's server modules (the database,
// sign-in, workspaces, billing, GitHub). Bundles each shared entry point on its own (nothing written)
// and fails, naming the import chain, if one reaches any of them. CI runs it, so a change in the app
// that drags db.ts into tools.ts fails here, not at release.
//
//   npx tsx scripts/release/check-shared.ts
import { build, type Metafile, type Plugin } from "esbuild";

/** The shared code: what the CLI imports (the browser entries are the viewer's). */
export const SHARED_NODE = [
  "src/lib/scanner/scan.ts",
  "src/lib/scanner/paths.ts",
  "src/lib/scanner/catalog.ts",
  "src/lib/graph/merge.ts",
  "src/lib/graph/history.ts",
  "src/lib/graph/unused.ts",
  "src/lib/graph/view.ts",
  "src/lib/agent/tools.ts",
  "src/lib/agent/mcp.ts",
  "src/lib/agent/normalize.ts",
  "src/lib/agent/codeowners.ts",
  "src/lib/scanner/repo-id.ts",
  "src/lib/scanner/local.ts",
];
export const SHARED_BROWSER = ["src/components/graph-stage.tsx"];

const PACKAGES = /(^|\/)node_modules\/(next|better-auth|better-call|@better-auth\/[^/]+|stripe|pg|pg-[^/]+|posthog-js|@vercel\/[^/]+)\//;
const SERVER = /^src\/lib\/(db|auth|workspaces|quota|mcp-keys|history|seal|email|analytics)\.ts$|^src\/lib\/(billing|github)\/|^src\/lib\/scanner\/github\.ts$|^src\/lib\/agent\/context\.ts$|^src\/app\//;

/**
 * Hosted-only inputs, each with the chain of imports from the entry that pulled it in. `more` is
 * what else the caller keeps out of the shared code, by path.
 */
export function forbidden(meta: Metafile, entry: string, more?: RegExp): string[] {
  const parents = new Map<string, string>();
  const queue = [entry];
  const seen = new Set(queue);
  while (queue.length) {
    const file = queue.shift()!;
    for (const imp of meta.inputs[file]?.imports ?? []) {
      if (imp.external || seen.has(imp.path)) continue;
      seen.add(imp.path);
      parents.set(imp.path, file);
      queue.push(imp.path);
    }
  }
  const chain = (f: string) => {
    const out = [f];
    while (parents.has(out[0])) out.unshift(parents.get(out[0])!);
    return out.join(" → ");
  };
  // One line per package or server module, with the first chain that reaches it.
  const hits = new Map<string, string>();
  for (const f of Object.keys(meta.inputs)) {
    const key = f.match(PACKAGES)?.[2] ?? (SERVER.test(f) || more?.test(f) ? f : null);
    if (key && !hits.has(key)) hits.set(key, `${key}: ${chain(f)}`);
  }
  return [...hits.values()];
}

/** next/dynamic in the app's graph view; the CLI's viewer swaps in its own (React.lazy). */
const nextDynamicShim: Plugin = {
  name: "next-dynamic-shim",
  setup(b) {
    b.onResolve({ filter: /^next\/dynamic$/ }, () => ({ path: "next-dynamic", namespace: "shim" }));
    b.onLoad({ filter: /.*/, namespace: "shim" }, () => ({ contents: "export default function dynamic() { return () => null; }", loader: "js" }));
  },
};

async function check(entry: string, platform: "node" | "browser", more?: RegExp): Promise<string[]> {
  const result = await build({
    entryPoints: [entry],
    bundle: true,
    write: false,
    metafile: true,
    platform,
    format: "esm",
    logLevel: "silent",
    jsx: "automatic",
    plugins: platform === "browser" ? [nextDynamicShim] : [],
  });
  return forbidden(result.metafile, entry, more);
}

export async function main(more?: RegExp) {
  let bad = 0;
  for (const [entries, platform] of [[SHARED_NODE, "node"], [SHARED_BROWSER, "browser"]] as const) {
    for (const entry of entries) {
      const hits = await check(entry, platform, more);
      if (hits.length) {
        bad++;
        console.log(`FAIL ${entry} pulls in hosted-only code:\n  ${hits.join("\n  ")}`);
      } else console.log(`PASS ${entry}`);
    }
  }
  if (bad) process.exit(1);
}

if (process.argv[1]?.endsWith("check-shared.ts")) void main();
