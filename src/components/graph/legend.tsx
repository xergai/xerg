"use client";

import { useEffect, useRef, useState } from "react";

/** The statuses the legend's chips pick out. */
export type StatusFilter = "connected" | "detected" | "unrecognized" | "mcp";

/**
 * The legend bar over the controls: what repos and apps look like, and a chip per status with its
 * count that picks those services out (the rest fade). The marks are the same in every layout: a
 * green corner for connected, the plain tile for not connected, a dotted "?" for unrecognized.
 * "all symbols" opens the full legend.
 */
export function LegendBar({
  counts,
  filter,
  onFilter,
}: {
  counts: Record<StatusFilter, number>;
  filter: StatusFilter | null;
  onFilter: (f: StatusFilter | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const moreRef = useRef<HTMLButtonElement>(null);
  const chip = (f: StatusFilter, icon: React.ReactNode, text: string) => (
    <button
      type="button"
      aria-pressed={filter === f}
      onClick={() => onFilter(filter === f ? null : f)}
      className={`flex h-7 shrink-0 items-center gap-2 rounded-[2px] px-2.5 transition-colors duration-150 hover:text-ink ${filter === f ? "bg-line text-ink" : "text-ink-2"}`}
    >
      {icon}
      {text} <span className="text-ink-3">{counts[f]}</span>
    </button>
  );
  return (
    <div
      role="group"
      aria-label="Legend"
      className="pointer-events-auto flex max-w-full flex-wrap items-center gap-1 rounded-[4px] border border-line bg-surface p-1 text-[12px] text-ink-2"
    >
      <span className="flex h-7 items-center gap-2 px-2.5">
        <span className="h-3 w-3 rounded-[2px] bg-ink" aria-hidden="true" />
        Repo
      </span>
      <span className="flex h-7 items-center gap-2 px-2.5">
        <span className="h-[9px] w-[9px] rounded-full bg-ink" aria-hidden="true" />
        App
      </span>
      <span className="h-[18px] w-px bg-line" aria-hidden="true" />
      {chip("connected", <Swatch shape="logo" corner size={16} />, "Account connected")}
      {chip("detected", <Swatch shape="logo" size={16} />, "Found in code")}
      {chip("unrecognized", <Swatch shape="unknown" size={16} />, "Unrecognized")}
      {counts.mcp > 0 && chip("mcp", <Swatch shape="initials" size={16} />, "MCP configured")}
      <span className="h-[18px] w-px bg-line" aria-hidden="true" />
      <button
        ref={moreRef}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(true)}
        className="flex h-7 items-center px-2.5 text-ink-3 transition-colors duration-150 hover:text-ink"
      >
        all symbols
      </button>
      {open && (
        <LegendDialog
          onClose={() => {
            setOpen(false);
            moreRef.current?.focus();
          }}
        />
      )}
    </div>
  );
}

/**
 * What every shape, outline and line means, as a large dialog (full screen on phones), its sections
 * in columns on wide screens. It's a modal <dialog>: focus stays inside while it's open; Escape, the
 * close button and a click on the backdrop close it.
 */
function LegendDialog({ onClose }: { onClose: () => void }) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = dialogRef.current;
    if (d && !d.open) d.showModal();
  }, []);
  const close = () => {
    dialogRef.current?.close();
  };

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="legend-title"
      onClose={onClose}
      onKeyDown={(e) => {
        // Escape closes the dialog only: the graph's own Escape (leaving Isolate) shouldn't run too.
        if (e.key === "Escape") e.stopPropagation();
        if (e.key === "Tab") keepFocusIn(e);
      }}
      // The backdrop is the dialog element itself; its contents fill the box.
      onClick={(e) => e.target === e.currentTarget && close()}
      className="m-0 h-dvh max-h-none w-screen max-w-none overflow-hidden border-0 bg-surface p-0 text-ink-2 backdrop:bg-[rgba(12,12,12,0.45)] md:m-auto md:h-[min(92vw,92dvh)] md:w-[min(92vw,92dvh)] md:rounded-[4px] md:border md:border-line md:shadow-lift"
    >
      <div className="flex h-full flex-col">
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-line py-2 pl-5 pr-2.5 pt-[max(0.5rem,env(safe-area-inset-top))]">
          <h2 id="legend-title" className="text-[18px] font-medium tracking-[-0.04em] text-ink">
            Legend
          </h2>
          <button type="button" onClick={close} aria-label="Close legend" className="shrink-0 rounded-[2px] p-2 text-ink-2 hover:text-ink">
            <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
              <path d="M3 3l10 10M13 3L3 13" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
            </svg>
          </button>
        </div>
        <div
          tabIndex={0}
          className="min-h-0 flex-1 overflow-y-auto px-5 outline-none focus-visible:ring-1 focus-visible:ring-accent pb-[max(1.25rem,env(safe-area-inset-bottom))] pt-4"
        >
          {/* Columns that balance their height and scroll down when they must (a height of their own would spill sideways). */}
          <div className="gap-8 text-[12px] leading-snug sm:columns-2 lg:columns-3">
            <Section title="Status (every view)">
              <Row icon={<Swatch shape="logo" corner />} text="Green corner: connected, seen live in a connected account" />
              <Row icon={<Swatch shape="diamond" corner />} text="On a cloud resource, it's on the top-right side" />
              <Row icon={<Swatch shape="logo" />} text="No corner: found in code or configuration, without live account verification" />
              <Row icon={<Swatch shape="unknown" />} text="Dotted, with ?: unrecognized, looks like a service from an env variable name" />
            </Section>
            <Section title="Picking out and selecting (every view)">
              <Row icon={null} text="A legend chip or a search picks those services out: the rest fade, nothing else changes" />
              <Row
                icon={<Line selected />}
                text="Select something to see its links in green, solid or dashed as below, with the rest faded. Moving dots show which way traffic flows"
              />
            </Section>
            <Section title="Grid view">
              <Row
                icon={null}
                text="Your code in the middle: a column per repo, its apps listed under it. Outside services in a box per kind (Payments, Monitoring, AI…) round it"
              />
              <Row icon={<Tile />} text="Service: its logo on a white tile, every tile the same size" />
              <Row icon={<Line />} text="One line from your code to each box, with how many apps use it" />
            </Section>
            <Section title="Organic view: marks">
              <Row icon={<Swatch shape="square" />} text="Repo: a square beside its name, on top of the area round its apps" />
              <Row icon={<Swatch shape="circle" />} text="App inside a repo" />
              <Row icon={<Swatch shape="logo" />} text="Outside service: its logo" />
              <Row icon={<Swatch shape="initials" />} text="Outside service with no logo: its initials" />
              <Row icon={<Swatch shape="diamond" />} text="Cloud resource, like a Worker, bucket, database or queue" />
              <Row icon={<Swatch shape="small" />} text="Small: a service only one thing uses. Its name shows when you point at it or zoom in" />
              <Row icon={<Swatch shape="chip" />} text="+N: more nodes folded together. Click to show them" />
              <Row icon={null} text="A logo's name shows, even on a small tile, when its company has more than one node on the graph" />
            </Section>
            <Section title="Lines">
              <Row icon={<Line />} text="Solid: confirmed. A repo contains it, or a connected account shows it live" />
              <Row icon={<Line dashed />} text="Dashed: found in code. A package, env variable or config file points to it" />
              <Row icon={<Line dashed />} text="MCP paths: configured agent → MCP server → recognized service. Access and runtime use are not verified; select a node to see its configuration evidence" />
              <Row
                icon={<Swatch shape="hub" />}
                text="A repo's own line (what it uses that none of its apps does) starts from a small square in its area"
              />
            </Section>
            <Section title="Moving dots">
              <Row icon={<Dots />} text="Only on the selected node's lines that carry traffic, moving the way it flows, in every view" />
              <Row icon={<Dots />} text="App to service: the app calls it (or stores data in it)" />
              <Row icon={<Dots back />} text="Service to app: the service sends the app webhooks. Both ways when both" />
              <Row
                icon={null}
                text="Same speed on every line: they show direction, not how much traffic there is. None on MCP configuration, contains, or deploys to lines"
              />
            </Section>
            <Section title="Organic view: layout">
              <Row
                icon={null}
                text="Outside services sit in an area per kind (Payments, Monitoring, AI…), named on top, round the apps in the middle. Each repo's apps stay in its area."
              />
              <Row icon={null} text="Click an area's name, or the area away from its services, to select that kind, as its box does in the grid" />
            </Section>
            <Section title="Isolate">
              <Row
                icon={null}
                text="In the organic view, select a node, then isolate (or press I) to see only it and what it's linked to. Esc shows everything again."
              />
            </Section>
          </div>
        </div>
      </div>
    </dialog>
  );
}

/** Tab and Shift+Tab go round the dialog's own controls instead of leaving it. */
function keepFocusIn(e: React.KeyboardEvent<HTMLDialogElement>) {
  const stops = [...e.currentTarget.querySelectorAll<HTMLElement>("button, [href], [tabindex]:not([tabindex='-1'])")];
  if (stops.length === 0) return;
  const first = stops[0];
  const last = stops[stops.length - 1];
  const at = document.activeElement;
  if (e.shiftKey && (at === first || !e.currentTarget.contains(at))) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && (at === last || !e.currentTarget.contains(at))) {
    e.preventDefault();
    first.focus();
  }
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="mb-5 break-inside-avoid">
      <h3 className="mb-2 font-mono text-[11px] uppercase tracking-[0.12em] text-ink-2">{title}</h3>
      <ul className="space-y-1.5">{children}</ul>
    </section>
  );
}

function Row({ icon, text }: { icon: React.ReactNode; text: string }) {
  return (
    <li className="flex items-start gap-2">
      <span className="mt-0.5 w-[18px] shrink-0">{icon}</span>
      <span>{text}</span>
    </li>
  );
}

type Shape = "square" | "circle" | "logo" | "initials" | "diamond" | "unknown" | "small" | "chip" | "hub";

/** The graph's marks, small: the same shapes the 3D and 2D views draw. `corner`: connected. */
function Swatch({ shape, corner = false, size = 18 }: { shape: Shape; corner?: boolean; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 18 18" aria-hidden="true" className="shrink-0">
      {shape === "square" && <rect x="4.5" y="4.5" width="9" height="9" fill="var(--ink)" />}
      {shape === "hub" && <rect x="6" y="6" width="6" height="6" fill="var(--ink)" />}
      {shape === "circle" && <circle cx="9" cy="9" r="5" fill="var(--cat-code)" />}
      {shape === "diamond" && <path d="M9 3.5 14.5 9 9 14.5 3.5 9Z" fill="var(--cat-cloud)" />}
      {shape === "logo" && (
        <>
          <rect x="3.5" y="3.5" width="11" height="11" rx="2.5" fill="#fff" stroke="var(--edge)" strokeWidth="1" />
          <circle cx="9" cy="9" r="2.4" fill="#8a8a8a" />
        </>
      )}
      {shape === "initials" && (
        <>
          <rect x="2.5" y="2.5" width="13" height="13" rx="3" fill="var(--surface)" stroke="var(--edge-strong)" strokeWidth="1" />
          <text x="9" y="11.6" textAnchor="middle" fontSize="6.5" fontWeight="600" fill="var(--ink)">
            SL
          </text>
        </>
      )}
      {shape === "unknown" && (
        <>
          <rect
            x="2.5"
            y="2.5"
            width="13"
            height="13"
            rx="3"
            fill="var(--surface)"
            stroke="var(--ink-2)"
            strokeWidth="1.2"
            strokeDasharray="0.5 2"
            strokeLinecap="round"
          />
          <text x="9" y="12" textAnchor="middle" fontSize="8" fontWeight="600" fill="var(--ink-2)">
            ?
          </text>
        </>
      )}
      {shape === "small" && <rect x="6" y="6" width="6" height="6" rx="1.5" fill="#fff" stroke="var(--edge)" strokeWidth="1" />}
      {shape === "chip" && (
        <>
          <circle cx="9" cy="9" r="7.5" fill="var(--surface)" stroke="var(--edge-strong)" strokeWidth="1" />
          <text x="9" y="11.5" textAnchor="middle" fontSize="7" fontWeight="600" fill="var(--ink)">
            +3
          </text>
        </>
      )}
      {corner && shape === "diamond" && <rect x="9.5" y="4" width="4.5" height="4.5" fill="var(--accent)" stroke="var(--surface)" strokeWidth="1" />}
      {corner && shape !== "diamond" && <rect x="12.25" y="1.25" width="4.5" height="4.5" fill="var(--accent)" stroke="var(--surface)" strokeWidth="1" />}
    </svg>
  );
}

function Tile() {
  return (
    <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
      <rect x="4" y="4" width="10" height="10" rx="2" fill="#fff" stroke="var(--line)" strokeWidth="0.8" />
    </svg>
  );
}

function Dots({ back }: { back?: boolean }) {
  return (
    <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
      <path d="M1 9h16" stroke="var(--edge)" strokeWidth="1" />
      {[3, 9, 15].map((x) => (
        <circle key={x} cx={x} cy="9" r="1.6" fill="var(--focus)" />
      ))}
      <path d={back ? "M5 6 2 9l3 3" : "M13 6l3 3-3 3"} fill="none" stroke="var(--focus)" strokeWidth="1.2" />
    </svg>
  );
}

function Line({ dashed, selected }: { dashed?: boolean; selected?: boolean }) {
  const color = selected ? "var(--accent)" : "var(--edge-strong)";
  return (
    <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
      <path d="M1 9h14" stroke={color} strokeWidth="1.2" strokeDasharray={dashed ? "3 2.5" : undefined} />
    </svg>
  );
}
