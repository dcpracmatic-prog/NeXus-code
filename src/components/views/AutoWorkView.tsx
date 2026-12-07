import React, { useState, useRef, useEffect } from "react";
import JSZip from "jszip";
import {
  AutoBuildLanguage,
  AutoBuildAuditLogEntry,
  AutoBuildSessionResult,
  WorkspaceFile,
} from "../../types/nexus";
import {
  getAccessToken,
  googleSignIn,
  createGoogleDoc,
} from "../../services/googleWorkspace";
import {
  Upload,
  Play,
  Plus,
  Trash2,
  CheckCircle2,
  XCircle,
  Download,
  AlertCircle,
  ArrowRight,
  FileArchive,
  PackageCheck,
  FileText,
  Cloud,
} from "lucide-react";
import { useFirebase } from "../../contexts/FirebaseContext";
import {
  saveAutoBuildToFirestore,
  listUserAutoBuilds,
  deleteAutoBuildFromFirestore,
  PersistedAutoBuildDoc,
} from "../../services/firebase";
import { downloadTextFile, downloadJsonFile } from "../../utils/repoExport";

interface AutoWorkViewProps {
  seed: number;
  importedDocFile?: WorkspaceFile | null;
  onClearImportedDoc?: () => void;
  onSyncBuiltFilesToWorkspace: (files: WorkspaceFile[]) => void;
  onNavigateToWorkbench: () => void;
  onNavigateToAuth: () => void;
}

const BINARY_EXTS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".ico",
  ".pdf",
  ".exe",
  ".dll",
  ".so",
  ".dylib",
  ".wasm",
  ".pyc",
  ".class",
  ".o",
  ".a",
  ".zip",
  ".tar",
  ".gz",
]);

function inferWorkspaceLanguage(filename: string): WorkspaceFile["language"] {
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

function isSafeArchiveEntry(entryName: string): boolean {
  if (!entryName || entryName.includes("\0") || entryName.includes("\\") || entryName.startsWith("/")) {
    return false;
  }
  const parts = entryName.split("/").filter(Boolean);
  if (parts.length === 0) return false;
  if (parts.some((p) => p === "." || p === ".." || p === "__MACOSX" || p === "node_modules" || p === ".git")) {
    return false;
  }
  const lower = entryName.toLowerCase();
  for (const ext of BINARY_EXTS) {
    if (lower.endsWith(ext)) return false;
  }
  return true;
}

function extractManifestDeps(files: WorkspaceFile[]): { npm: string[]; pip: string[] } {
  const npm = new Set<string>();
  const pip = new Set<string>();

  for (const f of files) {
    const base = f.name.split("/").pop()?.toLowerCase() || "";
    if (base === "package.json") {
      try {
        const parsed = JSON.parse(f.content);
        for (const dep of Object.keys(parsed.dependencies || {})) npm.add(dep);
        for (const dep of Object.keys(parsed.devDependencies || {})) npm.add(dep);
      } catch {
        // Ignore malformed package.json
      }
    } else if (base === "requirements.txt") {
      for (const rawLine of f.content.split("\n")) {
        const line = rawLine.split("#")[0].trim();
        if (!line || line.startsWith("-")) continue;
        const pkgName = line.split(/[=<>!~[\s]/)[0].trim();
        if (pkgName) pip.add(pkgName);
      }
    }
  }

  return { npm: Array.from(npm), pip: Array.from(pip) };
}

export const AutoWorkView: React.FC<AutoWorkViewProps> = ({
  seed,
  importedDocFile,
  onClearImportedDoc,
  onSyncBuiltFilesToWorkspace,
  onNavigateToWorkbench,
  onNavigateToAuth,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [projectFiles, setProjectFiles] = useState<WorkspaceFile[]>([]);
  const [archiveLabel, setArchiveLabel] = useState<string>("");
  const [savingToGdoc, setSavingToGdoc] = useState(false);
  const [gdocNotice, setGdocNotice] = useState<string | null>(null);

  const [goal, setGoal] = useState<string>("");
  const [targetLanguage, setTargetLanguage] = useState<AutoBuildLanguage>("multi");
  const [declarations, setDeclarations] = useState<string[]>([]);
  const [newDeclaration, setNewDeclaration] = useState<string>("");
  const [constraints, setConstraints] = useState<string>("");
  const [acceptanceCriteria, setAcceptanceCriteria] = useState<string>("");

  const [running, setRunning] = useState(false);
  const [currentPhaseLabel, setCurrentPhaseLabel] = useState<string>("");
  const [liveAuditLog, setLiveAuditLog] = useState<AutoBuildAuditLogEntry[]>([]);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [result, setResult] = useState<AutoBuildSessionResult | null>(null);
  const [inspectTab, setInspectTab] = useState<"declarations" | "code" | "tests" | "stdout" | "report">("declarations");
  const [syncedNotice, setSyncedNotice] = useState(false);
  const [savingToCloud, setSavingToCloud] = useState(false);
  const [savedBuilds, setSavedBuilds] = useState<PersistedAutoBuildDoc[]>([]);
  const [loadingCloudBuilds, setLoadingCloudBuilds] = useState(false);
  const { user, authReady, emailVerified } = useFirebase();

  useEffect(() => {
    if (importedDocFile) {
      setProjectFiles([importedDocFile]);
      setArchiveLabel(`Google Docs: ${importedDocFile.name}`);
      setGoal(
        `Implementar, probar y auditar los requisitos definidos en "${importedDocFile.name}".`
      );
      if (onClearImportedDoc) onClearImportedDoc();
    }
  }, [importedDocFile, onClearImportedDoc]);

  const refreshCloudBuilds = async (uid: string) => {
    setLoadingCloudBuilds(true);
    try {
      const items = await listUserAutoBuilds(uid);
      setSavedBuilds(items);
    } catch (err: any) {
      console.error("Error cargando historial Firestore:", err);
    } finally {
      setLoadingCloudBuilds(false);
    }
  };

  useEffect(() => {
    if (authReady && user) {
      refreshCloudBuilds(user.uid);
    } else if (authReady && !user) {
      setSavedBuilds([]);
    }
  }, [authReady, user]);

  const cancelRef = useRef(false);

  const handleFilesSelected = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    setErrorMsg(null);

    const extracted: WorkspaceFile[] = [];
    const labels: string[] = [];

    try {
      for (const file of Array.from(fileList)) {
        if (file.name.toLowerCase().endsWith(".zip")) {
          labels.push(file.name);
          const zip = await JSZip.loadAsync(file);
          const entries = Object.values(zip.files).filter((entry) => !entry.dir && isSafeArchiveEntry(entry.name));

          for (const entry of entries.slice(0, 30)) {
            const text = await entry.async("string");
            if (text.length > 512_000) continue;
            extracted.push({
              name: entry.name.replace(/^\/+/, ""),
              language: inferWorkspaceLanguage(entry.name),
              content: text,
              updatedAt: new Date().toISOString(),
            });
          }
        } else {
          if (file.size > 512_000) continue;
          const text = await file.text();
          labels.push(file.name);
          extracted.push({
            name: file.name,
            language: inferWorkspaceLanguage(file.name),
            content: text,
            updatedAt: new Date().toISOString(),
          });
        }
      }

      if (extracted.length === 0) {
        setErrorMsg("No se encontraron archivos de texto o código fuente válidos.");
        return;
      }

      setProjectFiles(extracted);
      setArchiveLabel(labels.join(", "));
    } catch (err: any) {
      setErrorMsg(err.message || "No se pudo leer el archivo o paquete .zip.");
    }
  };

  const handleClearFiles = () => {
    setProjectFiles([]);
    setArchiveLabel("");
    if (fileInputRef.current) {
      fileInputRef.current.value = "";
    }
  };

  const handleAddDeclaration = () => {
    const trimmed = newDeclaration.trim();
    if (!trimmed) return;
    setDeclarations((prev) => [...prev, trimmed]);
    setNewDeclaration("");
  };

  const appendLog = (entry: AutoBuildAuditLogEntry) => {
    setLiveAuditLog((prev) => [...prev, entry]);
  };

  const detectedManifestDeps = extractManifestDeps(projectFiles);
  const detectedLanguages = Array.from(new Set(projectFiles.map((f) => f.language)));

  const handleRunAutonomousBuild = async () => {
    const activeDeclarations = declarations.map((d) => d.trim()).filter(Boolean);
    if (!goal.trim() && projectFiles.length === 0) {
      setErrorMsg("Describe qué deseas construir o sube archivos / paquete .zip.");
      return;
    }

    cancelRef.current = false;
    setRunning(true);
    setErrorMsg(null);
    setResult(null);
    setSyncedNotice(false);
    setLiveAuditLog([]);

    const localLogs: AutoBuildAuditLogEntry[] = [];
    const pushLog = (entry: AutoBuildAuditLogEntry) => {
      localLogs.push(entry);
      appendLog(entry);
    };

    try {
      setCurrentPhaseLabel("Analizando proyecto y sintetizando código...");
      const synthRes = await fetch("/api/autobuild/synthesize", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          goal,
          targetLanguage,
          declarations: activeDeclarations,
          constraints,
          acceptanceCriteria,
          projectFiles: projectFiles.map((f) => ({ name: f.name, content: f.content })),
          uploadedFileName: projectFiles[0]?.name || "",
          uploadedFileContent: projectFiles[0]?.content || "",
          seed,
        }),
      });
      const synthData = await synthRes.json();
      if (!synthRes.ok) {
        throw new Error(synthData.error || "Error al sintetizar la solución.");
      }

      const rawLang = String(synthData.resolvedLanguage || "").toLowerCase();
      const resolvedLang: Exclude<AutoBuildLanguage, "multi"> =
        rawLang === "python" || rawLang === "node" || rawLang === "typescript" || rawLang === "c" || rawLang === "cpp"
          ? rawLang
          : targetLanguage === "multi"
          ? "node"
          : targetLanguage;

      let currentSolutionCode: string = synthData.solutionCode;
      let currentTestCode: string = synthData.testCode;
      const additionalFiles: Array<{ name: string; content: string }> = Array.isArray(synthData.additionalFiles)
        ? synthData.additionalFiles
        : [];

      const defaultSolName: Record<Exclude<AutoBuildLanguage, "multi">, string> = {
        python: "auto_solution.py",
        node: "auto_solution.mjs",
        typescript: "auto_solution.ts",
        c: "auto_solution.c",
        cpp: "auto_solution.cpp",
      };
      const defaultTstName: Record<Exclude<AutoBuildLanguage, "multi">, string> = {
        python: "test_auto_solution.py",
        node: "test_auto_solution.mjs",
        typescript: "test_auto_solution.ts",
        c: "test_auto_solution.c",
        cpp: "test_auto_solution.cpp",
      };

      const solutionFilename: string = synthData.solutionFilename || defaultSolName[resolvedLang];
      const testFilename: string = synthData.testFilename || defaultTstName[resolvedLang];

      pushLog({
        id: `log-${Date.now()}-synth`,
        iteration: 1,
        phase: "Synthesize",
        summary: `${synthData.planSummary || "Arquitectura generada"} · Lenguaje activo: ${resolvedLang} (${solutionFilename})`,
        timestamp: new Date().toLocaleTimeString(),
      });

      const npmToInstall = Array.from(
        new Set([...(synthData.requiredNpmPackages || []), ...detectedManifestDeps.npm])
      ).filter(Boolean);
      const pipToInstall = Array.from(
        new Set([...(synthData.requiredPipPackages || []), ...detectedManifestDeps.pip])
      ).filter(Boolean);

      let installedNpm: string[] = [];
      let installedPip: string[] = [];
      let depInstallLogs: string[] = [];

      if (npmToInstall.length > 0 || pipToInstall.length > 0) {
        setCurrentPhaseLabel(
          `Instalando dependencias (${[...npmToInstall, ...pipToInstall].join(", ")})...`
        );
        const depRes = await fetch("/api/autobuild/install-deps", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            npmPackages: npmToInstall,
            pipPackages: pipToInstall,
          }),
        });
        const depData = await depRes.json();
        if (depRes.ok) {
          installedNpm = depData.installedNpm || [];
          installedPip = depData.installedPip || [];
          depInstallLogs = depData.logs || [];
          pushLog({
            id: `log-${Date.now()}-deps`,
            iteration: 1,
            phase: "Install Deps",
            summary:
              depInstallLogs.join(" · ") ||
              `Paquetes procesados: npm (${installedNpm.length}), pip (${installedPip.length})`,
            timestamp: new Date().toLocaleTimeString(),
          });
        }
      }

      const maxIterations = 3;
      let finalExecData: any = null;
      let iterationsUsed = 0;
      let assertionsPreserved = true;

      for (let iter = 1; iter <= maxIterations; iter++) {
        if (cancelRef.current) {
          throw new Error("Construcción automática detenida por el usuario.");
        }

        iterationsUsed = iter;
        setCurrentPhaseLabel(
          `Iteración ${iter}/${maxIterations} (${resolvedLang}): Compilando, ejecutando y auditando...`
        );

        const execRes = await fetch("/api/autobuild/execute-audit", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            targetLanguage: resolvedLang,
            solutionFilename,
            solutionCode: currentSolutionCode,
            testFilename,
            testCode: currentTestCode,
            additionalFiles: [
              ...projectFiles.map((f) => ({ name: f.name, content: f.content })),
              ...additionalFiles,
            ],
            declarations: activeDeclarations,
            seed,
          }),
        });
        const execData = await execRes.json();
        if (!execRes.ok) {
          throw new Error(execData.error || "Error durante la ejecución auditada.");
        }
        finalExecData = execData;

        pushLog({
          id: `log-${Date.now()}-exec-${iter}`,
          iteration: iter,
          phase: "Execute & Test",
          summary: execData.passed
            ? `Pruebas aprobadas (${execData.declarationResults?.filter((d: any) => d.satisfied).length || 0}/${activeDeclarations.length} declaraciones cumplidas)`
            : `Fallo detectado (exitCode=${execData.exitCode}). Iniciando diagnóstico y reparación...`,
          exitCode: execData.exitCode,
          durationMs: execData.durationMs,
          sha256: execData.solutionSha256,
          timestamp: new Date().toLocaleTimeString(),
        });

        if (execData.passed && execData.reproducibilityPassed) {
          break;
        }

        if (iter < maxIterations) {
          setCurrentPhaseLabel(`Iteración ${iter}/${maxIterations}: Reparando fallos automáticamente...`);
          const repairRes = await fetch("/api/autobuild/repair", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              goal,
              targetLanguage: resolvedLang,
              declarations: activeDeclarations,
              constraints,
              solutionCode: currentSolutionCode,
              testCode: currentTestCode,
              stdout: execData.stdout,
              stderr: execData.stderr,
              iteration: iter,
            }),
          });
          const repairData = await repairRes.json();
          if (!repairRes.ok) {
            throw new Error(repairData.error || "Error en la reparación automática.");
          }

          if (repairData.assertionsPreserved === false) {
            assertionsPreserved = false;
          }
          currentSolutionCode = repairData.solutionCode;
          currentTestCode = repairData.testCode;

          pushLog({
            id: `log-${Date.now()}-rep-${iter}`,
            iteration: iter,
            phase: "Auto-Repair",
            summary: repairData.repairDiagnosis || "Parche automático aplicado manteniendo criterios intactos.",
            timestamp: new Date().toLocaleTimeString(),
          });
        }
      }

      pushLog({
        id: `log-${Date.now()}-final`,
        iteration: iterationsUsed,
        phase: "Final Audit",
        summary: finalExecData?.passed
          ? `Versión completa (${resolvedLang}) verificada y lista para descargar.`
          : "Ciclo finalizado con observaciones pendientes en stderr.",
        exitCode: finalExecData?.exitCode,
        sha256: finalExecData?.solutionSha256,
        timestamp: new Date().toLocaleTimeString(),
      });

      const sessionResult: AutoBuildSessionResult = {
        completed: Boolean(finalExecData?.passed),
        iterationsUsed,
        targetLanguage: resolvedLang,
        planSummary: synthData.planSummary,
        solutionFilename,
        solutionCode: currentSolutionCode,
        testFilename,
        testCode: currentTestCode,
        additionalFiles,
        installedNpmPackages: installedNpm,
        installedPipPackages: installedPip,
        depInstallLogs,
        solutionSha256: finalExecData?.solutionSha256 || "",
        testSha256: finalExecData?.testSha256 || "",
        staticCheckPassed: Boolean(finalExecData?.staticCheckPassed),
        solutionRanOk: Boolean(finalExecData?.solutionRanOk),
        testsPassed: Boolean(finalExecData?.testsPassed),
        reproducibilityPassed: Boolean(finalExecData?.reproducibilityPassed),
        securityClean: finalExecData?.securityClean !== false,
        securityFindings: finalExecData?.securityFindings || [],
        assertionsPreserved,
        stdout: finalExecData?.stdout || [],
        stderr: finalExecData?.stderr || [],
        declarationResults: finalExecData?.declarationResults || [],
        auditLog: localLogs,
        completedAt: new Date().toISOString(),
      };

      setResult(sessionResult);
      setInspectTab(sessionResult.declarationResults.length > 0 ? "declarations" : "code");
      setCurrentPhaseLabel("");
    } catch (err: any) {
      setErrorMsg(err.message || "Error durante el flujo automático.");
      setCurrentPhaseLabel("");
    } finally {
      setRunning(false);
    }
  };

  const handleDownloadZipBundle = async () => {
    if (!result) return;
    const zip = new JSZip();
    zip.file(result.solutionFilename, result.solutionCode);
    zip.file(result.testFilename, result.testCode);

    for (const extra of result.additionalFiles || []) {
      if (isSafeArchiveEntry(extra.name)) {
        zip.file(extra.name, extra.content);
      }
    }

    if (result.installedNpmPackages.length > 0) {
      const depsRecord: Record<string, string> = {};
      for (const pkg of result.installedNpmPackages) {
        depsRecord[pkg] = "latest";
      }
      zip.file(
        "package.json",
        JSON.stringify(
          {
            name: "nexus-auditable-build",
            version: "1.0.0",
            type: "module",
            dependencies: depsRecord,
          },
          null,
          2
        )
      );
    }

    const plainAuditReport = {
      reportType: "NEXUS_PLAIN_AUDITABLE_BUILD",
      encryption: "none",
      goal,
      constraints,
      acceptanceCriteria,
      seed,
      ...result,
    };
    zip.file("nexus-audit-report.json", JSON.stringify(plainAuditReport, null, 2));

    const blob = await zip.generateAsync({ type: "blob" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `nexus-repo-${result.solutionFilename.replace(/\.[^.]+$/, "")}.zip`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleDownloadAuditReport = () => {
    if (!result) return;
    downloadJsonFile(`nexus-audit-${result.solutionFilename}.json`, {
      reportType: "NEXUS_PLAIN_AUDITABLE_BUILD",
      encryption: "none",
      goal,
      constraints,
      acceptanceCriteria,
      seed,
      ...result,
    });
  };

  const handleSendToWorkbench = () => {
    if (!result) return;
    const now = new Date().toISOString();
    const newFiles: WorkspaceFile[] = [
      {
        name: result.solutionFilename,
        language: inferWorkspaceLanguage(result.solutionFilename),
        content: result.solutionCode,
        updatedAt: now,
        sha256: result.solutionSha256,
      },
      {
        name: result.testFilename,
        language: inferWorkspaceLanguage(result.testFilename),
        content: result.testCode,
        updatedAt: now,
        sha256: result.testSha256,
      },
      ...(result.additionalFiles || []).map((f) => ({
        name: f.name,
        language: inferWorkspaceLanguage(f.name),
        content: f.content,
        updatedAt: now,
      })),
    ];
    onSyncBuiltFilesToWorkspace(newFiles);
    setSyncedNotice(true);
  };

  const handleSaveToGoogleDocs = async () => {
    if (!result) return;
    setSavingToGdoc(true);
    setErrorMsg(null);
    setGdocNotice(null);
    try {
      let token = await getAccessToken();
      if (!token) {
        const authRes = await googleSignIn();
        token = authRes.accessToken;
      }

      const declLines = result.declarationResults
        .map(
          (d) =>
            `${d.index}. [${d.satisfied ? "CUMPLIDA" : "PENDIENTE"}] ${d.declaration}\n   Evidencia: ${d.evidenceNote}`
        )
        .join("\n");

      const docBody = [
        `NEXUS — INFORME AUDITABLE DE CONSTRUCCIÓN AUTOMÁTICA`,
        `Fecha: ${result.completedAt}`,
        `Lenguaje / Runtime: ${result.targetLanguage}`,
        `Seed: ${seed}`,
        `Objetivo: ${goal}`,
        ``,
        `RESUMEN DE VERIFICACIÓN:`,
        `- Compilación estática: ${result.staticCheckPassed ? "Aprobada" : "Fallida"}`,
        `- Suite de pruebas: ${result.testsPassed ? "100% Aprobadas" : "Con fallos"}`,
        `- Reproducibilidad: ${result.reproducibilityPassed ? "Determinista" : "Variable"}`,
        `- Iteraciones: ${result.iterationsUsed}`,
        `- SHA-256 Solución (${result.solutionFilename}): ${result.solutionSha256}`,
        `- SHA-256 Pruebas (${result.testFilename}): ${result.testSha256}`,
        ``,
        `DECLARACIONES VERIFICADAS:`,
        declLines || "Ninguna especificada",
        ``,
        `--- ${result.solutionFilename} ---`,
        result.solutionCode,
        ``,
        `--- ${result.testFilename} ---`,
        result.testCode,
      ].join("\n");

      const created = await createGoogleDoc(
        token,
        `NEXUS Audit - ${result.solutionFilename}`,
        docBody
      );
      setGdocNotice(`Informe guardado en Google Docs como "${created.title}".`);
    } catch (err: any) {
      setErrorMsg(err.message || "No se pudo guardar el informe en Google Docs.");
    } finally {
      setSavingToGdoc(false);
    }
  };

  const handleSaveBuildToFirestore = async () => {
    if (!result) return;
    if (!user || !emailVerified) {
      onNavigateToAuth();
      return;
    }
    setSavingToCloud(true);
    setErrorMsg(null);
    setGdocNotice(null);
    try {
      await saveAutoBuildToFirestore(user.uid, goal, result);
      await refreshCloudBuilds(user.uid);
      setGdocNotice(`Construcción "${result.solutionFilename}" guardada en Firestore.`);
    } catch (err: any) {
      setErrorMsg(err.message || "No se pudo guardar la construcción en Firestore.");
    } finally {
      setSavingToCloud(false);
    }
  };

  const handleLoadPersistedBuild = (docItem: PersistedAutoBuildDoc) => {
    setGoal(docItem.goal);
    setTargetLanguage(docItem.targetLanguage);
    setResult({
      completed: docItem.completed,
      iterationsUsed: docItem.iterationsUsed,
      targetLanguage: docItem.targetLanguage,
      planSummary: docItem.goal,
      solutionFilename: docItem.solutionFilename,
      solutionCode: docItem.solutionCode,
      testFilename: docItem.testFilename,
      testCode: docItem.testCode,
      installedNpmPackages: docItem.installedNpmPackages,
      installedPipPackages: [],
      depInstallLogs: [],
      solutionSha256: docItem.solutionSha256,
      testSha256: docItem.testSha256,
      staticCheckPassed: docItem.staticCheckPassed,
      solutionRanOk: docItem.completed,
      testsPassed: docItem.testsPassed,
      reproducibilityPassed: docItem.reproducibilityPassed,
      stdout: [],
      stderr: [],
      declarationResults: [],
      auditLog: [],
      completedAt: docItem.createdAtIso,
    });
    setInspectTab("code");
  };

  const handleDeletePersistedBuild = async (buildId: string) => {
    try {
      await deleteAutoBuildFromFirestore(buildId);
      setSavedBuilds((prev) => prev.filter((b) => b.id !== buildId));
    } catch (err: any) {
      setErrorMsg(err.message || "No se pudo eliminar el registro de Firestore.");
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="pb-4 border-b border-zinc-800/80 space-y-1">
        <h1 className="text-xl font-semibold tracking-tight text-zinc-50">
          Trabajo Automático Multi-Lenguaje & .ZIP
        </h1>
        <p className="text-sm text-zinc-400">
          Sube archivos o un paquete .zip, o describe lo que necesitas construir. NEXUS instala dependencias, verifica tus declaraciones y entrega código auditable listo para descargar.
        </p>
      </div>

      {/* Main 2-column layout */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left: Upload + Work Form (5 cols) */}
        <div className="lg:col-span-5 border border-zinc-800 rounded-lg bg-zinc-900/30 p-5 space-y-5">
          {/* File / Zip Upload Zone */}
          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold text-zinc-200">
                1. Archivos base o .ZIP (opcional)
              </span>
              {projectFiles.length > 0 && (
                <button
                  type="button"
                  onClick={handleClearFiles}
                  className="text-zinc-400 hover:text-red-400"
                >
                  Limpiar
                </button>
              )}
            </div>

            <div
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                handleFilesSelected(e.dataTransfer.files);
              }}
              className="border border-dashed border-zinc-700 rounded-md bg-zinc-950/70 p-4 text-center space-y-2"
            >
              <input
                ref={fileInputRef}
                type="file"
                multiple
                accept=".zip,.py,.js,.mjs,.cjs,.ts,.tsx,.c,.cpp,.cc,.h,.hpp,.json,.txt,.md,.csv,.toml,.yaml,.yml"
                onChange={(e) => handleFilesSelected(e.target.files)}
                className="hidden"
              />
              {projectFiles.length > 0 ? (
                <div className="space-y-2 text-left text-xs font-mono">
                  <div className="flex items-center justify-between text-zinc-200">
                    <span className="flex items-center gap-2 truncate">
                      <FileArchive className="w-4 h-4 text-cyan-400 shrink-0" />
                      <span className="truncate">{archiveLabel}</span>
                    </span>
                    <span className="text-zinc-400 tabular-nums shrink-0">
                      {projectFiles.length} archivo(s)
                    </span>
                  </div>
                  <div className="text-[11px] text-zinc-400">
                    Lenguajes: {detectedLanguages.join(" · ")}
                  </div>
                  {(detectedManifestDeps.npm.length > 0 || detectedManifestDeps.pip.length > 0) && (
                    <div className="text-[11px] text-emerald-300">
                      Dependencias detectadas:{" "}
                      {[...detectedManifestDeps.npm, ...detectedManifestDeps.pip].join(", ")}
                    </div>
                  )}
                  <div className="max-h-24 overflow-y-auto border-t border-zinc-800/80 pt-1.5 space-y-0.5 text-[11px] text-zinc-400">
                    {projectFiles.slice(0, 12).map((pf) => (
                      <div key={pf.name} className="flex justify-between gap-2">
                        <span className="truncate">{pf.name}</span>
                        <span className="tabular-nums text-zinc-500 shrink-0">
                          {pf.content.length} c
                        </span>
                      </div>
                    ))}
                    {projectFiles.length > 12 && (
                      <div className="text-zinc-500">+{projectFiles.length - 12} archivos más</div>
                    )}
                  </div>
                </div>
              ) : (
                <>
                  <Upload className="w-5 h-5 text-zinc-400 mx-auto" />
                  <p className="text-xs text-zinc-400">
                    Arrastra un .ZIP o archivos aquí, o{" "}
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="text-cyan-400 hover:underline font-medium"
                    >
                      selecciónalos de tu equipo
                    </button>
                  </p>
                </>
              )}
            </div>
          </div>

          {/* Work Specification Form */}
          <div className="space-y-4 pt-3 border-t border-zinc-800/80 text-xs">
            <div className="font-semibold text-zinc-200">2. Especificación del trabajo</div>

            <label className="block space-y-1">
              <span className="text-zinc-400 block">Objetivo o tarea a construir</span>
              <textarea
                value={goal}
                onChange={(e) => setGoal(e.target.value)}
                rows={3}
                className="w-full bg-zinc-950 border border-zinc-800 rounded-md p-2.5 text-zinc-100 leading-relaxed focus-visible:outline-2 focus-visible:outline-cyan-500"
                placeholder="Describe qué debe construir, corregir o completar NEXUS..."
              />
            </label>

            <label className="block space-y-1">
              <span className="text-zinc-400 block">Lenguaje / Runtime</span>
              <select
                value={targetLanguage}
                onChange={(e) => setTargetLanguage(e.target.value as AutoBuildLanguage)}
                className="w-full bg-zinc-950 border border-zinc-800 rounded-md px-2.5 py-2 text-zinc-100"
              >
                <option value="multi">Auto / Multi-lenguaje</option>
                <option value="typescript">TypeScript (tsx + npm)</option>
                <option value="node">Node.js (ESM + npm)</option>
                <option value="python">Python 3.11</option>
                <option value="c">C (GCC 11)</option>
                <option value="cpp">C++17 (GCC)</option>
              </select>
            </label>

            {/* User Declarations List */}
            <div className="space-y-2">
              <span className="text-zinc-400 block">
                Declaraciones verificables ({declarations.length})
              </span>
              {declarations.length > 0 && (
                <div className="space-y-1.5">
                  {declarations.map((decl, i) => (
                    <div key={i} className="flex items-center gap-2">
                      <span className="text-zinc-500 font-mono w-5 tabular-nums">{i + 1}.</span>
                      <input
                        type="text"
                        value={decl}
                        onChange={(e) =>
                          setDeclarations((prev) =>
                            prev.map((item, idx) => (idx === i ? e.target.value : item))
                          )
                        }
                        className="flex-1 bg-zinc-950 border border-zinc-800 rounded-md px-2.5 py-1.5 text-zinc-100"
                      />
                      <button
                        type="button"
                        onClick={() =>
                          setDeclarations((prev) => prev.filter((_, idx) => idx !== i))
                        }
                        aria-label="Eliminar declaración"
                        className="p-1.5 text-zinc-500 hover:text-red-400"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              )}

              <div className="flex gap-2 pt-1">
                <input
                  type="text"
                  value={newDeclaration}
                  onChange={(e) => setNewDeclaration(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      handleAddDeclaration();
                    }
                  }}
                  placeholder="Añadir requisito verificable..."
                  className="flex-1 bg-zinc-950 border border-zinc-800 rounded-md px-2.5 py-1.5 text-zinc-100"
                />
                <button
                  type="button"
                  onClick={handleAddDeclaration}
                  disabled={!newDeclaration.trim()}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-zinc-700 text-zinc-200 hover:bg-zinc-800 disabled:opacity-40"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Añadir</span>
                </button>
              </div>
            </div>

            <label className="block space-y-1">
              <span className="text-zinc-400 block">Restricciones (opcional)</span>
              <input
                type="text"
                value={constraints}
                onChange={(e) => setConstraints(e.target.value)}
                placeholder="Librerías requeridas, límites de rendimiento, formato de salida..."
                className="w-full bg-zinc-950 border border-zinc-800 rounded-md px-2.5 py-2 text-zinc-100"
              />
            </label>

            <label className="block space-y-1">
              <span className="text-zinc-400 block">Criterio de aceptación (opcional)</span>
              <input
                type="text"
                value={acceptanceCriteria}
                onChange={(e) => setAcceptanceCriteria(e.target.value)}
                placeholder="Condición final de aprobación..."
                className="w-full bg-zinc-950 border border-zinc-800 rounded-md px-2.5 py-2 text-zinc-100"
              />
            </label>

            <div className="pt-2 flex items-center gap-2">
              <button
                type="button"
                onClick={handleRunAutonomousBuild}
                disabled={running}
                className="flex-1 inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-md bg-emerald-500 hover:bg-emerald-400 text-zinc-950 font-semibold transition-colors disabled:opacity-50"
              >
                <Play className="w-4 h-4 fill-current" />
                <span>
                  {running ? "Trabajando..." : "Ejecutar Trabajo Automático"}
                </span>
              </button>

              {running && (
                <button
                  type="button"
                  onClick={() => {
                    cancelRef.current = true;
                  }}
                  className="px-3 py-2.5 rounded-md border border-red-800 text-red-300 hover:bg-red-950/30"
                >
                  Detener
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Right: Execution & Deliverables (7 cols) */}
        <div className="lg:col-span-7 space-y-6">
          {errorMsg && (
            <div className="p-4 rounded-lg border border-red-800/60 bg-red-950/20 text-xs text-red-300 flex items-start gap-2.5">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
          )}

          {/* Live Chronological Audit Trail */}
          <div className="border border-zinc-800 rounded-lg bg-zinc-900/30 overflow-hidden">
            <div className="px-4 py-3 border-b border-zinc-800 flex items-center justify-between gap-2 bg-zinc-900/60">
              <span className="text-xs font-semibold text-zinc-100">
                Bitácora de Ejecución
              </span>
              <span className="text-xs font-mono text-cyan-300 truncate">
                {currentPhaseLabel ||
                  (result
                    ? result.completed
                      ? "Completado y verificado"
                      : "Completado con observaciones"
                    : "Listo")}
              </span>
            </div>

            {liveAuditLog.length === 0 ? (
              <div className="p-5 text-xs text-zinc-400">
                Completa el formulario o sube un .ZIP y ejecuta el flujo automático para generar, probar y descargar la solución verificada.
              </div>
            ) : (
              <div className="divide-y divide-zinc-800/70 text-xs">
                {liveAuditLog.map((entry) => (
                  <div key={entry.id} className="px-4 py-3 flex items-start justify-between gap-4">
                    <div className="space-y-0.5">
                      <div className="font-mono text-zinc-400">
                        Iteración {entry.iteration} · <span className="text-cyan-300">{entry.phase}</span>
                      </div>
                      <div className="text-zinc-200">{entry.summary}</div>
                      {entry.sha256 && (
                        <div className="font-mono text-[11px] text-zinc-500 tabular-nums">
                          {entry.sha256.slice(0, 32)}...
                        </div>
                      )}
                    </div>
                    <div className="text-right font-mono text-[11px] text-zinc-400 shrink-0 tabular-nums">
                      <div>{entry.timestamp}</div>
                      {entry.durationMs !== undefined && <div>{entry.durationMs} ms</div>}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Auditable Deliverable */}
          {result && (
            <div className="border border-zinc-800 rounded-lg bg-zinc-900/30 overflow-hidden">
              <div className="px-4 py-3 border-b border-zinc-800 flex flex-wrap items-center justify-between gap-3 bg-zinc-900/60">
                <div className="flex items-center gap-1 p-1 bg-zinc-950 rounded-md border border-zinc-800 overflow-x-auto">
                  {(
                    [
                      { id: "declarations", label: "Declaraciones" },
                      { id: "code", label: result.solutionFilename },
                      { id: "tests", label: result.testFilename },
                      { id: "stdout", label: "Salida Real" },
                      { id: "report", label: "Informe JSON" },
                    ] as const
                  ).map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => setInspectTab(t.id)}
                      className={`px-2.5 py-1 text-xs rounded-sm transition-colors whitespace-nowrap ${
                        inspectTab === t.id
                          ? "bg-zinc-800 text-zinc-50 font-medium"
                          : "text-zinc-400 hover:text-zinc-200"
                      }`}
                    >
                      {t.label}
                    </button>
                  ))}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => downloadTextFile(result.solutionFilename, result.solutionCode)}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border border-zinc-700 text-xs text-zinc-200 hover:bg-zinc-800 transition-colors"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>{result.solutionFilename}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => downloadTextFile(result.testFilename, result.testCode)}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border border-zinc-700 text-xs text-zinc-200 hover:bg-zinc-800 transition-colors"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>{result.testFilename}</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleDownloadAuditReport}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border border-zinc-700 text-xs text-zinc-200 hover:bg-zinc-800 transition-colors"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Informe JSON</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleSendToWorkbench}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border border-zinc-700 text-xs text-zinc-200 hover:bg-zinc-800 transition-colors"
                  >
                    <ArrowRight className="w-3.5 h-3.5" />
                    <span>Abrir en Workbench</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleSaveBuildToFirestore}
                    disabled={savingToCloud}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border border-zinc-700 text-xs text-zinc-200 hover:bg-zinc-800 transition-colors disabled:opacity-50"
                  >
                    <Cloud className="w-3.5 h-3.5 text-emerald-400" />
                    <span>{savingToCloud ? "Guardando..." : "Guardar Cloud"}</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleSaveToGoogleDocs}
                    disabled={savingToGdoc}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border border-zinc-700 text-xs text-zinc-200 hover:bg-zinc-800 transition-colors disabled:opacity-50"
                  >
                    <FileText className="w-3.5 h-3.5 text-cyan-400" />
                    <span>{savingToGdoc ? "Guardando..." : "Google Docs"}</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleDownloadZipBundle}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-zinc-100 hover:bg-white text-zinc-950 text-xs font-semibold transition-colors"
                  >
                    <FileArchive className="w-3.5 h-3.5" />
                    <span>Repositorio (.ZIP)</span>
                  </button>
                </div>
              </div>

              {gdocNotice && (
                <div className="px-4 py-2 bg-cyan-950/20 border-b border-cyan-900/40 text-xs text-cyan-300">
                  {gdocNotice}
                </div>
              )}

              {syncedNotice && (
                <div className="px-4 py-2 bg-emerald-950/20 border-b border-emerald-900/40 text-xs text-emerald-300 flex items-center justify-between">
                  <span>Archivos sincronizados con el Workbench.</span>
                  <button
                    type="button"
                    onClick={onNavigateToWorkbench}
                    className="underline font-medium"
                  >
                    Ir al Workbench
                  </button>
                </div>
              )}

              {(result.installedNpmPackages.length > 0 || result.depInstallLogs.length > 0) && (
                <div className="px-4 py-2.5 border-b border-zinc-800/80 bg-zinc-950/80 flex items-start gap-2.5 text-xs">
                  <PackageCheck className="w-4 h-4 text-cyan-400 shrink-0 mt-0.5" />
                  <div className="space-y-0.5 font-mono">
                    {result.installedNpmPackages.length > 0 && (
                      <div className="text-zinc-200">
                        Librerías instaladas (npm): {result.installedNpmPackages.join(", ")}
                      </div>
                    )}
                    {result.depInstallLogs.map((logLine, i) => (
                      <div key={i} className="text-[11px] text-zinc-400">
                        {logLine}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div className="px-4 py-3 border-b border-zinc-800/80 grid grid-cols-2 sm:grid-cols-6 gap-3 text-xs font-mono tabular-nums bg-zinc-950/50">
                <div>
                  <span className="text-zinc-500 block">Lenguaje</span>
                  <span className="text-cyan-300 uppercase">{result.targetLanguage}</span>
                </div>
                <div>
                  <span className="text-zinc-500 block">Estático</span>
                  <span className={result.staticCheckPassed ? "text-emerald-400" : "text-red-400"}>
                    {result.staticCheckPassed ? "Aprobado" : "Fallido"}
                  </span>
                </div>
                <div>
                  <span className="text-zinc-500 block">Pruebas</span>
                  <span className={result.testsPassed ? "text-emerald-400" : "text-red-400"}>
                    {result.testsPassed ? "Aprobadas" : "Con fallos"}
                  </span>
                </div>
                <div>
                  <span className="text-zinc-500 block">Determinismo</span>
                  <span className={result.reproducibilityPassed ? "text-emerald-400" : "text-amber-400"}>
                    {result.reproducibilityPassed ? "Confirmado" : "Variable"}
                  </span>
                </div>
                <div>
                  <span className="text-zinc-500 block">Seguridad</span>
                  <span className={result.securityClean !== false ? "text-emerald-400" : "text-red-400"}>
                    {result.securityClean !== false ? "Limpio" : "Con alertas"}
                  </span>
                </div>
                <div>
                  <span className="text-zinc-500 block">Anti-Relajación</span>
                  <span className={result.assertionsPreserved !== false ? "text-emerald-400" : "text-amber-400"}>
                    {result.assertionsPreserved !== false ? `Intactas (${result.iterationsUsed} it.)` : "Protegida"}
                  </span>
                </div>
              </div>

              <div className="p-4">
                {inspectTab === "declarations" && (
                  <div className="overflow-x-auto border border-zinc-800 rounded-md">
                    <table className="w-full text-xs">
                      <thead className="bg-zinc-950/70 text-zinc-400 border-b border-zinc-800">
                        <tr>
                          <th className="text-left px-3 py-2 font-medium">#</th>
                          <th className="text-left px-3 py-2 font-medium">Declaración</th>
                          <th className="text-left px-3 py-2 font-medium">Evidencia</th>
                          <th className="text-right px-3 py-2 font-medium">Estado</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-zinc-800/70">
                        {result.declarationResults.map((d) => (
                          <tr key={d.index}>
                            <td className="px-3 py-2.5 font-mono tabular-nums text-zinc-400">
                              {d.index}
                            </td>
                            <td className="px-3 py-2.5 text-zinc-100">{d.declaration}</td>
                            <td className="px-3 py-2.5 font-mono text-zinc-400">{d.evidenceNote}</td>
                            <td className="px-3 py-2.5 text-right whitespace-nowrap">
                              {d.satisfied ? (
                                <span className="inline-flex items-center gap-1 text-emerald-400 font-medium">
                                  <CheckCircle2 className="w-3.5 h-3.5" />
                                  <span>Cumplida</span>
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-1 text-red-400 font-medium">
                                  <XCircle className="w-3.5 h-3.5" />
                                  <span>Pendiente</span>
                                </span>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}

                {inspectTab === "code" && (
                  <pre className="bg-zinc-950 border border-zinc-800 rounded-md p-3 text-xs font-mono text-zinc-200 overflow-x-auto max-h-[380px] leading-relaxed">
                    {result.solutionCode}
                  </pre>
                )}

                {inspectTab === "tests" && (
                  <pre className="bg-zinc-950 border border-zinc-800 rounded-md p-3 text-xs font-mono text-emerald-300 overflow-x-auto max-h-[380px] leading-relaxed">
                    {result.testCode}
                  </pre>
                )}

                {inspectTab === "stdout" && (
                  <pre className="bg-zinc-950 border border-zinc-800 rounded-md p-3 text-xs font-mono text-zinc-300 overflow-x-auto max-h-[380px] leading-relaxed">
                    {[
                      ...result.stdout,
                      ...(result.stderr.length ? ["--- STDERR ---", ...result.stderr] : []),
                    ].join("\n") || "Sin salida."}
                  </pre>
                )}

                {inspectTab === "report" && (
                  <pre className="bg-zinc-950 border border-zinc-800 rounded-md p-3 text-xs font-mono text-zinc-300 overflow-x-auto max-h-[380px] leading-relaxed">
                    {JSON.stringify(
                      {
                        reportType: "NEXUS_PLAIN_AUDITABLE_BUILD",
                        targetLanguage: result.targetLanguage,
                        installedNpmPackages: result.installedNpmPackages,
                        installedPipPackages: result.installedPipPackages,
                        goal,
                        solutionFilename: result.solutionFilename,
                        solutionSha256: result.solutionSha256,
                        testSha256: result.testSha256,
                        declarationResults: result.declarationResults,
                        auditLog: result.auditLog,
                      },
                      null,
                      2
                    )}
                  </pre>
                )}
              </div>
            </div>
          )}

          {/* Persisted Builds History (Firestore) */}
          <div className="border border-zinc-800 rounded-lg bg-zinc-900/30 overflow-hidden">
            <div className="px-4 py-3 border-b border-zinc-800 flex items-center justify-between gap-2 bg-zinc-900/60">
              <div className="flex items-center gap-2 text-xs font-semibold text-zinc-100">
                <Cloud className="w-4 h-4 text-emerald-400" />
                <span>Historial Guardado (Firestore)</span>
              </div>
              {user && (
                <span className="text-[11px] font-mono text-zinc-400">
                  {user.email || user.uid}
                </span>
              )}
            </div>

            {!user ? (
              <div className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
                <span className="text-zinc-400">
                  Inicia sesión para guardar y recuperar tus construcciones entre sesiones.
                </span>
                <button
                  type="button"
                  onClick={onNavigateToAuth}
                  className="px-3.5 py-1.5 rounded-md bg-zinc-100 hover:bg-white text-zinc-950 font-semibold transition-colors shrink-0"
                >
                  Iniciar sesión / Registro
                </button>
              </div>
            ) : loadingCloudBuilds ? (
              <div className="p-4 text-xs text-zinc-400">Cargando historial...</div>
            ) : savedBuilds.length === 0 ? (
              <div className="p-4 text-xs text-zinc-400">
                No tienes construcciones guardadas todavía.
              </div>
            ) : (
              <div className="divide-y divide-zinc-800/70 text-xs">
                {savedBuilds.map((item) => (
                  <div key={item.id} className="px-4 py-3 flex items-center justify-between gap-4">
                    <div className="min-w-0 space-y-0.5">
                      <div className="font-mono text-zinc-100 truncate">
                        {item.solutionFilename} ·{" "}
                        <span className="text-cyan-300 uppercase">{item.targetLanguage}</span> ·{" "}
                        <span className={item.completed ? "text-emerald-400" : "text-amber-400"}>
                          {item.completed ? "Verificada" : "En revisión"}
                        </span>
                      </div>
                      <div className="text-zinc-400 truncate">{item.goal}</div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => handleLoadPersistedBuild(item)}
                        className="px-2.5 py-1 rounded-md border border-zinc-700 text-zinc-200 hover:bg-zinc-800"
                      >
                        Abrir
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeletePersistedBuild(item.id)}
                        aria-label="Eliminar registro"
                        className="p-1.5 text-zinc-500 hover:text-red-400"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
