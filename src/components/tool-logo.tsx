"use client";

import { useState, type ReactNode } from "react";
import type { GraphNode } from "@/lib/graph/types";
import { allLogoUrls } from "@/lib/all-logos";
import { TOOLS_BY_ID } from "@/lib/scanner/catalog";
import { NodeSymbol } from "./node-symbol";

/**
 * Where logos come from.
 *
 * Xerg bundles them (packages/cli/assets/logos.json), and nothing is loaded from anywhere. A
 * service without a bundled logo shows its initials.
 *
 * A page the command makes (its viewer and its exports) carries only its own graph's logos, and
 * sets them here as data: URLs. Hosted Xerg carries every one: its build sets NEXT_PUBLIC_ALL_LOGOS
 * (next.config.ts), and the first logo asked for reads them all. That value is empty when the
 * command's bundles are built, so the whole set is not in them.
 */
let bundled: Readonly<Record<string, string>> | null = null;

export function setBundledLogos(logos: Readonly<Record<string, string>>) {
  bundled = logos;
}

const NONE: Readonly<Record<string, string>> = {};
const logos = (): Readonly<Record<string, string>> => bundled ?? (process.env.NEXT_PUBLIC_ALL_LOGOS ? (bundled = allLogoUrls()) : NONE);

/** The catalog tool id behind a graph node id like "tool:stripe", or null for anything else. */
export function toolIdOf(nodeId: string): string | null {
  return nodeId.startsWith("tool:") ? nodeId.slice(5) : null;
}

/**
 * Square icon URL for a tool (a data: URL), or null if it has no logo. Used where an <img> can't
 * be, like the graph canvas. A bundled logo is drawn sharp at any size, so `px` changes nothing.
 */
export function toolIconUrl(toolId: string, px?: number): string | null {
  void px;
  return logos()[toolId] ?? null;
}

/** True when the tool has a logo: a bundled logo has no tile of its own, so it needs padding on a white tile. */
export function iconIsGlyph(toolId: string): boolean {
  return Boolean(logos()[toolId]);
}

interface Props {
  /** Catalog tool id, e.g. "vercel". */
  toolId: string;
  /** Icon size in CSS pixels. */
  size?: number;
  className?: string;
  /** Shown when the tool has no logo. */
  fallback?: ReactNode;
}

/**
 * A tool's bundled logo. It is a data: URL, so it's a plain <img> rather than next/image, which
 * would download and cache a file.
 */
export function ToolLogo({ toolId, size = 20, className, fallback = null }: Props) {
  const [failed, setFailed] = useState(false);
  const tool = TOOLS_BY_ID[toolId];
  const src = toolIconUrl(toolId);
  if (!src || failed) return <>{fallback}</>;
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={src}
      style={iconIsGlyph(toolId) ? { padding: Math.round(size * 0.14) } : undefined}
      alt={`${tool?.label ?? toolId} logo`}
      width={size}
      height={size}
      onError={() => setFailed(true)}
      className={className}
    />
  );
}

/** A node's picture in lists and panels: the tool's logo when it has one, otherwise its chart symbol. */
export function NodeIcon({ node, size = 22 }: { node: Pick<GraphNode, "id" | "kind" | "category" | "status" | "label">; size?: number }) {
  const symbol = <NodeSymbol kind={node.kind} category={node.category} status={node.status} label={node.label} size={size} />;
  const toolId = node.kind === "tool" && node.status !== "unrecognized" ? toolIdOf(node.id) : null;
  if (!toolId) return symbol;
  return (
    <ToolLogo
      key={toolId}
      toolId={toolId}
      size={size}
      className="shrink-0 rounded-[22%] bg-white ring-1 ring-line"
      fallback={symbol}
    />
  );
}
