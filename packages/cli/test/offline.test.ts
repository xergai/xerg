// Nothing leaves the machine: scan, graphs, mcp (every tool), export, view and forget run with a guard that records and
// refuses every DNS lookup, connection, HTTP request and fetch that isn't to this machine
// (no-network.mjs), and none is attempted. The guard is checked to catch one first. No command and
// no flag is an exception: the logos the viewer shows are in the page, so view has no flag that
// loads any, and the page it serves names no address a browser could ask.
// test/no-network.sh does the same with the network itself switched off (a namespace or a container).
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";
import { after, before, describe, it } from "node:test";
import { checkout, cleanup, mcpSession, NO_NETWORK, tempDir, viewServer, xerg } from "./helpers";

describe("offline", () => {
  let work: string;
  let data: string;
  let log: string;
  let env: Record<string, string>;
  before(() => {
    work = tempDir();
    data = tempDir("xerg-data-");
    log = join(data, "..", `${data.split(/[\\/]/).pop()}-net.log`);
    env = { NODE_OPTIONS: `--import=${pathToFileURL(NO_NETWORK).href}`, XERG_NET_LOG: log };
    checkout(work, "monorepo", { remote: "git@github.com:acme/monorepo.git" });
    checkout(work, "gitlab-app", { remote: "https://gitlab.com/acme/billing-api.git" });
  });
  after(() => {
    cleanup(work);
    cleanup(data);
    cleanup(log);
  });

  it("the guard catches a request when one is made", () => {
    const probe = join(data, "..", "probe.log");
    const r = spawnSync(process.execPath, ["-e", "fetch('https://example.com').catch(() => process.exit(3))"], { env: { ...process.env, ...env, XERG_NET_LOG: probe }, encoding: "utf8" });
    assert.equal(r.status, 3);
    assert.match(readFileSync(probe, "utf8"), /example\.com/);
    cleanup(probe);
  });

  it("scans, lists and forgets with no request", () => {
    assert.equal(xerg(["scan", work, "--graph", "acme", "--data-dir", data], { env }).code, 0);
    assert.equal(xerg(["graphs", "--data-dir", data], { env }).code, 0);
    assert.equal(xerg(["scan", join(work, "gitlab-app"), "--graph", "tmp", "--data-dir", data], { env }).code, 0);
    assert.equal(xerg(["forget", "tmp", "--data-dir", data], { env }).code, 0);
    assert.ok(!existsSync(log), existsSync(log) ? readFileSync(log, "utf8") : "");
  });

  it("serves every MCP tool with no request", async () => {
    const s = mcpSession(["--graph", "acme", "--data-dir", data], { env });
    await s.request("initialize", { protocolVersion: "2025-06-18", clientInfo: { name: "offline", version: "0" } });
    for (const [name, args] of [
      ["overview", {}],
      ["search", { query: "stripe" }],
      ["get_node", { node: "stripe" }],
      ["impact", { node: "stripe" }],
      ["owners", { node: "stripe" }],
      ["what_changed", {}],
      ["where_used", { name: "DATABASE_URL" }],
    ] as const)
      await s.request("tools/call", { name, arguments: args });
    assert.equal(await s.close(), 0);
    assert.ok(!existsSync(log), existsSync(log) ? readFileSync(log, "utf8") : "");
  });

  it("has no flag that fetches logos", () => {
    const r = xerg(["view", "--logos", "--no-open", "--graph", "acme", "--data-dir", data], { env });
    assert.equal(r.code, 2, r.stderr);
    assert.ok(!existsSync(log), existsSync(log) ? readFileSync(log, "utf8") : "");
  });

  it("exports every format and serves the viewer with no request", async () => {
    const r = xerg(["export", "--graph", "acme", "--data-dir", data, "--html", join(data, "acme.html"), "--json", join(data, "acme.json"), "--csv", "-", "--md", "-"], { env });
    assert.equal(r.code, 0, r.stderr);
    const view = await viewServer(["--graph", "acme", "--data-dir", data], { env });
    const page = await fetch(view.url);
    const cookie = (page.headers.get("set-cookie") ?? "").split(";")[0];
    assert.equal(page.status, 200);
    // The browser that opens the page is not under the guard, so the page itself must ask for nothing:
    // its policy names no host, and every logo in it is a data: URL.
    assert.ok(!/https?:|\*/.test(page.headers.get("content-security-policy") ?? "*"), "the page's policy names no host");
    const html = await page.text();
    const logos = Object.values(JSON.parse(/<script type="application\/json" id="xerg-graph">([\s\S]*?)<\/script>/.exec(html)![1]).logos as Record<string, string>);
    assert.ok(logos.length > 5 && logos.every((u) => u.startsWith("data:image/svg+xml,")), "logos are in the page");
    assert.ok(!/<(?:img|image|link|script)\b[^>]*(?:src|href)="https?:/.test(html), "nothing in the page is loaded from an address");
    for (const asset of ["viewer.js", "viewer.css"]) assert.equal((await fetch(new URL(`/assets/${asset}`, view.url), { headers: { cookie } })).status, 200);
    await view.stop();
    assert.ok(!existsSync(log), existsSync(log) ? readFileSync(log, "utf8") : "");
  });
});
