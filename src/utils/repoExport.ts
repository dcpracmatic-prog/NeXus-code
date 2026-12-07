import JSZip from "jszip";
import {
  CsgWorkAttestation,
  NexusWorkbenchConfig,
  NotebookCell,
  ProjectDomainId,
  VerificationLevelResult,
  WorkspaceFile,
} from "../types/nexus";

export function downloadTextFile(
  filename: string,
  content: string,
  mimeType = "text/plain;charset=utf-8"
): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function downloadJsonFile(filename: string, data: unknown): void {
  downloadTextFile(
    filename,
    JSON.stringify(data, null, 2),
    "application/json;charset=utf-8"
  );
}

export function buildIpynbObject(
  cells: NotebookCell[],
  seed: number,
  domain: ProjectDomainId
) {
  return {
    nbformat: 4,
    nbformat_minor: 5,
    metadata: {
      kernelspec: {
        display_name: "Python 3 (NEXUS)",
        language: "python",
        name: "python3",
      },
      nexus_seed: seed,
      nexus_domain: domain,
    },
    cells: cells.map((c) => ({
      cell_type: c.type,
      metadata: {},
      source: c.source.split("\n").map((l) => l + "\n"),
      ...(c.type === "code"
        ? {
            execution_count: c.executionCount || null,
            outputs: c.output
              ? [{ output_type: "stream", name: "stdout", text: c.output.split("\n") }]
              : [],
          }
        : {}),
    })),
  };
}

function sanitizeZipEntryPath(name: string): string | null {
  const cleaned = name.replace(/^\/+/, "").replace(/\\/g, "/");
  if (!cleaned || cleaned.includes("..")) return null;
  return cleaned;
}

export async function downloadWorkspaceRepositoryZip(opts: {
  files: WorkspaceFile[];
  cells: NotebookCell[];
  config: NexusWorkbenchConfig;
  verificationResults?: VerificationLevelResult[];
  attestation?: CsgWorkAttestation | null;
}): Promise<void> {
  const { files, cells, config, verificationResults, attestation } = opts;
  const zip = new JSZip();

  for (const file of files) {
    const safePath = sanitizeZipEntryPath(file.name);
    if (safePath) {
      zip.file(safePath, file.content);
    }
  }

  if (cells.length > 0) {
    const ipynbName = `${config.activeDomain.toLowerCase()}_seed_${config.reproducibilitySeed}.ipynb`;
    zip.file(
      ipynbName,
      JSON.stringify(
        buildIpynbObject(cells, config.reproducibilitySeed, config.activeDomain),
        null,
        2
      )
    );
  }

  if (verificationResults && verificationResults.some((r) => r.status !== "pending")) {
    zip.file("verification-v1-v7.json", JSON.stringify(verificationResults, null, 2));
  }

  if (attestation) {
    zip.file("csg-attestation.json", JSON.stringify(attestation, null, 2));
  }

  const readmeLines = [
    `# NEXUS Repository Export`,
    ``,
    `- Domain: ${config.activeDomain}`,
    `- Reproducibility Seed: ${config.reproducibilitySeed}`,
    `- Autonomy Mode: ${config.autonomyMode}`,
    `- Exported At: ${new Date().toISOString()}`,
    ``,
    `## Files (${files.length})`,
    ...files.map((f) => `- ${f.name} (${f.language})`),
  ];
  zip.file("README.md", readmeLines.join("\n"));

  const blob = await zip.generateAsync({ type: "blob" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `nexus-repo-${config.activeDomain.toLowerCase()}-seed-${config.reproducibilitySeed}.zip`;
  a.click();
  URL.revokeObjectURL(url);
}
