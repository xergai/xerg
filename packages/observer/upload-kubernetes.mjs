#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { kubernetesScope } from "./kubernetes.mjs";
import { collectKubernetes } from "./collect-kubernetes.mjs";
const scopeKey = (s) =>
  JSON.stringify({
    ...kubernetesScope(s),
    namespaces: [...s.namespaces].sort(),
    customKinds: [...(s.customKinds ?? [])].sort(),
  });
/** Upload is an explicit, separate command. Server configuration cannot widen the local collection scope. */
export async function uploadKubernetes(localScope, read, send) {
  const scope = kubernetesScope(localScope),
    claimed = await send({ action: "claim" });
  if (!claimed.job) return { idle: true };
  if (scopeKey(scope) !== scopeKey(claimed.job.scope))
    throw new Error(
      "Server scope differs from the local allowlist. Review both scopes before collecting.",
    );
  const collection = collectKubernetes(scope, read);
  return send({ action: "submit", lease: claimed.job.lease, collection });
}
if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    const [scopeFile, context, flag, origin] = process.argv.slice(2),
      key = process.env.XERG_COLLECTOR_TOKEN;
    if (!scopeFile || !context || flag !== "--upload-to" || !origin || !key)
      throw new Error(
        "Usage: XERG_COLLECTOR_TOKEN=… node upload-kubernetes.mjs scope.json kubectl-context --upload-to https://app.xerg.ai\nUploads restricted observations explicitly. Prefer a protected environment file for the credential.",
      );
    const url = new URL(origin);
    if (
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      url.pathname !== "/" ||
      (url.protocol !== "https:" &&
        !(
          url.protocol === "http:" &&
          ["127.0.0.1", "localhost"].includes(url.hostname)
        ))
    )
      throw new Error(
        "Choose an HTTPS Xerg origin without credentials, query or path.",
      );
    const deadline = Date.now() + 60_000;
    const result = await uploadKubernetes(
      JSON.parse(readFileSync(scopeFile, "utf8")),
      (namespace, kind) => {
        if (Date.now() > deadline)
          throw new Error("Collection budget exhausted");
        return JSON.parse(
          execFileSync(
            "kubectl",
            [
              "get",
              kind,
              "--context",
              context,
              "--namespace",
              namespace,
              "--output=json",
              "--chunk-size=200",
              "--request-timeout=10s",
            ],
            {
              encoding: "utf8",
              timeout: 12_000,
              maxBuffer: 4_000_000,
              stdio: ["ignore", "pipe", "pipe"],
            },
          ),
        );
      },
      async (body) => {
        const json = JSON.stringify(body);
        if (Buffer.byteLength(json) > 3_900_000)
          throw new Error("Restricted upload exceeds its byte budget.");
        const response = await fetch(
          new URL("/api/context/kubernetes-collector", url),
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${key}`,
              "Content-Type": "application/json",
            },
            body: json,
            redirect: "error",
            signal: AbortSignal.timeout(30_000),
          },
        );
        if (!response.ok)
          throw new Error(
            `Collector request rejected (${response.status}); check its scope, expiry and collection budget.`,
          );
        const text = await response.text();
        if (text.length > 20_000)
          throw new Error("Collector response exceeds budget.");
        return JSON.parse(text);
      },
    );
    console.log(
      result.idle
        ? "No collection is due."
        : `Uploaded ${result.resources} restricted observations; coverage ${result.coverage}.`,
    );
  } catch (error) {
    console.error(
      error instanceof Error ? error.message : "Collection failed.",
    );
    process.exitCode = 1;
  }
}
