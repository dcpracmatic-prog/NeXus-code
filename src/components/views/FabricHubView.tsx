import React, { useState } from "react";
import { NexusWorkbenchConfig } from "../../types/nexus";
import { FabricView } from "./FabricView";
import { WorkflowsView } from "./WorkflowsView";

interface FabricHubViewProps {
  config: NexusWorkbenchConfig;
  onUpdateConfig: (next: NexusWorkbenchConfig) => void;
  selectedCodeSnippet: string;
}

export const FabricHubView: React.FC<FabricHubViewProps> = ({
  config,
  onUpdateConfig,
  selectedCodeSnippet,
}) => {
  const [subTab, setSubTab] = useState<"fabric" | "gateway">("fabric");

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between border-b border-zinc-800/80 pb-3">
        <div className="flex items-center gap-1 p-1 bg-zinc-900/60 border border-zinc-800 rounded-md">
          <button
            type="button"
            onClick={() => setSubTab("fabric")}
            className={`px-3 py-1.5 text-xs font-medium rounded-sm transition-colors ${
              subTab === "fabric"
                ? "bg-zinc-800 text-zinc-50"
                : "text-zinc-400 hover:text-zinc-200"
            }`}
          >
            Entornos y Proveedores
          </button>
          <button
            type="button"
            onClick={() => setSubTab("gateway")}
            className={`px-3 py-1.5 text-xs font-medium rounded-sm transition-colors ${
              subTab === "gateway"
                ? "bg-zinc-800 text-zinc-50"
                : "text-zinc-400 hover:text-zinc-200"
            }`}
          >
            LLM Gateway & Políticas
          </button>
        </div>
      </div>

      {subTab === "fabric" ? (
        <FabricView config={config} onUpdateConfig={onUpdateConfig} />
      ) : (
        <WorkflowsView
          config={config}
          selectedCodeSnippet={selectedCodeSnippet}
        />
      )}
    </div>
  );
};
