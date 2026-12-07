import React, { useState, useRef } from "react";
import JSZip from "jszip";
import {
  WorkspaceFile,
  NotebookCell,
  BenchmarkPoint,
  TerminalEntry,
  NexusWorkbenchConfig,
  LoopStageId,
  ExecutionEnvironment,
  VerificationLevelResult,
  CsgWorkAttestation,
} from "../../types/nexus";
import {
  Play,
  Plus,
  Save,
  Terminal as TerminalIcon,
  FileCode2,
  BookOpen,
  BarChart3,
  Sparkles,
  Download,
  FileArchive,
  AlertCircle,
  Check,
  Cloud,
  Trash2,
  Upload,
} from "lucide-react";
import { useFirebase } from "../../contexts/FirebaseContext";
import {
  saveWorkspaceSnapshotToFirestore,
  loadWorkspaceFilesFromFirestore,
} from "../../services/firebase";
import {
  downloadTextFile,
  downloadJsonFile,
  buildIpynbObject,
  downloadWorkspaceRepositoryZip,
} from "../../utils/repoExport";

interface WorkbenchViewProps {
  config: NexusWorkbenchConfig;
  onUpdateConfig: (next: NexusWorkbenchConfig) => void;
  files: WorkspaceFile[];
  onUpdateFiles: (files: WorkspaceFile[]) => void;
  cells: NotebookCell[];
  onUpdateCells: (cells: NotebookCell[]) => void;
  terminalHistory: TerminalEntry[];
  onAppendTerminal: (entry: TerminalEntry) => void;
  activeStage: LoopStageId;
  onChangeStage: (stage: LoopStageId) => void;
  onMarkMetricsUpdated: (digest: string) => void;
  verificationResults: VerificationLevelResult[];
  attestation: CsgWorkAttestation | null;
  onNavigateToAuto: () => void;
  onNavigateToAuth: () => void;
}

function inferLanguage(filename: string): WorkspaceFile["language"] {
  const lower = filename.toLowerCase();
  if (lower.endsWith(".py")) return "python";
  if (lower.endsWith(".ts") || lower.endsWith(".tsx")) return "typescript";
  if (lower.endsWith(".js") || lower.endsWith(".mjs") || lower.endsWith(".cjs")) return "javascript";
  if (lower.endsWith(".c") || lower.endsWith(".h")) return "c";
  if (lower.endsWith(".cpp") || lower.endsWith(".cc") || lower.endsWith(".hpp")) return "cpp";
  if (lower.endsWith(".json")) return "json";
  if (lower.endsWith(".md")) return "markdown";
  return "text";
}

export const WorkbenchView: React.FC<WorkbenchViewProps> = ({
  config,
  onUpdateConfig,
  files,
  onUpdateFiles,
  cells,
  onUpdateCells,
  terminalHistory,
  onAppendTerminal,
  onChangeStage,
  onMarkMetricsUpdated,
  verificationResults,
  attestation,
  onNavigateToAuto,
  onNavigateToAuth,
}) => {
  const uploadInputRef = useRef<HTMLInputElement | null>(null);
  const [centerPane, setCenterPane] = useState<"notebook" | "files" | "viz">("files");
  const [selectedFileName, setSelectedFileName] = useState<string>(files[0]?.name || "");
  const [newFilename, setNewFilename] = useState("");
  const [showNewFileInput, setShowNewFileInput] = useState(false);

  const [terminalCmd, setTerminalCmd] = useState("ls");
  const [terminalEnv, setTerminalEnv] = useState<ExecutionEnvironment>("localhost");
  const [runningTerminal, setRunningTerminal] = useState(false);
  const [runningCellId, setRunningCellId] = useState<string | null>(null);
  const [savingFiles, setSavingFiles] = useState(false);
  const [cloudBusy, setCloudBusy] = useState(false);
  const [downloadingRepo, setDownloadingRepo] = useState(false);
  const [statusNotice, setStatusNotice] = useState<{ type: "ok" | "error"; text: string } | null>(null);
  const { user, emailVerified } = useFirebase();

  const [loopGoal, setLoopGoal] = useState("");
  const [loopLoading, setLoopLoading] = useState(false);
  const [loopProposal, setLoopProposal] = useState<{
    understanding: string;
    planSteps: string[];
    acceptanceCriteria: string[];
    notebookSnippet: string;
    modelUsed: string;
  } | null>(null);

  const activeFile = files.find((f) => f.name === selectedFileName) || files[0] || null;

  const latestMetrics: BenchmarkPoint[] =
    [...cells].reverse().find((c) => c.metrics && c.metrics.length > 0)?.metrics || [];

  // Dynamic quick commands generated strictly from files currently in workspace
  const dynamicQuickCommands: string[] = [];
  for (const f of files.slice(0, 3)) {
    if (f.language === "python") dynamicQuickCommands.push(`python3 ${f.name}`);
    else if (f.language === "javascript") dynamicQuickCommands.push(`node ${f.name}`);
    else if (f.language === "cpp") dynamicQuickCommands.push(`g++ ${f.name}`);
  }
  dynamicQuickCommands.push("ls");

  const handleSaveFilesToSandbox = async (updatedFiles = files) => {
    setSavingFiles(true);
    setStatusNotice(null);
    try {
      const res = await fetch("/api/workbench/files", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          files: updatedFiles.map((f) => ({ name: f.name, content: f.content })),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Error guardando archivos");

      const hashMap = new Map<string, string>(
        (data.saved || []).map((s: { name: string; sha256: string }) => [s.name, s.sha256])
      );
      onUpdateFiles(
        updatedFiles.map((f) => ({
          ...f,
          sha256: hashMap.get(f.name) || f.sha256,
          updatedAt: new Date().toISOString(),
        }))
      );
      setStatusNotice({ type: "ok", text: `Workspace sincronizado (${data.count} archivos).` });
    } catch (err: any) {
      setStatusNotice({ type: "error", text: err.message || "Error al guardar." });
    } finally {
      setSavingFiles(false);
    }
  };

  const handleCreateFile = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = newFilename.trim().replace(/^\/+/, "");
    if (!cleaned) return;
    if (files.some((f) => f.name === cleaned)) {
      setSelectedFileName(cleaned);
      setShowNewFileInput(false);
      setNewFilename("");
      return;
    }
    const created: WorkspaceFile = {
      name: cleaned,
      language: inferLanguage(cleaned),
      content: "",
      updatedAt: new Date().toISOString(),
    };
    onUpdateFiles([...files, created]);
    setSelectedFileName(created.name);
    setNewFilename("");
    setShowNewFileInput(false);
  };

  const handleDeleteActiveFile = () => {
    if (!activeFile) return;
    const remaining = files.filter((f) => f.name !== activeFile.name);
    onUpdateFiles(remaining);
    setSelectedFileName(remaining[0]?.name || "");
  };

  const handleUploadFiles = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    const added: WorkspaceFile[] = [];
    try {
      for (const file of Array.from(fileList)) {
        if (file.name.toLowerCase().endsWith(".zip")) {
          const zip = await JSZip.loadAsync(file);
          for (const entry of Object.values(zip.files)) {
            if (entry.dir || entry.name.includes("..")) continue;
            const text = await entry.async("string");
            if (text.length > 512_000) continue;
            added.push({
              name: entry.name.replace(/^\/+/, ""),
              language: inferLanguage(entry.name),
              content: text,
              updatedAt: new Date().toISOString(),
            });
          }
        } else if (file.size <= 512_000) {
          added.push({
            name: file.name,
            language: inferLanguage(file.name),
            content: await file.text(),
            updatedAt: new Date().toISOString(),
          });
        }
      }
      if (added.length > 0) {
        const mergedMap = new Map(files.map((f) => [f.name, f]));
        for (const f of added) mergedMap.set(f.name, f);
        const merged = Array.from(mergedMap.values());
        onUpdateFiles(merged);
        setSelectedFileName(added[0].name);
        setStatusNotice({ type: "ok", text: `${added.length} archivo(s) importado(s).` });
      }
    } catch (err: any) {
      setStatusNotice({ type: "error", text: err.message || "Error leyendo archivos." });
    }
  };

  const handleSaveCloudWorkspace = async () => {
    if (!user || !emailVerified) {
      onNavigateToAuth();
      return;
    }
    setCloudBusy(true);
    setStatusNotice(null);
    try {
      const count = await saveWorkspaceSnapshotToFirestore(user.uid, config, files);
      setStatusNotice({
        type: "ok",
        text: `${count} archivos respaldados en Firestore.`,
      });
    } catch (err: any) {
      setStatusNotice({ type: "error", text: err.message || "Error respaldando en Firestore." });
    } finally {
      setCloudBusy(false);
    }
  };

  const handleLoadCloudWorkspace = async () => {
    if (!user) {
      onNavigateToAuth();
      return;
    }
    setCloudBusy(true);
    setStatusNotice(null);
    try {
      const cloudFiles = await loadWorkspaceFilesFromFirestore(user.uid);
      if (cloudFiles.length === 0) {
        setStatusNotice({ type: "error", text: "No hay archivos guardados en Firestore para esta cuenta." });
      } else {
        onUpdateFiles(cloudFiles);
        setSelectedFileName(cloudFiles[0].name);
        setStatusNotice({ type: "ok", text: `${cloudFiles.length} archivos cargados desde Firestore.` });
      }
    } catch (err: any) {
      setStatusNotice({ type: "error", text: err.message || "Error leyendo Firestore." });
    } finally {
      setCloudBusy(false);
    }
  };

  const handleExecuteTerminal = async (cmdOverride?: string) => {
    const cmd = (cmdOverride ?? terminalCmd).trim();
    if (!cmd) return;
    setRunningTerminal(true);
    onChangeStage("Execute");

    try {
      // Ensure active files exist in sandbox before executing
      if (files.length > 0) {
        await fetch("/api/workbench/files", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            files: files.map((f) => ({ name: f.name, content: f.content })),
          }),
        });
      }
      const res = await fetch("/api/workbench/terminal", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ command: cmd, environment: terminalEnv }),
      });
      const data = await res.json();
      onAppendTerminal({
        id: `term-${Date.now()}`,
        command: cmd,
        stdout: data.stdout || [],
        stderr: data.stderr || [],
        exitCode: data.exitCode ?? 0,
        durationMs: data.durationMs ?? 0,
        environment: terminalEnv,
        timestamp: new Date().toLocaleTimeString(),
      });
      onChangeStage(data.exitCode === 0 ? "Observe" : "Repair");
    } catch (err: any) {
      onAppendTerminal({
        id: `term-${Date.now()}`,
        command: cmd,
        stdout: [],
        stderr: [err.message || "Error de conexión con el runner"],
        exitCode: 1,
        durationMs: 0,
        environment: terminalEnv,
        timestamp: new Date().toLocaleTimeString(),
      });
      onChangeStage("Repair");
    } finally {
      setRunningTerminal(false);
    }
  };

  const handleRunCell = async (cellId: string) => {
    const cell = cells.find((c) => c.id === cellId);
    if (!cell || cell.type !== "code" || !cell.source.trim()) return;

    setRunningCellId(cellId);
    setStatusNotice(null);
    onChangeStage("Execute");

    try {
      await fetch("/api/workbench/files", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          files: files.map((f) => ({ name: f.name, content: f.content })),
        }),
      });

      const res = await fetch("/api/workbench/execute-cell", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: cell.source, seed: config.reproducibilitySeed }),
      });
      const data = await res.json();

      if (!res.ok) {
        setStatusNotice({ type: "error", text: data.error || "Celda bloqueada por política." });
        onChangeStage("Repair");
        return;
      }

      onUpdateCells(
        cells.map((c) =>
          c.id === cellId
            ? {
                ...c,
                output: data.stdout || "",
                error: data.stderr || undefined,
                durationMs: data.durationMs,
                executionCount: (c.executionCount || 0) + 1,
                metrics: Array.isArray(data.metrics) ? data.metrics : c.metrics,
              }
            : c
        )
      );

      if (data.exitCode === 0) {
        onChangeStage("Observe");
        onMarkMetricsUpdated(`exec-${Date.now().toString(36)}`);
      } else {
        onChangeStage("Repair");
      }
    } catch (err: any) {
      setStatusNotice({ type: "error", text: err.message || "Fallo al ejecutar celda." });
    } finally {
      setRunningCellId(null);
    }
  };

  const handleAddCell = () => {
    const newCell: NotebookCell = {
      id: `cell-${Date.now()}`,
      type: "code",
      source: "",
    };
    onUpdateCells([...cells, newCell]);
    setCenterPane("notebook");
  };

  const handleProposeWithLlm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!loopGoal.trim()) return;
    setLoopLoading(true);
    setStatusNotice(null);
    onChangeStage("Understand");
    try {
      const lastErr = terminalHistory.slice(-1)[0]?.stderr?.join("\n") || "";
      const res = await fetch("/api/llm/loop-propose", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          goal: loopGoal,
          currentCode: activeFile?.content || "",
          lastError: lastErr,
          domain: config.activeDomain,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Error al consultar LLM Gateway");
      }
      setLoopProposal(data);
      onChangeStage("Plan");
    } catch (err: any) {
      setStatusNotice({ type: "error", text: err.message });
    } finally {
      setLoopLoading(false);
    }
  };

  const handleInsertProposalCell = () => {
    if (!loopProposal?.notebookSnippet) return;
    const newCell: NotebookCell = {
      id: `cell-ai-${Date.now()}`,
      type: "code",
      source: loopProposal.notebookSnippet,
    };
    onUpdateCells([...cells, newCell]);
    setCenterPane("notebook");
    onChangeStage("Implement");
  };

  const handleDownloadRepositoryZip = async () => {
    setDownloadingRepo(true);
    try {
      await downloadWorkspaceRepositoryZip({
        files,
        cells,
        config,
        verificationResults,
        attestation,
      });
    } finally {
      setDownloadingRepo(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header & Repository Download */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-5 border-b border-zinc-800/80">
        <div className="space-y-1">
          <h1 className="text-xl font-semibold tracking-tight text-zinc-50">
            NEXUS Engineering Workbench
          </h1>
          <p className="text-sm text-zinc-400">
            Edita archivos, ejecuta celdas Python en Jupyter, usa la terminal y descarga cualquier documento o el repositorio completo.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-2 text-xs text-zinc-400">
            <span>Seed</span>
            <input
              type="number"
              value={config.reproducibilitySeed}
              onChange={(e) =>
                onUpdateConfig({ ...config, reproducibilitySeed: Number(e.target.value) || 42 })
              }
              className="w-20 bg-zinc-900 border border-zinc-800 rounded-md px-2.5 py-1.5 text-xs font-mono tabular-nums text-zinc-100"
            />
          </label>

          <button
            type="button"
            onClick={handleDownloadRepositoryZip}
            disabled={downloadingRepo}
            className="inline-flex items-center gap-2 px-3.5 py-2 rounded-md bg-zinc-100 hover:bg-white text-zinc-950 text-xs font-semibold transition-colors disabled:opacity-50"
          >
            <FileArchive className="w-3.5 h-3.5" />
            <span>{downloadingRepo ? "Empaquetando..." : "Descargar Repositorio (.zip)"}</span>
          </button>
        </div>
      </div>

      {/* LLM Assistant */}
      <div className="border border-zinc-800 bg-zinc-900/40 rounded-lg p-4 space-y-3">
        <form onSubmit={handleProposeWithLlm} className="flex flex-col sm:flex-row gap-2">
          <input
            type="text"
            value={loopGoal}
            onChange={(e) => setLoopGoal(e.target.value)}
            placeholder="Describe un experimento o script Python para generar una celda ejecutable..."
            className="flex-1 bg-zinc-950 border border-zinc-800 rounded-md px-3 py-2 text-sm text-zinc-100 placeholder:text-zinc-500 focus-visible:outline-2 focus-visible:outline-cyan-500"
          />
          <button
            type="submit"
            disabled={loopLoading || !loopGoal.trim()}
            className="inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-semibold rounded-md bg-cyan-500 hover:bg-cyan-400 text-zinc-950 transition-colors disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span>{loopLoading ? "Planificando..." : "Generar en Notebook"}</span>
          </button>
        </form>

        {statusNotice && (
          <div
            className={`px-3 py-2 rounded-md border text-xs flex items-center gap-2 ${
              statusNotice.type === "error"
                ? "bg-red-950/30 border-red-800/60 text-red-300"
                : "bg-emerald-950/30 border-emerald-800/60 text-emerald-300"
            }`}
          >
            {statusNotice.type === "error" ? (
              <AlertCircle className="w-4 h-4 shrink-0" />
            ) : (
              <Check className="w-4 h-4 shrink-0" />
            )}
            <span>{statusNotice.text}</span>
          </div>
        )}

        {loopProposal && (
          <div className="pt-3 border-t border-zinc-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
            <div className="space-y-1">
              <div className="text-zinc-200 font-medium">{loopProposal.understanding}</div>
              <div className="text-zinc-400">
                {loopProposal.planSteps.join(" · ")}
              </div>
            </div>
            <button
              type="button"
              onClick={handleInsertProposalCell}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-zinc-100 hover:bg-white text-zinc-950 font-semibold text-xs transition-colors shrink-0"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Insertar en Notebook</span>
            </button>
          </div>
        )}
      </div>

      {/* Main Split: Workspace (7 cols) + Terminal (5 cols) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div className="lg:col-span-7 border border-zinc-800 rounded-lg bg-zinc-900/30 overflow-hidden">
          <div className="px-4 py-2.5 border-b border-zinc-800 flex flex-wrap items-center justify-between gap-2 bg-zinc-900/60">
            <div className="flex items-center gap-1 p-1 bg-zinc-950 rounded-md border border-zinc-800">
              <button
                type="button"
                onClick={() => setCenterPane("files")}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-sm transition-colors whitespace-nowrap ${
                  centerPane === "files"
                    ? "bg-zinc-800 text-zinc-50"
                    : "text-zinc-400 hover:text-zinc-200"
                }`}
              >
                <FileCode2 className="w-3.5 h-3.5" />
                <span>Archivos ({files.length})</span>
              </button>
              <button
                type="button"
                onClick={() => setCenterPane("notebook")}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-sm transition-colors whitespace-nowrap ${
                  centerPane === "notebook"
                    ? "bg-zinc-800 text-zinc-50"
                    : "text-zinc-400 hover:text-zinc-200"
                }`}
              >
                <BookOpen className="w-3.5 h-3.5" />
                <span>Jupyter Notebook</span>
              </button>
              {latestMetrics.length > 0 && (
                <button
                  type="button"
                  onClick={() => setCenterPane("viz")}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-sm transition-colors whitespace-nowrap ${
                    centerPane === "viz"
                      ? "bg-zinc-800 text-zinc-50"
                      : "text-zinc-400 hover:text-zinc-200"
                  }`}
                >
                  <BarChart3 className="w-3.5 h-3.5" />
                  <span>Métricas</span>
                </button>
              )}
            </div>

            {centerPane === "notebook" && (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleAddCell}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-md border border-zinc-700 text-zinc-200 hover:bg-zinc-800 transition-colors"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Celda</span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    downloadJsonFile(
                      `${config.activeDomain.toLowerCase()}_seed_${config.reproducibilitySeed}.ipynb`,
                      buildIpynbObject(cells, config.reproducibilitySeed, config.activeDomain)
                    )
                  }
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-md border border-zinc-700 text-zinc-200 hover:bg-zinc-800 transition-colors"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Descargar .ipynb</span>
                </button>
              </div>
            )}
          </div>

          {/* Files Pane */}
          {centerPane === "files" && (
            <div className="p-4 space-y-3">
              <input
                ref={uploadInputRef}
                type="file"
                multiple
                onChange={(e) => handleUploadFiles(e.target.files)}
                className="hidden"
              />

              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setShowNewFileInput((v) => !v)}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-zinc-700 text-xs text-zinc-200 hover:bg-zinc-800"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Nuevo</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => uploadInputRef.current?.click()}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-zinc-700 text-xs text-zinc-200 hover:bg-zinc-800"
                  >
                    <Upload className="w-3.5 h-3.5" />
                    <span>Subir</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleLoadCloudWorkspace}
                    disabled={cloudBusy}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-zinc-700 text-xs text-zinc-200 hover:bg-zinc-800 disabled:opacity-50"
                  >
                    <Cloud className="w-3.5 h-3.5 text-cyan-400" />
                    <span>Cargar Cloud</span>
                  </button>
                </div>

                {activeFile && (
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => downloadTextFile(activeFile.name, activeFile.content)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-zinc-700 text-xs text-zinc-200 hover:bg-zinc-800"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>Descargar archivo</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleSaveCloudWorkspace}
                      disabled={cloudBusy}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-zinc-700 text-xs text-zinc-200 hover:bg-zinc-800 disabled:opacity-50"
                    >
                      <Cloud className="w-3.5 h-3.5 text-emerald-400" />
                      <span>Guardar Cloud</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleSaveFilesToSandbox(files)}
                      disabled={savingFiles}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-zinc-100 hover:bg-white text-zinc-950 text-xs font-semibold transition-colors disabled:opacity-50"
                    >
                      <Save className="w-3.5 h-3.5" />
                      <span>{savingFiles ? "Guardando..." : "Guardar"}</span>
                    </button>
                  </div>
                )}
              </div>

              {showNewFileInput && (
                <form onSubmit={handleCreateFile} className="flex gap-2 text-xs">
                  <input
                    type="text"
                    value={newFilename}
                    onChange={(e) => setNewFilename(e.target.value)}
                    placeholder="Nombre del archivo (ej. script.py, app.ts)..."
                    className="flex-1 bg-zinc-950 border border-zinc-800 rounded-md px-3 py-1.5 font-mono text-zinc-100"
                  />
                  <button
                    type="submit"
                    className="px-3 py-1.5 rounded-md bg-emerald-500 hover:bg-emerald-400 text-zinc-950 font-semibold"
                  >
                    Crear
                  </button>
                </form>
              )}

              {files.length === 0 ? (
                <div className="p-8 border border-dashed border-zinc-800 rounded-md text-center space-y-3 text-xs">
                  <p className="text-zinc-400">
                    No hay archivos en el workspace todavía. Crea uno nuevo, sube un archivo/.zip o genera una solución en Trabajo Automático.
                  </p>
                  <div className="flex flex-wrap justify-center gap-2">
                    <button
                      type="button"
                      onClick={() => setShowNewFileInput(true)}
                      className="px-3 py-1.5 rounded-md bg-zinc-100 hover:bg-white text-zinc-950 font-semibold"
                    >
                      Crear archivo
                    </button>
                    <button
                      type="button"
                      onClick={onNavigateToAuto}
                      className="px-3 py-1.5 rounded-md border border-zinc-700 text-zinc-200 hover:bg-zinc-800"
                    >
                      Ir a Trabajo Automático
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {files.map((f) => (
                      <button
                        key={f.name}
                        type="button"
                        onClick={() => setSelectedFileName(f.name)}
                        className={`px-3 py-1.5 rounded-md text-xs font-mono border transition-colors ${
                          f.name === activeFile?.name
                            ? "bg-zinc-800 border-zinc-600 text-zinc-50"
                            : "bg-zinc-950 border-zinc-800 text-zinc-400 hover:text-zinc-200"
                        }`}
                      >
                        {f.name}
                      </button>
                    ))}
                  </div>

                  {activeFile && (
                    <>
                      <textarea
                        value={activeFile.content}
                        onChange={(e) =>
                          onUpdateFiles(
                            files.map((f) =>
                              f.name === activeFile.name ? { ...f, content: e.target.value } : f
                            )
                          )
                        }
                        rows={17}
                        placeholder="Contenido del archivo..."
                        className="w-full rounded-md border border-zinc-800 bg-zinc-950 p-3 text-xs font-mono text-zinc-200 leading-relaxed focus-visible:outline-2 focus-visible:outline-cyan-500"
                      />

                      <div className="flex items-center justify-between text-xs font-mono text-zinc-500">
                        <span>Lenguaje: {activeFile.language}</span>
                        <div className="flex items-center gap-3">
                          {activeFile.sha256 && (
                            <span className="truncate max-w-xs tabular-nums">
                              {activeFile.sha256.slice(0, 22)}...
                            </span>
                          )}
                          <button
                            type="button"
                            onClick={handleDeleteActiveFile}
                            className="inline-flex items-center gap-1 text-zinc-400 hover:text-red-400"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            <span>Eliminar</span>
                          </button>
                        </div>
                      </div>
                    </>
                  )}
                </>
              )}
            </div>
          )}

          {/* Notebook Pane */}
          {centerPane === "notebook" && (
            <div className="divide-y divide-zinc-800/80">
              {cells.map((cell, index) => (
                <div key={cell.id} className="p-4 space-y-2.5">
                  <div className="flex items-center justify-between text-xs font-mono text-zinc-400">
                    <span>
                      {cell.type === "markdown"
                        ? `Markdown · Celda ${index + 1}`
                        : `Python 3.11 · In [${cell.executionCount ?? " "}]`}
                    </span>
                    <div className="flex items-center gap-3">
                      {cell.durationMs !== undefined && (
                        <span className="tabular-nums text-zinc-400">{cell.durationMs} ms</span>
                      )}
                      {cell.type === "code" && (
                        <button
                          type="button"
                          onClick={() => handleRunCell(cell.id)}
                          disabled={runningCellId === cell.id || !cell.source.trim()}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-emerald-500 hover:bg-emerald-400 text-zinc-950 font-semibold text-xs transition-colors disabled:opacity-50"
                        >
                          <Play className="w-3 h-3 fill-current" />
                          <span>{runningCellId === cell.id ? "Ejecutando..." : "Ejecutar"}</span>
                        </button>
                      )}
                    </div>
                  </div>

                  <textarea
                    value={cell.source}
                    onChange={(e) =>
                      onUpdateCells(
                        cells.map((c) => (c.id === cell.id ? { ...c, source: e.target.value } : c))
                      )
                    }
                    placeholder="Escribe código Python para ejecutar en el servidor..."
                    rows={cell.type === "markdown" ? 2 : Math.min(14, Math.max(4, cell.source.split("\n").length))}
                    className={`w-full rounded-md border border-zinc-800 bg-zinc-950 p-3 text-xs leading-relaxed focus-visible:outline-2 focus-visible:outline-cyan-500 ${
                      cell.type === "code" ? "font-mono text-emerald-300" : "text-zinc-200"
                    }`}
                  />

                  {cell.output && (
                    <pre className="bg-zinc-950 border border-zinc-800/80 rounded-md p-3 text-xs font-mono text-zinc-300 overflow-x-auto tabular-nums">
                      {cell.output}
                    </pre>
                  )}

                  {cell.error && (
                    <pre className="bg-red-950/20 border border-red-900/50 rounded-md p-3 text-xs font-mono text-red-300 overflow-x-auto">
                      {cell.error}
                    </pre>
                  )}
                </div>
              ))}
            </div>
          )}

          {/* Visualization Pane */}
          {centerPane === "viz" && latestMetrics.length > 0 && (
            <div className="p-5 space-y-6">
              <div className="border border-zinc-800 rounded-md bg-zinc-950 p-4">
                <svg viewBox="0 0 560 180" className="w-full h-44" role="img" aria-label="Gráfica de métricas">
                  {latestMetrics.map((pt, i) => {
                    const maxW = Math.max(...latestMetrics.map((m) => m.exactWeight), 1);
                    const xBase = 55 + i * 125;
                    const exactH = (pt.exactWeight / maxW) * 115;
                    const greedyH = (pt.greedyWeight / maxW) * 115;
                    return (
                      <g key={pt.label}>
                        <rect x={xBase} y={140 - exactH} width={34} height={exactH} rx={3} fill="#22d3ee" />
                        <rect x={xBase + 40} y={140 - greedyH} width={34} height={greedyH} rx={3} fill="#f59e0b" />
                        <text x={xBase + 37} y={162} textAnchor="middle" className="fill-zinc-400 text-[11px] font-mono">
                          {pt.label}
                        </text>
                      </g>
                    );
                  })}
                  <line x1="30" y1="140" x2="540" y2="140" stroke="#27272a" strokeWidth="1" />
                </svg>
              </div>
            </div>
          )}
        </div>

        {/* Right: Controlled Terminal */}
        <div className="lg:col-span-5 border border-zinc-800 rounded-lg bg-zinc-900/30 overflow-hidden">
          <div className="px-4 py-2.5 border-b border-zinc-800 flex items-center justify-between gap-2 bg-zinc-900/60">
            <div className="flex items-center gap-2 text-xs font-semibold text-zinc-200">
              <TerminalIcon className="w-4 h-4 text-emerald-400" />
              <span>Terminal</span>
            </div>

            <select
              value={terminalEnv}
              onChange={(e) => setTerminalEnv(e.target.value as ExecutionEnvironment)}
              aria-label="Entorno de terminal"
              className="bg-zinc-950 border border-zinc-800 rounded-md px-2 py-1 text-xs font-mono text-zinc-300"
            >
              <option value="localhost">Localhost</option>
              <option value="render">Render Worker</option>
            </select>
          </div>

          <div className="p-4 space-y-3">
            <div className="flex flex-wrap gap-1.5">
              {dynamicQuickCommands.map((cmd) => (
                <button
                  key={cmd}
                  type="button"
                  onClick={() => {
                    setTerminalCmd(cmd);
                    handleExecuteTerminal(cmd);
                  }}
                  className="px-2 py-1 rounded-sm bg-zinc-950 hover:bg-zinc-800 border border-zinc-800 text-[11px] font-mono text-zinc-300 transition-colors"
                >
                  {cmd}
                </button>
              ))}
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                handleExecuteTerminal();
              }}
              className="flex gap-2"
            >
              <input
                type="text"
                value={terminalCmd}
                onChange={(e) => setTerminalCmd(e.target.value)}
                placeholder="Comando (ej. python3 script.py, ls)..."
                className="flex-1 bg-zinc-950 border border-zinc-800 rounded-md px-3 py-2 text-xs font-mono text-zinc-100"
              />
              <button
                type="submit"
                disabled={runningTerminal}
                className="px-3.5 py-2 rounded-md bg-zinc-100 hover:bg-white text-zinc-950 text-xs font-semibold transition-colors disabled:opacity-50 whitespace-nowrap"
              >
                {runningTerminal ? "..." : "Ejecutar"}
              </button>
            </form>

            <div className="bg-zinc-950 border border-zinc-800 rounded-md p-3 h-[380px] overflow-y-auto font-mono text-xs space-y-3 select-text">
              {terminalHistory.length === 0 ? (
                <div className="text-zinc-500">
                  Terminal lista. Ejecuta scripts Python, Node o comandos permitidos sobre tus archivos.
                </div>
              ) : (
                terminalHistory.map((entry) => (
                  <div key={entry.id} className="space-y-1 pb-2 border-b border-zinc-900 last:border-none">
                    <div className="flex items-center justify-between text-[11px] text-zinc-500 tabular-nums">
                      <span className="text-cyan-400 font-medium">$ {entry.command}</span>
                      <span>
                        {entry.environment} · exit {entry.exitCode} · {entry.durationMs}ms
                      </span>
                    </div>
                    {entry.stdout.map((line, i) => (
                      <div key={i} className="text-zinc-300 whitespace-pre-wrap break-words">
                        {line}
                      </div>
                    ))}
                    {entry.stderr.map((line, i) => (
                      <div key={i} className="text-red-400 whitespace-pre-wrap break-words">
                        {line}
                      </div>
                    ))}
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
