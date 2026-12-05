// Makes assets/logos.json: the icon Xerg bundles for each recognized service, so the viewer and the
// exports show logos and fetch nothing when a person runs Xerg. build.ts runs this first; it is the
// one step that reads the catalog and writes that file.
//
// Each catalog entry names its icon (src/lib/scanner/catalog.ts, `icon`). For each service this
// takes the first of these that shows clearly:
//   1. a file added by hand (`icon.file`, in assets/logos-by-hand/, with the vendor page it came from);
//   2. its colour logo in SVG Logos (`icon.logo`), exactly as the set draws it;
//   3. its one-colour glyph in Simple Icons (`icon.glyph`), in the brand's colour.
// With none, the views draw its initials. Both sets are dev dependencies, pinned by the lockfile
// (@iconify-json/logos and simple-icons), so nothing is downloaded here either. A name that is in
// neither set stops the build, and so does a glyph Simple Icons lists under a license of its own.
//
// "Shows clearly" is measured, not judged: each candidate is drawn on the tile the views draw under
// a logo, for the light ground and for the dark one, and the ink that stands out from the tile is
// counted (STANDS_OUT, FILLS, LONGEST below).
//
//   npx tsx packages/cli/scripts/logos.ts            # writes assets/logos.json and says what it chose
//   npx tsx packages/cli/scripts/logos.ts --check    # fails if assets/logos.json is not what it would write
//   npx tsx packages/cli/scripts/logos.ts --json     # what it chose for each service, as data
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { initWasm, Resvg } from "@resvg/resvg-wasm";
import { TOOLS, type ToolSignature } from "../../../src/lib/scanner/catalog";
import { logoSvg, type BundledLogo } from "../src/export/logo-svg";

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
/** The file this writes. */
export const LOGOS_FILE = join(here, "../assets/logos.json");
/** Logo files added by hand, and the vendor page each came from. */
export const BY_HAND = join(here, "../assets/logos-by-hand");

/**
 * The tile the views draw under a logo, on the light ground and on the dark one. It is white on
 * both: src/components/graph-network.tsx (2D), graph/visuals.ts (3D), graph/graph-grid.tsx (the
 * grid) and tool-logo.tsx (lists and details) all fill it with #ffffff whatever the theme. If a
 * view ever draws another tile on one ground, change it here and every icon is measured again.
 */
export const TILES = { light: "#ffffff", dark: "#ffffff" } as const;
/**
 * Ink stands out from the tile when the contrast between them is at least this (the WCAG ratio:
 * 1 is no difference, 21 is black on white). The bar is low on purpose. It stops artwork drawn for
 * a dark ground (white, or nearly white), and keeps a brand's own light colour: the lightest glyph
 * Xerg bundles, ClickHouse's, measures 1.5. Turso's and Paddle's measure 1.3, too faint to make out
 * on the tile, so those two show their initials.
 */
export const STANDS_OUT = 1.4;
/** An icon shows clearly when the ink that stands out fills at least this much of its box… */
export const FILLS = 0.1;
/**
 * …and its shape is at most this many times longer than it is wide. A wider one is nearly always a
 * wordmark: in a square tile a few pixels across, a line of text nobody can read. The widest mark
 * Xerg bundles is Cloudflare's cloud, at 2.2; the narrowest wordmark turned away is Stripe's, at 2.4.
 */
export const LONGEST = 2.3;
/**
 * Files added by hand that a person has looked at on the tile and passed, though the measure turns
 * them away, each with why. The measure is unchanged for every other icon.
 */
export const LOOKED_AT: Record<string, string> = {
  "rb2b.svg": "black letters on a bright green tile: the green is nearly as bright as white by the measure, and plain to see on a white ground and a black one",
};
/** Pixels a side each candidate is drawn at to be measured. */
const BOX = 128;

type Kind = "file" | "logo" | "glyph";
export interface Choice {
  id: string;
  label: string;
  /** What the views show for it. */
  shows: Kind | "initials";
  /** Named in the catalog and passed over, each with why. */
  passedOver: { kind: Kind; name: string; why: string }[];
}
export interface Bundle {
  /** The text of assets/logos.json. */
  text: string;
  choices: Choice[];
  sets: { logos: SetInfo; glyphs: SetInfo };
}
interface SetInfo {
  name: string;
  package: string;
  version: string;
  license: string;
  home: string;
}

const linear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const luminance = (r: number, g: number, b: number) => 0.2126 * linear(r / 255) + 0.7152 * linear(g / 255) + 0.0722 * linear(b / 255);
const hexRgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];

let ready: Promise<void> | null = null;
/** How one icon reads on one tile: how much of its box stands out, how much has any ink, and its shape. */
async function measure(svg: string, tile: string) {
  ready ??= initWasm(readFileSync(require.resolve("@resvg/resvg-wasm/index_bg.wasm")));
  await ready;
  const renderer = new Resvg(svg, { fitTo: { mode: "width", value: BOX }, background: tile });
  const image = renderer.render();
  const px = image.pixels;
  const [tr, tg, tb] = hexRgb(tile);
  const ground = luminance(tr, tg, tb);
  let stands = 0;
  let inked = 0;
  let left = BOX, top = BOX, right = -1, bottom = -1;
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      const i = (y * image.width + x) * 4;
      if (Math.abs(px[i] - tr) + Math.abs(px[i + 1] - tg) + Math.abs(px[i + 2] - tb) > 12) inked++;
      const l = luminance(px[i], px[i + 1], px[i + 2]);
      if ((Math.max(l, ground) + 0.05) / (Math.min(l, ground) + 0.05) < STANDS_OUT) continue;
      stands++;
      if (x < left) left = x;
      if (x > right) right = x;
      if (y < top) top = y;
      if (y > bottom) bottom = y;
    }
  }
  image.free();
  renderer.free();
  const w = right - left + 1;
  const h = bottom - top + 1;
  return { fills: stands / (BOX * BOX), inked: inked / (BOX * BOX), wide: w >= h, longer: stands ? Math.max(w, h) / Math.min(w, h) : 1 };
}

const percent = (share: number) => `${Math.round(share * 100)}%`;
/** Why an icon does not show clearly, or null when it does. */
function unclear(m: Awaited<ReturnType<typeof measure>>): string | null {
  if (m.fills < FILLS && m.inked >= FILLS) return `too light: ${percent(m.fills)} of its box stands out from the tile`;
  if (m.longer > LONGEST) return `too ${m.wide ? "wide" : "tall"} for a square tile: ${m.longer.toFixed(1)} times ${m.wide ? "wider than tall" : "taller than wide"}`;
  if (m.fills < FILLS) return `too thin: it fills ${percent(m.fills)} of its box`;
  return null;
}

/** The viewBox and the drawing of an SVG file added by hand. */
function byHandLogo(file: string, text: string): Extract<BundledLogo, { body: string }> {
  const root = /<svg\b([^>]*)>([\s\S]*)<\/svg>\s*$/.exec(text);
  const box = root && /\bviewBox="\s*(-?[\d.]+)[ ,]+(-?[\d.]+)[ ,]+([\d.]+)[ ,]+([\d.]+)\s*"/.exec(root[1]);
  if (!root || !box) throw new Error(`${file} needs to be one <svg> with a viewBox.`);
  const [left, top, width, height] = box.slice(1).map(Number);
  return { from: `By hand: ${file}`, body: root[2].trim(), width, height, ...(left ? { left } : {}), ...(top ? { top } : {}) };
}

/**
 * Reads the catalog and both sets, and chooses each service's icon. Throws on a name that does not
 * resolve. `tools` is the catalog; the tests give made-up entries.
 */
export async function bundle(tools: Pick<ToolSignature, "id" | "label" | "icon">[] = TOOLS): Promise<Bundle> {
  const logosDir = dirname(require.resolve("@iconify-json/logos/package.json"));
  const glyphsDir = dirname(dirname(require.resolve("simple-icons/icons.json")));
  const pkg = (dir: string) => JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as { version: string; license: string; homepage?: string };
  const logoSet = JSON.parse(readFileSync(join(logosDir, "icons.json"), "utf8")) as {
    icons: Record<string, { body: string; width?: number; height?: number; left?: number; top?: number; hidden?: boolean }>;
    aliases?: Record<string, { parent: string }>;
    width?: number;
    height?: number;
  };
  const logoInfo = JSON.parse(readFileSync(join(logosDir, "info.json"), "utf8")) as { name: string; author: { url: string }; license: { spdx: string } };
  const glyphSet = JSON.parse(readFileSync(join(glyphsDir, "data/simple-icons.json"), "utf8")) as { title: string; slug: string; hex: string; license?: { type?: string } }[];
  const glyphs = new Map(glyphSet.map((g) => [g.slug, g]));
  const sets = {
    logos: { name: logoInfo.name, package: "@iconify-json/logos", version: pkg(logosDir).version, license: logoInfo.license.spdx, home: logoInfo.author.url },
    glyphs: { name: "Simple Icons", package: "simple-icons", version: pkg(glyphsDir).version, license: pkg(glyphsDir).license, home: pkg(glyphsDir).homepage ?? "https://simpleicons.org" },
  };
  const sources = JSON.parse(readFileSync(join(BY_HAND, "SOURCES.json"), "utf8")) as Record<string, string>;
  const handFiles = readdirSync(BY_HAND).filter((f) => f.endsWith(".svg"));

  const problems: string[] = [];
  const named = new Set<string>();
  const candidates = new Map<string, { kind: Kind; name: string; logo: BundledLogo }[]>();
  for (const tool of tools) {
    const list: { kind: Kind; name: string; logo: BundledLogo }[] = [];
    const icon = tool.icon;
    if (icon && !icon.file && !icon.logo && !icon.glyph) problems.push(`${tool.id}: its icon names nothing. Name a logo or a glyph, or leave icon out.`);
    if (icon?.file) {
      named.add(icon.file);
      if (!handFiles.includes(icon.file)) problems.push(`${tool.id}: there is no ${icon.file} in assets/logos-by-hand.`);
      else if (!/^https:\/\/\S+$/.test(sources[icon.file] ?? "")) problems.push(`${tool.id}: SOURCES.json needs the address of the vendor page ${icon.file} came from.`);
      else list.push({ kind: "file", name: icon.file, logo: byHandLogo(icon.file, readFileSync(join(BY_HAND, icon.file), "utf8")) });
    }
    if (icon?.logo) {
      const found = logoSet.icons[logoSet.aliases?.[icon.logo]?.parent ?? icon.logo];
      if (!found) problems.push(`${tool.id}: SVG Logos has no logo called "${icon.logo}".`);
      else if (found.hidden) problems.push(`${tool.id}: "${icon.logo}" is a name SVG Logos has retired. Name the logo it has now.`);
      else
        list.push({
          kind: "logo",
          name: icon.logo,
          logo: { from: `${sets.logos.name}: ${icon.logo}`, body: found.body, width: found.width ?? logoSet.width ?? 256, height: found.height ?? logoSet.height ?? 256, ...(found.left ? { left: found.left } : {}), ...(found.top ? { top: found.top } : {}) },
        });
    }
    if (icon?.glyph) {
      const found = glyphs.get(icon.glyph);
      const path = found && /<path d="([^"]+)"/.exec(readFileSync(join(glyphsDir, "icons", `${icon.glyph}.svg`), "utf8"))?.[1];
      if (!found || !path) problems.push(`${tool.id}: Simple Icons has no glyph called "${icon.glyph}".`);
      else if (found.license) problems.push(`${tool.id}: Simple Icons lists "${icon.glyph}" under a license of its own (${found.license.type ?? "see its entry"}). Leave it out.`);
      else list.push({ kind: "glyph", name: icon.glyph, logo: { from: `${sets.glyphs.name}: ${icon.glyph}`, hex: found.hex, path } });
    }
    candidates.set(tool.id, list);
  }
  // Every file has to be named by the catalog. A made-up catalog (the tests give one) names only its own.
  if (tools === TOOLS) for (const file of handFiles) if (!named.has(file)) problems.push(`assets/logos-by-hand/${file}: no catalog entry names it.`);
  for (const file of Object.keys(sources)) if (!handFiles.includes(file)) problems.push(`assets/logos-by-hand/SOURCES.json lists ${file}, which is not in the folder.`);
  if (problems.length) throw new Error(`The catalog's icons do not resolve:\n  ${problems.join("\n  ")}`);

  const measured = new Map<string, string | null>();
  /** Why this picture does not show clearly on one of the tiles, or null. Each picture is measured once. */
  const whyNot = async (svg: string) => {
    if (!measured.has(svg)) {
      let why: string | null = null;
      for (const tile of new Set(Object.values(TILES))) why ??= unclear(await measure(svg, tile));
      measured.set(svg, why);
    }
    return measured.get(svg)!;
  };

  const choices: Choice[] = [];
  const icons: [string, BundledLogo][] = [];
  for (const tool of tools) {
    const choice: Choice = { id: tool.id, label: tool.label, shows: "initials", passedOver: [] };
    for (const c of candidates.get(tool.id)!) {
      const why = c.kind === "file" && Object.hasOwn(LOOKED_AT, c.name) ? null : await whyNot(logoSvg(c.logo));
      if (why) {
        // A file someone added by hand has to be seen: there is nobody else to fix it.
        if (c.kind === "file") throw new Error(`assets/logos-by-hand/${c.name} does not show clearly on its tile: ${why}.`);
        choice.passedOver.push({ kind: c.kind, name: c.name, why });
        continue;
      }
      choice.shows = c.kind;
      icons.push([tool.id, c.logo]);
      break;
    }
    choices.push(choice);
  }

  const byHand = Object.fromEntries(Object.entries(sources).sort());
  const text = `{\n"sets": ${JSON.stringify(sets)},\n"byHand": ${JSON.stringify(byHand)},\n"icons": {\n${icons.map(([id, logo]) => `${JSON.stringify(id)}: ${JSON.stringify(logo)}`).join(",\n")}\n}\n}\n`;
  return { text, choices, sets };
}

/** What was chosen, for a person to read. */
export function summary(b: Bundle): string {
  const of = (shows: Choice["shows"]) => b.choices.filter((c) => c.shows === shows);
  const fell = b.choices.filter((c) => c.passedOver.length);
  const lines = [
    `${b.choices.length} recognized services: ${of("logo").length} show a colour logo (${b.sets.logos.name}, ${b.sets.logos.package} ${b.sets.logos.version}), ${of("glyph").length} a glyph (${b.sets.glyphs.name}, ${b.sets.glyphs.package} ${b.sets.glyphs.version}), ${of("file").length} a file added by hand, ${of("initials").length} their initials.`,
  ];
  if (fell.length) {
    lines.push(`Named and passed over, because it would not show clearly on its tile (${fell.length}):`);
    for (const c of fell) lines.push(`  ${c.id}: ${c.passedOver.map((p) => `${p.kind} "${p.name}" is ${p.why}`).join("; ")}. It shows ${c.shows === "initials" ? "its initials" : `its ${c.shows}`}.`);
  }
  lines.push(`On initials (${of("initials").length}): ${of("initials").map((c) => c.label).join(", ")}.`);
  return lines.join("\n");
}

if (/[\\/]scripts[\\/]logos\.ts$/.test(process.argv[1] ?? "")) {
  bundle()
    .then((b) => {
      if (process.argv.includes("--json")) return console.log(JSON.stringify({ sets: b.sets, choices: b.choices }, null, 2));
      if (process.argv.includes("--check")) {
        if (!existsSync(LOGOS_FILE) || readFileSync(LOGOS_FILE, "utf8") !== b.text) throw new Error("packages/cli/assets/logos.json is not what the catalog and the two sets give. Run: npx tsx packages/cli/scripts/logos.ts");
        return console.log("packages/cli/assets/logos.json matches the catalog and the two sets.");
      }
      writeFileSync(LOGOS_FILE, b.text);
      console.log(`${summary(b)}\npackages/cli/assets/logos.json: ${(b.text.length / 1024).toFixed(0)} KB`);
    })
    .catch((err) => {
      console.error((err as Error).message);
      process.exit(1);
    });
}
