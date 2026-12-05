import type { Category, NodeKind, NodeStatus } from "@/lib/graph/types";
import { initialsOf } from "./graph/drawing";

/**
 * Chart symbols, the same marks the graph draws: repo = square, app = circle, cloud resource =
 * diamond, an outside service with no logo = its initials on a tile, unrecognized = a dotted tile
 * with "?". A green square on the top-right corner marks an outside service or cloud resource that's
 * connected (seen live), as on the graph.
 */
export function NodeSymbol({
  kind,
  category,
  status,
  label = "",
  size = 22,
}: {
  kind: NodeKind;
  category: Category;
  status: NodeStatus;
  /** The node's name, for an outside service's initials. */
  label?: string;
  size?: number;
}) {
  const fill = `var(--cat-${category})`;
  let shape: React.ReactNode;
  switch (kind) {
    case "repo":
      shape = <rect x={7} y={7} width={10} height={10} fill="var(--ink)" />;
      break;
    case "service":
      shape = <circle cx={12} cy={12} r={5.5} fill="var(--cat-code)" />;
      break;
    case "resource":
      shape = <path d="M12 5.5 18.5 12 12 18.5 5.5 12Z" fill={fill} />;
      break;
    default: {
      const unrecognized = status === "unrecognized";
      const text = unrecognized ? "?" : initialsOf(label || "?");
      shape = (
        <>
          <rect
            x={4}
            y={4}
            width={16}
            height={16}
            rx={3.5}
            fill="var(--surface)"
            stroke={unrecognized ? "var(--ink-2)" : "var(--edge-strong)"}
            strokeWidth={unrecognized ? 1.3 : 1}
            strokeDasharray={unrecognized ? "0.5 2.2" : undefined}
            strokeLinecap="round"
          />
          <text x={12} y={14.8} textAnchor="middle" fontSize={text.length > 1 ? 7.5 : 9} fontWeight={600} fill={unrecognized ? "var(--ink-2)" : "var(--ink)"}>
            {text}
          </text>
        </>
      );
    }
  }
  const corner = status === "connected" && (kind === "tool" || kind === "resource");
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" className="shrink-0">
      {shape}
      {corner && kind === "tool" && <rect x={16.5} y={0.5} width={7} height={7} fill="var(--accent)" stroke="var(--surface)" strokeWidth={1.2} />}
      {corner && kind === "resource" && <rect x={13} y={6.5} width={4.5} height={4.5} fill="var(--accent)" stroke="var(--surface)" strokeWidth={1} />}
    </svg>
  );
}
