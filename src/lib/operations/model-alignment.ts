import type { Graph } from "../graph/types";
import type { Problem } from "./model";
/** Exact ARM identity, model version, account location and SKU; deployment names are never model names. */
export function modelAlignmentProblems(
  graph: Graph,
  now = Date.now(),
): Problem[] {
  const result: Problem[] = [],
    add = (subject: string, title: string, detail: string) =>
      result.push({
        key: `model-alignment:${subject}:${title}`,
        subject,
        title,
        detail,
        severity: "warning",
      });
  for (const alias of graph.nodes.filter(
    (n) => n.meta["Azure deployment target"],
  )) {
    if (alias.meta["Alias ambiguity"]) {
      add(alias.id, "Ambiguous gateway alias", alias.meta["Alias ambiguity"]);
      continue;
    }
    const target = alias.meta["Azure deployment target"].toLowerCase(),
      matches = graph.nodes.filter(
        (n) =>
          n.subtitle === "Azure model deployment" &&
          n.meta["Azure resource ID"]?.toLowerCase() === target,
      );
    if (matches.length !== 1) {
      const account = target.split("/deployments/")[0],
        inventory = graph.nodes.filter(
          (n) =>
            n.meta["Azure resource ID"]?.toLowerCase() === account &&
            n.meta["Deployment inventory"] === "Complete in account" &&
            now - Date.parse(n.meta["Deployment inventory observed at"]) <
              6 * 3600_000,
        );
      add(
        alias.id,
        matches.length > 1
          ? "Ambiguous deployment evidence"
          : inventory.length === 1
            ? "Gateway target missing from checked account"
            : "Gateway target not verified",
        "Only the exact deployment resource ID is matched. Check account coverage and connection identity; missing or old inventory is unknown.",
      );
      continue;
    }
    const deployment = matches[0],
      fresh = now - Date.parse(deployment.meta["Observed at"]) < 6 * 3600_000;
    if (!fresh) {
      add(
        alias.id,
        "Gateway deployment evidence is stale",
        "Refresh the selected Azure account before deciding whether the route still aligns.",
      );
      continue;
    }
    for (const [expected, actual] of [
      ["Expected model", "Model name"],
      ["Expected model version", "Model version"],
      ["Expected region", "Region"],
      ["Expected deployment type", "Deployment type"],
    ]) {
      if (
        alias.meta[expected] &&
        alias.meta[expected] !== deployment.meta[actual]
      )
        add(
          alias.id,
          `Gateway ${actual.toLowerCase()} mismatch`,
          `Declared ${alias.meta[expected]}; observed ${deployment.meta[actual] ?? "Unknown"}. Source and deployment evidence may represent different rollout stages; verify intended promotion.`,
        );
    }
  }
  for (const node of graph.nodes.filter(
    (n) => n.subtitle === "Azure model deployment",
  )) {
    const fresh =
      now - Date.parse(node.meta["Catalog retrieved at"]) < 86400_000;
    if (!fresh || node.meta["Catalog status"] !== "Matched account model")
      continue;
    for (const key of ["Inference deprecation", "SKU deprecation"]) {
      const date = Date.parse(node.meta[key]);
      if (Number.isFinite(date) && date - now < 90 * 86400_000)
        add(
          node.id,
          `${key} ${date <= now ? "date passed" : "within 90 days"}`,
          `${node.meta["Model name"]} ${node.meta["Model version"]}; ${node.meta.Region}; ${node.meta["Deployment type"]}. Official account catalog reports ${node.meta[key]} (${node.meta["Catalog source"]}, revision ${node.meta["Catalog revision"]}). Confirm the applicable lifecycle policy. No replacement or behavior equivalence is inferred.`,
        );
    }
  }
  return result;
}
