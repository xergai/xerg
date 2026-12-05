import type { RepoMeta, RepoFile, GraphNode, GraphLink } from "../graph/types";
/** Explicit normalized gateway export; never scans secrets or executes a gateway's configuration. */
export function scanAzureGateway(meta: RepoMeta, files: RepoFile[]) {
  const nodes: GraphNode[] = [],
    links: GraphLink[] = [];
  for (const file of files.filter(
    (f) => f.path === ".xerg/azure-gateway.json",
  )) {
    try {
      const parsed = JSON.parse(file.content);
      if (
        parsed.version !== 1 ||
        !Array.isArray(parsed.routes) ||
        parsed.routes.length > 100
      )
        continue;
      const seen = new Set<string>();
      for (const route of parsed.routes) {
        if (
          !route ||
          typeof route.alias !== "string" ||
          !route.alias ||
          route.alias.length > 200 ||
          typeof route.deploymentResourceId !== "string" ||
          !/^\/subscriptions\/[a-f0-9-]+\/resourceGroups\/[^/?#]+\/providers\/Microsoft\.CognitiveServices\/accounts\/[A-Za-z0-9_.-]+\/deployments\/[A-Za-z0-9_.-]+$/i.test(
            route.deploymentResourceId,
          )
        )
          continue;
        const id = `gateway:${meta.fullName}:${encodeURIComponent(route.alias)}`,
          duplicate = seen.has(id);
        seen.add(id);
        const evidence = [
          {
            repo: meta.fullName,
            path: file.path,
            kind: "config" as const,
            detail: `Declared gateway route at ${meta.commit ?? "unknown revision"}; not observed runtime use`,
          },
        ];
        const properties: Record<string, string> = {
          "Gateway alias": route.alias,
          "Azure deployment target": route.deploymentResourceId,
          "Evidence type": "source",
          "Source revision": meta.commit ?? "Unknown",
        };
        for (const [input, key] of [
          ["modelName", "Expected model"],
          ["modelVersion", "Expected model version"],
          ["region", "Expected region"],
          ["deploymentType", "Expected deployment type"],
        ])
          if (typeof route[input] === "string" && route[input].length <= 200)
            properties[key] = route[input];
        if (duplicate) {
          const previous = nodes.find((n) => n.id === id);
          if (previous)
            previous.meta["Alias ambiguity"] =
              "Duplicate alias in gateway configuration";
          continue;
        }
        nodes.push({
          id,
          kind: "service",
          label: route.alias,
          subtitle: "Declared Azure gateway alias",
          category: "ai",
          status: "detected",
          repos: [meta.fullName],
          evidence,
          meta: properties,
        });
        links.push({
          id: `repo:${meta.fullName}|references|${id}`,
          source: `repo:${meta.fullName}`,
          target: id,
          kind: "references",
          confidence: "inferred",
          evidence,
        });
      }
    } catch {
      /* Malformed source data cannot execute instructions or fail the repository scan. */
    }
  }
  return { nodes, edges: links };
}
