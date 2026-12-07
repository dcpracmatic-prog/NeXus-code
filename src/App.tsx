import React, { useState, useEffect } from "react";
import { TopNavHeader } from "./components/TopNavHeader";
import { AutoWorkView } from "./components/views/AutoWorkView";
import { WorkbenchView } from "./components/views/WorkbenchView";
import { ConnectorsView } from "./components/views/ConnectorsView";
import { FabricHubView } from "./components/views/FabricHubView";
import { AuditView } from "./components/views/AuditView";
import { AuthView } from "./components/views/AuthView";
import { useFirebase } from "./contexts/FirebaseContext";
import { syncUserProfileToFirestore } from "./services/firebase";
import {
  NexusNavTab,
  NexusWorkbenchConfig,
  WorkspaceFile,
  NotebookCell,
  VerificationLevelResult,
  CsgWorkAttestation,
  TerminalEntry,
  LoopStageId,
} from "./types/nexus";
import {
  DEFAULT_CONFIG,
  DEFAULT_WORKSPACE_FILES,
  DEFAULT_NOTEBOOK_CELLS,
} from "./data/nexusArchitecture";

const INITIAL_VERIFICATION_ROWS: VerificationLevelResult[] = [
  {
    level: "V1",
    name: "Lint, sintaxis y seguridad",
    mechanism: "Compiladores por lenguaje + escaneo de seguridad",
    demonstrates: "Sintaxis válida y ausencia de claves expuestas o ejecución insegura.",
    status: "pending",
    toolUsed: "Multi-Lang Syntax + Security Scan",
    details: "Pendiente de ejecución",
    durationMs: 0,
  },
  {
    level: "V2",
    name: "Type checking",
    mechanism: "tsc --noEmit / GCC -Wall -Wextra / Firmas Python",
    demonstrates: "Compatibilidad de tipos en los archivos activos.",
    status: "pending",
    toolUsed: "Type Checker",
    details: "Pendiente de ejecución",
    durationMs: 0,
  },
  {
    level: "V3",
    name: "Unit tests",
    mechanism: "Descubrimiento y ejecución real multi-lenguaje",
    demonstrates: "Comportamiento esperado en casos definidos.",
    status: "pending",
    toolUsed: "Multi-Lang Test Runner",
    details: "Pendiente de ejecución",
    durationMs: 0,
  },
  {
    level: "V4",
    name: "Estrés multi-semilla",
    mechanism: "Ejecución bajo semillas perturbadas",
    demonstrates: "Estabilidad ante distinta parametrización.",
    status: "pending",
    toolUsed: "Multi-Seed Stress Runner",
    details: "Pendiente de ejecución",
    durationMs: 0,
  },
  {
    level: "V5",
    name: "Integridad de dependencias",
    mechanism: "Resolución de imports locales y estructura",
    demonstrates: "Referencias locales consistentes en el workspace.",
    status: "pending",
    toolUsed: "Dependency Graph Verifier",
    details: "Pendiente de ejecución",
    durationMs: 0,
  },
  {
    level: "V6",
    name: "Control anti-trampa y política",
    mechanism: "Verificación de aserciones reales + compuerta segura",
    demonstrates: "Reglas de seguridad y aserciones efectivas activas.",
    status: "pending",
    toolUsed: "Anti-Tamper & Assertion Guard",
    details: "Pendiente de ejecución",
    durationMs: 0,
  },
  {
    level: "V7",
    name: "Reproducibility",
    mechanism: "Doble corrida determinista con seed fijada",
    demonstrates: "Posibilidad exacta de repetir los resultados.",
    status: "pending",
    toolUsed: "Seed Replay Hash Check",
    details: "Pendiente de ejecución",
    durationMs: 0,
  },
];

export default function App() {
  const [activeTab, setActiveTab] = useState<NexusNavTab>("auto");

  const [config, setConfig] = useState<NexusWorkbenchConfig>(() => {
    try {
      const saved = localStorage.getItem("nexus_arch_config_v4");
      return saved ? JSON.parse(saved) : DEFAULT_CONFIG;
    } catch {
      return DEFAULT_CONFIG;
    }
  });

  const [files, setFiles] = useState<WorkspaceFile[]>(() => {
    try {
      const saved = localStorage.getItem("nexus_arch_files_v4");
      return saved ? JSON.parse(saved) : DEFAULT_WORKSPACE_FILES;
    } catch {
      return DEFAULT_WORKSPACE_FILES;
    }
  });

  const [cells, setCells] = useState<NotebookCell[]>(() => {
    try {
      const saved = localStorage.getItem("nexus_arch_cells_v4");
      return saved ? JSON.parse(saved) : DEFAULT_NOTEBOOK_CELLS;
    } catch {
      return DEFAULT_NOTEBOOK_CELLS;
    }
  });

  const [terminalHistory, setTerminalHistory] = useState<TerminalEntry[]>([]);
  const [activeStage, setActiveStage] = useState<LoopStageId>("Implement");
  const [verificationResults, setVerificationResults] = useState<VerificationLevelResult[]>(
    INITIAL_VERIFICATION_ROWS
  );
  const [verificationDigest, setVerificationDigest] = useState("");
  const [executionDigest, setExecutionDigest] = useState("");
  const [attestation, setAttestation] = useState<CsgWorkAttestation | null>(null);
  const [importedAutoFile, setImportedAutoFile] = useState<WorkspaceFile | null>(null);
  const { user, authReady } = useFirebase();

  useEffect(() => {
    if (authReady && user) {
      syncUserProfileToFirestore(user, config).catch((err) => {
        console.error("Sync user profile error:", err);
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authReady, user?.uid, user?.emailVerified]);

  useEffect(() => {
    localStorage.setItem("nexus_arch_config_v4", JSON.stringify(config));
  }, [config]);

  useEffect(() => {
    localStorage.setItem("nexus_arch_files_v4", JSON.stringify(files));
  }, [files]);

  useEffect(() => {
    localStorage.setItem("nexus_arch_cells_v4", JSON.stringify(cells));
  }, [cells]);

  const handleSyncBuiltFilesToWorkspace = (builtFiles: WorkspaceFile[]) => {
    setFiles((prev) => {
      const byName = new Map(prev.map((f) => [f.name, f]));
      for (const bf of builtFiles) {
        byName.set(bf.name, bf);
      }
      return Array.from(byName.values());
    });
  };

  const handleVerificationComplete = (
    results: VerificationLevelResult[],
    digest: string
  ) => {
    setVerificationResults(results);
    setVerificationDigest(digest);
    const allOk = results.every((r) => r.status === "passed");
    setActiveStage(allOk ? "Attest" : "Repair");
  };

  const handleUpdateAttestation = (att: CsgWorkAttestation) => {
    setAttestation(att);
    setActiveStage("Promote");
  };

  const handleResetWorkspace = () => {
    localStorage.removeItem("nexus_arch_config_v4");
    localStorage.removeItem("nexus_arch_files_v4");
    localStorage.removeItem("nexus_arch_cells_v4");
    setConfig(DEFAULT_CONFIG);
    setFiles(DEFAULT_WORKSPACE_FILES);
    setCells(DEFAULT_NOTEBOOK_CELLS);
    setTerminalHistory([]);
    setVerificationResults(INITIAL_VERIFICATION_ROWS);
    setVerificationDigest("");
    setExecutionDigest("");
    setAttestation(null);
    setActiveStage("Implement");
  };

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100 flex flex-col selection:bg-cyan-500/30 selection:text-cyan-200">
      <TopNavHeader activeTab={activeTab} onSelectTab={setActiveTab} />

      <main className="flex-1 max-w-7xl w-full mx-auto px-6 py-8">
        {activeTab === "auto" && (
          <AutoWorkView
            seed={config.reproducibilitySeed}
            importedDocFile={importedAutoFile}
            onClearImportedDoc={() => setImportedAutoFile(null)}
            onSyncBuiltFilesToWorkspace={handleSyncBuiltFilesToWorkspace}
            onNavigateToWorkbench={() => setActiveTab("workbench")}
            onNavigateToAuth={() => setActiveTab("auth")}
          />
        )}

        {activeTab === "workbench" && (
          <WorkbenchView
            config={config}
            onUpdateConfig={setConfig}
            files={files}
            onUpdateFiles={setFiles}
            cells={cells}
            onUpdateCells={setCells}
            terminalHistory={terminalHistory}
            onAppendTerminal={(entry) => setTerminalHistory((prev) => [...prev, entry])}
            activeStage={activeStage}
            onChangeStage={setActiveStage}
            onMarkMetricsUpdated={(digest) => setExecutionDigest(digest)}
            verificationResults={verificationResults}
            attestation={attestation}
            onNavigateToAuto={() => setActiveTab("auto")}
            onNavigateToAuth={() => setActiveTab("auth")}
          />
        )}

        {activeTab === "connectors" && (
          <ConnectorsView
            onSendFilesToWorkbench={handleSyncBuiltFilesToWorkspace}
            onNavigateToWorkbench={() => setActiveTab("workbench")}
            onImportDocToAuto={(docFile) => {
              setImportedAutoFile(docFile);
              setActiveTab("auto");
            }}
          />
        )}

        {activeTab === "fabric" && (
          <FabricHubView
            config={config}
            onUpdateConfig={setConfig}
            selectedCodeSnippet={files[0]?.content || ""}
          />
        )}

        {activeTab === "audit" && (
          <AuditView
            config={config}
            onUpdateConfig={setConfig}
            files={files}
            verificationResults={verificationResults}
            verificationDigest={verificationDigest}
            executionDigest={executionDigest}
            onVerificationComplete={handleVerificationComplete}
            attestation={attestation}
            onUpdateAttestation={handleUpdateAttestation}
            onPromoteComplete={() => {}}
            onNavigateToAuth={() => setActiveTab("auth")}
          />
        )}

        {activeTab === "auth" && (
          <AuthView
            config={config}
            onUpdateConfig={setConfig}
            files={files}
            cells={cells}
            verificationResults={verificationResults}
            attestation={attestation}
            onResetWorkspace={handleResetWorkspace}
          />
        )}
      </main>

      <footer className="border-t border-zinc-900 py-4 text-xs text-zinc-500">
        <div className="max-w-7xl mx-auto px-6 flex flex-col sm:flex-row items-center justify-between gap-2">
          <span>NEXUS · Ingeniería Computacional Distribuida y Verificable</span>
          <span>Trabajo Automático · Workbench · Execution Fabric · Auditoría</span>
        </div>
      </footer>
    </div>
  );
}
