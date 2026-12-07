import React, { useState } from "react";
import { TaskCategory, NexusWorkbenchConfig } from "../../types/nexus";
import { TASK_ROUTING_TABLE, AUTONOMY_BOUNDARIES } from "../../data/nexusArchitecture";
import { ArrowRight, Check, Send, AlertCircle, Download } from "lucide-react";
import { downloadTextFile } from "../../utils/repoExport";

interface WorkflowsViewProps {
  config: NexusWorkbenchConfig;
  selectedCodeSnippet: string;
}

export const WorkflowsView: React.FC<WorkflowsViewProps> = ({
  config,
  selectedCodeSnippet,
}) => {
  const [selectedTask, setSelectedTask] = useState<TaskCategory>("explain_code");
  const [gatewayPrompt, setGatewayPrompt] = useState("");
  const [gatewayLoading, setGatewayLoading] = useState(false);
  const [gatewayResult, setGatewayResult] = useState<{
    routedTo: string;
    usesLlm: boolean;
    modelUsed: string;
    responseText: string;
  } | null>(null);
  const [gatewayError, setGatewayError] = useState<string | null>(null);

  const handleRouteTask = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!gatewayPrompt.trim()) {
      setGatewayError("Escribe una instrucción o consulta para enviar al LLM Gateway.");
      return;
    }
    setGatewayLoading(true);
    setGatewayError(null);
    try {
      const res = await fetch("/api/llm/route", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          task: selectedTask,
          prompt: gatewayPrompt,
          codeContext: selectedCodeSnippet,
          preferredProvider: config.activeProvider,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Error al enrutar tarea");
      setGatewayResult(data);
    } catch (err: any) {
      setGatewayError(err.message);
    } finally {
      setGatewayLoading(false);
    }
  };

  return (
    <div className="space-y-8">
      <div className="pb-4 border-b border-zinc-800/80 space-y-1">
        <h1 className="text-xl font-semibold tracking-tight text-zinc-50">
          LLM Gateway & Límites de Autonomía
        </h1>
        <p className="text-sm text-zinc-400">
          Enruta consultas reales por tipo de tarea usando el proveedor configurado ({config.activeProvider}). Las validaciones formales nunca usan el LLM como juez.
        </p>
      </div>

      {/* Live LLM Gateway */}
      <div className="border border-zinc-800 rounded-lg bg-zinc-900/30 overflow-hidden">
        <div className="px-5 py-4 border-b border-zinc-800 bg-zinc-900/60">
          <h2 className="text-sm font-semibold text-zinc-100">
            Enrutador de Tareas (LLM Gateway)
          </h2>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-zinc-950/60 text-zinc-400 border-b border-zinc-800">
              <tr>
                <th className="text-left px-4 py-2.5 font-medium">Tarea</th>
                <th className="text-left px-4 py-2.5 font-medium">Modelo o servicio asignado</th>
                <th className="text-left px-4 py-2.5 font-medium">Motor</th>
                <th className="text-left px-4 py-2.5 font-medium">Criterio</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-800/70">
              {TASK_ROUTING_TABLE.map((row) => (
                <tr
                  key={row.task}
                  onClick={() => setSelectedTask(row.task)}
                  className={`cursor-pointer transition-colors ${
                    selectedTask === row.task ? "bg-zinc-900/80" : "hover:bg-zinc-900/40"
                  }`}
                >
                  <td className="px-4 py-2.5 font-medium text-zinc-100">{row.label}</td>
                  <td className="px-4 py-2.5 text-zinc-300">{row.routeTarget}</td>
                  <td className="px-4 py-2.5 font-mono text-cyan-300">{row.modelId}</td>
                  <td className="px-4 py-2.5 text-zinc-400">{row.rationale}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <form onSubmit={handleRouteTask} className="p-4 border-t border-zinc-800 bg-zinc-950/50 space-y-3">
          <div className="flex flex-col sm:flex-row gap-2">
            <select
              value={selectedTask}
              onChange={(e) => setSelectedTask(e.target.value as TaskCategory)}
              className="bg-zinc-900 border border-zinc-800 rounded-md px-3 py-2 text-xs text-zinc-100"
            >
              {TASK_ROUTING_TABLE.map((r) => (
                <option key={r.task} value={r.task}>
                  {r.label}
                </option>
              ))}
            </select>

            <input
              type="text"
              value={gatewayPrompt}
              onChange={(e) => setGatewayPrompt(e.target.value)}
              placeholder="Escribe la instrucción o consulta técnica para procesar..."
              className="flex-1 bg-zinc-900 border border-zinc-800 rounded-md px-3 py-2 text-xs text-zinc-100"
            />

            <button
              type="submit"
              disabled={gatewayLoading}
              className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-md bg-cyan-500 hover:bg-cyan-400 text-zinc-950 text-xs font-semibold transition-colors disabled:opacity-50 whitespace-nowrap"
            >
              <Send className="w-3.5 h-3.5" />
              <span>{gatewayLoading ? "Consultando..." : "Ejecutar consulta"}</span>
            </button>
          </div>

          {gatewayError && (
            <div className="px-3 py-2 rounded-md border border-red-900/50 bg-red-950/20 text-xs text-red-300 flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{gatewayError}</span>
            </div>
          )}

          {gatewayResult && (
            <div className="p-3 rounded-md border border-zinc-800 bg-zinc-900/60 space-y-2 text-xs">
              <div className="flex items-center justify-between font-mono text-zinc-400">
                <span>
                  Ruta: <strong className="text-cyan-300">{gatewayResult.routedTo}</strong> ·{" "}
                  {gatewayResult.usesLlm ? "Inferencia LLM" : "Verificador Determinista"}
                </span>
                <button
                  type="button"
                  onClick={() =>
                    downloadTextFile(
                      `nexus-gateway-${selectedTask}.md`,
                      `# ${gatewayResult.routedTo}\n\n${gatewayResult.responseText}`
                    )
                  }
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-zinc-700 text-zinc-200 hover:bg-zinc-800"
                >
                  <Download className="w-3 h-3" />
                  <span>Descargar .md</span>
                </button>
              </div>
              <div className="text-zinc-200 whitespace-pre-wrap leading-relaxed">
                {gatewayResult.responseText}
              </div>
            </div>
          )}
        </form>
      </div>

      {/* Controlled Autonomy Policy */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <div className="border border-zinc-800 rounded-lg bg-zinc-900/30 p-5 space-y-3">
          <h3 className="text-sm font-semibold text-emerald-400">
            Acciones Automáticas Permitidas
          </h3>
          <ul className="space-y-2 text-xs text-zinc-300">
            {AUTONOMY_BOUNDARIES.automatic.map((item) => (
              <li key={item} className="flex items-start gap-2">
                <Check className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" />
                <span>{item}</span>
              </li>
            ))}
          </ul>
        </div>

        <div className="border border-zinc-800 rounded-lg bg-zinc-900/30 p-5 space-y-3">
          <h3 className="text-sm font-semibold text-amber-400">
            Acciones con Autorización Humana Obligatoria
          </h3>
          <ul className="space-y-2 text-xs text-zinc-300">
            {AUTONOMY_BOUNDARIES.requiresAuthorization.map((item) => (
              <li key={item} className="flex items-start gap-2">
                <ArrowRight className="w-3.5 h-3.5 text-amber-400 shrink-0 mt-0.5" />
                <span>{item}</span>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </div>
  );
};
