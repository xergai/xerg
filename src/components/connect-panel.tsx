"use client";

import { useEffect, useRef, useState } from "react";
import { KEY_SPECS, SIGN_IN_ONLY, type KeySpec } from "@/lib/connectors/key-specs";
import type { Graph, GraphNode } from "@/lib/graph/types";
import { can, type Role } from "@/lib/roles";

/** The open workspace, as the graph's panels need it: what's connected, and what the viewer may do. */
export interface WorkspaceRef {
  id: string;
  connections: string[];
  role: Role;
}

/**
 * Vendors whose install runs in its own tab (Vercel opens the callback in a popup and finishes
 * on its own site): the panel opens the link in a new tab and waits for the connection to land.
 */
const NEW_TAB = new Set(["vercel"]);

/** Connectors that need Xerg to finish a setup step first (see the connections plan). */
const PLANNED_DETAIL: Record<string, string> = {
  slack: "the workspace and where alerts are routed",
  "github-actions": "workflow runs, failures and secrets in use",
  postgres: "databases, sizes and who owns them",
};

/**
 * Which vendors the server can connect with OAuth. Asked once per page load, and only when `wanted`:
 * an example and the CLI's viewer have nothing to connect, and the viewer's page may not call out.
 */
let oauthReady: Promise<string[]> | null = null;
function useOauthReady(wanted = true): string[] | null {
  const [ready, setReady] = useState<string[] | null>(null);
  useEffect(() => {
    if (!wanted) return;
    oauthReady ??= fetch("/api/connectors")
      .then((r) => (r.ok ? (r.json() as Promise<{ oauth?: string[] }>) : { oauth: [] }))
      .then((d) => d.oauth ?? [])
      .catch(() => []);
    let live = true;
    void oauthReady.then((ids) => live && setReady(ids));
    return () => {
      live = false;
    };
  }, [wanted]);
  return ready;
}

/** A node's connection to its account, for the details panel: whether it can be connected, and Refresh and Disconnect for one that is. */
export interface Connection {
  /** The vendor's name as its connector says it. */
  label: string;
  /** A key or token is stored for the workspace. */
  stored: boolean;
  /** The viewer may connect it, and a connector for it is ready. */
  canConnect: boolean;
  canRefresh: boolean;
  canDisconnect: boolean;
  busy: boolean;
  error: string | null;
  refresh: () => Promise<void>;
  disconnect: () => Promise<void>;
}

export function useConnection(
  node: GraphNode | null,
  workspace: WorkspaceRef | null | undefined,
  onConnected: (vendor: string, graph: Graph) => void,
  onDisconnected: (vendor: string) => void,
): Connection | null {
  const vendor = node?.kind === "tool" && node.id.startsWith("tool:") ? node.id.slice(5) : "";
  const ready = useOauthReady(Boolean(vendor && workspace));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!node || !vendor || !workspace) return null;
  const spec: KeySpec | undefined = KEY_SPECS[vendor];
  const label = spec?.label ?? node.label;
  const stored = workspace.connections.includes(vendor);
  const url = `/api/connectors/${vendor}?workspace=${encodeURIComponent(workspace.id)}`;
  const mayConnect = can(workspace.role, "connect");
  return {
    label,
    stored,
    canConnect: !stored && mayConnect && Boolean(spec || ready?.includes(vendor)),
    canRefresh: stored && can(workspace.role, "refresh"),
    canDisconnect: stored && mayConnect,
    busy,
    error,
    async refresh() {
      setBusy(true);
      setError(null);
      try {
        const res = await fetch(url);
        const data = (await res.json().catch(() => ({}))) as { graph?: Graph; error?: string };
        if (res.ok && data.graph) onConnected(vendor, data.graph);
        else setError(res.status === 404 ? `Nothing is stored for ${label} in this workspace any more. Connect it again.` : (data.error ?? "Refresh failed."));
      } catch {
        setError("Couldn't reach Xerg. Check your connection and try again.");
      } finally {
        setBusy(false);
      }
    },
    async disconnect() {
      setBusy(true);
      await fetch(url, { method: "DELETE" }).catch(() => undefined);
      setBusy(false);
      onDisconnected(vendor);
    },
  };
}

const box = "rounded-[2px] border border-line bg-surface-2 px-3 py-3";
const heading = "font-mono text-[11px] uppercase tracking-[0.12em] text-ink-2";
const primary =
  "rounded-[2px] bg-ink px-3 py-2 text-center text-[13px] font-medium text-surface transition-opacity duration-150 hover:opacity-90 disabled:opacity-50";
const input =
  "w-full min-w-0 rounded-[2px] border border-line bg-surface px-3 py-2 text-[16px] text-ink placeholder:text-ink-3 md:text-[13px]";

/**
 * The "connect this account" step, in the details panel's Account tab. A vendor connects with its
 * own sign-in (OAuth) when the server has it set up, with a pasted read-only key otherwise, or says
 * what its connector will read when it isn't built yet. Connections belong to the workspace. Once
 * connected it says what's stored; Refresh and Disconnect are the panel's (useConnection).
 */
export function ConnectPanel({
  node,
  workspace,
  onConnected,
}: {
  node: GraphNode;
  /** The shared workspace: the key or token is stored for the whole team. */
  workspace?: WorkspaceRef | null;
  onConnected: (vendor: string, graph: Graph) => void;
}) {
  const vendor = node.id.startsWith("tool:") ? node.id.slice(5) : "";
  const spec: KeySpec | undefined = KEY_SPECS[vendor];
  const ready = useOauthReady();
  const oauth = Boolean(ready?.includes(vendor));
  const [values, setValues] = useState<Record<string, string>>({});
  const [showKey, setShowKey] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [waiting, setWaiting] = useState(false);
  const onConnectedRef = useRef(onConnected);
  useEffect(() => {
    onConnectedRef.current = onConnected;
  }, [onConnected]);
  const workspaceId = workspace?.id ?? null;

  // A sign-in finishing in another tab: check every few seconds until the connection lands (up to 5 minutes).
  useEffect(() => {
    if (!waiting || !workspaceId) return;
    const started = Date.now();
    const t = window.setInterval(async () => {
      if (Date.now() - started > 5 * 60_000) {
        setWaiting(false);
        return;
      }
      try {
        const res = await fetch(`/api/connectors/${vendor}?workspace=${encodeURIComponent(workspaceId)}`);
        if (!res.ok) return;
        const data = (await res.json()) as { graph?: Graph };
        if (data.graph) {
          setWaiting(false);
          onConnectedRef.current(vendor, data.graph);
        }
      } catch {
        // keep waiting
      }
    }, 3000);
    return () => window.clearInterval(t);
  }, [waiting, workspaceId, vendor]);

  const canConnect = workspace ? can(workspace.role, "connect") : false;
  const awsRole = useAwsSetup(vendor === "aws" && canConnect && !workspace?.connections.includes("aws") ? (workspace?.id ?? null) : null);
  useEffect(() => {
    // When the read-only role option is on, offer it first.
    // eslint-disable-next-line react-hooks/set-state-in-effect -- one-time default once the server says the option exists
    if (awsRole?.ready) setValues((cur) => (cur.method ? cur : { ...cur, method: "role" }));
  }, [awsRole?.ready]);

  if (node.kind !== "tool" || !vendor) return null;
  const label = spec?.label ?? node.label;

  if (!spec && !oauth) {
    if (!node.connectable || ready === null) return null;
    const detail = PLANNED_DETAIL[vendor];
    return (
      <section className={box}>
        <h3 className={heading}>Connect {label}</h3>
        <p className="mt-1 text-[12px] text-ink-2">
          The {label} connector is coming next{detail ? `. It will read ${detail}` : ""}. For now this shows where your code uses
          it.
        </p>
      </section>
    );
  }

  if (!workspace) {
    return (
      <section className={box}>
        <h3 className={heading}>Connect {label}</h3>
        <p className="mt-1 text-[12px] text-ink-2">
          Connections are saved to your team&rsquo;s workspace. Open your own graph to connect {label}.
        </p>
      </section>
    );
  }

  const query = `?workspace=${encodeURIComponent(workspace.id)}`;
  const stored = workspace.connections.includes(vendor);
  const note = spec?.note ?? SIGN_IN_ONLY[vendor]?.note ?? "Read-only.";

  async function call(method: "GET" | "POST" | "DELETE", body?: unknown) {
    const res = await fetch(`/api/connectors/${vendor}${query}`, {
      method,
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    if (method === "DELETE") return { res, data: {} as { graph?: Graph; error?: string } };
    return { res, data: (await res.json().catch(() => ({}))) as { graph?: Graph; error?: string } };
  }

  async function connect(e: React.FormEvent) {
    e.preventDefault();
    if (busy || !spec) return;
    setBusy(true);
    setError(null);
    try {
      const sent = Object.fromEntries(
        [...visible.map((f) => f.name), ...spec.fields.filter((f) => f.options).map((f) => f.name)].map((n) => [n, valueOf(n)]),
      );
      const { res, data } = await call("POST", { values: sent });
      if (!res.ok || !data.graph) {
        setError(data.error ?? "Connecting failed. Try again.");
        return;
      }
      setValues({});
      onConnected(vendor, data.graph);
    } catch {
      setError("Couldn't reach Xerg. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  if (stored) {
    return (
      <section className={box}>
        <h3 className={heading}>{label} is connected</h3>
        <p className="mt-1 font-prose text-[13px] leading-snug text-ink-2">
          {note} Stored encrypted for this workspace, so teammates can refresh it. Nobody can view it.
        </p>
      </section>
    );
  }

  if (!canConnect) {
    return (
      <section className={box}>
        <h3 className={heading}>Connect {label}</h3>
        <p className="mt-1 text-[12px] text-ink-2">
          Admins and owners connect services for the workspace. Ask one to connect {label}.
        </p>
      </section>
    );
  }

  const valueOf = (name: string) => values[name] ?? spec?.fields.find((f) => f.name === name)?.options?.[0][0] ?? "";
  const visible = (spec?.fields ?? []).filter((f) => {
    if (vendor === "aws" && f.name === "method" && !awsRole?.ready) return false; // the role option isn't set up on this server
    return !f.showWhen || valueOf(f.showWhen.field) === f.showWhen.value;
  });
  const firstChoice = spec?.fields.find((f) => f.options);
  const steps = (firstChoice && spec?.stepsFor?.[valueOf(firstChoice.name)]) || spec?.steps || [];
  const choices = spec?.fields.filter((f) => f.options) ?? [];
  const startHref = `/api/oauth/${vendor}/start${query}${choices.map((f) => `&${f.name}=${encodeURIComponent(values[f.name] ?? f.options![0][0])}`).join("")}`;
  const keyForm = spec && (!oauth || showKey);
  // When the form is just a pasted key, say so, so the button isn't mistaken for a one-click sign-in.
  const keyOnly = visible.filter((f) => !f.options && !f.optional).every((f) => f.secret);

  return (
    <section className={box}>
      <h3 className={heading}>Connect {label}</h3>
      {node.status === "connected" && (
        <p className="mt-1 text-[12px] text-danger">
          The graph shows {label} as connected, but nothing is stored for this workspace. Connect it again so everyone can refresh
          it.
        </p>
      )}

      {oauth && (
        <div className="mt-2 flex flex-col gap-2">
          {choices.map((f) => (
            <Choice
              key={f.name}
              field={f}
              value={values[f.name]}
              onChange={(v) => setValues((cur) => ({ ...cur, [f.name]: v }))}
            />
          ))}
          {NEW_TAB.has(vendor) ? (
            <a href={startHref} target="_blank" rel="noopener" onClick={() => setWaiting(true)} className={primary}>
              {waiting ? `Finish in the ${label} tab…` : `Connect ${label} →`}
            </a>
          ) : (
            <a href={startHref} className={primary}>
              Connect {label} →
            </a>
          )}
          {waiting && (
            <p className="font-prose text-[12px] text-ink-3">
              Xerg adds {label} here as soon as you finish.{" "}
              <button type="button" onClick={() => setWaiting(false)} className="link">
                stop waiting
              </button>
            </p>
          )}
          {spec && !showKey && (
            <button type="button" onClick={() => setShowKey(true)} className="link self-start text-[12px] text-ink-2">
              or paste a key instead
            </button>
          )}
        </div>
      )}

      {keyForm && (
        <>
          {visible.some((f) => f.options) && !oauth && (
            <div className="mt-2 flex flex-col gap-2">
              {visible
                .filter((f) => f.options)
                .map((f) => (
                  <Choice
                    key={f.name}
                    field={f}
                    value={values[f.name]}
                    onChange={(v) => setValues((cur) => ({ ...cur, [f.name]: v }))}
                  />
                ))}
            </div>
          )}
          <ol className="mt-2 list-decimal space-y-1 pl-5 text-[12px] text-ink-2">
            {steps.map((s, i) =>
              typeof s === "string" ? (
                <li key={i}>{s}</li>
              ) : (
                <li key={i}>
                  <a href={s[1]} target="_blank" rel="noreferrer" className="text-ink underline underline-offset-2">
                    {s[0]}
                  </a>
                  .
                </li>
              ),
            )}
          </ol>
          {vendor === "aws" && valueOf("method") === "role" && awsRole?.ready && <AwsRoleSetup setup={awsRole} />}
          <form onSubmit={connect} className="mt-2.5 flex flex-col gap-2">
            {visible.map((f) =>
              f.options ? null : (
                <div key={f.name}>
                  <label htmlFor={`${vendor}-${f.name}`} className="sr-only">
                    {label} {f.label}
                  </label>
                  <input
                    id={`${vendor}-${f.name}`}
                    type={f.secret ? "password" : "text"}
                    value={values[f.name] ?? ""}
                    onChange={(e) => setValues((cur) => ({ ...cur, [f.name]: e.target.value }))}
                    placeholder={f.placeholder ? `${f.label} (${f.placeholder})` : `${f.label}${f.optional ? " (optional)" : ""}`}
                    autoComplete="off"
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                    className={input}
                  />
                </div>
              ),
            )}
            <button
              type="submit"
              disabled={busy || visible.some((f) => !f.options && !f.optional && !(values[f.name] ?? "").trim())}
              className={primary}
            >
              {busy ? "Reading your account…" : keyOnly ? "Connect with this key" : `Connect ${label}`}
            </button>
          </form>
        </>
      )}

      <p className="font-prose mt-2 text-[12px] text-ink-3">{note}</p>
      {error && (
        <p role="alert" className="mt-2 text-[12px] text-danger">
          {error}
        </p>
      )}
    </section>
  );
}

function Choice({
  field,
  value,
  onChange,
}: {
  field: KeySpec["fields"][number];
  value: string | undefined;
  onChange: (v: string) => void;
}) {
  return (
    <label className="flex items-center justify-between gap-3 text-[12px] text-ink-2">
      {field.label}
      <select
        value={value ?? field.options![0][0]}
        onChange={(e) => onChange(e.target.value)}
        className="min-w-0 rounded-[2px] border border-line bg-surface px-2 py-1.5 text-[16px] text-ink md:text-[12px]"
      >
        {field.options!.map(([v, l]) => (
          <option key={v} value={v}>
            {l}
          </option>
        ))}
      </select>
    </label>
  );
}

interface AwsRoleSetupInfo {
  ready: boolean;
  externalId?: string;
  principalArn?: string;
  launchUrl?: string;
  cloudShellCommand?: string;
}

/** Whether this server offers the AWS read-only role, and the workspace's setup command. */
function useAwsSetup(workspaceId: string | null): AwsRoleSetupInfo | null {
  const [info, setInfo] = useState<AwsRoleSetupInfo | null>(null);
  useEffect(() => {
    if (!workspaceId) return;
    let live = true;
    fetch(`/api/connectors/aws/setup?workspace=${encodeURIComponent(workspaceId)}`)
      .then((r) => (r.ok ? (r.json() as Promise<AwsRoleSetupInfo>) : { ready: false }))
      .catch(() => ({ ready: false }))
      .then((d) => live && setInfo(d));
    return () => {
      live = false;
    };
  }, [workspaceId]);
  return info;
}

function AwsRoleSetup({ setup }: { setup: AwsRoleSetupInfo }) {
  const [copied, setCopied] = useState(false);
  if (!setup.cloudShellCommand) return null;
  async function copy() {
    try {
      await navigator.clipboard.writeText(setup.cloudShellCommand!);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // the command stays selectable
    }
  }
  return (
    <div className="mt-2 flex flex-col gap-1.5">
      {setup.launchUrl && (
        <a href={setup.launchUrl} target="_blank" rel="noreferrer" className="link self-start text-[12px] text-ink">
          Or create it in one click in the AWS console →
        </a>
      )}
      <pre className="max-h-32 overflow-auto whitespace-pre-wrap break-all rounded-[2px] border border-line bg-surface px-2 py-1.5 font-mono text-[10.5px] leading-snug text-ink-2">
        {setup.cloudShellCommand}
      </pre>
      <div className="flex items-center gap-3 text-[12px] text-ink-3">
        <button type="button" onClick={() => void copy()} className="link text-ink">
          {copied ? "copied" : "copy command"}
        </button>
        <span className="truncate">external ID {setup.externalId}</span>
      </div>
    </div>
  );
}
