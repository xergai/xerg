import type { GraphScope } from "@/lib/graph/projection";
// The CLI's viewer: the app's own graph stage (organic 3D and 2D, grid, inventory, details, isolate,
// search, the legend), read-only, on a graph from `xerg view` or an `xerg export --html` file. The page
// carries everything: the graph is in the page, logos are bundled, and its CSP lets nothing out.
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { GraphStage } from "@/components/graph-stage";
import { ThemeSwitch } from "@/components/theme-switch";
import { setBundledLogos } from "@/components/tool-logo";
import { plural } from "@/lib/graph/view";
import type { Graph } from "@/lib/graph/types";

export interface ViewerData {
  scope?: GraphScope;
  name: string;
  at: string;
  cli: string;
  repos: { name: string; commit?: string; dirty?: boolean }[];
  graph: Graph;
  /** The bundled logo of each service on the graph, by its id in the catalog (data: URLs). */
  logos: Record<string, string>;
}

const when = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
};

function Viewer({ data }: { data: ViewerData }) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  return (
    <div className="flex h-dvh w-full flex-col overflow-hidden bg-surface text-ink">
      <header className="flex h-12 shrink-0 items-center gap-3 border-b border-line px-4 text-[12px]">
        <span className="font-medium tracking-[0.02em]">Xerg</span>
        <span className="text-ink-3">/</span>
        <span className="truncate font-medium" title={data.repos.map((r) => r.name).join(", ")}>
          {data.name}
        </span>
        <span className="hidden truncate text-ink-2 sm:inline">
          {plural(data.repos.length, "repo")} · scanned {when(data.at)} · on this machine
        </span>
        <span className="ml-auto hidden text-ink-2 lg:inline">
          Connections, Ask and a shared graph:{" "}
          <a className="link" href="https://app.xerg.ai" target="_blank" rel="noreferrer">
            app.xerg.ai
          </a>
        </span>
        <ThemeSwitch className="ml-auto lg:ml-0" />
      </header>
      <GraphStage
        graph={data.graph}
        initialScope={data.scope === "workspace" ? "repos" : data.scope}
        selectedId={selectedId}
        onSelect={setSelectedId}
        readOnly
        title={data.name}
        freshness={`scanned ${when(data.at)}`}
        note={data.graph.nodes.find((node) => node.id === selectedId)?.mcp
          ? "Found in repository configuration on this machine. Connecting a vendor account does not verify this agent's access."
          : "Found in code on this machine. To see it live in its account, connect it in Xerg's hosted app."}
        empty="Nothing on this graph yet: run xerg scan, then xerg view."
      />
    </div>
  );
}

const raw = document.getElementById("xerg-graph")?.textContent;
const data = raw ? (JSON.parse(raw) as ViewerData) : null;
if (data) {
  setBundledLogos(data.logos);
  createRoot(document.getElementById("xerg")!).render(<Viewer data={data} />);
}
