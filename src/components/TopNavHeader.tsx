import React from "react";
import { NexusNavTab } from "../types/nexus";
import { useFirebase } from "../contexts/FirebaseContext";

interface TopNavHeaderProps {
  activeTab: NexusNavTab;
  onSelectTab: (tab: NexusNavTab) => void;
}

const NAV_ITEMS: Array<{ id: NexusNavTab; label: string }> = [
  { id: "auto", label: "Automático" },
  { id: "workbench", label: "Workbench" },
  { id: "connectors", label: "Conectores" },
  { id: "fabric", label: "Fabric" },
  { id: "audit", label: "Auditoría" },
];

export const TopNavHeader: React.FC<TopNavHeaderProps> = ({
  activeTab,
  onSelectTab,
}) => {
  const { user } = useFirebase();

  return (
    <header className="sticky top-0 z-40 bg-zinc-950/95 backdrop-blur-md border-b border-zinc-800/80">
      <div className="max-w-7xl mx-auto px-6 h-14 flex items-center justify-between gap-8">
        {/* Zone 1: Single-element wordmark */}
        <button
          type="button"
          onClick={() => onSelectTab("auto")}
          className="text-base font-bold tracking-tight text-zinc-100 whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-cyan-500 rounded-sm"
        >
          NEXUS
        </button>

        {/* Zone 2: 5 concise single-line text navigation links */}
        <nav className="flex items-center gap-6 overflow-x-auto" aria-label="Navegación principal">
          {NAV_ITEMS.map((item) => {
            const isActive = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onSelectTab(item.id)}
                className={`relative py-4 text-sm font-medium transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-cyan-500 ${
                  isActive ? "text-zinc-50" : "text-zinc-400 hover:text-zinc-200"
                }`}
              >
                {item.label}
                {isActive && (
                  <span
                    aria-hidden="true"
                    className="absolute inset-x-0 bottom-0 h-0.5 bg-cyan-400"
                  />
                )}
              </button>
            );
          })}
        </nav>

        {/* Zone 3: 1 primary action (Cuenta / Acceder) */}
        <div className="shrink-0">
          <button
            type="button"
            onClick={() => onSelectTab("auth")}
            className={`px-4 py-2 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-cyan-500 ${
              activeTab === "auth"
                ? "bg-cyan-400 text-zinc-950"
                : "bg-zinc-100 hover:bg-white text-zinc-950"
            }`}
          >
            {user ? "Mi Cuenta" : "Acceder"}
          </button>
        </div>
      </div>
    </header>
  );
};
