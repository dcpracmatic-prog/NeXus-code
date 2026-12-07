import React from "react";
import { NexusWorkbenchConfig } from "../../types/nexus";
import { LLM_PROVIDERS, LOCAL_RUNNER_SCRIPT } from "../../data/nexusArchitecture";
import { Download, Check, AlertTriangle } from "lucide-react";
import { downloadTextFile } from "../../utils/repoExport";

interface FabricViewProps {
  config: NexusWorkbenchConfig;
  onUpdateConfig: (next: NexusWorkbenchConfig) => void;
}

export const FabricView: React.FC<FabricViewProps> = ({ config, onUpdateConfig }) => {
  return (
    <div className="space-y-8">
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-4 border-b border-zinc-800/80">
        <div className="space-y-1">
          <h1 className="text-xl font-semibold tracking-tight text-zinc-50">
            Execution Fabric & Proveedores LLM
          </h1>
          <p className="text-sm text-zinc-400">
            Configura el entorno de ejecución activo, descarga el runner local y selecciona el proveedor preferido del LLM Gateway.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3 text-xs">
          <label className="inline-flex items-center gap-2 px-3 py-1.5 rounded-md border border-zinc-800 bg-zinc-900/60 cursor-pointer">
            <input
              type="checkbox"
              checked={config.localRunnerConnected}
              onChange={(e) =>
                onUpdateConfig({ ...config, localRunnerConnected: e.target.checked })
              }
              className="accent-emerald-500"
            />
            <span className="text-zinc-200">Local Runner activo</span>
          </label>

          <label className="inline-flex items-center gap-2 px-3 py-1.5 rounded-md border border-zinc-800 bg-zinc-900/60 cursor-pointer">
            <input
              type="checkbox"
              checked={config.renderAvailable}
              onChange={(e) =>
                onUpdateConfig({ ...config, renderAvailable: e.target.checked })
              }
              className="accent-cyan-500"
            />
            <span className="text-zinc-200">Render Cloud disponible</span>
          </label>
        </div>
      </div>

      {!config.renderAvailable && (
        <div className="px-4 py-3 rounded-lg border border-amber-800/60 bg-amber-950/20 text-xs text-amber-200 flex items-center gap-2.5">
          <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
          <span>
            Modo de respaldo local activo: las ejecuciones se dirigen al runner local cuando Render no está disponible.
          </span>
        </div>
      )}

      {/* Operational Controls */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <div className="border border-zinc-800 rounded-lg bg-zinc-900/30 p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-zinc-100">
              NEXUS Local Runner (Python)
            </h2>
            <span className={`text-xs font-mono ${config.localRunnerConnected ? "text-emerald-400" : "text-zinc-500"}`}>
              {config.localRunnerConnected ? "Activo" : "Desconectado"}
            </span>
          </div>
          <p className="text-xs text-zinc-400 leading-relaxed">
            Descarga el script ligero para inspeccionar herramientas locales (Python, Git, GCC, Jupyter, Z3, Ollama) y ejecutar tareas en tu propio equipo mediante conexión saliente.
          </p>
          <div className="pt-3 border-t border-zinc-800/80 flex items-center justify-between">
            <span className="text-xs font-mono text-zinc-500">nexus_local_runner.py</span>
            <button
              type="button"
              onClick={() =>
                downloadTextFile("nexus_local_runner.py", LOCAL_RUNNER_SCRIPT, "text/x-python")
              }
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-zinc-100 hover:bg-white text-zinc-950 text-xs font-semibold transition-colors"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Descargar Script</span>
            </button>
          </div>
        </div>

        <div className="border border-zinc-800 rounded-lg bg-zinc-900/30 p-5 space-y-4">
          <h2 className="text-sm font-semibold text-zinc-100">
            Estrategia de Ejecución Distribuida
          </h2>
          <p className="text-xs text-zinc-400 leading-relaxed">
            Define la prioridad real de asignación cuando ejecutes celdas o comandos en el Workbench.
          </p>
          <select
            value={config.executionStrategy}
            onChange={(e) =>
              onUpdateConfig({
                ...config,
                executionStrategy: e.target.value as NexusWorkbenchConfig["executionStrategy"],
              })
            }
            className="w-full bg-zinc-950 border border-zinc-800 rounded-md px-3 py-2 text-xs text-zinc-100"
          >
            <option value="hybrid_dynamic">Híbrida dinámica (Localhost + Render)</option>
            <option value="local_first">Prioridad Localhost</option>
            <option value="cloud_first">Prioridad Render Cloud</option>
          </select>
        </div>
      </div>

      {/* LLM Gateway Providers */}
      <div className="border border-zinc-800 rounded-lg bg-zinc-900/30 p-5 space-y-4">
        <h2 className="text-sm font-semibold text-zinc-100">
          Proveedor Preferido del LLM Gateway
        </h2>
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
          {LLM_PROVIDERS.map((p) => {
            const isPreferred = config.activeProvider === p.id;
            return (
              <div
                key={p.id}
                className={`p-4 rounded-md border space-y-2.5 transition-colors ${
                  isPreferred
                    ? "border-cyan-500/60 bg-zinc-900/90"
                    : "border-zinc-800 bg-zinc-950/60"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-semibold text-zinc-100">{p.name}</span>
                  <span className="text-[11px] font-mono text-zinc-400">{p.deployment}</span>
                </div>
                <p className="text-xs text-zinc-400 leading-relaxed">{p.role}</p>
                <div className="text-[11px] font-mono text-zinc-300">
                  {p.models.join(" · ")}
                </div>
                <div className="text-[11px] text-zinc-500">{p.quotaNote}</div>
                <button
                  type="button"
                  onClick={() => onUpdateConfig({ ...config, activeProvider: p.id })}
                  className={`w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-colors ${
                    isPreferred
                      ? "bg-cyan-500/20 text-cyan-200 border border-cyan-500/40"
                      : "bg-zinc-900 hover:bg-zinc-800 text-zinc-300 border border-zinc-800"
                  }`}
                >
                  {isPreferred && <Check className="w-3.5 h-3.5" />}
                  <span>{isPreferred ? "Proveedor activo" : "Seleccionar proveedor"}</span>
                </button>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};
