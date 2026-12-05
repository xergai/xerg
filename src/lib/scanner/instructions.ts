import type { GraphLink, GraphNode, RepoFile, RepoMeta } from "../graph/types";

/** Instructions are untrusted data. Never retain their body, execute them, or treat a mention as use. */
export function isInstructionFile(path: string): boolean {
  return (
    /(^|\/)(SKILL|AGENTS|CLAUDE)\.md$/i.test(path) ||
    /(^|\/)\.cursor\/rules\/[^/]+\.mdc$/.test(path) ||
    /(^|\/)\.cursorrules$/.test(path)
  );
}
export function scanInstructions(
  repo: RepoMeta,
  files: RepoFile[],
  known: GraphNode[],
) {
  const nodes: GraphNode[] = [],
    links: GraphLink[] = [];
  for (const file of files.filter((f) => isInstructionFile(f.path))) {
    const id = `instruction:${repo.fullName}:${file.path}`;
    const origins = new Set<string>();
    for (const match of file.content
      .slice(0, 400_000)
      .matchAll(/https?:\/\/[^\s<>"'`]+/g)) {
      try {
        const url = new URL(match[0]);
        if (!url.username && !url.password) origins.add(url.origin);
      } catch {
        /* invalid text is not an endpoint */
      }
      if (origins.size >= 50) break;
    }
    // Optional structured assertions make an instruction's exact expected fact checkable.
    // These comments are data only; arbitrary bodies and instructions are discarded.
    const claims: { target: string; property: string; expected: string }[] = [];
    const properties = [
      "Model name",
      "Model version",
      "Region",
      "Deployment type",
      "Flux revision",
      "Observed images",
      "API version",
    ];
    for (const match of file.content
      .slice(0, 400_000)
      .matchAll(/<!--\s*xerg-reference\s+(\{[^\n]{1,1500}\})\s*-->/g)) {
      try {
        const claim = JSON.parse(match[1]);
        if (
          typeof claim.target === "string" &&
          claim.target.length <= 500 &&
          !/[\s?#]/.test(claim.target) &&
          properties.includes(claim.property) &&
          typeof claim.expected === "string" &&
          claim.expected.length > 0 &&
          claim.expected.length <= 200 &&
          !/[\r\n]/.test(claim.expected)
        )
          claims.push({
            target: claim.target,
            property: claim.property,
            expected: claim.expected,
          });
      } catch {
        /* Malformed claims are ignored, not interpreted by an agent. */
      }
      if (claims.length >= 20) break;
    }
    nodes.push({
      id,
      kind: "resource",
      category: "devtools",
      status: "detected",
      label: file.path,
      subtitle: "Agent instructions (untrusted source)",
      repos: [repo.fullName],
      evidence: [
        {
          repo: repo.fullName,
          path: file.path,
          kind: "config",
          detail: "Instruction file; content not retained or executed",
        },
      ],
      meta: {
        "Evidence type": "instruction",
        Revision: repo.commit ?? "Unknown",
        "Endpoint origins": [...origins].join(", "),
        "Runtime use": "Not established",
        ...(claims.length
          ? { "Instruction claims": JSON.stringify(claims) }
          : {}),
      },
    });
    for (const claim of claims.filter((c) =>
      known.some((n) => n.id === c.target),
    ))
      links.push({
        id: `${id}|references|${claim.target}`,
        source: id,
        target: claim.target,
        kind: "references",
        confidence: "inferred",
        evidence: [
          {
            repo: repo.fullName,
            path: file.path,
            kind: "config",
            detail: `Instruction expects ${claim.property}: ${claim.expected}; not runtime use.`,
          },
        ],
      });
    for (const node of known) {
      // Explicit service identifiers only; this remains a reference even if a catalog name matches.
      if (node.kind !== "tool" || node.label.length < 3) continue;
      const escaped = node.label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      if (new RegExp(`\\b${escaped}\\b`, "i").test(file.content))
        links.push({
          id: `${id}|references|${node.id}`,
          source: id,
          target: node.id,
          kind: "references",
          confidence: "inferred",
          evidence: [
            {
              repo: repo.fullName,
              path: file.path,
              kind: "config",
              detail:
                "Mentioned in instructions; runtime consumption is unverified",
            },
          ],
        });
    }
  }
  return { nodes, edges: links };
}
