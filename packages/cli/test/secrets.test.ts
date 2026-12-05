// Secrets never leave the files they're in: a checkout full of realistic-looking secrets (in real and
// example env files, Compose, Terraform, wrangler vars, CI files, YAML config, source code, a remote
// URL), made fresh for each run so none is ever committed, then scanned and served. No secret value
// appears in any output, any file in the data folder, any MCP answer, any export or the viewer's page;
// their names still do.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { cleanup, git, mcpSession, tempDir, viewServer, xerg } from "./helpers";

const b62 = (n: number) => randomBytes(n * 2).toString("base64").replace(/[^A-Za-z0-9]/g, "").slice(0, n);
const b32 = (n: number) => Array.from(randomBytes(n), (x) => "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"[x % 32]).join("");

const S = {
  stripe: `sk_live_${b62(24)}`,
  stripeTest: `sk_test_${b62(24)}`,
  webhook: `whsec_${b62(32)}`,
  awsId: `AKIA${b32(16)}`,
  awsSecret: b62(40),
  github: `ghp_${b62(36)}`,
  openai: `sk-proj-${b62(40)}`,
  anthropic: `sk-ant-api03-${b62(40)}`,
  dbPassword: `pw_${b62(18)}`,
  composePassword: `cp_${b62(18)}`,
  tfPassword: `tf_${b62(18)}`,
  wranglerVar: `wv_${b62(20)}`,
  gitlabVar: `gl_${b62(20)}`,
  yamlPassword: `yp_${b62(18)}`,
  remoteToken: `glpat-${b62(20)}`,
  slackHook: `https://hooks.slack.com/services/T${b32(8)}/B${b32(8)}/${b62(24)}`,
};

describe("secrets", () => {
  let work: string;
  let data: string;
  let outputs = "";
  before(() => {
    work = tempDir();
    data = tempDir("xerg-data-");
    const repo = join(work, "shop");
    const write = (path: string, text: string) => {
      mkdirSync(join(repo, path, ".."), { recursive: true });
      writeFileSync(join(repo, path), text);
    };
    write(".env", `STRIPE_SECRET_KEY=${S.stripe}\nDATABASE_URL=postgres://shop:${S.dbPassword}@db.internal:5432/shop\nOPENAI_API_KEY=${S.openai}\n`);
    write(".env.local", `ANTHROPIC_API_KEY=${S.anthropic}\n`);
    write(".env.example", `STRIPE_SECRET_KEY=${S.stripeTest}\nSTRIPE_WEBHOOK_SECRET=${S.webhook}\nAWS_ACCESS_KEY_ID=${S.awsId}\nAWS_SECRET_ACCESS_KEY=${S.awsSecret}\nSLACK_WEBHOOK_URL=${S.slackHook}\n`);
    write("package.json", JSON.stringify({ name: "shop", scripts: { start: "node server.js" }, dependencies: { stripe: "^17.0.0", openai: "^4.0.0", "@anthropic-ai/sdk": "^0.30.0" } }));
    write("docker-compose.yml", `services:\n  db:\n    image: postgres:16\n    environment:\n      POSTGRES_PASSWORD: ${S.composePassword}\n`);
    write("infra/main.tf", `resource "aws_db_instance" "main" {\n  identifier = "shop"\n  engine = "postgres"\n  password = "${S.tfPassword}"\n}\n`);
    write("worker/wrangler.toml", `name = "shop-worker"\nmain = "index.ts"\n[vars]\nSIGNING_SECRET = "${S.wranglerVar}"\n`);
    write(".gitlab-ci.yml", `variables:\n  DEPLOY_TOKEN: "${S.gitlabVar}"\ndeploy:\n  script:\n    - curl -H "Authorization: Bearer $DEPLOY_TOKEN" https://deploy.example.com\n`);
    write(".github/workflows/ci.yml", `on: push\njobs:\n  t:\n    runs-on: ubuntu-latest\n    env:\n      GH_TOKEN: ${S.github}\n    steps:\n      - run: echo hi\n`);
    write("config/settings.yml", `database:\n  password: ${S.yamlPassword}\n`);
    write("src/billing.ts", `import Stripe from "stripe";\nconst stripe = new Stripe("${S.stripe}");\nconst aws = { accessKeyId: "${S.awsId}", secretAccessKey: "${S.awsSecret}" };\nexport const db = "postgres://shop:${S.dbPassword}@db.internal/shop";\nfetch("https://api.openai.com/v1/models", { headers: { Authorization: "Bearer ${S.openai}" } });\n`);
    write(".gitignore", ".env\n.env.local\n");
    git(repo, "init", "-q", "-b", "main");
    git(repo, "add", "-A");
    git(repo, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "x");
    git(repo, "remote", "add", "origin", `https://oauth2:${S.remoteToken}@gitlab.com/acme/shop.git`);
    // An untracked real env file too, outside .gitignore: still never read.
    write("prod.env", `STRIPE_SECRET_KEY=${S.stripe}\n`);
  });
  after(() => {
    cleanup(work);
    cleanup(data);
  });

  it("scans and serves the checkout, keeping names", async () => {
    for (const args of [["scan", work, "--graph", "shop", "--data-dir", data], ["scan", work, "--graph", "shop", "--data-dir", data, "--json"], ["graphs", "--data-dir", data, "--json"], ["graphs", "--data-dir", data]]) {
      const r = xerg(args);
      assert.equal(r.code, 0, r.stderr);
      outputs += r.stdout + r.stderr;
    }
    const s = mcpSession(["--graph", "shop", "--data-dir", data]);
    const answers: unknown[] = [await s.request("initialize", { protocolVersion: "2025-06-18", clientInfo: { name: "t", version: "0" } })];
    const nodes = ["stripe", "openai", "anthropic", "aws", "postgresql", "slack", "shop-worker", "shop"];
    for (const node of nodes) for (const name of ["get_node", "impact", "owners"]) answers.push(await s.request("tools/call", { name, arguments: { node } }));
    for (const name of ["STRIPE", "AWS", "DATABASE", "DEPLOY_TOKEN", "SIGNING_SECRET", "GH_TOKEN", "SLACK"]) answers.push(await s.request("tools/call", { name: "where_used", arguments: { name } }));
    answers.push(await s.request("tools/call", { name: "overview", arguments: {} }), await s.request("tools/call", { name: "search", arguments: {} }));
    await s.close();
    outputs += JSON.stringify(answers) + s.stderr();
    assert.match(outputs, /STRIPE_SECRET_KEY/, "env names are kept");
    assert.match(outputs, /AWS_SECRET_ACCESS_KEY/);
  });

  it("exports and the viewer's page, kept with the data folder's files", async () => {
    // Written into the data folder, so the check below reads them with everything else kept there.
    const r = xerg(["export", "--graph", "shop", "--data-dir", data, "--html", join(data, "shop.html"), "--json", join(data, "shop.json"), "--csv", join(data, "shop.csv"), "--md", "-"]);
    assert.equal(r.code, 0, r.stderr);
    outputs += r.stdout + r.stderr;
    assert.match(readFileSync(join(data, "shop.csv"), "utf8"), /STRIPE_SECRET_KEY/, "env names are kept");
    const view = await viewServer(["--graph", "shop", "--data-dir", data]);
    outputs += await (await fetch(view.url)).text();
    await view.stop();
  });

  it("no secret value is in any output, MCP answer or file in the data folder", () => {
    const files: string[] = [];
    const walk = (d: string) => {
      for (const f of readdirSync(d)) {
        const p = join(d, f);
        if (statSync(p).isDirectory()) walk(p);
        else files.push(p);
      }
    };
    walk(data);
    assert.ok(files.length > 0);
    const stored = files.map((f) => readFileSync(f, "utf8")).join("\n");
    for (const [name, value] of Object.entries(S)) {
      assert.ok(!outputs.includes(value), `${name} is in an output`);
      assert.ok(!stored.includes(value), `${name} is in the data folder`);
    }
    assert.ok(!stored.includes("oauth2:"), "the remote's credentials aren't kept");
  });
});
