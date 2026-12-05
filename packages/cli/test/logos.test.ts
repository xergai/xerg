// The logos Xerg bundles: assets/logos.json is exactly what the catalog's icon names and the two
// sets give (scripts/logos.ts); a name that is in neither set, a retired name and a glyph under a
// license of its own each stop it; a logo that would not show clearly on its tile gives way to the
// glyph, and then to initials; and a page carries a logo only for the services on its graph.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { TOOLS } from "@/lib/scanner/catalog";
import type { Graph } from "@/lib/graph/types";
import { bundle, BY_HAND, FILLS, LOGOS_FILE, LONGEST, STANDS_OUT, TILES } from "../scripts/logos";
import { gridSvg } from "../src/export/grid-svg";
import { logoSvg, logoUrl, type BundledLogo } from "../src/export/logo-svg";
import { logoUrls, LOGOS } from "../src/export/page";
import { xerg, XERG_JS } from "./helpers";

const made = (id: string, icon: { logo?: string; glyph?: string; file?: string }) => ({ id, label: id, icon });

describe("bundled logos", () => {
  it("the file is what the catalog and the two sets give, and every service shows a logo, a glyph or its initials", async () => {
    const b = await bundle();
    assert.equal(readFileSync(LOGOS_FILE, "utf8"), b.text, "assets/logos.json is stale: run npx tsx packages/cli/scripts/logos.ts");
    assert.equal(b.choices.length, TOOLS.length);
    const file = JSON.parse(b.text) as { sets: Record<string, { license: string; version: string }>; byHand: Record<string, string>; icons: Record<string, BundledLogo> };
    assert.deepEqual(Object.keys(file.icons), b.choices.filter((c) => c.shows !== "initials").map((c) => c.id), "one logo for each service that shows one, in the catalog's order");
    assert.equal(file.sets.logos.license, "CC0-1.0");
    assert.equal(file.sets.glyphs.license, "CC0-1.0");
    assert.match(file.sets.logos.version, /^\d+\.\d+\.\d+$/, "the set's version, from the lockfile's package");
    // A colour logo is kept as its set draws it; a glyph is one path in its brand's colour.
    for (const [id, logo] of Object.entries(file.icons)) {
      if ("path" in logo) assert.match(logo.hex, /^[0-9A-F]{6}$/i, id);
      else assert.ok(logo.body.length > 0 && logo.width > 0 && logo.height > 0, id);
      assert.match(logo.from, /^(SVG Logos|Simple Icons|By hand): /, id);
    }
    // Most services have a logo; the rest are named, so nobody has to guess which.
    const initials = b.choices.filter((c) => c.shows === "initials");
    assert.ok(initials.length < TOOLS.length / 3, `${initials.length} of ${TOOLS.length} on initials`);
  });

  it("a name that is in neither set stops it, and says which service and which name", async () => {
    await assert.rejects(bundle([made("acme", { logo: "no-such-logo-anywhere" })]), /acme: SVG Logos has no logo called "no-such-logo-anywhere"/);
    await assert.rejects(bundle([made("acme", { glyph: "nosuchglyphanywhere" })]), /acme: Simple Icons has no glyph called "nosuchglyphanywhere"/);
    await assert.rejects(bundle([made("acme", {})]), /acme: its icon names nothing/);
    await assert.rejects(bundle([made("acme", { file: "acme.svg" })]), /acme: there is no acme\.svg in assets\/logos-by-hand/);
  });

  it("a glyph under a license of its own, and a name its set has retired, stop it too", async () => {
    await assert.rejects(bundle([made("otel", { glyph: "opentelemetry" })]), /under a license of its own \(CC-BY-4\.0\)/);
    await assert.rejects(bundle([made("azure", { logo: "azure-icon" })]), /a name SVG Logos has retired/);
  });

  it("a wordmark gives way to the glyph, and to initials where there is none; a square mark is used", async () => {
    const b = await bundle([made("stripe", { logo: "stripe", glyph: "stripe" }), made("groq", { logo: "groq" }), made("vercel", { logo: "vercel-icon", glyph: "vercel" }), made("tiingo", {} as never)].map((t) => (t.id === "tiingo" ? { id: t.id, label: t.label, icon: undefined } : t)));
    const shows = Object.fromEntries(b.choices.map((c) => [c.id, c.shows]));
    assert.deepEqual(shows, { stripe: "glyph", groq: "initials", vercel: "logo", tiingo: "initials" });
    assert.match(b.choices[0].passedOver[0].why, /too wide for a square tile: 2\.4 times wider than tall/);
    assert.deepEqual(Object.keys(JSON.parse(b.text).icons), ["stripe", "vercel"]);
  });

  it("the tile is measured for the light ground and the dark one, with the bar written down", () => {
    assert.deepEqual(Object.keys(TILES), ["light", "dark"]);
    for (const tile of Object.values(TILES)) assert.match(tile, /^#[0-9a-f]{6}$/);
    assert.ok(STANDS_OUT > 1 && FILLS > 0 && LONGEST > 1);
  });

  it("no logo was added by hand without the page it came from", () => {
    const sources = JSON.parse(readFileSync(join(BY_HAND, "SOURCES.json"), "utf8")) as Record<string, string>;
    for (const [file, from] of Object.entries(sources)) {
      assert.ok(existsSync(join(BY_HAND, file)), file);
      assert.match(from, /^https:\/\//, file);
    }
  });
});

describe("logos on a page", () => {
  const node = (id: string, kind: "tool" | "repo" = "tool") => ({ id, kind, label: id.replace(/^\w+:/, ""), category: "payments", status: "detected", repos: [], evidence: [], meta: {} });
  const graph = { nodes: [node("repo:acme/app", "repo"), node("tool:stripe"), node("tool:vercel"), node("tool:not-in-the-catalog")], edges: [], repos: [] } as unknown as Graph;

  it("carries a logo only for the services on its graph, each as a data: URL", () => {
    const urls = logoUrls(graph);
    assert.deepEqual(Object.keys(urls).sort(), ["stripe", "vercel"]);
    for (const url of Object.values(urls)) assert.match(url, /^data:image\/svg\+xml,%3Csvg/);
    assert.ok(Object.keys(LOGOS).length > Object.keys(urls).length, "the other logos stay out of the page");
  });

  it("draws a glyph in its brand's colour and a colour logo unchanged, each in a square", () => {
    const glyph = logoSvg({ from: "Simple Icons: acme", hex: "635BFF", path: "M0 0h24v24H0z" });
    assert.equal(glyph, '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="128" height="128"><path fill="#635BFF" d="M0 0h24v24H0z"/></svg>');
    const body = '<path fill="#f38020" d="M0 0h256v117H0z"/>';
    const wide = logoSvg({ from: "SVG Logos: acme-icon", body, width: 256, height: 117 });
    assert.ok(wide.includes(body), "the artwork is not touched");
    assert.match(wide, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 256 256" width="128" height="128"><svg x="0" y="69\.5" width="256" height="117" viewBox="0 0 256 117">/);
    assert.equal(logoUrl({ from: "x", hex: "000000", path: "M0 0" }).slice(0, 19), "data:image/svg+xml,");
  });

  it("the printed graph draws both kinds, and initials for a service with no logo", () => {
    const svg = gridSvg(graph, LOGOS);
    const stripe = LOGOS.stripe as Extract<BundledLogo, { path: string }>;
    const vercel = LOGOS.vercel as Extract<BundledLogo, { body: string }>;
    assert.ok(svg.includes(`fill="#${stripe.hex}"`), "Stripe's glyph, in its colour");
    assert.ok(svg.includes(`viewBox="0 0 ${vercel.width} ${vercel.height}">${vercel.body}</svg>`), "Vercel's logo, as its set draws it");
    assert.match(svg, />NI<\/text>/, "initials for a service that is not in the catalog");
  });
});

describe("no logo service", () => {
  it("view has no --logos, and its help offers no flag that loads anything", () => {
    const refused = xerg(["view", "--logos", "--no-open"]);
    assert.equal(refused.code, 2);
    assert.match(refused.stderr, /--logos[\s\S]*Try xerg view --help/);
    const help = xerg(["view", "--help"]).stdout;
    assert.ok(!/--logos|https?:\/\//.test(help), "no --logos and no address in view's help");
    assert.match(help, /Logos are bundled with Xerg/);
    assert.ok(!/--logos/.test(xerg(["--help"]).stdout), "no exception in xerg's own help");
  });

  it("the viewer's bundle has no logo service put in", () => {
    const viewer = readFileSync(join(dirname(XERG_JS), "viewer/viewer.js"), "utf8");
    assert.ok(!viewer.includes("NEXT_PUBLIC_ALL_LOGOS"), "the build sets it to nothing, so it is not read when the page runs");
    assert.ok(!viewer.includes("By hand: "), "and the viewer holds no logo of its own: a page carries its graph's");
    assert.ok(!/\{domain\}|\{px\}/.test(viewer), "and the lines that would fill in a logo service's address are not in it");
  });
});
