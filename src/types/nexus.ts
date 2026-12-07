export type NexusNavTab =
  | "auto"
  | "workbench"
  | "connectors"
  | "fabric"
  | "audit"
  | "auth";

export type AutoBuildLanguage =
  | "multi"
  | "python"
  | "node"
  | "typescript"
  | "c"
  | "cpp";

export interface AutoBuildDeclarationResult {
  index: number;
  declaration: string;
  satisfied: boolean;
  evidenceNote: string;
}

export interface AutoBuildAuditLogEntry {
  id: string;
  iteration: number;
  phase: "Synthesize" | "Install Deps" | "Execute & Test" | "Auto-Repair" | "Final Audit";
  summary: string;
  exitCode?: number;
  durationMs?: number;
  timestamp: string;
  sha256?: string;
}

export interface AutoBuildSessionResult {
  completed: boolean;
  iterationsUsed: number;
  targetLanguage: AutoBuildLanguage;
  planSummary: string;
  solutionFilename: string;
  solutionCode: string;
  testFilename: string;
  testCode: string;
  additionalFiles?: Array<{ name: string; content: string }>;
  installedNpmPackages: string[];
  installedPipPackages: string[];
  depInstallLogs: string[];
  solutionSha256: string;
  testSha256: string;
  staticCheckPassed: boolean;
  solutionRanOk: boolean;
  testsPassed: boolean;
  reproducibilityPassed: boolean;
  stdout: string[];
  stderr: string[];
  declarationResults: AutoBuildDeclarationResult[];
  auditLog: AutoBuildAuditLogEntry[];
  completedAt: string;
}

export type ConnectorAuthType = "bearer" | "apikey" | "basic" | "oauth2";

export interface ConnectorEndpoint {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  path: string;
  description: string;
}

export interface ApiConnector {
  id: string;
  name: string;
  baseUrl: string;
  authType: ConnectorAuthType;
  authHeaderName: string;
  tokenEnvVar: string;
  endpointsDescription: string;
  summary: string;
  tsCode: string;
  pyCode: string;
  suggestedPaths: ConnectorEndpoint[];
  createdAt: string;
  updatedAt: string;
}

export interface ConnectorTestResponse {
  ok: boolean;
  status: number;
  statusText: string;
  latencyMs: number;
  contentType: string;
  bodyPreview: string;
  timestamp: string;
  error?: string;
}

export type ExecutionEnvironment = "localhost" | "render" | "external";

export type VerificationLevelId = "V1" | "V2" | "V3" | "V4" | "V5" | "V6" | "V7";

export type ProjectDomainId = "MORPH" | "RR-PF" | "HBAG" | "TDCP";

export type AutonomyMode = "controlled" | "high" | "assisted";

export type LoopStageId =
  | "Understand"
  | "Plan"
  | "Implement"
  | "Execute"
  | "Observe"
  | "Validate"
  | "Repair"
  | "Attest"
  | "Promote";

export type TaskCategory =
  | "complex_code"
  | "explain_code"
  | "detect_bugs"
  | "refactor"
  | "generate_tests"
  | "math_tasks"
  | "analyze_results"
  | "formal_validation";

export interface WorkspaceFile {
  name: string;
  language:
    | "python"
    | "javascript"
    | "typescript"
    | "c"
    | "cpp"
    | "json"
    | "markdown"
    | "text";
  content: string;
  updatedAt: string;
  sha256?: string;
}

export interface NotebookCell {
  id: string;
  type: "markdown" | "code";
  source: string;
  output?: string;
  error?: string;
  executionCount?: number;
  durationMs?: number;
  metrics?: BenchmarkPoint[];
}

export interface BenchmarkPoint {
  label: string;
  nodes: number;
  exactMs: number;
  greedyMs: number;
  exactWeight: number;
  greedyWeight: number;
}

export interface WorkflowNode {
  id: string;
  title: string;
  stage: LoopStageId;
  environment: ExecutionEnvironment;
  status: "pending" | "running" | "passed" | "failed" | "awaiting_auth";
  inputs: string[];
  outputs: string[];
  dependencies: string[];
  durationMs?: number;
  evidenceHash?: string;
  requiresAuth?: boolean;
}

export interface LlmProviderSpec {
  id: "google" | "groq" | "openrouter" | "ollama";
  name: string;
  role: string;
  models: string[];
  quotaNote: string;
  deployment: "cloud" | "local";
  docsUrl: string;
  active: boolean;
}

export interface TaskRoutingRule {
  task: TaskCategory;
  label: string;
  routeTarget: string;
  providerId: LlmProviderSpec["id"] | "solver";
  modelId: string;
  usesLlm: boolean;
  rationale: string;
}

export interface RenderServiceSpec {
  name: string;
  responsibility: string;
  phase: "Fase 1 (Inicio)" | "Expansión";
  tierNote: string;
  status: "active" | "standby" | "degraded_fallback";
}

export interface VerificationLevelResult {
  level: VerificationLevelId;
  name: string;
  mechanism: string;
  demonstrates: string;
  status: "pending" | "passed" | "failed" | "skipped";
  toolUsed: string;
  details: string;
  durationMs: number;
}

export interface CsgWorkAttestation {
  manifestVersion: "CSG-ATTESTATION-1.0";
  project: string;
  domain: ProjectDomainId;
  artifact: string;
  authorship: string;
  artifactSha256: string;
  environment: string;
  executionDigest: string;
  testsDigest: string;
  evidenceHashes: string[];
  verificationHighestLevel: VerificationLevelId;
  seed: number;
  timestamp: string;
  status: "PENDING_ATTESTATION" | "VALIDATED" | "PROMOTED";
  publicKeyFingerprint: string;
  ed25519Signature: string;
  canonicalPayload: string;
}

export interface NexusWorkbenchConfig {
  autonomyMode: AutonomyMode;
  localIntegration: "local_runner" | "browser_only" | "hybrid";
  jupyterMode: "integrated" | "external" | "hybrid";
  executionStrategy: "hybrid_dynamic" | "local_first" | "cloud_first";
  activeDomain: ProjectDomainId;
  activeProvider: LlmProviderSpec["id"];
  reproducibilitySeed: number;
  renderAvailable: boolean;
  localRunnerConnected: boolean;
}

export interface TerminalEntry {
  id: string;
  command: string;
  stdout: string[];
  stderr: string[];
  exitCode: number;
  durationMs: number;
  environment: ExecutionEnvironment;
  timestamp: string;
}
