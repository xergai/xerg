// Repos from any host: names from git remotes (GitHub, GitLab with subgroups and self-managed hosts,
// Bitbucket, Azure Repos, no remote), the short-name helpers, GitLab CI and Bitbucket Pipelines, and
// GitLab's CODEOWNERS (its location and sections). Run: npx tsx tests/e2e/hosts.ts
import { readFileSync, readdirSync, lstatSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { codeownersPaths, defaultOwners, ownersFor, parseCodeowners } from "../../src/lib/agent/codeowners";
import { runTool, type AgentContext } from "../../src/lib/agent/tools";
import type { Graph, RepoFile, RepoMeta } from "../../src/lib/graph/types";
import { parseBitbucketPipelines, parseGitlabCi } from "../../src/lib/scanner/parsers";
import { isInteresting, selectFiles } from "../../src/lib/scanner/paths";
import { hostKindOf, hostLabel, parseRemote, repoIdentity, repoOwner, repoShortName, withoutCredentials } from "../../src/lib/scanner/repo-id";
import { scanRepo } from "../../src/lib/scanner/scan";
import { selfNames } from "../../src/lib/scanner/source";

let pass = 0, fail = 0;
const check = (ok: unknown, msg: string) => { console.log(`${ok ? "PASS" : "FAIL"} ${msg}`); if (ok) pass++; else fail++; };
const eq = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

// ---- Names from remotes ----
const cases: [remote: string | null, fullName: string, kind: string | null, url: string][] = [
  ["git@github.com:acme/api.git", "acme/api", "github", "https://github.com/acme/api"],
  ["https://github.com/acme/api", "acme/api", "github", "https://github.com/acme/api"],
  ["https://github.com/acme/api.git/", "acme/api", "github", "https://github.com/acme/api"],
  ["ssh://git@github.com/Acme/API.git", "Acme/API", "github", "https://github.com/Acme/API"],
  ["https://x-access-token:ghs_abc123@github.com/acme/api.git", "acme/api", "github", "https://github.com/acme/api"],
  ["https://github.corp.example/acme/api.git", "github.corp.example/acme/api", "github", "https://github.corp.example/acme/api"],
  ["git@gitlab.com:acme/platform/payments/api.git", "gitlab.com/acme/platform/payments/api", "gitlab", "https://gitlab.com/acme/platform/payments/api"],
  ["https://oauth2:glpat-xyz@gitlab.com/acme/platform/api.git", "gitlab.com/acme/platform/api", "gitlab", "https://gitlab.com/acme/platform/api"],
  ["https://gitlab.corp.example/team/api.git", "gitlab.corp.example/team/api", "gitlab", "https://gitlab.corp.example/team/api"],
  ["ssh://git@git.corp.example:2222/team/sub/api.git", "git.corp.example/team/sub/api", "git", "https://git.corp.example/team/sub/api"],
  ["git@bitbucket.org:acme/shop.git", "bitbucket.org/acme/shop", "bitbucket", "https://bitbucket.org/acme/shop"],
  ["https://sam@bitbucket.org/acme/shop.git", "bitbucket.org/acme/shop", "bitbucket", "https://bitbucket.org/acme/shop"],
  ["https://bitbucket.corp.example/scm/PROJ/shop.git", "bitbucket.corp.example/PROJ/shop", "bitbucket", "https://bitbucket.corp.example/projects/PROJ/repos/shop"],
  ["ssh://git@bitbucket.corp.example:7999/proj/shop.git", "bitbucket.corp.example/proj/shop", "bitbucket", "https://bitbucket.corp.example/projects/proj/repos/shop"],
  ["https://acme@dev.azure.com/acme/shop/_git/api", "dev.azure.com/acme/shop/api", "git", "https://dev.azure.com/acme/shop/_git/api"],
  ["git@ssh.dev.azure.com:v3/acme/shop/api", "dev.azure.com/acme/shop/api", "git", "https://dev.azure.com/acme/shop/_git/api"],
  [null, "local/api", null, ""],
  ["/srv/git/api.git", "local/api", null, ""],
  ["file:///srv/git/api.git", "local/api", null, ""],
  ["C:\\repos\\api", "local/api", null, ""],
];
for (const [remote, fullName, kind, url] of cases) {
  const id = repoIdentity({ remote, folder: "/home/me/code/api/" });
  check(id.fullName === fullName && id.hostKind === kind && id.url === url, `${remote ?? "no remote"} → ${fullName}${kind ? ` (${kind})` : ""}`);
}
check(repoIdentity({ remote: "git@github.com:acme/api.git", folder: "api", name: "acme/billing" }).fullName === "acme/billing", "--name wins over the remote");
check(repoIdentity({ remote: null, folder: "C:\\Users\\me\\api" }).fullName === "local/api", "a Windows folder with no remote is local/<folder>");
check(repoIdentity({ remote: "git@git.corp.example:team/api.git", folder: "api", gitlabCi: true }).hostKind === "gitlab", "a plain Git host with .gitlab-ci.yml is taken for GitLab");
check(hostKindOf("git.corp.example") === "git" && hostKindOf("code.gitlab.corp") === "gitlab" && hostKindOf("mygithub.example") === "git", "host kinds come from whole name parts, not substrings");
check(hostLabel("gitlab.com", "gitlab") === "GitLab" && hostLabel("git.corp.example", "gitlab") === "GitLab (git.corp.example)", "host labels name self-managed hosts");
check(withoutCredentials("https://oauth2:glpat-secret@gitlab.com/a/b.git") === "https://gitlab.com/a/b.git", "credentials come out of a remote URL");
check(!JSON.stringify(cases.map(([r]) => r && parseRemote(r))).match(/ghs_|glpat|oauth2|sam@|x-access-token/), "no parsed remote keeps a user, password or token");
check(parseRemote("https://github.com/../etc") === null && parseRemote("not a remote") === null, "nonsense and path tricks aren't remotes");

// ---- Short names ----
check(repoShortName("acme/api") === "api" && repoOwner("acme/api") === "acme", "owner/name splits as before");
check(repoShortName("gitlab.com/acme/platform/api") === "api" && repoOwner("gitlab.com/acme/platform/api") === "gitlab.com/acme/platform", "host/group/sub/name: the name is the last part");
check(repoShortName("api") === "api" && repoOwner("api") === "", "a bare name has no owner");
check(!selfNames("gitlab.com/acme/gitlab-tools").has("gitlabcom"), "a repo's host isn't part of its own name");

// ---- Pipelines ----
const gl = parseGitlabCi(readFileSync(new URL("./fixtures/repos/gitlab-app/.gitlab-ci.yml", import.meta.url), "utf8"));
check(gl.pages, "a GitLab pages job is found");
check(gl.vars.includes("SENTRY_AUTH_TOKEN") && gl.vars.includes("NODE_VERSION") && gl.vars.includes("APP_NAME"), "GitLab CI: variables used and defined, by name");
check(!gl.vars.some((v) => v.startsWith("CI_")), "GitLab's own CI_ variables are left out");
check(!JSON.stringify(gl).includes("billing-api") && !JSON.stringify(gl).includes("\"22\""), "variable values are never kept");
const bb = parseBitbucketPipelines(readFileSync(new URL("./fixtures/repos/bitbucket-app/bitbucket-pipelines.yml", import.meta.url), "utf8"));
check(eq(bb.pipes, ["atlassian/aws-s3-deploy", "atlassian/slack-notify"]), "Bitbucket pipes, without their versions");
check(bb.vars.includes("DATADOG_API_KEY") && bb.vars.includes("SLACK_WEBHOOK_URL") && !bb.vars.includes("BITBUCKET_COMMIT"), "Bitbucket: variable names, its own BITBUCKET_ ones left out");
check(!JSON.stringify(bb).includes("acme-shop-static"), "Bitbucket: variable values are never kept");
check(eq(parseGitlabCi("deploy:\n  script:\n    - echo $$NOT_A_VAR and $REAL_ONE").vars, ["REAL_ONE"]), "an escaped $$ isn't a variable");

// ---- Which files are read ----
for (const p of ["bitbucket-pipelines.yml", ".gitlab/ci/deploy.yml", ".gitlab/ci/templates/build.yml", "ci/deploy.gitlab-ci.yml", ".gitlab/CODEOWNERS", ".gitlab-ci.yml"])
  check(isInteresting(p), `read: ${p}`);
for (const p of ["app/bitbucket-pipelines.yml", ".gitlab/issue_templates/bug.md", "docs/guide.gitlab-ci.md", ".gitlab/ci_image/Dockerfile"]) check(!isInteresting(p), `not read: ${p}`);

// ---- CODEOWNERS ----
const sections = parseCodeowners(readFileSync(new URL("./fixtures/repos/gitlab-app/.gitlab/CODEOWNERS", import.meta.url), "utf8"));
check(eq(ownersFor(sections, "src/payments/charge.js"), ["@acme/platform", "@acme/payments"]), "GitLab sections add up; within one, the last match wins");
check(eq(ownersFor(sections, "src/server.js"), ["@acme/platform", "@acme/backend"]), "a rule with no owners takes its section's defaults");
check(eq(ownersFor(sections, "README.md"), ["@acme/platform", "@acme/docs-team"]), "optional sections and approval counts are read like any section");
check(eq(defaultOwners(sections), ["@acme/platform"]), "the repo's default owners");
const plain = parseCodeowners("* @acme/core\napp/ @acme/web\napp/legacy/\n");
check(eq(ownersFor(plain, "app/x.ts"), ["@acme/web"]) && eq(ownersFor(plain, "app/legacy/y.ts"), []) && eq(ownersFor(plain, "lib/z.ts"), ["@acme/core"]), "a file without sections reads exactly as before");
check(eq(parseCodeowners("src/ @acme/platform/backend/api").map((r) => r.owners), [["@acme/platform/backend/api"]]), "GitLab's nested group owners are kept");
check(codeownersPaths("gitlab")[0] === "CODEOWNERS" && codeownersPaths("github")[0] === ".github/CODEOWNERS" && codeownersPaths().includes(".gitlab/CODEOWNERS"), "each host's CODEOWNERS order");

// ---- Whole repos ----
function walk(root: string, current = root, acc: { path: string; size: number }[] = []) {
  for (const entry of readdirSync(current).sort()) {
    const full = join(current, entry);
    const st = lstatSync(full);
    if (st.isDirectory()) walk(root, full, acc);
    else acc.push({ path: relative(root, full).split(sep).join("/"), size: st.size });
  }
  return acc;
}
function scan(dir: string, meta: Partial<RepoMeta> & { fullName: string }): Graph {
  const root = fileURLToPath(new URL(`./fixtures/repos/${dir}/`, import.meta.url));
  const chosen = selectFiles(walk(root));
  const read = (path: string): RepoFile => ({ path, content: readFileSync(join(root, path), "utf8") });
  return scanRepo(
    { defaultBranch: "main", url: "", private: true, filesScanned: chosen.config.length, truncated: false, ...meta },
    [...chosen.config.map(read), ...chosen.source.map(read)],
    { paths: chosen.paths },
  );
}
const g = scan("gitlab-app", { fullName: "gitlab.com/acme/payments/billing-api", checkout: true, host: "gitlab.com", hostKind: "gitlab", commit: "0123456789abcdef0123", dirty: true });
const repo = g.nodes.find((n) => n.kind === "repo")!;
const tool = (graph: Graph, id: string) => graph.nodes.find((n) => n.id === `tool:${id}`);
check(repo.id === "repo:gitlab.com/acme/payments/billing-api" && repo.label === "billing-api", "a GitLab repo is named by its path, and labelled by its last part");
check(repo.meta.CI === "GitLab CI" && repo.meta.Host === "GitLab", "its details say GitLab CI and GitLab");
check(repo.meta.Commit === "0123456789ab, with changes not yet committed", "and which commit was read, and that it had changes");
check(tool(g, "gitlab-pages") && tool(g, "kubernetes") && tool(g, "aws"), "GitLab Pages, and the deploy steps in an included file (helm, aws s3)");
check(tool(g, "sentry")?.evidence.some((e) => e.detail === "SENTRY_AUTH_TOKEN" && e.kind === "workflow"), "a CI variable names its service");
check(eq(repo.codeowners?.map((r) => r.section ?? ""), ["", "backend", "backend", "docs"]), "the GitLab CODEOWNERS sections are kept on the repo");
const ctx: AgentContext = { workspace: { id: "local", name: "local" }, graph: g, updatedAt: null, updatedBy: null, connections: [], snapshotBefore: async () => null, historyStart: async () => null };
void runTool(ctx, "owners", { node: "sentry" }).then(({ result }) => {
  const owners = (result as { owners: { owner: string; for: string[] }[] }).owners;
  const backend = owners.find((o) => o.owner === "@acme/backend");
  check(owners.some((o) => o.owner === "@acme/platform") && backend?.for.includes("gitlab.com/acme/payments/billing-api/src/server.js"), "owners reads GitLab's .gitlab/CODEOWNERS with its sections");
  return runTool(ctx, "get_node", { node: "billing-api" });
}).then(({ result }) => {
  check((result as { status: string }).status === "scanned", "a checkout repo has the shared Scanned status");

  const b = scan("bitbucket-app", { fullName: "bitbucket.org/acme/shop", checkout: true, host: "bitbucket.org", hostKind: "bitbucket" });
  check(b.nodes.find((n) => n.kind === "repo")?.meta.CI === "Bitbucket Pipelines", "Bitbucket Pipelines is the repo's CI");
  check(tool(b, "aws")?.evidence.some((e) => e.detail === "atlassian/aws-s3-deploy") && tool(b, "slack") && tool(b, "datadog"), "pipes and variables name AWS, Slack and Datadog");
  check(tool(b, "bitbucket-pipelines"), "Bitbucket Pipelines is on the graph");
  const gh = scan("monorepo", { fullName: "acme/monorepo" });
  const ghRepo = gh.nodes.find((n) => n.kind === "repo")!;
  check(ghRepo.meta.CI === "GitHub Actions" && !ghRepo.meta.Host && !ghRepo.meta.Commit, "a GitHub repo scanned by the app reads exactly as before: no host or commit lines");

  console.log(`${pass} passed, ${fail} failed`);
  if (fail) process.exit(1);
});
