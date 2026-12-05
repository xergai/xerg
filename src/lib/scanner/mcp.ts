import { parse as parseToml } from "smol-toml";
import type { Evidence, GraphLink, GraphNode, McpClient, McpNode, RepoFile } from "../graph/types";
import { TOOLS, TOOLS_BY_ID, toolsForEnvName } from "./catalog";

/** Only repository-scoped configuration files; never a user's home directory or environment. */
export function mcpClientForPath(path: string): McpClient | undefined {
  if (path.startsWith("/") || path.startsWith("~") || path.includes("\\") || path.split("/").some((p) => p === "." || p === "..")) return;
  if (/(^|\/)\.cursor\/mcp\.json$/.test(path)) return "cursor";
  if (/(^|\/)\.vscode\/mcp\.json$/.test(path)) return "vscode";
  if (/(^|\/)\.codex\/config\.toml$/.test(path)) return "codex";
  if (/(^|\/)\.mcp\.json$/.test(path)) return "project";
}

const CLIENT_LABEL: Record<McpClient, string> = {
  project: "Project agents",
  cursor: "Cursor",
  vscode: "VS Code",
  codex: "Codex",
};

// Explicit package/endpoint identities, never a guess based on the user-chosen server name.
const SERVER_PACKAGES: Record<string, string> = {
  "@modelcontextprotocol/server-github": "github-api",
  "@modelcontextprotocol/server-gitlab": "gitlab",
  "@modelcontextprotocol/server-slack": "slack",
  "@modelcontextprotocol/server-postgres": "postgres",
  "@modelcontextprotocol/server-redis": "redis",
  "@modelcontextprotocol/server-google-maps": "google-maps",
  "@modelcontextprotocol/server-brave-search": "brave-search",
  "@stripe/mcp": "stripe",
  "@notionhq/notion-mcp-server": "notion",
  "@supabase/mcp-server-supabase": "supabase",
  "@neondatabase/mcp-server-neon": "neon",
  "@sentry/mcp-server": "sentry",
  "mongodb-mcp-server": "mongodb",
  "mcp-server-cloudflare": "cloudflare",
  "ghcr.io/github/github-mcp-server": "github-api",
};
const SERVER_HOSTS: Record<string, string> = {
  "mcp.stripe.com": "stripe",
  "api.githubcopilot.com": "github-api",
  "mcp.notion.com": "notion",
  "mcp.linear.app": "linear",
  "mcp.sentry.dev": "sentry",
  "mcp.supabase.com": "supabase",
  "mcp.vercel.com": "vercel",
  "mcp.figma.com": "figma",
};

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined;
}

/** JSONC without evaluating config: strings/escapes survive comments and trailing-comma removal. */
export function parseMcpJson(content: string): unknown {
  let stripped = "";
  let string = false;
  for (let i = 0; i < content.length; i++) {
    const c = content[i];
    if (string) {
      stripped += c;
      if (c === "\\") stripped += content[++i] ?? "";
      else if (c === '"') string = false;
    } else if (c === '"') { string = true; stripped += c; }
    else if (c === "/" && content[i + 1] === "/") {
      while (i < content.length && content[i] !== "\n") i++;
      stripped += "\n";
    } else if (c === "/" && content[i + 1] === "*") {
      stripped += " ";
      i += 2;
      while (i < content.length && !(content[i] === "*" && content[i + 1] === "/")) {
        stripped += content[i] === "\n" ? "\n" : " "; i++;
      }
      if (i === content.length) throw new Error("Unclosed comment");
      i++;
    } else stripped += c;
  }
  let clean = "";
  string = false;
  for (let i = 0; i < stripped.length; i++) {
    const c = stripped[i];
    if (string) {
      clean += c;
      if (c === "\\") clean += stripped[++i] ?? "";
      else if (c === '"') string = false;
    } else if (c === '"') { string = true; clean += c; }
    else if (c !== "," || !/^\s*[}\]]/.test(stripped.slice(i + 1))) clean += c;
  }
  return JSON.parse(clean.replace(/^\uFEFF/, ""));
}

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const SAFE_NAME = /^[A-Za-z0-9_][A-Za-z0-9_. -]{0,79}$/;
// Names are intentional config metadata, but recognizable credentials pasted as keys are not.
// This is a narrow backstop, not a promise to identify every secret inside an arbitrary name.
const CREDENTIAL_NAME = /^(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}|sk-(?:proj-|ant-)?[A-Za-z0-9_-]{20,}|xox[baprs]-[A-Za-z0-9-]{20,})$/;
const retainName = (key: string) => SAFE_NAME.test(key) && !CREDENTIAL_NAME.test(key);
const nameOf = (key: string, index: number) => retainName(key) ? key : `MCP server ${index + 1}`;
const countNames = (value: unknown): number | undefined => Array.isArray(value)
  ? value.filter((v) => typeof v === "string").length : undefined;

export interface McpConfig {
  client: McpClient;
  servers: {
    key: string;
    name: string;
    /** How the server is configured: its transport, whether it is enabled, and its endpoint's origin. */
    mcp: Extract<McpNode, { role: "server" }>;
    envNames: string[];
    providers: { id: string; detail: string }[];
    allowedTools?: number;
    disabledTools?: number;
  }[];
}

/** Parse to a small safe allowlist. Raw arguments, env/header values and URL paths never escape. */
export function parseMcpConfig(path: string, content: string): McpConfig | undefined {
  const client = mcpClientForPath(path);
  if (!client || content.length > 400_000) return;
  let parsed: Record<string, unknown> | undefined;
  try { parsed = record(client === "codex" ? parseToml(content) : parseMcpJson(content)); }
  catch { return; }
  if (!parsed) return;
  const entries = record(parsed[client === "codex" ? "mcp_servers" : client === "vscode" ? "servers" : "mcpServers"]);
  if (!entries) return;
  const servers: McpConfig["servers"] = [];
  for (const [index, [key, value]] of Object.entries(entries).slice(0, 100).entries()) {
    const entry = record(value);
    if (!entry) continue;
    const command = typeof entry.command === "string" ? entry.command : undefined;
    const rawUrl = typeof entry.url === "string" ? entry.url : typeof entry.serverUrl === "string" ? entry.serverUrl : undefined;
    if (!command && !rawUrl) continue;
    const name = nameOf(key, index);
    const envNames = new Set(Object.keys(record(entry.env) ?? {}).filter((n) => ENV_NAME.test(n)));
    const addEnv = (value: unknown) => { if (typeof value === "string" && ENV_NAME.test(value)) envNames.add(value); };
    addEnv(entry.bearer_token_env_var);
    for (const n of Object.values(record(entry.env_http_headers) ?? {})) addEnv(n);
    for (const n of Array.isArray(entry.env_vars) ? entry.env_vars : []) addEnv(n);
    // Only named references; never their fallback or actual environment values.
    for (const m of (rawUrl ?? "").matchAll(/\$\{(?:env:)?([A-Za-z_][A-Za-z0-9_]*)(?=\}|:-)/g)) addEnv(m[1]);
    let url: URL | undefined;
    // Normalize first: URL accepts uppercase schemes and surrounding whitespace. Unresolved
    // hostnames stay unknown; placeholders in credentials, paths and queries are discarded.
    if (rawUrl) {
      try {
        const u = new URL(rawUrl);
        if (/^https?:$/.test(u.protocol) && !u.hostname.includes("${")) url = u;
      } catch { /* malformed URL stays unverified */ }
    }
    const transport = command ? "stdio" : entry.type === "sse" ? "sse" : url || entry.type === "http" ? "http" : "unknown";
    const mcp: Extract<McpNode, { role: "server" }> = {
      role: "server", transport, access: "unverified",
      enabled: entry.enabled !== false && entry.disabled !== true,
      ...(url ? { endpointOrigin: url.origin } : {}),
    };
    const providers = new Map<string, string>();
    const add = (id: string, detail: string) => { if (TOOLS_BY_ID[id] && !providers.has(id)) providers.set(id, detail); };
    if (url) {
      const host = url.hostname.toLowerCase();
      if (SERVER_HOSTS[host]) add(SERVER_HOSTS[host], "MCP endpoint matches the provider");
      for (const tool of TOOLS) {
        if (tool.hosts?.some((pattern) => {
          const slash = pattern.indexOf("/");
          const domain = slash < 0 ? pattern : pattern.slice(0, slash);
          const matchesHost = domain.startsWith(".") ? host.endsWith(domain) : host === domain;
          return matchesHost && (slash < 0 || url!.pathname.startsWith(pattern.slice(slash)));
        })) add(tool.id, "MCP endpoint matches the provider");
      }
    }
    // Match only an explicit known MCP package/image, not arbitrary command names or substrings.
    if (command) {
      for (const arg of Array.isArray(entry.args) ? entry.args : []) {
        if (typeof arg !== "string" || arg.length > 200) continue;
        const candidate = arg.replace(/(.)@[^/]*$/, "$1").replace(/:[\w.-]+$/, "");
        if (SERVER_PACKAGES[candidate]) add(SERVER_PACKAGES[candidate], `MCP package ${candidate}`);
      }
    }
    for (const envName of envNames) for (const tool of toolsForEnvName(envName)) add(tool.id, `MCP environment variable ${envName}`);
    servers.push({
      // Unsafe keys are replaced, never retained in an ID or evidence.
      key: retainName(key) ? `named:${key}` : `unnamed:${index}`,
      name, mcp, envNames: [...envNames].sort(),
      providers: [...providers].map(([id, detail]) => ({ id, detail })),
      allowedTools: countNames(entry.enabled_tools),
      disabledTools: countNames(entry.disabled_tools ?? entry.disabledTools),
    });
  }
  return { client, servers };
}

/** Build separately scoped client/server nodes; two repos' credentials and access never collapse. */
export function scanMcp(repo: string, files: RepoFile[]): { nodes: GraphNode[]; edges: GraphLink[] } {
  const nodes: GraphNode[] = [];
  const links: GraphLink[] = [];
  const providerNodes = new Map<string, GraphNode>();
  const evidence = (path: string, detail: string): Evidence => ({ repo, path, kind: "config", detail });
  for (const file of files) {
    const config = parseMcpConfig(file.path, file.content);
    if (!config?.servers.length) continue;
    const scope = `${encodeURIComponent(repo)}:${encodeURIComponent(file.path)}`;
    const clientId = `agent:${scope}`;
    const clientEvidence = evidence(file.path, "MCP client configuration");
    nodes.push({ id: clientId, kind: "tool", label: CLIENT_LABEL[config.client], category: "devtools", status: "detected",
      subtitle: config.client === "project" ? "Shared MCP configuration" : "Configured agent",
      repos: [repo], evidence: [clientEvidence], meta: { "Configuration": file.path, "Activity": "Not observed" },
      mcp: { role: "client", client: config.client },
    });
    links.push({ id: `repo:${repo}|defines|${clientId}`, source: `repo:${repo}`, target: clientId, kind: "defines", confidence: "inferred", evidence: [clientEvidence] });
    for (const server of config.servers) {
      const serverId = `mcp:${scope}:${encodeURIComponent(server.key)}`;
      const ev = evidence(file.path, `MCP server ${server.name}`);
      const meta: Record<string, string> = {
        "Configuration": file.path, "Transport": server.mcp.transport,
        "Configured state": server.mcp.enabled ? "Not disabled in this file" : "Disabled",
        "Access": "Not verified", "Access note": "Configuration does not prove authentication, permissions or reachability.",
      };
      if (server.mcp.endpointOrigin) meta["Endpoint origin"] = server.mcp.endpointOrigin;
      if (server.allowedTools !== undefined) meta["Configured tool allowlist"] = `${server.allowedTools} tools (not verified)`;
      if (server.disabledTools !== undefined) meta["Configured tool denylist"] = `${server.disabledTools} tools (not verified)`;
      nodes.push({ id: serverId, kind: "tool", label: server.name, subtitle: "MCP server", category: "devtools", status: "detected",
        repos: [repo], evidence: [ev], meta, mcp: server.mcp, envNames: server.envNames,
      });
      const link = (source: string, target: string, ev: Evidence): GraphLink => ({
        id: `${source}|uses|${target}`, source, target, kind: "uses", confidence: "inferred", evidence: [ev],
        mcp: { access: "unverified", enabled: server.mcp.enabled },
      });
      links.push(link(clientId, serverId, ev));
      for (const provider of server.providers) {
        const sig = TOOLS_BY_ID[provider.id];
        const id = `tool:${provider.id}`;
        const proof = evidence(file.path, `${server.name}: ${provider.detail}`);
        let node = providerNodes.get(id);
        if (!node) {
          node = { id, kind: "tool", label: sig.label, category: sig.category, status: "detected", repos: [repo], evidence: [], meta: {}, connectable: sig.connectable };
          providerNodes.set(id, node);
        }
        if (!node.evidence.some((e) => e.path === proof.path && e.detail === proof.detail)) node.evidence.push(proof);
        links.push(link(serverId, id, proof));
      }
    }
  }
  return { nodes: [...nodes, ...providerNodes.values()], edges: links };
}
