# Contributing to Xerg

Thanks for helping. This page starts with the easiest useful change, then says how to build, test
and send any other.

## Add a service Xerg does not recognize

When a repo uses a service Xerg has no entry for, the service shows on the graph as
"Unrecognized", or not at all. One entry fixes that.

1. Open `src/lib/scanner/catalog.ts` and find `TOOLS`. Copy an entry that is like yours and change
   it. An entry says how the service is found:

   ```ts
   {
     id: "tiingo",              // lowercase, unique
     label: "Tiingo",           // the name people see
     domain: "tiingo.com",      // its website
     category: "devtools",      // one of the categories in src/lib/graph/types.ts
     hosts: ["api.tiingo.com"], // API hostnames, never a marketing or docs site
     pypi: ["tiingo"],          // packages: npm, pypi, go, gems
     env: [/^TIINGO_/],         // env variable names
   },
   ```

   Give every signal you know. A package name and an API hostname are the strongest.
2. Name its icon, or leave it on initials. Xerg bundles its logos from two sets, and an entry names
   the service's icon in each set that has it:

   ```ts
     icon: { logo: "vercel-icon", glyph: "vercel" },
   ```

   `logo` is its name in [SVG Logos](https://icon-sets.iconify.design/logos/). Take the square
   mark, which is often `name-icon`, and not the wordmark. `glyph` is its name in
   [Simple Icons](https://simpleicons.org). Give both when both have it. `npm run build` stops at
   a name that is in neither set. It uses the colour logo where that shows clearly on the white
   tile it is drawn on and the glyph where it does not, and it says which it chose. With no `icon`
   the service shows its initials, as Tiingo does: neither set has it. That is fine. Commit
   `packages/cli/assets/logos.json`, which the build wrote. A logo that is in neither set can be
   added by hand: `packages/cli/assets/logos-by-hand/README.md` says how.
3. Add a check to `tests/e2e/graph-logic.ts`, beside the one for Tiingo: scan a made-up file that
   uses the service, and check that it is found and is not unrecognized. Write the file's content
   yourself. Do not copy it from another project.
4. Run `npm test`.
5. Open a pull request. Say where you saw the service used, with a link if the repo is public.

If you would rather not write code, open an issue with the "Service or file Xerg does not
recognize" form.

## Build and test

You need Node.js 22 or later and git. CI tests Node.js 22, 24 and 26, on Linux, macOS and Windows.

```sh
npm ci                # install, from the lockfile
npm run setup         # install the test-only MCP client, from its own lockfile
npm run build         # packages/cli/dist/xerg.js and the viewer
npm test              # builds, then runs every test. No server, no network
npm run lint          # ESLint, the types, and that the bundled logos are current
npm run check         # the version is the same everywhere it is written
```

Try your change on a real checkout:

```sh
node packages/cli/dist/xerg.js scan ../some-repo
node packages/cli/dist/xerg.js view
```

Where things are:

| Path | What it is |
| --- | --- |
| `packages/cli/` | The `xerg` command: commands, the data folder, exports, the viewer's page, its tests |
| `packages/cli/scripts/logos.ts`, `packages/cli/assets/` | The logos Xerg bundles (`logos.json`), the step that writes them from the catalog, and the folder for a logo added by hand |
| `src/lib/scanner/` | Which files are read (`paths.ts`), the recognized services (`catalog.ts`), the parsers, and `scan.ts`, which turns a repo into nodes and links |
| `src/lib/graph/` | The graph: its types, merging repos, history, what an answer rests on |
| `src/lib/agent/` | The MCP tools (`tools.ts`) and the protocol (`mcp.ts`) |
| `src/components/` | The graph's views, shared with hosted Xerg |
| `packages/observer/` | The Kubernetes and Flux collector and importer, and the uploader for hosted Xerg, a script that is not in the package |
| `tests/e2e/` | Scanner and graph tests, and the made-up repos they read |

## What a change has to keep true

- **Xerg only reads.** It writes to its data folder and nowhere else. It never writes into a
  checkout and never asks git to change anything.
- **Names, never values.** The scanner keeps the names of env variables. It never opens a real
  `.env` file and never keeps a secret's value. From source code it keeps a file and a line, never
  the code.
- **No network calls.** `scan`, `mcp`, `export` and `view` make none, with no exception. The tests
  fail if a command tries. Logos are bundled, so the viewer loads none.
- **Made-up fixtures.** Test repos are written for the tests. Nothing in them is copied from
  another project, and nothing in them looks like a real key. Their manifests give ranges
  (`^16.0.0`), never an exact version, and they hold no lockfile: GitHub raises a security alert for
  an exact version, though nothing installs them.
- **Plain copy.** Help, messages and docs say what a thing is and what to do, in short sentences.
  What Xerg makes is called a graph, and reading code to build or update it is a scan. Names and
  comments use the same two words.

Changing a command name or flag, an MCP tool name or result field, or the exported JSON is a
breaking change. Say so in the pull request and in `CHANGELOG.md`.

## How a change lands

This repository is published from Xerg's internal repository, where the same code also runs in
hosted Xerg. So a pull request here is not merged here:

1. You open a pull request. CI runs on it.
2. A maintainer reviews it.
3. When it is accepted, a maintainer applies it in the internal repository.
4. It appears here in the next sync, with you credited as the author. Your pull request is then
   closed with a link to that commit.

The files at the top of this repository (this page, the README, the workflows) are kept in the
internal repository too, and land the same way.

## License

Contributions are licensed under Apache-2.0, the license of this repository. You keep your
copyright. There is no contributor license agreement and no sign-off rule.

## Questions and conduct

Open an issue for a bug or a request. For a security problem, see [SECURITY.md](SECURITY.md).
Everyone taking part follows the [code of conduct](CODE_OF_CONDUCT.md).
