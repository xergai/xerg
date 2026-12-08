# Xerg

[![npm](https://img.shields.io/npm/v/@xerg/xerg)](https://www.npmjs.com/package/@xerg/xerg)
[![CI](https://github.com/xergai/xerg/actions/workflows/ci.yml/badge.svg)](https://github.com/xergai/xerg/actions/workflows/ci.yml)
[![License](https://img.shields.io/npm/l/@xerg/xerg)](LICENSE)

Xerg makes a graph of what you build and run, from your code: apps, cloud resources, outside services, keys and config. Explore it in your browser, and let your coding agents query it over MCP.

![xerg view on the public OpenStatus repo: its apps in the middle, and the outside services they use around them, with their logos](https://xerg.ai/docs/images/xerg-view.webp)

The picture is `xerg view`, in its 2D view, on a scan of the public
[OpenStatus](https://github.com/openstatusHQ/openstatus) repo at commit `d98a35c`. The logos are
bundled with Xerg, so the page loaded nothing. A service Xerg has no logo for shows its initials.

## Try it

You need Node.js 22 or later.

```sh
cd your-repo
npx @xerg/xerg scan       # scan this checkout into a graph
npx @xerg/xerg view       # see it in your browser, served on this machine only
```

`scan --view` does both in one step. `scan` also takes a folder of checkouts and scans them into one
graph. To keep the command,
install it once:

```sh
npm install -g @xerg/xerg
xerg --help
```

| Command | What it does |
| --- | --- |
| `xerg scan [folders…]` | Scan a checkout, several, or every checkout in a folder, into one graph |
| `xerg view` | Show a graph in your browser, on 127.0.0.1 only |
| `xerg export` | Write a graph as one HTML page, JSON, or an inventory (CSV, Markdown) |
| `xerg mcp` | Serve a graph to a coding agent over MCP (stdio) |
| `xerg graphs` | List your graphs |
| `xerg forget <graph>` | Delete a graph, or `--all` for everything Xerg kept |
| `xerg observe` | Import Kubernetes and Flux metadata from a file you collected |

`xerg <command> --help` says more, and `xerg help all` prints every command's options on one page.
`--json` prints data for scripts. On a terminal `scan`'s summary is in colour; `NO_COLOR` turns
that off.

## What it reads, and what it never reads

Xerg only reads. It writes to its own data folder, `~/.xerg` (or `XERG_HOME`, or `--data-dir`),
and nowhere else. It never writes into a checkout, and it asks git only to read.

It reads:

- Config files: package manifests, Dockerfiles, Compose files, Terraform, CI workflows, Wrangler
  and other deploy configs, Kubernetes manifests and Helm charts.
- The names of env variables. Names come from example env files, env schema files such as
  `src/env.ts`, Dockerfile `ARG` and `ENV` lines, Compose `environment` entries, and Kubernetes and
  Helm files.
- Source files, narrowly: import lines, API hostnames and the names of env variables they read.
  It keeps the file and the line.

It never reads:

- The value of an env variable or a secret. It keeps names only.
- A real `.env` file, committed or not. Only example env files are opened.
- Your code beyond those lines. No code is kept.

`scan`, `mcp`, `export` and `view` make no network call: no telemetry, no update check, nothing
fetched. The logos `view` and `export` show are in the package. A service without one shows its
initials.

[What Xerg reads](https://xerg.ai/docs/what-xerg-reads) lists every file and limit, and
[Recognized services](https://xerg.ai/docs/graph/recognized-services) lists the services it knows.

## Connect a coding agent

`xerg mcp` serves the newest graph that holds the repo your agent is in. It needs no key.

```sh
xerg mcp --print-config claude-code   # or cursor, or codex
```

- Claude Code: `claude mcp add xerg -- xerg mcp`
- Cursor: `{ "mcpServers": { "xerg": { "command": "xerg", "args": ["mcp"] } } }` in `.cursor/mcp.json`
- Codex: `codex mcp add xerg -- xerg mcp`

Without an install, use `npx -y @xerg/xerg mcp` as the command. npx asks npm's registry for the
package each time the agent starts it.

The server is named `xerg`, and so is hosted Xerg's. That is on purpose: instructions written for
one work with the other. Use one Xerg server in a project. To switch, remove the one you have and
add the other. To keep both, give this one another name:

```sh
xerg mcp --print-config claude-code --name xerg-local
```

## The tools the local server offers

Everything on the graph is a node: a repo, an app, an outside service or a cloud resource. A link
joins two nodes.

| Tool | What it answers |
| --- | --- |
| `overview` | What is on the graph, in numbers |
| `search` | Finds nodes by name or kind |
| `get_node` | One node: where it was found, what it links to, who owns it |
| `impact` | What depends on a node, and what it depends on |
| `owners` | Who owns a node, from CODEOWNERS |
| `where_used` | Which apps and files name an env variable or key |
| `what_changed` | What changed since an earlier saved graph |
| `node_history` | The saved changes to one node |
| `change_reports` | What each save added, changed or removed |
| `retirement_assessment` | What still depends on a node you want to remove |
| `production_context` | Imported Kubernetes and Flux observations. Offered only when the graph holds some |

An answer that lists uses or dependents starts with what it rests on: which files names were taken
from, how many source files were read, and whether the list can be incomplete. Read that first.
[The tool reference](https://xerg.ai/docs/coding-agents/tools) has each tool's inputs.

## What it does not find

The graph comes from code in the checkouts you scanned. It is not a picture of what runs in
production. It misses:

- Source files beyond the per-repo limit. `xerg scan --help` shows the limit, and
  `--max-source-files` raises it. Each answer says how many files were read.
- Anything named only in a real `.env` file.
- Names in docs. Markdown and MDX are not read for names.
- Config files it has no rule for, such as `dofigen.yml` or a Coolify deployment file.
- A variable set inline in a `package.json` script.
- A name in a Helm chart that is not in a variable's place: a comment, a template action, or a
  script kept in a ConfigMap.
- In CI workflows, anything but `secrets.NAME`. A plain `env:` name there is not taken.
- Imports and env reads in Java, Kotlin, PHP, Rust, C# and Elixir.
- Names set only outside the repo, in a host's dashboard or a secret store, and names built at run
  time.

## What is open source, and what is only in hosted Xerg

This repository is the open-source core, under Apache-2.0: the scanner, the list of recognized
services, the graph and its viewer, the exports, the saved history of a graph, the MCP server and
the Kubernetes and Flux importer. It needs no account.

[Hosted Xerg](https://app.xerg.ai) is a separate, proprietary service built on the same core. Only
it has: connected cloud and vendor accounts, a graph a team shares, scans without a checkout,
scheduled updates, Ask, production checks, and the `documentation_context` and `verify_operation`
tools.

One script here is for hosted Xerg:
[`packages/observer/upload-kubernetes.mjs`](https://github.com/xergai/xerg/blob/main/packages/observer/upload-kubernetes.mjs).
It sends only what you collected, and only when you run it with a token. It is a script you run
yourself, not a command of this package, and it is not in the npm tarball.
[Its page](https://github.com/xergai/xerg/blob/main/packages/observer/KUBERNETES-HOSTED.md) says how to use it.

## Versions

Xerg is at 0.x. Before 1.0, a new minor version (0.2.0) can make a breaking change and a patch
(0.1.1) does not. A breaking change is a change to:

- command names and flags;
- MCP tool names and result fields;
- the exported JSON.

[CHANGELOG.md](CHANGELOG.md) says what each version changed. The npm version, the git tag and the
GitHub release always carry the same number.

## License and trademark

Apache-2.0: see [LICENSE](LICENSE) and [NOTICE](NOTICE). The npm package bundles third-party
packages, each under its own license, listed in its `THIRD_PARTY_NOTICES.md`. The logos of the
services it recognizes come from two sets, [SVG Logos](https://github.com/gilbarbara/logos) and
[Simple Icons](https://simpleicons.org), both CC0-1.0. Each logo belongs to its owner. The Xerg
name and logo are trademarks of Xerg Inc.: see [TRADEMARKS.md](TRADEMARKS.md).

## Contributing

[CONTRIBUTING.md](CONTRIBUTING.md) says how to build, test and send a change. The easiest useful
change is adding a service Xerg does not recognize.

## Security

Email security@xerg.ai. Please do not open a public issue for a vulnerability.
[SECURITY.md](SECURITY.md) says what to send.
