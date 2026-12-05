// Nothing is left in the repos Xerg reads: every file and folder in each checkout, .git included, with
// its size and modification time, and `git status`, are the same before and after graph, graphs, an
// MCP session that calls every tool, export and view, each run from inside a checkout.
import assert from "node:assert/strict";
import { appendFileSync, lstatSync, readdirSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { after, before, describe, it } from "node:test";
import { checkout, cleanup, git, mcpSession, tempDir, viewServer, xerg } from "./helpers";

function state(root: string): string {
  const lines: string[] = [];
  const walk = (d: string) => {
    for (const f of readdirSync(d).sort()) {
      const p = join(d, f);
      const st = lstatSync(p);
      lines.push(`${relative(root, p)} ${st.isDirectory() ? "dir" : st.size} ${st.mtimeMs}`);
      if (st.isDirectory()) walk(p);
    }
  };
  walk(root);
  return `${lines.join("\n")}\n--- git status\n${git(root, "status", "--porcelain", "--ignored")}`;
}

describe("clean checkouts", () => {
  let work: string;
  let data: string;
  let repos: string[];
  let beforeState: string[];
  before(() => {
    work = tempDir();
    data = tempDir("xerg-data-");
    repos = [
      checkout(work, "monorepo", { remote: "git@github.com:acme/monorepo.git" }),
      checkout(work, "gitlab-app", { remote: "https://gitlab.com/acme/billing-api.git" }),
      checkout(work, "bitbucket-app"),
    ];
    // An untracked file, an ignored one and a change not yet committed, so git has something to report.
    writeFileSync(join(repos[0], "notes.txt"), "draft\n");
    writeFileSync(join(repos[1], ".gitignore"), "*.log\n");
    writeFileSync(join(repos[1], "debug.log"), "noise\n");
    appendFileSync(join(repos[2], "README.md"), "\nAn edit.\n");
    beforeState = repos.map(state);
  });
  after(() => {
    cleanup(work);
    cleanup(data);
  });

  it("graph, graphs, mcp, export and view leave every checkout exactly as it was", async () => {
    assert.equal(xerg(["scan", work, "--graph", "acme", "--data-dir", data]).code, 0);
    assert.equal(xerg(["scan", repos[0], "--data-dir", data]).code, 0);
    assert.equal(xerg(["graphs", "--data-dir", data]).code, 0);
    const s = mcpSession(["--graph", "acme", "--data-dir", data], { cwd: repos[1] });
    await s.request("initialize", { protocolVersion: "2025-06-18", clientInfo: { name: "t", version: "0" } });
    for (const name of ["overview", "what_changed"]) await s.request("tools/call", { name, arguments: {} });
    for (const name of ["get_node", "impact", "owners"]) await s.request("tools/call", { name, arguments: { node: "stripe" } });
    await s.request("tools/call", { name: "where_used", arguments: { name: "STRIPE" } });
    await s.close();
    assert.equal(xerg(["export", "--data-dir", data, "--html", join(data, "a.html"), "--json", join(data, "a.json"), "--csv", "-", "--md", "-"], { cwd: repos[2] }).code, 0);
    const view = await viewServer(["--data-dir", data], { cwd: repos[0] });
    assert.equal((await fetch(view.url)).status, 200);
    await view.stop();
    repos.forEach((r, i) => assert.equal(state(r), beforeState[i], `${r} changed`));
  });
});
