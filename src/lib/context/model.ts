import {kubernetesScope} from "../../../packages/observer/kubernetes.mjs";
/** Server-recorded observations. These are independent of the editable workspace graph. */
export type SourceKind = "github" | "vercel" | "collector" | "documentation" | "kubernetes" | "bitbucket" | "gitlab" | "inventory";
export interface SourceConfig {
  kind: SourceKind;
  repo: string;
  environment: string;
  dimensions?:Record<string,string>;
  projectId?: string;
  teamId?: string;
  domain?: string;
  collectorType?: "journey" | "runtime";
  definitionDigest?: string;
  kubernetesScope?: import("../../../packages/observer/kubernetes.mjs").KubernetesScope;
  repositoryId?:string;
  accountId?:string;
  provider?:string;
  accountScope?:string;
  includePullRequests?:boolean;
}
export interface RefreshPolicy {
  intervalSeconds: number;
  maxAgeSeconds: number;
  hourlyBudget: number;
}
export interface DeploymentRevision {
  id: string;
  commit: string | null;
  repo: string | null;
  ready: boolean;
  trafficPercent: number | null;
}
export interface Observation {
  kind: SourceKind;
  repo: string;
  environment: string;
  observedAt: string;
  completedAt: string;
  revision: string | null;
  coverage: "selected_files" | "selected_documents" | "domain_route" | "selected_journey" | "selected_integrations" | "selected_resources" | "limited";
  limitations: string[];
  files?: { selected: number; read: number; unavailable: number };
  domain?: string;
  deployments?: DeploymentRevision[];
  rollout?: "none" | "active" | "unknown";
  rolloutReadVia?: "provider" | "isolated_reader";
  /** Scanner findings, retained separately from the client-editable graph. */
  graph?: import("../graph/types").Graph;
  scanPolicy?: string;
  scanEngineRevision?: string;
  reusedSnapshot?: boolean;
  pullRequests?:PullRequestContext;
  documents?: import("./documents").DocumentEvidence[];
  runtime?: import("../../../packages/observer/runtime.mjs").RuntimeReport;
  journey?: import("../../../packages/observer/model.mjs").JourneyReport;
  deploymentVerification?: RunnerVerification;
  kubernetes?: import("../../../packages/observer/kubernetes.mjs").KubernetesReport;
}
/** Pull request review and merge context for a repository source (pull-requests.ts reads it). */
export interface PullRequestContext {
  status: "available" | "unavailable" | "limited";
  collectedAt: string;
  limitations: string[];
  pulls: {
    number: number;
    url: string;
    title: string;
    author: string | null;
    mergedBy: string | null;
    mergedAt: string | null;
    head: string | null;
    mergeCommit: string | null;
    rationale: string | null;
    reviews: {
      reviewer: string | null;
      state: string;
      commit: string | null;
      submittedAt: string | null;
    }[];
  }[];
}
/** What a reviewed runner reported about itself and the deployment it checked (runner-auth.ts, runner-evidence.ts). */
export type RunnerIdentity = { repository: string; revision: string; runId: string; runAttempt: string };
export interface RunnerDeployment {
  schema: 1;
  repository: string;
  environment: string;
  projectId: string;
  teamId: string;
  domain: string;
  deploymentId: string;
  artifact: string;
  ready: true;
  rollout: "none";
  observedAt: string;
  completedAt: string;
}
export interface RunnerVerification { method: "github_oidc"; runner: RunnerIdentity; before: RunnerDeployment; after: RunnerDeployment }
export interface SourceView {
  id: string;
  config: SourceConfig;
  policy: RefreshPolicy;
  version: number;
  enabled: boolean;
  lastAttemptAt: string | null;
  lastSuccessAt: string | null;
  error: string | null;
  observationId: string | null;
  observation: Observation | null;
  pending: boolean;
  refreshGeneration?: string;
}
export class ContextError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}
const REPO = /^[A-Za-z0-9-]+\/(?!\.\.?$)[A-Za-z0-9_.-]+$/;
const ID = /^[A-Za-z0-9_-]{1,100}$/;
export const validCommit = (v: unknown): v is string => typeof v === "string" && /^[a-f0-9]{40}$/i.test(v);
export function parseConfig(value: unknown): SourceConfig {
  if (!value || typeof value !== "object") throw new ContextError("Choose a source.");
  const c = value as Record<string, unknown>;
  if (c.kind === "notion") throw new ContextError("Notion retrieval has been retired from Xerg.", 410);
  if (c.kind !== "github" && c.kind !== "vercel" && c.kind !== "collector" && c.kind !== "documentation" && c.kind!=="kubernetes" && c.kind!=="bitbucket" && c.kind!=="gitlab" && c.kind!=="inventory") throw new ContextError("Choose a supported source.");
  const external=c.kind==="bitbucket"||c.kind==="gitlab";
  if (typeof c.repo !== "string" || !(external?/^(bitbucket\.org|gitlab\.com)\/[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+$/.test(c.repo):REPO.test(c.repo)) || c.repo.length > 200) throw new ContextError("Use owner/repo for GitHub, or bitbucket.org/owner/repo or gitlab.com/group/repo for hosted sources.");
  if (typeof c.environment !== "string" || !/^[a-z0-9][a-z0-9_-]{0,39}$/.test(c.environment)) throw new ContextError("Use a short environment name, such as production or staging.");
  const config: SourceConfig = { kind: c.kind, repo: c.repo, environment: c.environment };
  if(c.dimensions!==undefined){if(!c.dimensions||typeof c.dimensions!=="object"||Array.isArray(c.dimensions)||Object.keys(c.dimensions).length>12||Object.entries(c.dimensions).some(([k,v])=>!/[a-zA-Z]/.test(k)||k.length>50||typeof v!=="string"||!v.trim()||v.length>200))throw new ContextError("Use up to twelve named environment dimensions with short nonempty values.");config.dimensions=c.dimensions as Record<string,string>;}
  if(c.includePullRequests!==undefined){if(c.kind!=="github"||typeof c.includePullRequests!=="boolean")throw new ContextError("PR history is an optional GitHub source setting.");config.includePullRequests=c.includePullRequests;}
  if(c.kind==="inventory") {
    if(typeof c.provider!=="string"||!ID.test(c.provider)||c.repo!==`account/${c.provider}`)throw new ContextError("Choose a connected provider and account/provider scope label.");
    config.provider=c.provider;
    if(c.accountScope!==undefined){if(typeof c.accountScope!=="string"||!/^[a-zA-Z0-9_-]{1,100}$/.test(c.accountScope))throw new ContextError("Invalid account scope.");config.accountScope=c.accountScope;}
  }
  if(external) {
    if(!c.repo.startsWith(c.kind==="bitbucket"?"bitbucket.org/":"gitlab.com/"))throw new ContextError("The repository host must match its provider.");
    if(c.repositoryId!==undefined){if(typeof c.repositoryId!=="string"||!(c.kind==="bitbucket"?/^\{[a-f0-9-]{36}\}$/i:/^\d+$/).test(c.repositoryId))throw new ContextError("Invalid repository identity.");config.repositoryId=c.repositoryId;}
    if(c.accountId!==undefined){if(typeof c.accountId!=="string"||!/^\{[a-f0-9-]{36}\}$/i.test(c.accountId))throw new ContextError("Invalid provider account identity.");config.accountId=c.accountId;}
  }
  if(c.kind==="kubernetes") {
    try {config.kubernetesScope=kubernetesScope(c.kubernetesScope);}catch{throw new ContextError("Choose an explicit Kubernetes collection scope.");}
    if(config.kubernetesScope.environment!==c.environment)throw new ContextError("The collection and source environments must match.");
  }
  if (c.kind === "collector") {
    if ((c.collectorType !== "journey" && c.collectorType !== "runtime") || typeof c.definitionDigest !== "string" || !/^[a-f0-9]{64}$/.test(c.definitionDigest)) throw new ContextError("Use a registered check definition.");
    Object.assign(config, { collectorType: c.collectorType, definitionDigest: c.definitionDigest });
  }
  if (c.kind === "vercel") {
    if (typeof c.projectId !== "string" || !ID.test(c.projectId)) throw new ContextError("Enter the Vercel project ID.");
    if (c.teamId !== undefined && (typeof c.teamId !== "string" || !ID.test(c.teamId))) throw new ContextError("Invalid Vercel team ID.");
    if (typeof c.domain !== "string" || c.domain.length > 253 || !/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,63}$/.test(c.domain)) throw new ContextError("Enter the exact serving hostname, without a path.");
    Object.assign(config, { projectId: c.projectId, domain: c.domain, ...(c.teamId ? { teamId: c.teamId } : {}) });
  }
  return config;
}
export function parsePolicy(value: unknown): RefreshPolicy {
  const p = value && typeof value === "object" ? value as Record<string, unknown> : {};
  const integer = (key: string, fallback: number, min: number, max: number) => {
    const n = p[key] ?? fallback;
    if (typeof n !== "number" || !Number.isInteger(n) || n < min || n > max) throw new ContextError(`${key} must be an integer from ${min} to ${max}.`);
    return n;
  };
  return { intervalSeconds: integer("intervalSeconds", 3600, 300, 86400), maxAgeSeconds: integer("maxAgeSeconds", 7200, 60, 604800), hourlyBudget: integer("hourlyBudget", 2, 1, 12) };
}
export function sourceHealth(source: SourceView, now = Date.now()) {
  const at = source.observation ? Date.parse(source.observation.observedAt) : NaN;
  const ageSeconds = Number.isFinite(at) ? Math.max(0, Math.floor((now - at) / 1000)) : null;
  const state = !source.enabled ? "disabled" : source.error ? "unavailable" : !source.observation || ageSeconds === null || at > now + 30_000 ? "unknown" : ageSeconds > source.policy.maxAgeSeconds ? "stale" : source.observation.coverage === "limited" ? "limited" : "current";
  return { state, ageSeconds, maxAgeSeconds: source.policy.maxAgeSeconds, pending: source.pending };
}
/** Every configured source is in the denominator. This is not coverage of all production systems. */
export function contextSummary(sources: SourceView[], now = Date.now()) {
  return {
    sources: sources.map((s) => ({ ...s, health: sourceHealth(s, now), observation: s.observation ? { ...s.observation, graph: undefined, kubernetes:s.observation.kubernetes?{...s.observation.kubernetes,resources:undefined,resourceCount:s.observation.kubernetes.resources.length}:undefined, documents: s.observation.documents?.map(d => ({ ...d, content: undefined })) } : null })),
    coverage: { configured: sources.length, enabled: sources.filter((s) => s.enabled).length, current: sources.filter((s) => sourceHealth(s, now).state === "current").length },
    limitations: ["Only explicitly configured sources and domains are checked.", "A current observation passed its age policy; it is not a guarantee that nothing changed afterward.", "Repository scans do not establish deployed versions. Domain routing does not prove every region, feature flag or request served that version."],
  };
}
