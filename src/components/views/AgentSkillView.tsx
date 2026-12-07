import React, { useEffect, useState } from "react";
import {
  KeyRound,
  Cpu,
  Terminal,
  Copy,
  Check,
  Download,
  ShieldAlert,
  Trash2,
  Ban,
  RefreshCw,
  Play,
  ShieldCheck,
  UserCheck,
  HardDrive,
} from "lucide-react";
import { useFirebase } from "../../contexts/FirebaseContext";
import {
  deleteAgentTokenFromFirestore,
  listUserAgentTokens,
  revokeAgentTokenInFirestore,
  saveAgentTokenMetadataToFirestore,
} from "../../services/firebase";
import {
  AgentSkillTokenRecord,
  SkillExecuteResult,
  SkillHardwareProfile,
  SkillTokenScope,
} from "../../types/nexus";

interface AgentSkillViewProps {
  onNavigateToAuth?: () => void;
}

export const AgentSkillView: React.FC<AgentSkillViewProps> = ({ onNavigateToAuth }) => {
  const { user, authReady } = useFirebase();

  const [tokens, setTokens] = useState<AgentSkillTokenRecord[]>([]);
  const [loadingTokens, setLoadingTokens] = useState(false);

  const [label, setLabel] = useState("Agente Externo");
  const [scope, setScope] = useState<SkillTokenScope>("full_skill");
  const [issuing, setIssuing] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  // One-time revealed raw token + active test session token in memory only
  const [newlyIssuedToken, setNewlyIssuedToken] = useState<string | null>(null);
  const [testTokenInput, setTestTokenInput] = useState<string>("");
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Live hardware & manifest
  const [hardware, setHardware] = useState<SkillHardwareProfile | null>(null);
  const [checkingHardware, setCheckingHardware] = useState(false);
  const [skillMarkdown, setSkillMarkdown] = useState<string>("");

  // Live Skill execution tester
  const [guideTab, setGuideTab] = useState<"skill_md" | "curl" | "python" | "typescript">("curl");
  const [testLanguage, setTestLanguage] = useState<"python" | "node" | "typescript" | "c" | "cpp">("python");
  const [testCode, setTestCode] = useState<string>(
    'import os, platform\nprint("host:", platform.machine(), "seed:", os.environ.get("NEXUS_SEED"))'
  );
  const [runningSkill, setRunningSkill] = useState(false);
  const [execResult, setExecResult] = useState<SkillExecuteResult | null>(null);
  const [verifySummary, setVerifySummary] = useState<{
    allPassed: boolean;
    highestLevel: string;
    verificationDigest: string;
    passedCount: number;
    totalCount: number;
  } | null>(null);

  const baseUrl = typeof window !== "undefined" ? window.location.origin : "http://localhost:3000";

  useEffect(() => {
    fetch("/api/skill/manifest")
      .then((r) => r.json())
      .then((data) => {
        if (typeof data?.skillMarkdown === "string") {
          setSkillMarkdown(data.skillMarkdown);
        }
      })
      .catch(() => {
        // Non-fatal
      });
  }, []);

  const loadTokens = async (uid: string) => {
    setLoadingTokens(true);
    try {
      const list = await listUserAgentTokens(uid);
      setTokens(list);
    } catch (err: any) {
      setErrorMsg(err?.message || "No se pudieron cargar los tokens de tu cuenta.");
    } finally {
      setLoadingTokens(false);
    }
  };

  useEffect(() => {
    if (authReady && user?.uid && user.emailVerified) {
      loadTokens(user.uid);
    } else {
      setTokens([]);
    }
  }, [authReady, user?.uid, user?.emailVerified]);

  const handleCopy = async (id: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedId(id);
      setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 2000);
    } catch {
      setErrorMsg("No se pudo copiar al portapapeles.");
    }
  };

  const handleIssueToken = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || !user.emailVerified) {
      setErrorMsg("Debes iniciar sesión con un correo verificado para emitir API_KEY_TOKEN_NEXUS.");
      return;
    }

    setIssuing(true);
    setErrorMsg(null);
    setStatusMsg(null);

    try {
      const idToken = await user.getIdToken();
      const res = await fetch("/api/skill/tokens/issue", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          label: label.trim() || "Agente Externo",
          scope,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "No se pudo emitir el token.");
      }

      await saveAgentTokenMetadataToFirestore(user.uid, {
        tokenId: data.tokenId,
        label: data.label,
        tokenPrefix: data.tokenPrefix,
        tokenHash: data.tokenHash,
        scope: data.scope,
      });

      setNewlyIssuedToken(data.token);
      setTestTokenInput(data.token);
      if (data.hardware) setHardware(data.hardware);
      setStatusMsg(`API_KEY_TOKEN_NEXUS emitido y vinculado a tu cuenta (${data.workspaceId}).`);
      await loadTokens(user.uid);
    } catch (err: any) {
      setErrorMsg(err?.message || "Error al generar el token.");
    } finally {
      setIssuing(false);
    }
  };

  const handleRevokeToken = async (tokenId: string) => {
    if (!user) return;
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const idToken = await user.getIdToken();
      const res = await fetch("/api/skill/tokens/revoke", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({ tokenId }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Error al revocar en el servidor.");
      }
      await revokeAgentTokenInFirestore(tokenId);
      setStatusMsg("Token revocado de forma permanente en servidor y registro de cuenta.");
      await loadTokens(user.uid);
    } catch (err: any) {
      setErrorMsg(err?.message || "No se pudo revocar el token.");
    }
  };

  const handleDeleteToken = async (tokenId: string) => {
    if (!user) return;
    setErrorMsg(null);
    try {
      const idToken = await user.getIdToken();
      await fetch("/api/skill/tokens/revoke", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({ tokenId }),
      }).catch(() => {});
      await deleteAgentTokenFromFirestore(tokenId);
      await loadTokens(user.uid);
    } catch (err: any) {
      setErrorMsg(err?.message || "No se pudo eliminar el registro del token.");
    }
  };

  const handleCheckHardware = async () => {
    const activeKey = testTokenInput.trim();
    if (!activeKey) {
      setErrorMsg("Ingresa o genera un API_KEY_TOKEN_NEXUS para consultar el hardware asignado.");
      return;
    }
    setCheckingHardware(true);
    setErrorMsg(null);
    try {
      const res = await fetch("/api/skill/hardware", {
        headers: {
          Authorization: `Bearer ${activeKey}`,
        },
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Token rechazado al consultar hardware.");
      }
      setHardware(data.hardware);
      setStatusMsg(`Conexión verificada para '${data.tokenLabel}' (${data.hardware.workspaceId}).`);
    } catch (err: any) {
      setErrorMsg(err?.message || "No se pudo consultar el hardware.");
    } finally {
      setCheckingHardware(false);
    }
  };

  const handleRunSkillTest = async () => {
    const activeKey = testTokenInput.trim();
    if (!activeKey) {
      setErrorMsg("Ingresa o genera un API_KEY_TOKEN_NEXUS para ejecutar en el hardware aislado.");
      return;
    }
    setRunningSkill(true);
    setErrorMsg(null);
    setVerifySummary(null);

    const extMap = {
      python: "skill_probe.py",
      node: "skill_probe.mjs",
      typescript: "skill_probe.ts",
      c: "skill_probe.c",
      cpp: "skill_probe.cpp",
    };

    try {
      const res = await fetch("/api/skill/execute", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${activeKey}`,
        },
        body: JSON.stringify({
          language: testLanguage,
          filename: extMap[testLanguage],
          code: testCode,
          seed: 42,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Fallo en /api/skill/execute.");
      }
      setExecResult(data);
      if (data.hardware) setHardware(data.hardware);
    } catch (err: any) {
      setErrorMsg(err?.message || "Error al ejecutar la skill.");
    } finally {
      setRunningSkill(false);
    }
  };

  const handleVerifySkillWorkspace = async () => {
    const activeKey = testTokenInput.trim();
    if (!activeKey) {
      setErrorMsg("Ingresa o genera un API_KEY_TOKEN_NEXUS para ejecutar V1–V7.");
      return;
    }
    setRunningSkill(true);
    setErrorMsg(null);
    try {
      const res = await fetch("/api/skill/verify", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${activeKey}`,
        },
        body: JSON.stringify({ seed: 42, domain: "MORPH" }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Fallo en /api/skill/verify.");
      }
      const results = Array.isArray(data.results) ? data.results : [];
      setVerifySummary({
        allPassed: Boolean(data.allPassed),
        highestLevel: String(data.highestLevel || "V1"),
        verificationDigest: String(data.verificationDigest || ""),
        passedCount: results.filter((r: any) => r.status === "passed").length,
        totalCount: results.length,
      });
    } catch (err: any) {
      setErrorMsg(err?.message || "Error ejecutando V1–V7 en el espacio aislado.");
    } finally {
      setRunningSkill(false);
    }
  };

  const handleDownloadSkillMd = () => {
    const content =
      skillMarkdown ||
      `# NEXUS Execution & Verification Skill\n\nBase URL: ${baseUrl}\nHeader: Authorization: Bearer <API_KEY_TOKEN_NEXUS>\n`;
    const blob = new Blob([content], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "NEXUS_SKILL.md";
    a.click();
    URL.revokeObjectURL(url);
  };

  const displayToken = newlyIssuedToken || testTokenInput.trim() || "nxs_live_TU_API_KEY_TOKEN_NEXUS";

  const snippets: Record<"skill_md" | "curl" | "python" | "typescript", string> = {
    skill_md: skillMarkdown || `Cargando manifiesto desde ${baseUrl}/api/skill/manifest...`,
    curl: `export API_KEY_TOKEN_NEXUS="${displayToken}"

# 1. Consultar hardware independiente asignado a tu cuenta
curl -sS "${baseUrl}/api/skill/hardware" \\
  -H "Authorization: Bearer $API_KEY_TOKEN_NEXUS"

# 2. Ejecutar código en tu sandbox aislado (Python / Node / TS / C / C++)
curl -sS -X POST "${baseUrl}/api/skill/execute" \\
  -H "Authorization: Bearer $API_KEY_TOKEN_NEXUS" \\
  -H "Content-Type: application/json" \\
  -d '{
    "language": "python",
    "filename": "worker.py",
    "code": "import os\\nprint(\\"NEXUS_OK\\", os.environ.get(\\"NEXUS_SEED\\"))",
    "seed": 42
  }'

# 3. Ejecutar verificación formal V1–V7 sobre tu espacio aislado
curl -sS -X POST "${baseUrl}/api/skill/verify" \\
  -H "Authorization: Bearer $API_KEY_TOKEN_NEXUS" \\
  -H "Content-Type: application/json" \\
  -d '{"seed": 42, "domain": "MORPH"}'`,
    python: `import json, os, urllib.request

BASE_URL = "${baseUrl}"
API_KEY_TOKEN_NEXUS = os.environ.get("API_KEY_TOKEN_NEXUS", "${displayToken}")

def nexus_skill_execute(language: str, filename: str, code: str, seed: int = 42):
    req = urllib.request.Request(
        f"{BASE_URL}/api/skill/execute",
        data=json.dumps({
            "language": language,
            "filename": filename,
            "code": code,
            "seed": seed,
        }).encode("utf-8"),
        headers={
            "Content-Type": "application/json",
            "Authorization": f"Bearer {API_KEY_TOKEN_NEXUS}",
        },
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=15) as resp:
        return json.loads(resp.read().decode("utf-8"))

print(nexus_skill_execute("python", "task.py", "print('Ejecutado en hardware NEXUS')"))`,
    typescript: `const BASE_URL = "${baseUrl}";
const API_KEY_TOKEN_NEXUS = process.env.API_KEY_TOKEN_NEXUS || "${displayToken}";

export async function runOnNexusHardware(code: string, language: "python" | "node" | "typescript" | "c" | "cpp" = "typescript") {
  const res = await fetch(\`\${BASE_URL}/api/skill/execute\`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: \`Bearer \${API_KEY_TOKEN_NEXUS}\`,
    },
    body: JSON.stringify({ language, code, seed: 42 }),
  });
  return res.json();
}`,
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="pb-4 border-b border-zinc-800/80 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-xl font-semibold tracking-tight text-zinc-50">
            Skill de Ejecución para Agentes Externos (API_KEY_TOKEN_NEXUS)
          </h1>
          <p className="text-sm text-zinc-400">
            Conecta agentes externos (Claude Code, Cursor o scripts propios) a tu cuenta NEXUS para ejecutar en hardware independiente aislado por usuario, verificar V1–V7 y firmar evidencia Ed25519.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleDownloadSkillMd}
            className="inline-flex items-center gap-2 px-3.5 py-2 rounded-md border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 text-xs font-medium text-zinc-100 transition-colors"
          >
            <Download className="w-3.5 h-3.5 text-cyan-400" />
            Descargar NEXUS_SKILL.md
          </button>
          <button
            type="button"
            onClick={handleCheckHardware}
            disabled={checkingHardware}
            className="inline-flex items-center gap-2 px-3.5 py-2 rounded-md bg-cyan-500 hover:bg-cyan-400 disabled:opacity-50 text-zinc-950 text-xs font-semibold transition-colors"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${checkingHardware ? "animate-spin" : ""}`} />
            Inspeccionar Hardware
          </button>
        </div>
      </div>

      {errorMsg && (
        <div className="p-3.5 rounded-md border border-rose-800/60 bg-rose-950/30 text-xs text-rose-200 flex items-start gap-2.5">
          <ShieldAlert className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
          <span>{errorMsg}</span>
        </div>
      )}

      {statusMsg && (
        <div className="p-3.5 rounded-md border border-emerald-800/60 bg-emerald-950/25 text-xs text-emerald-200 flex items-start gap-2.5">
          <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
          <span>{statusMsg}</span>
        </div>
      )}

      {/* Account Gate + Token Issuance */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-7 border border-zinc-800 rounded-lg bg-zinc-900/40 p-5 space-y-5">
          <div className="flex items-center justify-between border-b border-zinc-800 pb-3">
            <div className="flex items-center gap-2 text-sm font-semibold text-zinc-100">
              <KeyRound className="w-4 h-4 text-cyan-400" />
              <span>Llaves API_KEY_TOKEN_NEXUS por Cuenta</span>
            </div>
            {user && (
              <span className="text-xs font-mono text-zinc-400 tabular-nums">
                UID: {user.uid.slice(0, 12)}...
              </span>
            )}
          </div>

          {!authReady ? (
            <div className="text-xs text-zinc-400 py-4">Verificando sesión de usuario...</div>
          ) : !user || !user.emailVerified ? (
            <div className="p-4 rounded-md border border-amber-800/60 bg-amber-950/20 space-y-3">
              <div className="flex items-start gap-2.5 text-xs text-amber-200">
                <UserCheck className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                <div>
                  <p className="font-semibold text-amber-100">Cuenta verificada requerida</p>
                  <p className="mt-1 text-amber-200/80">
                    Cada <code className="font-mono">API_KEY_TOKEN_NEXUS</code> aísla un workspace y hardware de ejecución exclusivo para tu usuario. Inicia sesión y verifica tu correo para emitir o revocar llaves.
                  </p>
                </div>
              </div>
              {onNavigateToAuth && (
                <button
                  type="button"
                  onClick={onNavigateToAuth}
                  className="px-3.5 py-1.5 rounded-md bg-amber-500 hover:bg-amber-400 text-zinc-950 text-xs font-semibold transition-colors"
                >
                  Ir a Mi Cuenta / Iniciar Sesión
                </button>
              )}
            </div>
          ) : (
            <>
              <form onSubmit={handleIssueToken} className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end">
                <div className="sm:col-span-5 space-y-1.5">
                  <label className="block text-xs font-medium text-zinc-300">
                    Nombre del agente conectado
                  </label>
                  <input
                    type="text"
                    value={label}
                    onChange={(e) => setLabel(e.target.value)}
                    maxLength={80}
                    required
                    placeholder="Ej. Claude Code · Agente CI"
                    className="w-full px-3 py-2 rounded-md border border-zinc-700 bg-zinc-950 text-xs text-zinc-100 focus:outline-none focus:border-cyan-500"
                  />
                </div>
                <div className="sm:col-span-4 space-y-1.5">
                  <label className="block text-xs font-medium text-zinc-300">Alcance de ejecución</label>
                  <select
                    value={scope}
                    onChange={(e) => setScope(e.target.value as SkillTokenScope)}
                    className="w-full px-3 py-2 rounded-md border border-zinc-700 bg-zinc-950 text-xs text-zinc-100 focus:outline-none focus:border-cyan-500"
                  >
                    <option value="full_skill">full_skill (Ejecutar + V1–V7 + CSG)</option>
                    <option value="verify_only">verify_only (Solo hardware + V1–V7)</option>
                  </select>
                </div>
                <div className="sm:col-span-3">
                  <button
                    type="submit"
                    disabled={issuing}
                    className="w-full px-3.5 py-2 rounded-md bg-cyan-500 hover:bg-cyan-400 disabled:opacity-50 text-zinc-950 text-xs font-semibold transition-colors"
                  >
                    {issuing ? "Generando..." : "Generar Token"}
                  </button>
                </div>
              </form>

              {newlyIssuedToken && (
                <div className="p-4 rounded-md border border-cyan-700/70 bg-cyan-950/25 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-cyan-300">
                      Guarda tu API_KEY_TOKEN_NEXUS ahora (solo se muestra una vez)
                    </span>
                    <button
                      type="button"
                      onClick={() => handleCopy("new_token", newlyIssuedToken)}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded bg-cyan-500 hover:bg-cyan-400 text-zinc-950 text-xs font-semibold"
                    >
                      {copiedId === "new_token" ? (
                        <>
                          <Check className="w-3.5 h-3.5" /> Copiado
                        </>
                      ) : (
                        <>
                          <Copy className="w-3.5 h-3.5" /> Copiar Token
                        </>
                      )}
                    </button>
                  </div>
                  <div className="p-2.5 rounded bg-zinc-950 border border-zinc-800 font-mono text-xs text-cyan-200 break-all select-all">
                    {newlyIssuedToken}
                  </div>
                </div>
              )}

              {/* Registered Tokens List */}
              <div className="space-y-2">
                <div className="flex items-center justify-between text-xs text-zinc-400">
                  <span>Tokens registrados en tu cuenta ({tokens.length})</span>
                  {loadingTokens && <span>Actualizando...</span>}
                </div>

                {tokens.length === 0 ? (
                  <div className="p-4 rounded-md border border-zinc-800 bg-zinc-950/50 text-xs text-zinc-500">
                    Aún no has emitido ningún API_KEY_TOKEN_NEXUS para esta cuenta.
                  </div>
                ) : (
                  <div className="border border-zinc-800 rounded-md overflow-hidden divide-y divide-zinc-800/80">
                    {tokens.map((t) => (
                      <div
                        key={t.id}
                        className="p-3 bg-zinc-950/60 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                      >
                        <div className="space-y-1 min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-xs font-semibold text-zinc-100">{t.label}</span>
                            <span
                              className={`px-1.5 py-0.5 rounded text-[11px] font-mono ${
                                t.status === "active"
                                  ? "bg-emerald-950/60 text-emerald-300 border border-emerald-800/60"
                                  : "bg-rose-950/60 text-rose-300 border border-rose-800/60"
                              }`}
                            >
                              {t.status === "active" ? "ACTIVO" : "REVOCADO"}
                            </span>
                            <span className="px-1.5 py-0.5 rounded bg-zinc-900 border border-zinc-800 text-[11px] font-mono text-zinc-300">
                              {t.scope}
                            </span>
                          </div>
                          <div className="text-[11px] font-mono text-zinc-400 tabular-nums truncate">
                            Prefijo: {t.tokenPrefix} · Emitido: {new Date(t.createdAt).toLocaleString()}
                          </div>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          {t.status === "active" && (
                            <button
                              type="button"
                              onClick={() => handleRevokeToken(t.id)}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-amber-800/60 bg-amber-950/30 hover:bg-amber-950/60 text-[11px] text-amber-200 transition-colors"
                            >
                              <Ban className="w-3 h-3" />
                              Revocar
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => handleDeleteToken(t.id)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-zinc-800 bg-zinc-900 hover:bg-rose-950/50 hover:border-rose-800/60 text-[11px] text-zinc-300 hover:text-rose-200 transition-colors"
                          >
                            <Trash2 className="w-3 h-3" />
                            Eliminar
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}
        </div>

        {/* Independent Execution Hardware Card */}
        <div className="lg:col-span-5 border border-zinc-800 rounded-lg bg-zinc-900/40 p-5 space-y-4">
          <div className="flex items-center justify-between border-b border-zinc-800 pb-3">
            <div className="flex items-center gap-2 text-sm font-semibold text-zinc-100">
              <Cpu className="w-4 h-4 text-cyan-400" />
              <span>Hardware Independiente Asignado</span>
            </div>
            <span className="text-[11px] font-mono text-emerald-300">AISLADO POR UID</span>
          </div>

          {!hardware ? (
            <div className="p-4 rounded-md border border-zinc-800 bg-zinc-950/60 space-y-3 text-xs text-zinc-400">
              <p>
                Genera un token o pega un <code className="font-mono text-zinc-200">API_KEY_TOKEN_NEXUS</code> activo y pulsa <strong>Inspeccionar Hardware</strong> para consultar en vivo CPU, RAM, compiladores y el directorio confinado asignado a tu cuenta.
              </p>
              <div className="space-y-1.5">
                <label className="block text-[11px] text-zinc-400">Token de prueba en sesión (memoria)</label>
                <input
                  type="password"
                  value={testTokenInput}
                  onChange={(e) => setTestTokenInput(e.target.value)}
                  placeholder="nxs_live_..."
                  className="w-full px-3 py-2 rounded-md border border-zinc-700 bg-zinc-950 text-xs font-mono text-zinc-100 focus:outline-none focus:border-cyan-500"
                />
              </div>
            </div>
          ) : (
            <div className="space-y-3 text-xs">
              <div className="grid grid-cols-2 gap-2.5">
                <div className="p-3 rounded-md border border-zinc-800 bg-zinc-950/70">
                  <div className="text-[11px] text-zinc-500">Núcleos / Arquitectura</div>
                  <div className="mt-1 font-mono font-semibold text-zinc-100 tabular-nums">
                    {hardware.cores} vCPU · {hardware.platform}
                  </div>
                  <div className="mt-0.5 text-[11px] text-zinc-400 truncate" title={hardware.cpuModel}>
                    {hardware.cpuModel}
                  </div>
                </div>
                <div className="p-3 rounded-md border border-zinc-800 bg-zinc-950/70">
                  <div className="text-[11px] text-zinc-500">Memoria Libre / Total</div>
                  <div className="mt-1 font-mono font-semibold text-cyan-300 tabular-nums">
                    {hardware.freeMemoryMb} / {hardware.totalMemoryMb} MB
                  </div>
                  <div className="mt-0.5 text-[11px] text-zinc-400 tabular-nums">
                    Carga 1m: {hardware.loadAvg1m}
                  </div>
                </div>
              </div>

              <div className="p-3 rounded-md border border-zinc-800 bg-zinc-950/70 space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] text-zinc-500 flex items-center gap-1.5">
                    <HardDrive className="w-3.5 h-3.5 text-cyan-400" />
                    Workspace Aislado
                  </span>
                  <span className="font-mono text-[11px] text-zinc-200 tabular-nums">
                    {hardware.workspaceFilesCount} archivo(s)
                  </span>
                </div>
                <div className="font-mono text-xs text-emerald-300 truncate">
                  /sandbox/{hardware.workspaceId}
                </div>
                <div className="text-[11px] font-mono text-zinc-500 truncate">
                  Clave CSG: {hardware.csgPublicKeyFingerprint}
                </div>
              </div>

              <div className="p-3 rounded-md border border-zinc-800 bg-zinc-950/70 space-y-2">
                <div className="text-[11px] text-zinc-400 font-medium">Runtimes y Compiladores Activos</div>
                <div className="grid grid-cols-2 gap-1.5 font-mono text-[11px]">
                  <div className="px-2 py-1 rounded bg-zinc-900 border border-zinc-800 text-zinc-200 truncate">
                    Python: {hardware.runtimes.python3 || "No"}
                  </div>
                  <div className="px-2 py-1 rounded bg-zinc-900 border border-zinc-800 text-zinc-200 truncate">
                    Node: {hardware.runtimes.node}
                  </div>
                  <div className="px-2 py-1 rounded bg-zinc-900 border border-zinc-800 text-zinc-200 truncate">
                    TS (tsx): {hardware.runtimes.tsx || "No"}
                  </div>
                  <div className="px-2 py-1 rounded bg-zinc-900 border border-zinc-800 text-zinc-200 truncate">
                    GCC/G++: {hardware.runtimes.gcc ? "C11/C++17" : "No"}
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Live Execution Tester + Integration Snippets */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Live Tester */}
        <div className="lg:col-span-6 border border-zinc-800 rounded-lg bg-zinc-900/40 p-5 space-y-4">
          <div className="flex items-center justify-between border-b border-zinc-800 pb-3">
            <div className="flex items-center gap-2 text-sm font-semibold text-zinc-100">
              <Terminal className="w-4 h-4 text-cyan-400" />
              <span>Probar Skill en Vivo (/api/skill/execute)</span>
            </div>
            <select
              value={testLanguage}
              onChange={(e) => setTestLanguage(e.target.value as any)}
              className="px-2.5 py-1 rounded border border-zinc-700 bg-zinc-950 text-xs text-zinc-200"
            >
              <option value="python">Python 3</option>
              <option value="node">Node.js</option>
              <option value="typescript">TypeScript (tsx)</option>
              <option value="c">C (gcc)</option>
              <option value="cpp">C++17 (g++)</option>
            </select>
          </div>

          <div className="space-y-1.5">
            <label className="block text-xs text-zinc-400">API_KEY_TOKEN_NEXUS (solo en memoria de sesión)</label>
            <input
              type="password"
              value={testTokenInput}
              onChange={(e) => setTestTokenInput(e.target.value)}
              placeholder="Pega aquí tu nxs_live_..."
              className="w-full px-3 py-2 rounded-md border border-zinc-700 bg-zinc-950 text-xs font-mono text-zinc-100 focus:outline-none focus:border-cyan-500"
            />
          </div>

          <div className="space-y-1.5">
            <label className="block text-xs text-zinc-400">Código para ejecutar en tu hardware aislado</label>
            <textarea
              value={testCode}
              onChange={(e) => setTestCode(e.target.value)}
              rows={5}
              className="w-full p-3 rounded-md border border-zinc-700 bg-zinc-950 font-mono text-xs text-zinc-100 focus:outline-none focus:border-cyan-500"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={handleRunSkillTest}
              disabled={runningSkill}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md bg-cyan-500 hover:bg-cyan-400 disabled:opacity-50 text-zinc-950 text-xs font-semibold transition-colors"
            >
              <Play className="w-3.5 h-3.5" />
              {runningSkill ? "Ejecutando..." : "Ejecutar como Agente"}
            </button>
            <button
              type="button"
              onClick={handleVerifySkillWorkspace}
              disabled={runningSkill}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 disabled:opacity-50 text-zinc-100 text-xs font-medium transition-colors"
            >
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
              Verificar V1–V7 en Espacio Aislado
            </button>
          </div>

          {execResult && (
            <div className="p-3.5 rounded-md border border-zinc-800 bg-zinc-950 space-y-2 text-xs font-mono">
              <div className="flex items-center justify-between text-[11px]">
                <span className={execResult.ok ? "text-emerald-400" : "text-rose-400"}>
                  exitCode={execResult.exitCode} · {execResult.durationMs}ms · {execResult.filename}
                </span>
                <span className="text-zinc-500 tabular-nums">
                  {execResult.sha256?.slice(0, 18)}...
                </span>
              </div>
              {execResult.stdout && (
                <pre className="text-zinc-200 whitespace-pre-wrap break-words max-h-40 overflow-auto">
                  {Array.isArray(execResult.stdout) ? execResult.stdout.join("\n") : execResult.stdout}
                </pre>
              )}
              {execResult.stderr && (
                <pre className="text-rose-300 whitespace-pre-wrap break-words max-h-32 overflow-auto">
                  {Array.isArray(execResult.stderr) ? execResult.stderr.join("\n") : execResult.stderr}
                </pre>
              )}
            </div>
          )}

          {verifySummary && (
            <div className="p-3.5 rounded-md border border-emerald-800/60 bg-emerald-950/20 text-xs font-mono space-y-1">
              <div className="text-emerald-300 font-semibold tabular-nums">
                V1–V7 en espacio aislado: {verifySummary.passedCount}/{verifySummary.totalCount} aprobados · Máximo nivel {verifySummary.highestLevel}
              </div>
              <div className="text-[11px] text-zinc-400 break-all tabular-nums">
                Digest: {verifySummary.verificationDigest}
              </div>
            </div>
          )}
        </div>

        {/* Integration Guide */}
        <div className="lg:col-span-6 border border-zinc-800 rounded-lg bg-zinc-900/40 p-5 space-y-4 flex flex-col">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-800 pb-3">
            <div className="flex items-center gap-1 p-1 bg-zinc-950 rounded-md border border-zinc-800">
              {(
                [
                  ["curl", "cURL"],
                  ["python", "Python"],
                  ["typescript", "TypeScript"],
                  ["skill_md", "SKILL.md"],
                ] as const
              ).map(([id, text]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setGuideTab(id)}
                  className={`px-2.5 py-1 text-xs font-medium rounded-sm transition-colors ${
                    guideTab === id ? "bg-zinc-800 text-zinc-50" : "text-zinc-400 hover:text-zinc-200"
                  }`}
                >
                  {text}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() => handleCopy(`guide_${guideTab}`, snippets[guideTab])}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 text-xs text-zinc-200"
            >
              {copiedId === `guide_${guideTab}` ? (
                <>
                  <Check className="w-3.5 h-3.5 text-emerald-400" /> Copiado
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5 text-cyan-400" /> Copiar
                </>
              )}
            </button>
          </div>

          <pre className="flex-1 p-3.5 rounded-md border border-zinc-800 bg-zinc-950 font-mono text-[11px] leading-relaxed text-zinc-300 overflow-auto max-h-[380px] whitespace-pre">
            {snippets[guideTab]}
          </pre>
        </div>
      </div>
    </div>
  );
};
