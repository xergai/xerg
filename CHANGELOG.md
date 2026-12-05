# Changelog

What each version changed. Before 1.0, a new minor version can change command names and flags, MCP
tool names and result fields, and the exported JSON. A patch does not.

## 0.1.0

The first public version.

- `xerg scan` scans a checkout, several, or a folder of them into one graph. It reads config
  files, the names of env variables and, narrowly, source files. It never reads an env value or a
  real `.env` file.
- `xerg view` shows the graph in your browser, served on this machine only. The logos it shows are
  bundled, from two CC0 sets (SVG Logos and Simple Icons), so the page loads nothing. A service
  with no logo in either shows its initials.
- `xerg export` writes it as one HTML page, JSON, CSV or Markdown.
- `xerg mcp` serves it to Claude Code, Cursor, Codex or any MCP client, with ten read-only tools:
  `overview`, `search`, `get_node`, `impact`, `owners`, `what_changed`, `where_used`,
  `node_history`, `change_reports` and `retirement_assessment`. It adds `production_context` when
  the graph holds imported observations.
- `xerg graphs` lists your graphs and `xerg forget` deletes one. Graphs are kept in
  `~/.xerg/graphs`, each with its history for 180 days.
- `xerg observe` imports Kubernetes and Flux metadata from a file you collected.
- In MCP results a repo or an app has the status `scanned`, and `overview` says when the graph was
  last updated in `graphUpdated` and `graphUpdatedBy`. Hosted Xerg's server answers with the same
  tools. Its status for a repo or an app was `mapped` until now, and is `scanned` from now on.
  Its tools `get_node` and `node_history` were `get_item` and `item_history` until now, and with
  them `node` was `item` where a tool takes or returns it, a link's `link` was `relation`,
  `overview`'s `connectedOutsideServices` was `connectedServices`, `search`'s kinds
  `outside_service` and `cloud_resource` were `service` and `resource`, the kinds in `what_changed`
  were `service`, `tool` and `resource` where they are now words, and the status `found in code` was
  `detected in code`.
