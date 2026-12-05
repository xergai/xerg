"use client";

import dynamic from "next/dynamic";
import { useEffect, useState } from "react";
import type { Graph } from "@/lib/graph/types";
import type { Grouping } from "./graph/drawing";
import type { ViewHandle } from "./graph/graph-grid";
import { GraphNetwork } from "./graph-network";

/**
 * The organic view: the graph laid out by force, by category (outside services in an area per kind
 * round the apps). 3D is 3d-force-graph, slowly turning (drag to nudge); 2D is Cytoscape. The
 * controls (3D|2D, fit, zoom, isolate) are GraphStage's; this is the drawing between them.
 */

const Loading = () => <p className="absolute inset-0 grid place-items-center text-[12px] text-ink-3">drawing the graph…</p>;

const Graph3DForce = dynamic(() => import("./graph/graph-3d-force").then((m) => m.Graph3DForce), {
  ssr: false,
  loading: Loading,
});

const GROUPING: Grouping = "categories";

export function GraphView({
  graph,
  mode,
  selectedId,
  onSelect,
  highlight = null,
  top = null,
  bottom = null,
  cover,
  handleRef,
  onZoom,
}: {
  graph: Graph;
  mode: "3d" | "2d";
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  /** Nodes to pick out (a search or a status); the rest are dimmed. */
  highlight?: Set<string> | null;
  /** Where the drawing starts and ends, in px from the stage's top and bottom (clear of the panel and controls). */
  top?: number | null;
  bottom?: number | null;
  /** The details panel, when it's open: the graph is framed in the space beside it. */
  cover?: React.RefObject<HTMLElement | null>;
  handleRef: React.RefObject<ViewHandle | null>;
  onZoom?: (k: number) => void;
}) {
  const [motion, setMotion] = useState(true);
  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    // eslint-disable-next-line react-hooks/set-state-in-effect -- a browser preference
    setMotion(!mq.matches);
    const onChange = () => setMotion(!mq.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  const props = { graph, selectedId, onSelect, highlight, handleRef, coverRef: cover, grouping: GROUPING, onZoom };
  return (
    <div
      className="absolute inset-x-0 bottom-12 top-16 md:bottom-[5.5rem] md:top-[6.5rem]"
      style={{ ...(top !== null ? { top } : {}), ...(bottom !== null ? { bottom } : {}) }}
    >
      {mode === "2d" && <GraphNetwork {...props} />}
      {mode === "3d" && <Graph3DForce {...props} autoRotate={motion} />}
    </div>
  );
}
