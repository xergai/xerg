# Instructions for coding agents

This is Xerg's open-source core: a command, `xerg`, that scans checkouts into a graph of what they
depend on, shows it, exports it and serves it to coding agents over MCP. Read
[README.md](README.md) for what it does and [CONTRIBUTING.md](CONTRIBUTING.md) for how a change
lands.

## Build and test

Node.js 22 or later and git.

```sh
npm ci                # install, from the lockfile
npm run setup         # the test-only MCP client, from its own lockfile
npm run build         # packages/cli/dist/xerg.js and the viewer
npm test              # builds, then every test. No server, no network
npm run lint          # ESLint, the types, and that the bundled logos are current
npm run check         # the version is the same everywhere it is written
```

Run all four of `build`, `test`, `lint` and `check` before you say a change is done. One test file:
`npx tsx tests/e2e/env-names.ts`, or `npx tsx --test packages/cli/test/cli.test.ts` after a build.

## Rules

- **Xerg only reads.** It writes to its data folder (`~/.xerg`, `XERG_HOME` or `--data-dir`) and
  nowhere else. Never write into a checkout it scans, and never run a git command that changes
  anything.
- **Names, never values.** Keep the names of env variables. Never open a real `.env` file, and
  never keep a value, a secret or a line of someone's code. `packages/cli/test/secrets.test.ts`
  fails if a value gets out.
- **No network calls.** `scan`, `mcp`, `export` and `view` make none, and
  `packages/cli/test/offline.test.ts` fails if one tries. There is no exception. Do not add
  telemetry, an update check or a fetch. `packages/observer/upload-kubernetes.mjs` is not a
  command: it is a script for hosted Xerg that a person runs with a token. Keep it out of the
  package.
- **Logos are bundled.** `packages/cli/scripts/logos.ts` writes `packages/cli/assets/logos.json`
  from the icon each entry in `catalog.ts` names, and the build runs it. Do not load a logo from
  anywhere, and do not add a logo service. Never redraw or recolour a logo.
- **Made-up fixtures.** Write test repos and file contents yourself. Copy nothing from another
  project, and put nothing in a fixture that looks like a real key or token. In a made-up repo's
  manifest write a range (`^16.0.0`, `>=5.1`), never an exact version, and add no lockfile: GitHub
  raises a security alert for an exact version, though nothing installs these repos.
- **Plain copy.** Short, specific sentences in help, messages and docs. What Xerg makes is called a
  graph, and reading code to build or update it is a scan. Use no other word for either, in names
  and comments too. What is on a graph is a node (a repo, an app, an outside service or a cloud
  resource), and what joins two nodes is a link. Say what a thing is and what to do.
- **Breaking changes are named.** A change to a command name or flag, an MCP tool name or result
  field, or the exported JSON is breaking. Say so, and add it to `CHANGELOG.md`.

## Where things are

- `packages/cli/src/`: the commands (`commands/`), the data folder (`store.ts`), exports and the
  viewer's page (`export/`, `viewer/`). Tests are in `packages/cli/test/`.
- `packages/cli/scripts/logos.ts` and `packages/cli/assets/`: the bundled logos, and the step that
  writes them.
- `src/lib/scanner/`: `paths.ts` (which files are read), `catalog.ts` (recognized services),
  `env-reads.ts` (env variable names), `scan.ts` (a repo into nodes and links).
- `src/lib/graph/` and `src/lib/agent/`: the graph, and the MCP tools and protocol.
- `src/components/`: the graph's views. They are shared with hosted Xerg, so keep a change there
  small and say why it is needed.
- `tests/e2e/`: scanner and graph tests, with made-up repos in `fixtures/repos/`.

The version is written once, in `packages/cli/package.json`. Do not write it anywhere else by hand.

## Run Xerg on this repo

Xerg can answer questions about this repository while you work in it:

```sh
npm run build
node packages/cli/dist/xerg.js scan .
node packages/cli/dist/xerg.js mcp --print-config claude-code   # or cursor, or codex
```

Then ask its `impact` and `where_used` tools what depends on something before you change it. An
answer starts with what it rests on. Read that first.
