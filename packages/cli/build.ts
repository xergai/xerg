// Builds the package: one ESM bundle (dist/xerg.js) of the CLI and the code it shares with the app
// (scanner, catalog, graph merge, agent tools), so the package has no dependencies to install, and the
// viewer (dist/viewer/: the app's graph stage as one script, and its CSS, compiled by Tailwind from the
// app's globals.css with the fonts inlined), which `xerg view` serves and `xerg export --html` inlines.
// First it writes the logos the package bundles (scripts/logos.ts: assets/logos.json, from the catalog
// and the two logo sets), and stops at an icon name that is in neither set.
// Fails if the bundle would hold anything hosted-only (scripts/release/check-shared.ts says what), or
// any package whose license isn't on the list below; writes THIRD_PARTY_NOTICES.md with every bundled
// package's license, and puts the repo's LICENSE and NOTICE in the package.
//
//   npm run build -w packages/cli        (npm pack runs it too)
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { compile } from "@tailwindcss/node";
import { Scanner } from "@tailwindcss/oxide";
import { build, type Metafile, type Plugin } from "esbuild";
import { forbidden } from "../../scripts/release/check-shared";
import { bundle as bundleLogos, LOGOS_FILE, summary, type Bundle } from "./scripts/logos";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "../..");
const pkg = JSON.parse(readFileSync(join(here, "package.json"), "utf8")) as { name: string; version: string };

/** Reviewed third-party licenses allowed in the bundle; every dependency retains its license. */
const ALLOWED = new Set(["MIT", "ISC", "BSD-2-Clause", "BSD-3-Clause", "Apache-2.0", "0BSD", "Zlib", "BlueOak-1.0.0", "CC0-1.0", "OFL-1.1"]);

/** The package each bundled file comes from: its folder, from the metafile's input path. */
function packagesOf(meta: Metafile): Map<string, string> {
  const out = new Map<string, string>();
  for (const input of Object.keys(meta.inputs)) {
    const m = /^(.*node_modules\/)((?:@[^/]+\/)?[^/]+)\//.exec(input);
    if (m) out.set(m[2], resolve(here, m[1] + m[2]));
  }
  return out;
}

function licenseText(dir: string): string {
  const file = readdirSync(dir).find((f) => /^(licen[cs]e|copying)(\.(md|txt))?$/i.test(f));
  return file ? readFileSync(join(dir, file), "utf8").trim() : "";
}

/** Fonts, styles and logos the package carries as data, not as bundled code. */
const ASSETS: [name: string, dir: string, what: string][] = [
  ["@fontsource/azeret-mono", "node_modules/@fontsource/azeret-mono", "the Azeret Mono font, inlined in the viewer's CSS"],
  ["@fontsource/geist-mono", "node_modules/@fontsource/geist-mono", "the Geist Mono font, inlined in the viewer's CSS"],
  ["tailwindcss", "node_modules/tailwindcss", "Tailwind CSS's base styles and the utilities the viewer uses, compiled into the viewer's CSS"],
  ["@iconify-json/logos", "node_modules/@iconify-json/logos", "SVG Logos: the colour logos of recognized services, in assets/logos.json"],
  ["simple-icons", "node_modules/simple-icons", "Simple Icons: the one-colour glyphs of recognized services, in assets/logos.json"],
];

function notices(logos: Bundle, ...metas: Metafile[]): string {
  const sections: string[] = [];
  const bad: string[] = [];
  const all = new Map<string, string>();
  for (const meta of metas) for (const [name, dir] of packagesOf(meta)) all.set(name, dir);
  for (const [name, dir] of ASSETS.map(([n, d]) => [n, resolve(repo, d)] as const)) all.set(name, dir);
  for (const [name, dir] of [...all].sort((a, b) => a[0].localeCompare(b[0]))) {
    const p = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as { version: string; license?: string; homepage?: string };
    const license = p.license ?? "UNKNOWN";
    if (!ALLOWED.has(license)) bad.push(`${name}@${p.version}: ${license}`);
    const text = licenseText(dir);
    sections.push(`## ${name} ${p.version}\n\nLicense: ${license}${p.homepage ? `\nHome: ${p.homepage}` : ""}\n\n${text ? text.replace(/^/gm, "    ") : `    (No license file in the package. Its package.json says ${license}.)`}`);
  }
  if (bad.length) throw new Error(`Bundled packages with licenses that aren't on the list:\n  ${bad.join("\n  ")}`);
  const count = (shows: string) => logos.choices.filter((c) => c.shows === shows).length;
  const byHand = Object.entries(JSON.parse(logos.text).byHand as Record<string, string>);
  const { logos: logoSet, glyphs: glyphSet } = logos.sets;
  sections.push(
    [
      "## Logos of recognized services",
      "",
      `The viewer and the exports show a logo for ${count("logo") + count("glyph") + count("file")} of the ${logos.choices.length} services Xerg recognizes. They are in`,
      "the package (assets/logos.json, in dist/xerg.js), so none is fetched. They come from two sets,",
      "each listed above with its license:",
      "",
      `- ${logoSet.name} (${logoSet.home}), ${logoSet.license}, from ${logoSet.package} ${logoSet.version}: ${count("logo")} colour logos, each`,
      "  exactly as the set draws it.",
      `- ${glyphSet.name} (${glyphSet.home}), ${glyphSet.license}, from ${glyphSet.package} ${glyphSet.version}: ${count("glyph")} one-colour glyphs, each`,
      "  in its brand's colour. A glyph Simple Icons lists under a license of its own is left out.",
      byHand.length ? `- Added by hand, each the service's own mark, from the address beside it: ${byHand.map(([file, from]) => `${file} (${from})`).join(", ")}.` : "- None was added by hand.",
      "",
      "The license of a set covers its files. It does not license a brand: every name and logo here",
      "belongs to its owner, and is shown only to name the service a repo uses.",
    ].join("\n"),
  );
  return `# Third-party notices\n\n${pkg.name} ${pkg.version} bundles the packages below. Each keeps its own license, quoted here.\n\n${sections.join("\n\n")}\n`;
}

/** next/dynamic (the app's graph view) as React.lazy, and no WebGPU build of three (3d-force-graph imports it, the graph doesn't use it). */
const viewerShims: Plugin = {
  name: "viewer-shims",
  setup(b) {
    b.onResolve({ filter: /^next\/dynamic$/ }, () => ({ path: join(here, "src/viewer/dynamic-shim.tsx") }));
    b.onResolve({ filter: /^three\/webgpu$/ }, () => ({ path: "three-webgpu", namespace: "stub" }));
    b.onLoad({ filter: /.*/, namespace: "stub" }, () => ({
      contents: 'export class WebGPURenderer { constructor() { throw new Error("WebGPU isn\'t in this build"); } }',
    }));
  },
};

/** @fontsource CSS, with each woff2 file inlined (the woff fallbacks dropped) so fonts need no request. */
function fontCss(): string {
  const parts: string[] = [];
  for (const file of ["@fontsource/azeret-mono/400.css", "@fontsource/azeret-mono/500.css", "@fontsource/geist-mono/400.css"]) {
    const path = join(repo, "node_modules", file);
    const css = readFileSync(path, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    parts.push(
      css.replace(/src:\s*url\(([^)]+\.woff2)\)\s*format\('woff2'\)(?:,\s*url\([^)]+\)\s*format\('woff'\))?/g, (_, rel: string) => {
        const font = readFileSync(join(dirname(path), rel)).toString("base64");
        return `src: url(data:font/woff2;base64,${font}) format('woff2')`;
      }),
    );
  }
  return parts.join("\n");
}

/** The app's globals.css, compiled with only the classes the bundled components use. */
async function viewerCss(meta: Metafile): Promise<string> {
  const sources = Object.keys(meta.inputs)
    .filter((f) => !f.includes("node_modules") && /\.(tsx?|jsx?)$/.test(f))
    .map((f) => resolve(here, f));
  const candidates = new Scanner({}).scanFiles(sources.map((f) => ({ content: readFileSync(f, "utf8"), extension: f.split(".").pop()! })));
  const globals = join(repo, "src/app/globals.css");
  const compiler = await compile(readFileSync(globals, "utf8"), { base: dirname(globals), onDependency: () => {} });
  return `${fontCss()}\n${compiler.build(candidates)}`;
}

async function main() {
  // The logos first: the bundles below carry the file this writes.
  const logos = await bundleLogos();
  writeFileSync(LOGOS_FILE, logos.text);
  console.log(summary(logos));

  rmSync(join(here, "dist"), { recursive: true, force: true });
  mkdirSync(join(here, "dist/viewer"), { recursive: true });

  const viewer = await build({
    entryPoints: [join(here, "src/viewer/main.tsx")],
    outfile: join(here, "dist/viewer/viewer.js"),
    bundle: true,
    platform: "browser",
    format: "iife",
    target: "es2020",
    minify: true,
    jsx: "automatic",
    legalComments: "none",
    metafile: true,
    tsconfig: join(here, "tsconfig.json"),
    // The viewer shows the logos its page carries, and holds none of its own (src/components/tool-logo.tsx).
    define: { "process.env.NODE_ENV": '"production"', "process.env.NEXT_PUBLIC_ALL_LOGOS": '""' },
    plugins: [viewerShims],
    logLevel: "error",
  });
  const viewerHosted = forbidden(viewer.metafile, Object.keys(viewer.metafile.inputs).find((f) => f.endsWith("src/viewer/main.tsx"))!);
  if (viewerHosted.length) throw new Error(`The viewer would bundle hosted-only code:\n  ${viewerHosted.join("\n  ")}`);
  writeFileSync(join(here, "dist/viewer/viewer.css"), await viewerCss(viewer.metafile));
  const result = await build({
    entryPoints: [join(here, "src/main.ts")],
    outfile: join(here, "dist/xerg.js"),
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    minify: false,
    legalComments: "none",
    metafile: true,
    tsconfig: join(here, "tsconfig.json"),
    define: { __XERG_VERSION__: JSON.stringify(pkg.version), __XERG_PACKAGE__: JSON.stringify(pkg.name) },
    // Bundled CommonJS packages call require() for Node's own modules, which an ES module doesn't have.
    banner: { js: '#!/usr/bin/env node\nimport { createRequire as __xergRequire } from "node:module";\nconst require = __xergRequire(import.meta.url);' },
    logLevel: "warning",
  });

  const hosted = forbidden(result.metafile, Object.keys(result.metafile.inputs).find((f) => f.endsWith("src/main.ts"))!);
  if (hosted.length) throw new Error(`The CLI would bundle hosted-only code:\n  ${hosted.join("\n  ")}`);

  writeFileSync(join(here, "THIRD_PARTY_NOTICES.md"), notices(logos, result.metafile, viewer.metafile));
  if (!readFileSync(join(here,"LICENSE"),"utf8").includes("Apache License")) throw new Error("The local core requires its Apache-2.0 license.");
  writeFileSync(
    join(here, "NOTICE"),
    `Xerg local core\nCopyright 2026 Xerg Inc.\nLicensed under Apache-2.0.\n\n${pkg.name} bundles third-party packages, each under its own license: THIRD_PARTY_NOTICES.md.\n`,
  );
  const kb = (f: string) => `${(readFileSync(join(here, f)).length / 1024).toFixed(0)} KB`;
  console.log(
    `dist/xerg.js: ${kb("dist/xerg.js")}, dist/viewer/viewer.js: ${kb("dist/viewer/viewer.js")}, viewer.css: ${kb("dist/viewer/viewer.css")}; ${new Set([...packagesOf(result.metafile).keys(), ...packagesOf(viewer.metafile).keys()]).size} bundled packages`,
  );
  if (!existsSync(join(here, "dist/xerg.js"))) throw new Error("no bundle");
}

main().catch((err) => {
  console.error((err as Error).message);
  process.exit(1);
});
