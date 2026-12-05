// xerg export and xerg view: the CSV and Markdown inventories (quoting, and cells a spreadsheet would
// run defused), the JSON, and the one-file HTML page (every script allowed by hash, nothing loaded
// from anywhere, no checkout paths); the view server's key, Host check and headers.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import type { Graph, GraphNode } from "@/lib/graph/types";
import { inventory, toCsv, toMarkdown, type Row } from "../src/export/inventory";
import { checkout, cleanup, tempDir, viewServer, xerg } from "./helpers";

const row = (over: Partial<Row>): Row => ({ name: "x", kind: "outside service", category: "Payments", type: "", status: "found in code", repos: [], foundIn: [], envNames: [], owners: [], domain: "", ...over });

/** A CSV with quoted cells, as RFC 4180 reads it. */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let cell = "";
  let cells: string[] = [];
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted && c === '"' && text[i + 1] === '"') {
      cell += '"';
      i++;
    } else if (c === '"') quoted = !quoted;
    else if (quoted) cell += c;
    else if (c === ",") {
      cells.push(cell);
      cell = "";
    } else if (c === "\r" && text[i + 1] === "\n") {
      cells.push(cell);
      rows.push(cells);
      cells = [];
      cell = "";
      i++;
    } else cell += c;
  }
  return rows;
}

describe("inventory", () => {
  it("CSV: a header, one quoted row per node, CRLF line ends", () => {
    const csv = toCsv([row({ name: 'Say "hi"', repos: ["acme/a", "acme/b"], envNames: ["A_KEY"], owners: ["@acme/web"] })]);
    assert.ok(csv.endsWith("\r\n"));
    const [head, first] = parseCsv(csv);
    assert.deepEqual(head, ["Name", "Kind", "Category", "Type", "Status", "Repos", "Found in", "Env variable names", "Owners (CODEOWNERS)", "Vendor website"]);
    assert.equal(first[0], 'Say "hi"');
    assert.equal(first[5], "acme/a; acme/b");
    assert.equal(first[8], "@acme/web", "a plain owner isn't changed");
  });

  it("CSV: a cell a spreadsheet would run as a formula starts with '", () => {
    const names = ['=HYPERLINK("https://example.com","x")', "+cmd|' /C calc'!A0", "-2+3+cmd|' /C calc'!A0", "@SUM(1+1)", "\t=1+1", "\r=1"];
    const cells = parseCsv(toCsv(names.map((name) => row({ name })))).slice(1).map((r) => r[0]);
    cells.forEach((c, i) => assert.equal(c, `'${names[i]}`, `${JSON.stringify(names[i])} is defused`));
    const plain = parseCsv(toCsv([row({ name: "-1" }), row({ name: "@acme/platform" }), row({ name: "+44 20 7946 0000" })])).slice(1).map((r) => r[0]);
    assert.deepEqual(plain, ["-1", "@acme/platform", "+44 20 7946 0000"]);
  });

  it("Markdown: sections by kind, pipes and line breaks in names can't break a table", () => {
    const text = toMarkdown([row({ name: "a|b\nc", owners: ["@acme/web"], domain: "stripe.com" }), row({ name: "api", kind: "repo", category: "Repos" })], {
      name: "acme",
      at: "2026-10-28T00:00:00.000Z",
      repos: [{ name: "acme/api", commit: "0123456789abcdef", dirty: true }],
    });
    assert.match(text, /^# acme: systems and outside services/);
    assert.match(text, /\| acme\/api \| 0123456789ab \(with changes not yet committed\) \|/);
    assert.ok(text.indexOf("## Repos") < text.indexOf("## Outside services: Payments"), "repos first");
    assert.match(text, /\| a\\\|b c \(stripe\.com\) \|/);
  });

  it("rows: kind, status and where each was found, repos before apps before services", () => {
    const node = (o: Partial<GraphNode>): GraphNode => ({ id: "tool:stripe", kind: "tool", label: "Stripe", category: "payments", status: "detected", repos: ["acme/api"], evidence: [], meta: {}, ...o });
    const graph: Graph = {
      nodes: [
        node({
          evidence: [
            { repo: "acme/api", path: ".env.example", kind: "env", detail: "STRIPE_SECRET_KEY" },
            { repo: "acme/api", path: ".env.example", kind: "webhook", detail: "STRIPE_WEBHOOK_SECRET" },
            { repo: "acme/api", path: "app/api/webhooks/stripe/route.ts", kind: "webhook", detail: "webhook route /api/webhooks/stripe" },
          ],
        }),
        node({ id: "repo:acme/api", kind: "repo", label: "acme/api", category: "repo" as GraphNode["category"] }),
      ],
      edges: [],
      repos: [],
      generatedAt: "",
    };
    const rows = inventory(graph);
    assert.deepEqual(rows.map((r) => [r.kind, r.status]), [["repo", "scanned"], ["outside service", "found in code"]]);
    assert.equal(rows[1].foundIn[0], "acme/api: .env.example (STRIPE_SECRET_KEY)");
    assert.deepEqual(rows[1].envNames, ["STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET"], "a service's env names come from where it was found");
    assert.equal(rows[1].domain, "stripe.com");
  });
});

describe("export and view", () => {
  let work: string;
  let data: string;
  const run = (args: string[]) => xerg([...args, "--data-dir", data], { cwd: work });
  before(() => {
    work = tempDir();
    data = tempDir("xerg-data-");
    checkout(work, "monorepo", { remote: "git@github.com:acme/monorepo.git" });
    checkout(work, "gitlab-app", { remote: "https://gitlab.com/acme/billing-api.git" });
    checkout(work, "bitbucket-app", { remote: "git@bitbucket.org:acme/shop.git" });
    assert.equal(run(["scan", work, "--graph", "acme"]).code, 0);
  });
  it("scoped JSON selects no repositories without modifying the saved workspace", () => {
    const empty = run(["export", "--json", "-", "--scope", "repos", "--repos", ""]);
    assert.equal(empty.code,0);
    assert.equal(JSON.parse(empty.stdout).graph.nodes.length,0);
    const full = run(["export", "--json", "-"]);
    assert.equal(full.code,0);
    assert.ok(JSON.parse(full.stdout).graph.nodes.length>0);
  });
  after(() => {
    cleanup(work);
    cleanup(data);
  });

  it("says what to write, and refuses an HTML page on standard output", () => {
    assert.equal(run(["export"]).code, 2);
    const r = run(["export", "--html", "-"]);
    assert.equal(r.code, 2);
    assert.match(r.stderr, /--html needs a file/);
    const none = xerg(["export", "--csv", "-", "--data-dir", tempDir("xerg-empty-")]);
    assert.equal(none.code, 1);
    assert.match(none.stderr, /no graphs/);
  });

  it("CSV and Markdown on standard output, JSON to a file: the same nodes as the graph", () => {
    const json = join(data, "acme.json");
    const r = run(["export", "--csv", "-", "--md", "-", "--json", json]);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /^"Name","Kind"/);
    assert.match(r.stdout, /# acme: systems and outside services/);
    assert.match(r.stdout, new RegExp(`Wrote ${json.replace(/[\\.]/g, "\\$&")}`));
    const exported = JSON.parse(readFileSync(json, "utf8"));
    assert.deepEqual(exported.xerg.repos.map((x: { name: string }) => x.name).sort(), ["acme/monorepo", "bitbucket.org/acme/shop", "gitlab.com/acme/billing-api"]);
    assert.ok(exported.xerg.repos.every((x: { commit: string }) => /^[0-9a-f]{40}$/.test(x.commit)));
    const rows = parseCsv(r.stdout.slice(0, r.stdout.indexOf("# acme"))).slice(1);
    assert.equal(rows.length, exported.graph.nodes.length, "one row per node on the graph");
    const stripe = rows.find((x) => x[0] === "Stripe")!;
    assert.match(stripe[7], /STRIPE_SECRET_KEY/);
    assert.ok(rows.some((x) => x[0] === "GitLab CI") && rows.some((x) => x[0] === "Bitbucket Pipelines"));
    assert.ok(!r.stdout.includes(work) && !readFileSync(json, "utf8").includes(work), "no checkout paths");
  });

  it("HTML: one file, every script allowed by its hash, nothing loaded from anywhere", () => {
    const file = join(data, "acme.html");
    assert.equal(run(["export", "--html", file]).code, 0);
    const html = readFileSync(file, "utf8");
    const csp = /<meta http-equiv="Content-Security-Policy" content="([^"]+)">/.exec(html)?.[1] ?? "";
    assert.match(csp, /default-src 'none'/);
    assert.match(csp, /font-src data:;/);
    assert.match(csp, /img-src data: blob:;/);
    assert.ok(!/https?:/.test(csp), "the CSP names no host");
    const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
    assert.equal(scripts.length, 2, "the theme and the viewer");
    for (const s of scripts) assert.ok(csp.includes(`'sha256-${createHash("sha256").update(s, "utf8").digest("base64")}'`), "each inline script's hash is allowed");
    assert.ok(!/<script[^>]+src=|<link[^>]+href=|<img[^>]+src="http/.test(html), "no script, stylesheet or image from a URL");
    assert.ok(!html.includes(work), "no checkout paths");
    assert.match(html, /<section class="xerg-print"/);
    const data_ = JSON.parse(/<script type="application\/json" id="xerg-graph">([\s\S]*?)<\/script>/.exec(html)![1]);
    assert.equal(data_.name, "acme");
    assert.ok(Object.values(data_.logos as Record<string, string>).every((u) => u.startsWith("data:image/svg+xml,")), "logos are bundled");
  });

  it("view: the key, the Host check and the page's headers", async () => {
    const view = await viewServer(["--graph", "acme", "--data-dir", data]);
    try {
      const u = new URL(view.url);
      const base = `${u.origin}/`;
      assert.equal((await fetch(base)).status, 403, "no key");
      assert.equal((await fetch(`${base}?k=${"x".repeat(24)}`)).status, 403, "a wrong key");
      assert.equal((await fetch(`${base}assets/viewer.js`)).status, 403, "assets need the key");
      assert.equal((await fetch(view.url, { method: "POST" })).status, 405);
      const page = await fetch(view.url);
      assert.equal(page.status, 200);
      const csp = page.headers.get("content-security-policy") ?? "";
      assert.match(csp, /connect-src 'none'/);
      assert.match(csp, /frame-ancestors 'none'/);
      assert.ok(!/https?:/.test(csp));
      assert.equal(page.headers.get("cache-control"), "no-store");
      const cookie = page.headers.get("set-cookie") ?? "";
      assert.match(cookie, /HttpOnly; SameSite=Strict/);
      const html = await page.text();
      assert.ok(!html.includes(work), "no checkout paths");
      const js = await fetch(`${base}assets/viewer.js`, { headers: { cookie: cookie.split(";")[0] } });
      assert.equal(js.status, 200, "the cookie opens the assets");
      assert.match(js.headers.get("content-type") ?? "", /text\/javascript/);
      assert.equal((await fetch(`${base}assets/../xerg.js?k=${u.searchParams.get("k")}`)).status, 404, "only the viewer's own files");
    } finally {
      assert.ok([0, null].includes(await view.stop()), "SIGTERM stops it cleanly");
    }
  });

  it("view: a Host header other than this machine is refused", async () => {
    const view = await viewServer(["--graph", "acme", "--data-dir", data]);
    try {
      const u = new URL(view.url);
      const status = await new Promise<number>((done, fail) => {
        // fetch() can't set Host; a raw request can.
        import("node:http").then(({ request }) => request({ host: "127.0.0.1", port: u.port, path: u.pathname + u.search, headers: { Host: "evil.example" } }, (res) => done(res.statusCode ?? 0)).on("error", fail).end());
      });
      assert.equal(status, 421);
    } finally {
      await view.stop();
    }
  });
});
