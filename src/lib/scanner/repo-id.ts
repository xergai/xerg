/**
 * A repo's name on the graph, from its git remote, wherever it's hosted. GitHub repos keep `owner/name`,
 * exactly as the hosted app names them; anything else is `host/path` (GitLab subgroups included), so
 * a GitLab and a GitHub repo with the same path never collide; a repo with no remote is
 * `local/<folder>`. Credentials in a remote URL never get past parseRemote. Nothing is looked up online:
 * what a host is comes from its name, or from the repo's own CI file.
 */

export type HostKind = "github" | "gitlab" | "bitbucket" | "git";

export interface Remote {
  /** Lowercase, without a port. */
  host: string;
  /** Without leading or trailing slashes, `.git`, Bitbucket Data Center's `scm/` or Azure's `_git/`. */
  path: string;
}

export interface RepoIdentity {
  /** The name on the graph (RepoMeta.fullName). */
  fullName: string;
  host: string | null;
  hostKind: HostKind | null;
  /** The repo's page, or "" when there's no remote. */
  url: string;
}

const KIND_LABEL: Record<HostKind, string> = { github: "GitHub", gitlab: "GitLab", bitbucket: "Bitbucket", git: "Git" };
const CLOUD: Record<string, HostKind> = { "github.com": "github", "gitlab.com": "gitlab", "bitbucket.org": "bitbucket" };

/** The last segment of a repo's name: `api` for `acme/api` and for `gitlab.com/acme/platform/api`. */
export function repoShortName(fullName: string): string {
  const i = fullName.lastIndexOf("/");
  return i === -1 ? fullName : fullName.slice(i + 1);
}

/** Everything before the last segment: `acme` for `acme/api`, `gitlab.com/acme/platform` for a GitLab repo. */
export function repoOwner(fullName: string): string {
  const i = fullName.lastIndexOf("/");
  return i === -1 ? "" : fullName.slice(0, i);
}

/** A remote URL with any user name, password or token taken out, safe to keep or print. */
export function withoutCredentials(remote: string): string {
  return remote.trim().replace(/^([a-z][a-z0-9+.-]*:\/\/)[^@/]*@/i, "$1");
}

/**
 * Host and path from a remote: `https://…`, `ssh://…`, `git://…` or scp-style `git@host:path`.
 * Null for a local path or `file://` remote, or anything that isn't a URL.
 */
export function parseRemote(remote: string): Remote | null {
  const r = remote.trim();
  let host: string;
  let path: string;
  const url = /^([a-z][a-z0-9+.-]*):\/\/(?:[^@/]*@)?([^/:?#]+)(?::\d*)?(\/[^?#]*)?/i.exec(r);
  if (url) {
    if (url[1].toLowerCase() === "file") return null;
    host = url[2];
    path = url[3] ?? "";
  } else {
    // scp-style: [user@]host:path, with no slash before the colon (and not a Windows drive like C:\).
    const scp = /^(?:[^@/\s]+@)?([^/:\s]+):(?!\/\/)(.+)$/.exec(r);
    if (!scp || /^[a-z]$/i.test(scp[1])) return null;
    host = scp[1];
    path = scp[2];
  }
  host = host.toLowerCase();
  path = decodeSafe(path)
    .replace(/\/+$/, "")
    .replace(/\.git$/i, "")
    .replace(/^\/+/, "");
  // Azure Repos: ssh.dev.azure.com:v3/org/project/repo and dev.azure.com/org/project/_git/repo.
  if (host === "ssh.dev.azure.com") {
    host = "dev.azure.com";
    path = path.replace(/^v3\//, "");
  }
  path = path.replace(/(^|\/)_git\//, "$1");
  // Bitbucket Data Center serves clones under /scm/.
  path = path.replace(/^scm\//, "");
  if (!host || !path || path.split("/").some((s) => !s || s === "." || s === "..")) return null;
  return { host, path };
}

function decodeSafe(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/** What kind of host this is, from its name; a plain Git host with a GitLab CI file is taken for GitLab. */
export function hostKindOf(host: string, hints: { gitlabCi?: boolean } = {}): HostKind {
  if (CLOUD[host]) return CLOUD[host];
  if (/(^|[.-])github([.-]|$)/.test(host)) return "github";
  if (/(^|[.-])gitlab([.-]|$)/.test(host)) return "gitlab";
  if (/(^|[.-])bitbucket([.-]|$)/.test(host)) return "bitbucket";
  return hints.gitlabCi ? "gitlab" : "git";
}

/** "GitLab", or "GitLab (git.corp.example)" for a self-managed host. */
export function hostLabel(host: string, kind: HostKind): string {
  return CLOUD[host] === kind ? KIND_LABEL[kind] : `${KIND_LABEL[kind]} (${host})`;
}

/**
 * The repo's identity on the graph. `name` (from --name) wins; then the remote; then the folder.
 * `gitlabCi`: the repo has a .gitlab-ci.yml, which marks a host whose name doesn't say.
 */
export function repoIdentity(opts: { remote?: string | null; folder: string; name?: string; gitlabCi?: boolean }): RepoIdentity {
  const remote = opts.remote ? parseRemote(opts.remote) : null;
  const kind = remote ? hostKindOf(remote.host, { gitlabCi: opts.gitlabCi }) : null;
  const url = remote ? webUrl(remote, kind!) : "";
  let fullName: string;
  if (opts.name?.trim()) fullName = opts.name.trim();
  else if (remote && remote.host === "github.com" && remote.path.split("/").length === 2) fullName = remote.path;
  else if (remote) fullName = `${remote.host}/${remote.path}`;
  else fullName = `local/${opts.folder.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || "repo"}`;
  return { fullName, host: remote?.host ?? null, hostKind: kind, url };
}

function webUrl(r: Remote, kind: HostKind): string {
  if (r.host === "dev.azure.com") {
    const [org, project, ...rest] = r.path.split("/");
    if (org && project && rest.length) return `https://dev.azure.com/${org}/${project}/_git/${rest.join("/")}`;
  }
  if (kind === "bitbucket" && r.host !== "bitbucket.org") {
    const [project, repo] = r.path.split("/");
    if (project && repo) return `https://${r.host}/projects/${project}/repos/${repo}`;
  }
  return `https://${r.host}/${r.path}`;
}
