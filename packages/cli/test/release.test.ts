// The release's version check (scripts/release/check-version.mjs) reads the repository it is in,
// whatever folder it is run from. The release's pack step once ran it from inside release/, where
// it looked for packages/cli/package.json and stopped the release.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const script = fileURLToPath(new URL("../../../scripts/release/check-version.mjs", import.meta.url));
const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };
const checkVersion = (cwd: string, ...args: string[]) => spawnSync(process.execPath, [script, ...args], { cwd, encoding: "utf8" });

describe("the release's version check", () => {
  it("passes from the repository's root, from a subfolder and from a folder outside the repository", () => {
    for (const cwd of [root, fileURLToPath(new URL("../", import.meta.url)), fileURLToPath(new URL("./", import.meta.url)), tmpdir()]) {
      const checked = checkVersion(cwd);
      assert.equal(checked.status, 0, `${cwd}\n${checked.stdout}${checked.stderr}`);
      assert.ok(checked.stdout.includes(`Everything shows ${pkg.version}.`), `${cwd}\n${checked.stdout}`);
    }
  });
  it("--notes prints the changelog's entry for the version, the same from a subfolder", () => {
    const atRoot = checkVersion(root, "--notes");
    const below = checkVersion(fileURLToPath(new URL("./", import.meta.url)), "--notes");
    assert.equal(atRoot.status, 0, atRoot.stderr);
    assert.equal(below.status, 0, below.stderr);
    assert.ok(atRoot.stdout.trim().length > 0, "the entry has text");
    assert.equal(below.stdout, atRoot.stdout);
  });
  it("names the place that disagrees, from a subfolder too", () => {
    const wrong = checkVersion(fileURLToPath(new URL("./", import.meta.url)), "--tag", "v0.0.0-not-this-one");
    assert.equal(wrong.status, 1);
    assert.match(wrong.stdout, /FAIL the tag: 0\.0\.0-not-this-one/);
  });
});

// The release's script (scripts/release/pack.mjs), in a made-up tree whose package has no scope.
// npm refused the first release for its name, after every dry run had passed.
describe("the release's script", () => {
  it("stops at once, saying why, when the package's name has no scope: a release and a rehearsal alike", () => {
    const tree = mkdtempSync(join(tmpdir(), "xerg-release-"));
    mkdirSync(join(tree, "scripts", "release"), { recursive: true });
    mkdirSync(join(tree, "packages", "cli"), { recursive: true });
    copyFileSync(fileURLToPath(new URL("../../../scripts/release/pack.mjs", import.meta.url)), join(tree, "scripts", "release", "pack.mjs"));
    writeFileSync(join(tree, "CHANGELOG.md"), "# Changelog\n\n## 0.1.0\n\nA made-up entry.\n");
    writeFileSync(join(tree, "packages", "cli", "package.json"), JSON.stringify({ name: "shopkeeper", version: "0.1.0" }));
    for (const args of [["--rehearse"], ["--tag", "v0.1.0"]]) {
      const stopped = spawnSync(process.execPath, [join(tree, "scripts", "release", "pack.mjs"), ...args], { encoding: "utf8" });
      assert.equal(stopped.status, 1, args.join(" "));
      assert.ok(
        stopped.stderr.includes("The package's name is shopkeeper, which has no scope. npm refuses a new unscoped name that is close to an existing one, and only on a real publish, so a dry run can't see it."),
        stopped.stderr,
      );
      assert.ok(!existsSync(join(tree, "release")), "nothing was packed");
    }
    rmSync(tree, { recursive: true, force: true });
  });
});
