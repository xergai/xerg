#!/usr/bin/env node
// The release's build steps, in one script, so a release and its rehearsal run the same commands.
//
//   node scripts/release/pack.mjs --tag v0.1.0   release.yml runs this, for the tag it was started by
//   node scripts/release/pack.mjs --rehearse     CI runs this, on every pull request and push
//
// Both make release/, a new folder that holds three files and nothing else:
//
// - the package's tarball, from npm pack, which builds it first;
// - <tarball>.sha256, its checksum, as sha256sum writes and checks it;
// - notes.md, the changelog's entry for the version, for the GitHub Release.
//
// Then check-version.mjs checks the built command and the tarball against the tag.
//
// --rehearse uses the tag this version would get, v<version>, and goes on to what the job that
// publishes does. That job has no checkout: it holds the three files and runs one command. So the
// rehearsal copies the three files to a new folder outside the repository, reads that command from
// release.yml and runs it there with --dry-run added. Nothing is published, and both folders are
// removed when it ends.
//
// A version that is already on npm cannot be published again, and npm 11 and later say so even
// with --dry-run (npm 10 does not look). A rehearsal accepts that answer and no other failure. The
// publish command runs to its end again as soon as the version changes.
//
// The package's name must have a scope (@scope/name), and this stops at once when it has none. npm
// refuses a new unscoped name that is close to an existing one, and only on a real publish, so a dry
// run can't see it: the first release was refused that way, after its dry runs had passed.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// This file is scripts/release/pack.mjs: the repository is two folders up.
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const args = process.argv.slice(2);
const rehearse = args.includes("--rehearse");
const pkg = JSON.parse(readFileSync(join(root, "packages/cli/package.json"), "utf8"));
const tag = args.includes("--tag") ? args[args.indexOf("--tag") + 1] : rehearse ? `v${pkg.version}` : undefined;

function stop(message) {
  console.error(message);
  process.exit(1);
}
if (!tag || tag.startsWith("--") || args.some((a) => a.startsWith("--") && a !== "--tag" && a !== "--rehearse"))
  stop("Usage: node scripts/release/pack.mjs --tag v<version>\n       node scripts/release/pack.mjs --rehearse");
if (!existsSync(join(root, "CHANGELOG.md"))) stop("Run this in the tree the public repository holds: scripts/release/export-core.ts writes it.");
if (!/^@[a-z0-9~-][a-z0-9._~-]*\/[a-z0-9~-][a-z0-9._~-]*$/.test(String(pkg.name)))
  stop(
    `The package's name is ${pkg.name}, which has no scope. npm refuses a new unscoped name that is close to an existing one, and only on a real publish, so a dry run can't see it.\nGive it a scope in packages/cli/package.json: @scope/name.`,
  );

/** Runs one command from the repository's root and shows what it prints. Stops here when it fails. */
function run(command, argv) {
  console.log(`\n$ ${command === process.execPath ? "node" : command} ${argv.join(" ")}`);
  // On Windows npm is npm.cmd, which Node runs only through a shell. The arguments are fixed.
  const done = spawnSync(command, argv, { cwd: root, stdio: "inherit", shell: command === "npm" && process.platform === "win32" });
  if (done.status !== 0) stop(`That command failed${done.error ? `: ${done.error.message}` : ` (exit ${done.status})`}.`);
}

// ---- The build job: the tarball, its checksum and its changelog entry, checked against the tag ----
const out = join(root, "release");
if (existsSync(out)) stop("release/ is already here. A release starts from a new folder: remove it first.");
mkdirSync(out);
run("npm", ["pack", "-w", "packages/cli", "--pack-destination", "release"]);
const tarballs = readdirSync(out).filter((f) => f.endsWith(".tgz"));
if (tarballs.length !== 1) stop(`npm pack left ${tarballs.length} tarballs in release/, not one.`);
const tarball = tarballs[0];
const sha256 = createHash("sha256").update(readFileSync(join(out, tarball))).digest("hex");
writeFileSync(join(out, `${tarball}.sha256`), `${sha256}  ${tarball}\n`);
const notes = spawnSync(process.execPath, [join(root, "scripts/release/check-version.mjs"), "--notes"], { cwd: root, encoding: "utf8" });
if (notes.status !== 0 || !notes.stdout.trim()) stop(`No notes for ${pkg.version}: ${notes.stderr.trim() || "the changelog's entry is empty"}`);
writeFileSync(join(out, "notes.md"), notes.stdout);
run(process.execPath, ["scripts/release/check-version.mjs", "--built", "--tag", tag, "--tarball", `release/${tarball}`]);
// The jobs that publish are given the tarball's name.
if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `tarball=${tarball}\n`);
const three = [tarball, `${tarball}.sha256`, "notes.md"];
const held = readdirSync(out).sort();
if (held.join() !== [...three].sort().join()) stop(`release/ holds ${held.join(", ")}, not only ${three.join(", ")}.`);
console.log(`\nrelease/ holds ${three.join(", ")}.\nsha256 ${sha256}`);

// ---- The job that publishes, with --dry-run ----
if (rehearse) {
  let problem;
  const folder = mkdtempSync(join(tmpdir(), "xerg-publish-"));
  try {
    for (const file of three) copyFileSync(join(out, file), join(folder, file));
    const workflow = readFileSync(join(root, ".github/workflows/release.yml"), "utf8");
    const commands = [...workflow.matchAll(/^\s*run:\s*(npm publish\b.*)$/gm)].map((found) => found[1].trim());
    if (commands.length !== 1) problem = `release.yml has ${commands.length} steps that run npm publish. A rehearsal needs exactly one.`;
    else if (!commands[0].startsWith('npm publish "./$TARBALL"')) problem = `release.yml publishes with: ${commands[0]}\nIt must name the tarball as "./$TARBALL", so npm can only read it as a file.`;
    else {
      const command = `${commands[0]} --dry-run`;
      console.log(`\nThe publish command, with --dry-run added: nothing is published.\nIn a new folder that holds only ${readdirSync(folder).sort().join(", ")}:\n$ TARBALL=${tarball} ${command}`);
      // The workflow's line is a shell's: the job that publishes runs it with bash.
      const tried = spawnSync("bash", ["-c", command], { cwd: folder, encoding: "utf8", env: { ...process.env, TARBALL: tarball } });
      // npm's notices, then what it prints last: "+ name@version" when the dry run reaches its end.
      const said = `${tried.stderr ?? ""}${tried.stdout ?? ""}`;
      process.stdout.write(said);
      // npm's refusal of a version it already has. npm 11.0 and 11.1 word it the second way.
      const already =
        said.includes(`You cannot publish over the previously published versions: ${pkg.version}.`) ||
        said.includes(`published version ${pkg.version} is higher than the new version ${pkg.version}.`);
      if (tried.error) problem = `bash could not run the publish command: ${tried.error.message}`;
      else if (tried.status === 0) {
        // Its last line is npm's own: + <name>@<version>.
        if (!said.trimEnd().endsWith(`+ ${pkg.name}@${pkg.version}`)) problem = `The dry run did not end with "+ ${pkg.name}@${pkg.version}".`;
      } else if (already)
        console.log(`\n${pkg.name} ${pkg.version} is already on npm, and npm refused to publish it again. That is the one refusal a rehearsal accepts: a release needs a new version.`);
      else problem = `The publish command failed with --dry-run (exit ${tried.status}).`;
    }
  } finally {
    rmSync(folder, { recursive: true, force: true });
    rmSync(out, { recursive: true, force: true });
  }
  if (problem) stop(problem);
}
