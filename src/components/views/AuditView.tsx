import React, { useState } from "react";
import {
  VerificationLevelResult,
  CsgWorkAttestation,
  NexusWorkbenchConfig,
  WorkspaceFile,
} from "../../types/nexus";
import { VerificationView } from "./VerificationView";
import { AttestationView } from "./AttestationView";
import { AgentSkillView } from "./AgentSkillView";

interface AuditViewProps {
  config: NexusWorkbenchConfig;
  onUpdateConfig: (next: NexusWorkbenchConfig) => void;
  files: WorkspaceFile[];
  verificationResults: VerificationLevelResult[];
  verificationDigest: string;
  executionDigest: string;
  onVerificationComplete: (results: VerificationLevelResult[], digest: string) => void;
  attestation: CsgWorkAttestation | null;
  onUpdateAttestation: (att: CsgWorkAttestation) => void;
  onPromoteComplete: () => void;
  onNavigateToAuth?: () => void;
}

export const AuditView: React.FC<AuditViewProps> = ({
  config,
  onUpdateConfig,
  files,
  verificationResults,
  verificationDigest,
  executionDigest,
  onVerificationComplete,
  attestation,
  onUpdateAttestation,
  onPromoteComplete,
  onNavigateToAuth,
}) => {
  const [subTab, setSubTab] = useState<"verification" | "provenance" | "skill">("verification");

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1 p-1 bg-zinc-900/80 rounded-md border border-zinc-800 w-fit">
          <button
            type="button"
            onClick={() => setSubTab("verification")}
            className={`px-3.5 py-1.5 text-xs font-medium rounded-sm transition-colors ${
              subTab === "verification"
                ? "bg-zinc-800 text-zinc-50"
                : "text-zinc-400 hover:text-zinc-200"
            }`}
          >
            Verificación Formal (V1–V7)
          </button>
          <button
            type="button"
            onClick={() => setSubTab("provenance")}
            className={`px-3.5 py-1.5 text-xs font-medium rounded-sm transition-colors ${
              subTab === "provenance"
                ? "bg-zinc-800 text-zinc-50"
                : "text-zinc-400 hover:text-zinc-200"
            }`}
          >
            Procedencia CSG (Opcional · Sin Encriptación)
          </button>
          <button
            type="button"
            onClick={() => setSubTab("skill")}
            className={`px-3.5 py-1.5 text-xs font-medium rounded-sm transition-colors ${
              subTab === "skill"
                ? "bg-zinc-800 text-zinc-50"
                : "text-zinc-400 hover:text-zinc-200"
            }`}
          >
            Skill & API Agentes (API_KEY_TOKEN_NEXUS)
          </button>
        </div>

        <span className="text-xs text-zinc-400">
          Sin encriptación obligatoria: artefactos y trazas siempre legibles en texto plano.
        </span>
      </div>

      {subTab === "verification" && (
        <VerificationView
          config={config}
          onUpdateConfig={onUpdateConfig}
          files={files}
          verificationResults={verificationResults}
          verificationDigest={verificationDigest}
          onVerificationComplete={onVerificationComplete}
        />
      )}

      {subTab === "provenance" && (
        <AttestationView
          config={config}
          files={files}
          verificationResults={verificationResults}
          verificationDigest={verificationDigest}
          executionDigest={executionDigest}
          attestation={attestation}
          onUpdateAttestation={onUpdateAttestation}
          onPromoteComplete={onPromoteComplete}
        />
      )}

      {subTab === "skill" && (
        <AgentSkillView onNavigateToAuth={onNavigateToAuth} />
      )}
    </div>
  );
};
