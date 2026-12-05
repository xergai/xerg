// Core graph model shared by the scanner, the API and the UI.

/**
 * The kinds of node, as saved graphs hold them: a repo, an app ("service"), an outside service
 * ("tool") and a cloud resource ("resource"). Screens and tool results say the kind in words: app,
 * outside service, cloud resource.
 */
export type NodeKind = "repo" | "service" | "tool" | "resource";

export type Category =
  | "code"
  | "hosting"
  | "cloud"
  | "database"
  | "queue"
  | "storage"
  | "payments"
  | "observability"
  | "analytics"
  | "ai"
  | "auth"
  | "messaging"
  | "devtools"
  | "ci"
  | "infra"
  | "unknown";

/**
 * connected: Xerg can see it live (today only repos and the services in them).
 * detected:  found in code or config, but its account is not connected yet.
 * unrecognized: looks like an external service (from an env var name) we don't know yet.
 */
export type NodeStatus = "connected" | "detected" | "unrecognized";

export type EvidenceKind =
  | "dependency"
  | "env"
  | "config"
  | "terraform"
  | "workflow"
  | "compose"
  | "schema"
  | "dns"
  | "source" // an import or API address in a source file (file and line only)
  | "webhook" // a webhook route file, or the env variable name of a webhook's secret
  | "api"; // read live from a connected account

export type EvidenceSignal = "import" | "api-call" | "api-endpoint" | "oauth-config" | "navigation" | "asset-load";

export interface Evidence {
  signal?: EvidenceSignal;
  repo: string; // the repo's name on the graph: owner/name on GitHub, host/path elsewhere (scanner/repo-id.ts)
  path: string; // file path inside the repo
  kind: EvidenceKind;
  detail: string; // e.g. "stripe@^14.2.0" or "STRIPE_SECRET_KEY"
}

/** A repository's MCP configuration, not an observed agent session or an authorization check. */
export type McpClient = "project" | "cursor" | "vscode" | "codex";
export type McpAccess = "unverified";
export type McpNode =
  | { role: "client"; client: McpClient }
  | {
      role: "server";
      transport: "stdio" | "http" | "sse" | "unknown";
      access: McpAccess;
      /** False only when the configuration explicitly disables this server. */
      enabled: boolean;
      /** URL origin only; credentials, paths, queries and fragments are never retained. */
      endpointOrigin?: string;
    };

export function isMcpClient(node: GraphNode): boolean { return node.mcp?.role === "client"; }
export function isMcpServer(node: GraphNode): boolean { return node.mcp?.role === "server"; }
export function mcpAccessLabel(): string { return "Access not verified"; }

export interface GraphNode {
  id: string;
  /** Other exact identifiers for this node, scoped to the same graph. */
  aliases?: string[];
  kind: NodeKind;
  label: string;
  category: Category;
  status: NodeStatus;
  /** Short secondary line, e.g. "Next.js app" or "S3 bucket". */
  subtitle?: string;
  /** Repos this node was found in. */
  repos: string[];
  evidence: Evidence[];
  meta: Record<string, string>;
  mcp?: McpNode;
  /** Environment variable names referenced by this repo or service (names only, never values). */
  envNames?: string[];
  /** For each of those names, the files in the repo it was found in (paths only). Missing on older graphs. */
  envFiles?: Record<string, string[]>;
  /** True when Xerg plans a native connector for this tool. */
  connectable?: boolean;
  /** Repo nodes: the CODEOWNERS rules, in file order (the last match wins, within a GitLab section). */
  codeowners?: { pattern: string; owners: string[]; section?: string }[];
}

export type LinkKind =
  | "references"
  | "contains"
  | "uses"
  | "deploys-to"
  | "stores-data-in"
  | "built-by"
  | "defines"
  | "runs-on"
  | "hosts"
  | "calls"
  | "points-to"
  /** An outside service calling in: source is the service, target the app (or repo) it calls. */
  | "sends-webhooks-to";

/** Links that carry traffic, in the direction it flows (source to target). The rest are structure. */
export const TRAFFIC_LINKS: ReadonlySet<LinkKind> = new Set<LinkKind>(["uses", "calls", "stores-data-in", "sends-webhooks-to"]);

export interface GraphLink {
  id: string;
  source: string;
  target: string;
  kind: LinkKind;
  /** inferred = derived from code; confirmed = seen live through a connection. */
  confidence: "inferred" | "confirmed";
  /** Where this link itself was found, when that's more than its two ends' evidence says (webhooks). */
  evidence?: Evidence[];
  /** A configured MCP link is never proof that the agent can reach or use the target. */
  mcp?: { access: McpAccess; enabled: boolean };
}

export interface Graph {
  nodes: GraphNode[];
  /** The links. Every saved graph and export holds them under this key, so the key keeps its name. */
  edges: GraphLink[];
  repos: RepoMeta[];
  generatedAt: string;
}

export interface RepoMeta {
  fullName: string; // owner/name on GitHub, host/path elsewhere, local/<folder> with no remote (scanner/repo-id.ts)
  defaultBranch: string;
  url: string;
  private: boolean;
  description?: string;
  filesScanned: number;
  truncated: boolean;
  /** Source files in the repo the scanner could read (it reads up to MAX_SOURCE_FILES of them). */
  sourceFiles?: number;
  /** Source reading stopped early to keep GitHub's hourly API limit for config files. */
  sourceLimited?: boolean;
  /** The workspace's setup reads config files only: no source file was read. */
  sourceSkipped?: boolean;
  /** Snapshot capture window, not a deployment time or the time the graph was saved. */
  observedAt?: string;
  scanCompletedAt?: string;
  /** Counts for selected files only. Missing on older snapshots. */
  filesSelected?: number;
  sourceFilesRead?: number;
  /** Selected downloads that failed (excludes source reads skipped for the API budget). */
  filesUnavailable?: number;
  /** Folders setup left out: nothing in them was read. */
  leftOut?: string[];
  /** Scanned from a working checkout (the CLI), not an immutable GitHub API snapshot. */
  checkout?: boolean;
  /** Where its remote points (lowercase host), and what kind of host it is (scanner/repo-id.ts). */
  host?: string;
  hostKind?: "github" | "gitlab" | "bitbucket" | "git";
  /** Repository revision read; never establishes which version is deployed. */
  commit?: string;
  branch?: string;
  dirty?: boolean;
  /** Read with limits other than the app's (the CLI's flags), e.g. "1000 config files, 300 source files". */
  limits?: string;
  /**
   * Where this scan took env variable names from: for each kind of file, how many had names in them.
   * Missing on graphs scanned before names were taken from code (src/lib/scanner/env-reads.ts).
   */
  namesFrom?: Partial<Record<NameSource, number>>;
  /** Committed env files that aren't examples (.env.test, .env.production): counted by name, never read. */
  envFilesNotRead?: number;
  /** A Helm chart's values.yaml and templates not read: beyond the limit per chart, or past the config-file cap. */
  chartFilesLeftOut?: number;
}

/** The kinds of file env variable names are taken from. */
export type NameSource = "example env files" | "env schema files" | "source files" | "Dockerfiles" | "Compose files" | "Kubernetes and Helm files" | "CI workflows" | "build and deploy configs";

export interface RepoFile {
  path: string;
  content: string;
}

export const CATEGORY_LABELS: Record<Category, string> = {
  code: "Code",
  hosting: "Hosting",
  cloud: "Cloud",
  database: "Databases",
  queue: "Queues and jobs",
  storage: "Storage and media",
  payments: "Payments",
  observability: "Monitoring",
  analytics: "Analytics",
  ai: "AI models",
  auth: "Sign-in",
  messaging: "Email and messaging",
  devtools: "Dev tools",
  ci: "CI/CD",
  infra: "Infrastructure",
  unknown: "Unrecognized",
};

/** A node's kind in words, as screens and tool results say it. */
export const KIND_LABELS: Record<NodeKind, string> = { repo: "repo", service: "app", tool: "outside service", resource: "cloud resource" };

/** The kind of a node in words. An MCP configuration's node says which side of it it is. */
export function kindInWords(kind: NodeKind, mcp?: Pick<McpNode, "role">): string {
  return mcp?.role === "client" ? "configured agent" : mcp?.role === "server" ? "MCP server" : (KIND_LABELS[kind] ?? kind);
}

export const LINK_LABELS: Record<LinkKind, string> = {
  references: "references",
  contains: "contains",
  uses: "uses",
  "deploys-to": "deploys to",
  "stores-data-in": "stores data in",
  "built-by": "built by",
  defines: "defines",
  "runs-on": "runs on",
  hosts: "hosts",
  calls: "calls",
  "points-to": "points to",
  "sends-webhooks-to": "sends webhooks to",
};
