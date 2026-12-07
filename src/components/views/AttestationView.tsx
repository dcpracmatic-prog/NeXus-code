import React, { useState, useEffect } from "react";
import {
  CsgWorkAttestation,
  NexusWorkbenchConfig,
  VerificationLevelResult,
  WorkspaceFile,
} from "../../types/nexus";
import { useFirebase } from "../../contexts/FirebaseContext";
import { downloadJsonFile } from "../../utils/repoExport";
import { ShieldCheck, KeyRound, Download, CheckCircle2, XCircle, Send } from "lucide-react";

interface AttestationViewProps {
  config: NexusWorkbenchConfig;
  files: WorkspaceFile[];
  verificationResults: VerificationLevelResult[];
  verificationDigest: string;
  executionDigest: string;
  attestation: CsgWorkAttestation | null;
  onUpdateAttestation: (att: CsgWorkAttestation) => void;
  onPromoteComplete: () => void;
}

export const AttestationView: React.FC<AttestationViewProps> = ({
  config,
  files,
  verificationResults,
  verificationDigest,
  executionDigest,
  attestation,
  onUpdateAttestation,
  onPromoteComplete,
}) => {
  const { user } = useFirebase();
  const [authorship, setAuthorship] = useState(
    user?.displayName || user?.email || ""
  );
  const [artifactName, setArtifactName] = useState(files[0]?.name || "");
  const [signing, setSigning] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [verifyOutcome, setVerifyOutcome] = useState<{
    valid: boolean;
    reason: string;
  } | null>(null);
  const [editableJson, setEditableJson] = useState<string>(
    attestation ? JSON.stringify(attestation, null, 2) : ""
  );

  useEffect(() => {
    if (!authorship && (user?.displayName || user?.email)) {
      setAuthorship(user.displayName || user.email || "");
    }
  }, [user, authorship]);

  useEffect(() => {
    if (files.length > 0 && !files.some((f) => f.name === artifactName)) {
      setArtifactName(files[0].name);
    }
  }, [files, artifactName]);

  const highestPassed =
    verificationResults.filter((r) => r.status === "passed").slice(-1)[0]?.level || "V1";

  const handleSignAttestation = async () => {
    if (!artifactName.trim()) {
      setErrorMsg("Agrega o selecciona un artefacto en el Workspace antes de firmar.");
      return;
    }
    setSigning(true);
    setErrorMsg(null);
    setVerifyOutcome(null);
    try {
      const matchedFile = files.find((f) => f.name === artifactName);
      const res = await fetch("/api/csg/attest", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          project: config.activeDomain,
          domain: config.activeDomain,
          artifact: artifactName,
          artifactContent: matchedFile?.content || "",
          authorship: authorship.trim() || "Ingeniero NEXUS",
          environment: "NEXUS Sandbox",
          executionDigest: executionDigest || "pending",
          testsDigest: verificationDigest || "pending",
          evidenceHashes: verificationResults
            .filter((r) => r.status === "passed")
            .map((r) => `${r.level}:${r.durationMs}ms`),
          verificationHighestLevel: highestPassed,
          seed: config.reproducibilitySeed,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Error firmando manifiesto");
      onUpdateAttestation(data);
      setEditableJson(JSON.stringify(data, null, 2));
    } catch (err: any) {
      setErrorMsg(err.message || "Error generando firma Ed25519.");
    } finally {
      setSigning(false);
    }
  };

  const handleVerifySignature = async () => {
    if (!editableJson.trim()) return;
    setVerifying(true);
    try {
      const parsed = JSON.parse(editableJson);
      const res = await fetch("/api/csg/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(parsed),
      });
      const data = await res.json();
      setVerifyOutcome({ valid: Boolean(data.valid), reason: data.reason });
    } catch (err: any) {
      setVerifyOutcome({ valid: false, reason: "JSON inválido: " + err.message });
    } finally {
      setVerifying(false);
    }
  };

  const handlePromoteArtifact = () => {
    if (!attestation) return;
    const promoted: CsgWorkAttestation = {
      ...attestation,
      status: "PROMOTED",
    };
    onUpdateAttestation(promoted);
    setEditableJson(JSON.stringify(promoted, null, 2));
    onPromoteComplete();
  };

  return (
    <div className="space-y-8">
      <div className="pb-4 border-b border-zinc-800/80 space-y-1">
        <h1 className="text-xl font-semibold tracking-tight text-zinc-50">
          Procedencia CSG (Opcional · Texto Plano)
        </h1>
        <p className="text-sm text-zinc-400">
          Emite un manifiesto legible firmado con SHA-256 / Ed25519 para acreditar autoría e integridad sin encriptar el código fuente.
        </p>
      </div>

      {errorMsg && (
        <div className="px-4 py-3 rounded-md border border-red-900/50 bg-red-950/20 text-xs text-red-300">
          {errorMsg}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div className="lg:col-span-6 border border-zinc-800 rounded-lg bg-zinc-900/30 p-5 space-y-4">
          <h2 className="text-sm font-semibold text-zinc-100">
            Emitir Certificado de Trabajo (Ed25519)
          </h2>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
            <label className="space-y-1">
              <span className="text-zinc-400 block">Identidad firmante</span>
              <input
                type="text"
                value={authorship}
                onChange={(e) => setAuthorship(e.target.value)}
                placeholder="Nombre o correo del responsable"
                className="w-full bg-zinc-950 border border-zinc-800 rounded-md px-3 py-2 text-zinc-100"
              />
            </label>
            <label className="space-y-1">
              <span className="text-zinc-400 block">Artefacto</span>
              {files.length > 0 ? (
                <select
                  value={artifactName}
                  onChange={(e) => setArtifactName(e.target.value)}
                  className="w-full bg-zinc-950 border border-zinc-800 rounded-md px-3 py-2 font-mono text-zinc-100"
                >
                  {files.map((f) => (
                    <option key={f.name} value={f.name}>
                      {f.name}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  type="text"
                  value={artifactName}
                  onChange={(e) => setArtifactName(e.target.value)}
                  placeholder="Nombre del archivo en workspace..."
                  className="w-full bg-zinc-950 border border-zinc-800 rounded-md px-3 py-2 font-mono text-zinc-100"
                />
              )}
            </label>
          </div>

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={handleSignAttestation}
              disabled={signing}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-md bg-cyan-500 hover:bg-cyan-400 text-zinc-950 text-xs font-semibold transition-colors disabled:opacity-50"
            >
              <KeyRound className="w-3.5 h-3.5" />
              <span>{signing ? "Firmando Ed25519..." : "Generar Firma Ed25519"}</span>
            </button>

            {attestation && attestation.status !== "PROMOTED" && (
              <button
                type="button"
                onClick={handlePromoteArtifact}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-md bg-amber-500 hover:bg-amber-400 text-zinc-950 text-xs font-semibold transition-colors"
              >
                <Send className="w-3.5 h-3.5" />
                <span>Aprobar Promoción</span>
              </button>
            )}
          </div>

          {attestation && (
            <div className="border border-zinc-800 rounded-md overflow-hidden">
              <table className="w-full text-xs">
                <tbody className="divide-y divide-zinc-800/80">
                  <tr>
                    <td className="px-3 py-2 text-zinc-400 w-32">Proyecto</td>
                    <td className="px-3 py-2 font-mono text-zinc-100">{attestation.project}</td>
                  </tr>
                  <tr>
                    <td className="px-3 py-2 text-zinc-400">Artefacto</td>
                    <td className="px-3 py-2 font-mono text-zinc-100">{attestation.artifact}</td>
                  </tr>
                  <tr>
                    <td className="px-3 py-2 text-zinc-400">Autoría</td>
                    <td className="px-3 py-2 text-zinc-200">{attestation.authorship}</td>
                  </tr>
                  <tr>
                    <td className="px-3 py-2 text-zinc-400">Hash SHA-256</td>
                    <td className="px-3 py-2 font-mono text-cyan-300 break-all tabular-nums">
                      {attestation.artifactSha256}
                    </td>
                  </tr>
                  <tr>
                    <td className="px-3 py-2 text-zinc-400">Firma Ed25519</td>
                    <td className="px-3 py-2 font-mono text-emerald-300 break-all">
                      {attestation.ed25519Signature.slice(0, 48)}...
                    </td>
                  </tr>
                  <tr>
                    <td className="px-3 py-2 text-zinc-400">Estado</td>
                    <td className="px-3 py-2 font-mono font-semibold text-emerald-400">
                      {attestation.status}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="lg:col-span-6 border border-zinc-800 rounded-lg bg-zinc-900/30 p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-zinc-100">
              Verificador Criptográfico Ed25519
            </h2>
            {attestation && (
              <button
                type="button"
                onClick={() =>
                  downloadJsonFile(`csg-attestation-${attestation.artifact}.json`, attestation)
                }
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-zinc-700 text-xs text-zinc-200 hover:bg-zinc-800 transition-colors"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Descargar JSON</span>
              </button>
            )}
          </div>

          <textarea
            value={editableJson}
            onChange={(e) => setEditableJson(e.target.value)}
            rows={13}
            placeholder="Genera una firma Ed25519 para inspeccionar y verificar el manifiesto..."
            className="w-full bg-zinc-950 border border-zinc-800 rounded-md p-3 text-xs font-mono text-zinc-300 focus-visible:outline-2 focus-visible:outline-cyan-500"
          />

          <button
            type="button"
            onClick={handleVerifySignature}
            disabled={!editableJson.trim() || verifying}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-md bg-zinc-100 hover:bg-white text-zinc-950 text-xs font-semibold transition-colors disabled:opacity-40"
          >
            <ShieldCheck className="w-3.5 h-3.5" />
            <span>{verifying ? "Verificando..." : "Verificar Firma Ed25519"}</span>
          </button>

          {verifyOutcome && (
            <div
              className={`p-3 rounded-md border text-xs flex items-start gap-2 ${
                verifyOutcome.valid
                  ? "bg-emerald-950/20 border-emerald-800/60 text-emerald-300"
                  : "bg-red-950/20 border-red-800/60 text-red-300"
              }`}
            >
              {verifyOutcome.valid ? (
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
              ) : (
                <XCircle className="w-4 h-4 shrink-0 mt-0.5" />
              )}
              <span>{verifyOutcome.reason}</span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
