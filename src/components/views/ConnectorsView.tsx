import React, { useState, useEffect } from "react";
import {
  ApiConnector,
  ConnectorAuthType,
  ConnectorTestResponse,
  WorkspaceFile,
} from "../../types/nexus";
import {
  Plug,
  Sparkles,
  Play,
  Plus,
  Trash2,
  Download,
  ArrowRight,
  KeyRound,
  AlertCircle,
  CheckCircle2,
  Eye,
  EyeOff,
  FileText,
  Cloud,
} from "lucide-react";
import { GoogleDocsPanel } from "../GoogleDocsPanel";
import { useFirebase } from "../../contexts/FirebaseContext";
import {
  saveApiConnectorToFirestore,
  listUserApiConnectors,
  deleteApiConnectorFromFirestore,
} from "../../services/firebase";
import { downloadTextFile } from "../../utils/repoExport";

interface ConnectorsViewProps {
  onSendFilesToWorkbench: (files: WorkspaceFile[]) => void;
  onNavigateToWorkbench: () => void;
  onImportDocToAuto: (file: WorkspaceFile) => void;
}

const STORAGE_KEY = "nexus_api_connectors_v2";

function sanitizeSlug(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "") || "external_api"
  );
}

export const ConnectorsView: React.FC<ConnectorsViewProps> = ({
  onSendFilesToWorkbench,
  onNavigateToWorkbench,
  onImportDocToAuto,
}) => {
  const [subTab, setSubTab] = useState<"gdocs" | "rest">("gdocs");
  const [connectors, setConnectors] = useState<ApiConnector[]>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) return parsed;
      }
    } catch {
      // ignore
    }
    return [];
  });

  const [selectedId, setSelectedId] = useState<string>(connectors[0]?.id || "");
  const activeConnector = connectors.find((c) => c.id === selectedId) || connectors[0] || null;

  const [name, setName] = useState(activeConnector?.name || "");
  const [baseUrl, setBaseUrl] = useState(activeConnector?.baseUrl || "");
  const [authType, setAuthType] = useState<ConnectorAuthType>(activeConnector?.authType || "bearer");
  const [authHeaderName, setAuthHeaderName] = useState(activeConnector?.authHeaderName || "Authorization");
  const [tokenEnvVar, setTokenEnvVar] = useState(activeConnector?.tokenEnvVar || "");
  const [endpointsDescription, setEndpointsDescription] = useState(
    activeConnector?.endpointsDescription || ""
  );

  // Ephemeral session token: strictly held in React memory
  const [sessionToken, setSessionToken] = useState("");
  const [showToken, setShowToken] = useState(false);

  const [testMethod, setTestMethod] = useState<"GET" | "POST" | "PUT" | "PATCH" | "DELETE">("GET");
  const [testPath, setTestPath] = useState(activeConnector?.suggestedPaths[0]?.path || "/");
  const [testBody, setTestBody] = useState("");
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<ConnectorTestResponse | null>(null);

  const [synthesizing, setSynthesizing] = useState(false);
  const [codeLangTab, setCodeLangTab] = useState<"ts" | "py">("ts");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);
  const { user, authReady, emailVerified } = useFirebase();

  useEffect(() => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(connectors));
  }, [connectors]);

  useEffect(() => {
    if (!authReady || !user) return;
    listUserApiConnectors(user.uid)
      .then((cloudConnectors) => {
        if (cloudConnectors.length > 0) {
          setConnectors((prev) => {
            const merged = new Map(prev.map((c) => [c.id, c]));
            for (const cc of cloudConnectors) {
              merged.set(cc.id, cc);
            }
            return Array.from(merged.values());
          });
        }
      })
      .catch((err) => {
        console.error("Error cargando conectores de Firestore:", err);
      });
  }, [authReady, user]);

  const loadConnectorIntoForm = (conn: ApiConnector) => {
    setSelectedId(conn.id);
    setName(conn.name);
    setBaseUrl(conn.baseUrl);
    setAuthType(conn.authType);
    setAuthHeaderName(conn.authHeaderName);
    setTokenEnvVar(conn.tokenEnvVar);
    setEndpointsDescription(conn.endpointsDescription);
    setTestPath(conn.suggestedPaths[0]?.path || "/");
    setTestMethod(conn.suggestedPaths[0]?.method || "GET");
    setTestResult(null);
    setErrorMsg(null);
    setNoticeMsg(null);
  };

  const handleCreateBlank = () => {
    const newId = `conn-${Date.now()}`;
    const newConn: ApiConnector = {
      id: newId,
      name: "",
      baseUrl: "",
      authType: "bearer",
      authHeaderName: "Authorization",
      tokenEnvVar: "API_TOKEN",
      endpointsDescription: "",
      summary: "",
      tsCode: "",
      pyCode: "",
      suggestedPaths: [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    setConnectors((prev) => [newConn, ...prev]);
    loadConnectorIntoForm(newConn);
  };

  const handleDeleteConnector = async (id: string) => {
    const remaining = connectors.filter((c) => c.id !== id);
    if (user && emailVerified && id.startsWith("conn-")) {
      deleteApiConnectorFromFirestore(id).catch(() => {});
    }
    setConnectors(remaining);
    if (remaining.length === 0) {
      setSelectedId("");
      setName("");
      setBaseUrl("");
      setTokenEnvVar("");
      setEndpointsDescription("");
      setTestResult(null);
    } else if (selectedId === id) {
      loadConnectorIntoForm(remaining[0]);
    }
  };

  const handleSynthesizeConnector = async () => {
    if (!name.trim() || !baseUrl.trim()) {
      setErrorMsg("Completa el nombre de la aplicación y la URL base HTTPS.");
      return;
    }
    setSynthesizing(true);
    setErrorMsg(null);
    setNoticeMsg(null);

    try {
      const targetId = activeConnector?.id || `conn-${Date.now()}`;
      const res = await fetch("/api/connectors/synthesize", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          appName: name,
          baseUrl,
          authType,
          authHeaderName,
          tokenEnvVar: tokenEnvVar || "CONNECTOR_API_TOKEN",
          endpointsDescription,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Error al generar el código del conector.");
      }

      const updated: ApiConnector = {
        id: targetId,
        name,
        baseUrl,
        authType,
        authHeaderName,
        tokenEnvVar: tokenEnvVar || "CONNECTOR_API_TOKEN",
        endpointsDescription,
        summary: data.summary || "Conector generado.",
        tsCode: data.tsCode || "",
        pyCode: data.pyCode || "",
        suggestedPaths: Array.isArray(data.suggestedPaths) ? data.suggestedPaths : [],
        createdAt: activeConnector?.createdAt || new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      setConnectors((prev) => {
        const exists = prev.some((c) => c.id === updated.id);
        return exists ? prev.map((c) => (c.id === updated.id ? updated : c)) : [updated, ...prev];
      });
      setSelectedId(updated.id);

      if (user && emailVerified) {
        saveApiConnectorToFirestore(user.uid, updated).catch((err) => {
          console.error("Firestore saveApiConnector error:", err);
        });
      }
      if (updated.suggestedPaths[0]) {
        setTestPath(updated.suggestedPaths[0].path);
        setTestMethod(updated.suggestedPaths[0].method);
      }
      setNoticeMsg(
        `Código generado leyendo credenciales desde ${updated.tokenEnvVar}${
          user && emailVerified ? " y guardado en Firestore." : "."
        }`
      );
    } catch (err: any) {
      setErrorMsg(err.message || "Error al sintetizar conector.");
    } finally {
      setSynthesizing(false);
    }
  };

  const handleTestEndpoint = async () => {
    if (!baseUrl.trim()) {
      setErrorMsg("Define primero la URL base HTTPS para probar el endpoint.");
      return;
    }
    setTesting(true);
    setErrorMsg(null);
    setTestResult(null);

    try {
      const res = await fetch("/api/connectors/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          baseUrl,
          endpointPath: testPath,
          method: testMethod,
          authType,
          authHeaderName,
          sessionToken,
          customBody: testBody,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Fallo al invocar endpoint externo.");
      }
      setTestResult(data);
    } catch (err: any) {
      setErrorMsg(err.message || "Error probando el endpoint.");
    } finally {
      setTesting(false);
    }
  };

  const handleSendToWorkbench = () => {
    if (!activeConnector) return;
    const slug = sanitizeSlug(name);
    const now = new Date().toISOString();
    const outFiles: WorkspaceFile[] = [];
    if (activeConnector.tsCode) {
      outFiles.push({
        name: `${slug}_connector.ts`,
        language: "typescript",
        content: activeConnector.tsCode,
        updatedAt: now,
      });
    }
    if (activeConnector.pyCode) {
      outFiles.push({
        name: `${slug}_connector.py`,
        language: "python",
        content: activeConnector.pyCode,
        updatedAt: now,
      });
    }
    if (outFiles.length === 0) {
      setErrorMsg("Genera primero el código del conector antes de enviarlo al Workbench.");
      return;
    }
    onSendFilesToWorkbench(outFiles);
    setNoticeMsg(`Módulos (${outFiles.map((f) => f.name).join(", ")}) enviados al Workbench.`);
  };

  const handleDownloadCode = () => {
    if (!activeConnector) return;
    const slug = sanitizeSlug(name);
    const code = codeLangTab === "ts" ? activeConnector.tsCode : activeConnector.pyCode;
    if (!code) return;
    const filename = codeLangTab === "ts" ? `${slug}_connector.ts` : `${slug}_connector.py`;
    downloadTextFile(filename, code);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-4 border-b border-zinc-800/80">
        <div className="space-y-1">
          <h1 className="text-xl font-semibold tracking-tight text-zinc-50">
            Conectores Google Docs & APIs Externas
          </h1>
          <p className="text-sm text-zinc-400">
            Lee, descarga y sincroniza documentos de Google Docs, o crea y prueba conectores REST personalizados.
          </p>
        </div>

        <div className="flex items-center gap-1 p-1 bg-zinc-900/60 border border-zinc-800 rounded-md shrink-0">
          <button
            type="button"
            onClick={() => setSubTab("gdocs")}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-sm transition-colors ${
              subTab === "gdocs" ? "bg-zinc-800 text-zinc-50" : "text-zinc-400 hover:text-zinc-200"
            }`}
          >
            <FileText className="w-3.5 h-3.5" />
            <span>Google Docs & Drive</span>
          </button>
          <button
            type="button"
            onClick={() => setSubTab("rest")}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-sm transition-colors ${
              subTab === "rest" ? "bg-zinc-800 text-zinc-50" : "text-zinc-400 hover:text-zinc-200"
            }`}
          >
            <Plug className="w-3.5 h-3.5" />
            <span>API REST & Tokens</span>
          </button>
        </div>
      </div>

      {subTab === "gdocs" ? (
        <GoogleDocsPanel
          onSendFilesToWorkbench={onSendFilesToWorkbench}
          onNavigateToWorkbench={onNavigateToWorkbench}
          onImportDocToAuto={onImportDocToAuto}
        />
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Left column: Saved Connectors + Configuration Form (5 cols) */}
          <div className="lg:col-span-5 space-y-5">
            <div className="border border-zinc-800 rounded-lg bg-zinc-900/30 p-4 space-y-3">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-zinc-200 flex items-center gap-1.5">
                  <span>Mis Conectores ({connectors.length})</span>
                  {user && emailVerified && <Cloud className="w-3.5 h-3.5 text-emerald-400" />}
                </span>
                <button
                  type="button"
                  onClick={handleCreateBlank}
                  className="inline-flex items-center gap-1 text-cyan-400 hover:underline font-medium"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Nuevo conector</span>
                </button>
              </div>

              {connectors.length === 0 ? (
                <div className="p-4 border border-dashed border-zinc-800 rounded-md text-xs text-zinc-400 text-center">
                  Completa el formulario inferior y genera tu primer conector REST.
                </div>
              ) : (
                <div className="space-y-1.5 max-h-44 overflow-y-auto">
                  {connectors.map((c) => {
                    const isSelected = c.id === activeConnector?.id;
                    return (
                      <div
                        key={c.id}
                        className={`flex items-center justify-between gap-2 px-3 py-2 rounded-md border text-xs transition-colors ${
                          isSelected
                            ? "bg-zinc-800/80 border-cyan-500/60 text-zinc-50"
                            : "bg-zinc-950/60 border-zinc-800 text-zinc-300 hover:border-zinc-700"
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => loadConnectorIntoForm(c)}
                          className="flex-1 text-left truncate"
                        >
                          <div className="font-medium truncate">{c.name || "Sin nombre"}</div>
                          <div className="text-[11px] font-mono text-zinc-400 truncate">
                            {c.baseUrl || "URL pendiente"}
                          </div>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteConnector(c.id)}
                          aria-label="Eliminar conector"
                          className="p-1 text-zinc-500 hover:text-red-400"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="border border-zinc-800 rounded-lg bg-zinc-900/30 p-5 space-y-4 text-xs">
              <div className="flex items-center gap-2 font-semibold text-zinc-200">
                <Plug className="w-4 h-4 text-cyan-400" />
                <span>Configuración de API Externa</span>
              </div>

              <label className="block space-y-1">
                <span className="text-zinc-400 block">Nombre del servicio</span>
                <input
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="w-full bg-zinc-950 border border-zinc-800 rounded-md px-2.5 py-2 text-zinc-100"
                  placeholder="Nombre de la API o servicio"
                />
              </label>

              <label className="block space-y-1">
                <span className="text-zinc-400 block">URL Base HTTPS</span>
                <input
                  type="url"
                  value={baseUrl}
                  onChange={(e) => setBaseUrl(e.target.value)}
                  className="w-full bg-zinc-950 border border-zinc-800 rounded-md px-2.5 py-2 font-mono text-zinc-100"
                  placeholder="https://api.servicio.com/v1"
                />
              </label>

              <div className="grid grid-cols-2 gap-3">
                <label className="space-y-1">
                  <span className="text-zinc-400 block">Autenticación</span>
                  <select
                    value={authType}
                    onChange={(e) => {
                      const next = e.target.value as ConnectorAuthType;
                      setAuthType(next);
                      if (next === "apikey" && authHeaderName === "Authorization") {
                        setAuthHeaderName("x-api-key");
                      } else if (next !== "apikey" && authHeaderName === "x-api-key") {
                        setAuthHeaderName("Authorization");
                      }
                    }}
                    className="w-full bg-zinc-950 border border-zinc-800 rounded-md px-2.5 py-2 text-zinc-100"
                  >
                    <option value="bearer">Bearer Token</option>
                    <option value="apikey">API Key Header</option>
                    <option value="oauth2">OAuth 2.0 Access Token</option>
                    <option value="basic">Basic Auth</option>
                  </select>
                </label>

                <label className="space-y-1">
                  <span className="text-zinc-400 block">Header HTTP</span>
                  <input
                    type="text"
                    value={authHeaderName}
                    onChange={(e) => setAuthHeaderName(e.target.value)}
                    className="w-full bg-zinc-950 border border-zinc-800 rounded-md px-2.5 py-2 font-mono text-zinc-100"
                  />
                </label>
              </div>

              <label className="block space-y-1">
                <span className="text-zinc-400 block">Variable de entorno para credenciales</span>
                <input
                  type="text"
                  value={tokenEnvVar}
                  onChange={(e) => setTokenEnvVar(e.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, "_"))}
                  placeholder="API_TOKEN"
                  className="w-full bg-zinc-950 border border-zinc-800 rounded-md px-2.5 py-2 font-mono text-zinc-100"
                />
              </label>

              <label className="block space-y-1">
                <span className="text-zinc-400 block">Endpoints requeridos</span>
                <textarea
                  value={endpointsDescription}
                  onChange={(e) => setEndpointsDescription(e.target.value)}
                  rows={3}
                  className="w-full bg-zinc-950 border border-zinc-800 rounded-md p-2.5 text-zinc-100 leading-relaxed"
                  placeholder="Describe qué recursos leer, crear o sincronizar..."
                />
              </label>

              <button
                type="button"
                onClick={handleSynthesizeConnector}
                disabled={synthesizing}
                className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-md bg-cyan-500 hover:bg-cyan-400 text-zinc-950 font-semibold transition-colors disabled:opacity-50"
              >
                <Sparkles className="w-4 h-4" />
                <span>{synthesizing ? "Generando conector..." : "Generar Conector (TS + Python)"}</span>
              </button>
            </div>
          </div>

          {/* Right column: Live Endpoint Tester + Generated Code (7 cols) */}
          <div className="lg:col-span-7 space-y-6">
            {errorMsg && (
              <div className="p-3.5 rounded-lg border border-red-800/60 bg-red-950/20 text-xs text-red-300 flex items-start gap-2">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{errorMsg}</span>
              </div>
            )}

            {noticeMsg && (
              <div className="p-3.5 rounded-lg border border-emerald-800/60 bg-emerald-950/20 text-xs text-emerald-300 flex items-center justify-between gap-2">
                <span className="flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  <span>{noticeMsg}</span>
                </span>
                <button
                  type="button"
                  onClick={onNavigateToWorkbench}
                  className="underline font-medium shrink-0"
                >
                  Abrir Workbench
                </button>
              </div>
            )}

            {/* Live Token & Endpoint Tester */}
            <div className="border border-zinc-800 rounded-lg bg-zinc-900/30 p-5 space-y-4 text-xs">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-zinc-800 pb-3">
                <div className="flex items-center gap-2 font-semibold text-zinc-100">
                  <KeyRound className="w-4 h-4 text-emerald-400" />
                  <span>Prueba en Vivo con Token de Sesión</span>
                </div>
                <span className="text-[11px] text-zinc-400">
                  El token solo vive en memoria durante esta sesión.
                </span>
              </div>

              <div className="space-y-1">
                <span className="text-zinc-400 block">
                  Token de acceso ({authType} · {authHeaderName})
                </span>
                <div className="flex gap-2">
                  <input
                    type={showToken ? "text" : "password"}
                    value={sessionToken}
                    onChange={(e) => setSessionToken(e.target.value)}
                    placeholder="Pega tu token aquí para probar el endpoint..."
                    className="flex-1 bg-zinc-950 border border-zinc-800 rounded-md px-3 py-2 font-mono text-zinc-100"
                  />
                  <button
                    type="button"
                    onClick={() => setShowToken((v) => !v)}
                    aria-label="Mostrar u ocultar token"
                    className="px-2.5 py-2 rounded-md border border-zinc-800 bg-zinc-950 text-zinc-400 hover:text-zinc-200"
                  >
                    {showToken ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              {activeConnector?.suggestedPaths && activeConnector.suggestedPaths.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-zinc-500 mr-1">Rutas detectadas:</span>
                  {activeConnector.suggestedPaths.map((ep, idx) => (
                    <button
                      key={idx}
                      type="button"
                      onClick={() => {
                        setTestMethod(ep.method);
                        setTestPath(ep.path);
                      }}
                      className="px-2 py-1 rounded-sm bg-zinc-950 hover:bg-zinc-800 border border-zinc-800 font-mono text-[11px] text-zinc-300"
                    >
                      {ep.method} {ep.path}
                    </button>
                  ))}
                </div>
              )}

              <div className="flex flex-col sm:flex-row gap-2">
                <select
                  value={testMethod}
                  onChange={(e) => setTestMethod(e.target.value as any)}
                  className="bg-zinc-950 border border-zinc-800 rounded-md px-2.5 py-2 font-mono text-zinc-100 sm:w-28"
                >
                  <option value="GET">GET</option>
                  <option value="POST">POST</option>
                  <option value="PUT">PUT</option>
                  <option value="PATCH">PATCH</option>
                  <option value="DELETE">DELETE</option>
                </select>
                <input
                  type="text"
                  value={testPath}
                  onChange={(e) => setTestPath(e.target.value)}
                  placeholder="/endpoint"
                  className="flex-1 bg-zinc-950 border border-zinc-800 rounded-md px-3 py-2 font-mono text-zinc-100"
                />
                <button
                  type="button"
                  onClick={handleTestEndpoint}
                  disabled={testing}
                  className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-md bg-emerald-500 hover:bg-emerald-400 text-zinc-950 font-semibold transition-colors disabled:opacity-50 whitespace-nowrap"
                >
                  <Play className="w-3.5 h-3.5 fill-current" />
                  <span>{testing ? "Probando..." : "Probar Endpoint"}</span>
                </button>
              </div>

              {["POST", "PUT", "PATCH"].includes(testMethod) && (
                <textarea
                  value={testBody}
                  onChange={(e) => setTestBody(e.target.value)}
                  rows={3}
                  placeholder='{"clave": "valor"}'
                  className="w-full bg-zinc-950 border border-zinc-800 rounded-md p-2.5 font-mono text-zinc-200"
                />
              )}

              {testResult && (
                <div className="border border-zinc-800 rounded-md bg-zinc-950 overflow-hidden">
                  <div className="px-3 py-2 border-b border-zinc-800 flex items-center justify-between font-mono tabular-nums text-[11px]">
                    <span className={testResult.ok ? "text-emerald-400 font-semibold" : "text-amber-400 font-semibold"}>
                      HTTP {testResult.status} {testResult.statusText}
                    </span>
                    <span className="text-zinc-400">
                      {testResult.latencyMs} ms · {testResult.contentType}
                    </span>
                  </div>
                  <pre className="p-3 font-mono text-xs text-zinc-300 overflow-x-auto max-h-56 leading-relaxed">
                    {testResult.bodyPreview || "(Respuesta vacía)"}
                  </pre>
                </div>
              )}
            </div>

            {/* Generated Connector Code Inspector */}
            <div className="border border-zinc-800 rounded-lg bg-zinc-900/30 overflow-hidden">
              <div className="px-4 py-3 border-b border-zinc-800 flex flex-wrap items-center justify-between gap-2 bg-zinc-900/60">
                <div className="flex items-center gap-1 p-1 bg-zinc-950 rounded-md border border-zinc-800">
                  <button
                    type="button"
                    onClick={() => setCodeLangTab("ts")}
                    className={`px-3 py-1 text-xs rounded-sm transition-colors ${
                      codeLangTab === "ts" ? "bg-zinc-800 text-zinc-50 font-medium" : "text-zinc-400 hover:text-zinc-200"
                    }`}
                  >
                    TypeScript
                  </button>
                  <button
                    type="button"
                    onClick={() => setCodeLangTab("py")}
                    className={`px-3 py-1 text-xs rounded-sm transition-colors ${
                      codeLangTab === "py" ? "bg-zinc-800 text-zinc-50 font-medium" : "text-zinc-400 hover:text-zinc-200"
                    }`}
                  >
                    Python
                  </button>
                </div>

                {activeConnector && (activeConnector.tsCode || activeConnector.pyCode) && (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={handleSendToWorkbench}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border border-zinc-700 text-xs text-zinc-200 hover:bg-zinc-800 transition-colors"
                    >
                      <ArrowRight className="w-3.5 h-3.5" />
                      <span>Enviar a Workbench</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleDownloadCode}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-zinc-100 hover:bg-white text-zinc-950 text-xs font-semibold transition-colors"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>Descargar .{codeLangTab}</span>
                    </button>
                  </div>
                )}
              </div>

              <div className="p-4 space-y-2">
                {activeConnector?.summary && (
                  <div className="text-xs text-zinc-400">{activeConnector.summary}</div>
                )}
                <pre className="bg-zinc-950 border border-zinc-800 rounded-md p-3 text-xs font-mono text-zinc-200 overflow-x-auto max-h-[340px] leading-relaxed">
                  {(codeLangTab === "ts" ? activeConnector?.tsCode : activeConnector?.pyCode) ||
                    "Configura la API y presiona 'Generar Conector (TS + Python)'."}
                </pre>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
