import React, { useState } from "react";
import {
  VerificationLevelResult,
  NexusWorkbenchConfig,
  ProjectDomainId,
  WorkspaceFile,
} from "../../types/nexus";
import { DOMAIN_PROFILES } from "../../data/nexusArchitecture";
import { Play, CheckCircle2, XCircle, MinusCircle, ShieldCheck, Download } from "lucide-react";
import { downloadJsonFile } from "../../utils/repoExport";

interface VerificationViewProps {
  config: NexusWorkbenchConfig;
  onUpdateConfig: (next: NexusWorkbenchConfig) => void;
  files: WorkspaceFile[];
  verificationResults: VerificationLevelResult[];
  verificationDigest: string;
  onVerificationComplete: (results: VerificationLevelResult[], digest: string) => void;
}

export const VerificationView: React.FC<VerificationViewProps> = ({
  config,
  onUpdateConfig,
  files,
  verificationResults,
  verificationDigest,
  onVerificationComplete,
}) => {
  const [running, setRunning] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [selectedLevel, setSelectedLevel] = useState<string | null>(null);

  const activeProfile = DOMAIN_PROFILES[config.activeDomain];

  const handleRunVerificationSuite = async () => {
    setRunning(true);
    setErrorMsg(null);
    try {
      const res = await fetch("/api/verify/run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          seed: config.reproducibilitySeed,
          domain: config.activeDomain,
          files: files.map((f) => ({ name: f.name, content: f.content })),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Error ejecutando suite formal");
      onVerificationComplete(data.results || [], data.verificationDigest || "");
    } catch (err: any) {
      setErrorMsg(err.message || "Error al ejecutar verificación.");
    } finally {
      setRunning(false);
    }
  };

  const passedCount = verificationResults.filter((r) => r.status === "passed").length;
  const hasExecuted = verificationResults.some((r) => r.status !== "pending");
  const selectedRow = verificationResults.find((r) => r.level === selectedLevel) || null;

  return (
    <div className="space-y-8">
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-4 border-b border-zinc-800/80">
        <div className="space-y-1">
          <h1 className="text-xl font-semibold tracking-tight text-zinc-50">
            Validación Formal & Escalera V1–V7
          </h1>
          <p className="text-sm text-zinc-400">
            Verificación determinista ejecutada por compiladores, runners y pruebas reales sobre los{" "}
            <span className="font-mono text-zinc-200 tabular-nums">{files.length}</span> archivo(s) activos del workspace.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {hasExecuted && (
            <button
              type="button"
              onClick={() =>
                downloadJsonFile(
                  `nexus-verificacion-${config.activeDomain.toLowerCase()}.json`,
                  {
                    domain: config.activeDomain,
                    seed: config.reproducibilitySeed,
                    filesChecked: files.map((f) => f.name),
                    verificationDigest,
                    results: verificationResults,
                  }
                )
              }
              className="inline-flex items-center gap-2 px-3.5 py-2 rounded-md border border-zinc-700 text-xs font-medium text-zinc-200 hover:bg-zinc-800 transition-colors"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Descargar Informe V1–V7 (.json)</span>
            </button>
          )}
          <button
            type="button"
            onClick={handleRunVerificationSuite}
            disabled={running}
            className="inline-flex items-center justify-center gap-2 px-4 py-2 rounded-md bg-emerald-500 hover:bg-emerald-400 text-zinc-950 text-xs font-semibold transition-colors disabled:opacity-50 whitespace-nowrap"
          >
            <Play className="w-3.5 h-3.5 fill-current" />
            <span>{running ? "Ejecutando V1–V7..." : "Ejecutar Escalera V1–V7"}</span>
          </button>
        </div>
      </div>

      {errorMsg && (
        <div className="px-4 py-3 rounded-md border border-red-900/50 bg-red-950/20 text-xs text-red-300">
          {errorMsg}
        </div>
      )}

      {/* Domain Profile Selector */}
      <div className="border border-zinc-800 rounded-lg bg-zinc-900/30 p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-zinc-100">
              Perfil de Verificación por Dominio
            </h2>
            <p className="text-xs text-zinc-400">
              Selecciona el dominio para ajustar los niveles y herramientas exigidos.
            </p>
          </div>
          <div className="flex items-center gap-1 p-1 bg-zinc-950 rounded-md border border-zinc-800">
            {(Object.keys(DOMAIN_PROFILES) as ProjectDomainId[]).map((domainId) => (
              <button
                key={domainId}
                type="button"
                onClick={() => onUpdateConfig({ ...config, activeDomain: domainId })}
                className={`px-3 py-1.5 text-xs font-mono rounded-sm transition-colors ${
                  config.activeDomain === domainId
                    ? "bg-zinc-800 text-zinc-50 font-semibold"
                    : "text-zinc-400 hover:text-zinc-200"
                }`}
              >
                {domainId}
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-3 border-t border-zinc-800/80 text-xs">
          <div>
            <div className="text-zinc-500 mb-1">Enfoque</div>
            <div className="text-zinc-200 leading-relaxed">{activeProfile.focus}</div>
          </div>
          <div>
            <div className="text-zinc-500 mb-1">Niveles y herramientas</div>
            <div className="font-mono text-cyan-300">
              {activeProfile.requiredLevels.join(" · ")}
            </div>
            <div className="text-zinc-300 mt-1">{activeProfile.tools.join(" · ")}</div>
          </div>
          <div>
            <div className="text-zinc-500 mb-1">Criterio de aceptación</div>
            <div className="text-zinc-200 leading-relaxed">{activeProfile.acceptanceNote}</div>
          </div>
        </div>
      </div>

      {/* V1 - V7 Results Matrix */}
      <div className="border border-zinc-800 rounded-lg bg-zinc-900/30 overflow-hidden">
        <div className="px-5 py-3.5 border-b border-zinc-800 flex items-center justify-between bg-zinc-900/60">
          <div className="flex items-center gap-2 text-sm font-semibold text-zinc-100">
            <ShieldCheck className="w-4 h-4 text-emerald-400" />
            <span>Resultados de Verificación V1–V7</span>
          </div>
          <div className="text-xs font-mono text-zinc-400 tabular-nums">
            {hasExecuted
              ? `${passedCount}/${verificationResults.length} aprobados · Digest ${verificationDigest.slice(0, 18)}...`
              : "Listo para ejecutar"}
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-zinc-950/60 text-zinc-400 border-b border-zinc-800">
              <tr>
                <th className="text-left px-4 py-2.5 font-medium">Nivel</th>
                <th className="text-left px-4 py-2.5 font-medium">Mecanismo</th>
                <th className="text-left px-4 py-2.5 font-medium">Qué demuestra</th>
                <th className="text-left px-4 py-2.5 font-medium">Resultado real</th>
                <th className="text-right px-4 py-2.5 font-medium">Duración</th>
                <th className="text-right px-4 py-2.5 font-medium">Estado</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-800/70">
              {verificationResults.map((item) => (
                <tr
                  key={item.level}
                  onClick={() =>
                    setSelectedLevel(selectedLevel === item.level ? null : item.level)
                  }
                  className="hover:bg-zinc-900/40 cursor-pointer"
                >
                  <td className="px-4 py-3 font-mono font-semibold text-cyan-300">
                    {item.level}
                  </td>
                  <td className="px-4 py-3 text-zinc-100 font-medium">{item.name}</td>
                  <td className="px-4 py-3 text-zinc-400">{item.demonstrates}</td>
                  <td className="px-4 py-3 font-mono text-zinc-300 max-w-xs truncate">
                    {item.details}
                  </td>
                  <td className="px-4 py-3 text-right font-mono tabular-nums text-zinc-400">
                    {item.durationMs > 0 ? `${item.durationMs} ms` : "—"}
                  </td>
                  <td className="px-4 py-3 text-right whitespace-nowrap">
                    {item.status === "passed" ? (
                      <span className="inline-flex items-center gap-1 text-emerald-400 font-medium">
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>Aprobado</span>
                      </span>
                    ) : item.status === "failed" ? (
                      <span className="inline-flex items-center gap-1 text-red-400 font-medium">
                        <XCircle className="w-3.5 h-3.5" />
                        <span>Fallido</span>
                      </span>
                    ) : item.status === "skipped" ? (
                      <span className="inline-flex items-center gap-1 text-amber-400 font-medium">
                        <MinusCircle className="w-3.5 h-3.5" />
                        <span>Omitido</span>
                      </span>
                    ) : (
                      <span className="text-zinc-500">Pendiente</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {selectedRow && (
          <div className="px-5 py-3 border-t border-zinc-800 bg-zinc-950/70 text-xs space-y-1">
            <div className="font-mono text-cyan-300">
              {selectedRow.level} · {selectedRow.toolUsed} ({selectedRow.mechanism})
            </div>
            <div className="font-mono text-zinc-200 whitespace-pre-wrap break-words">
              {selectedRow.details}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
