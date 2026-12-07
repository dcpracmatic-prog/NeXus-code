import {
  NotebookCell,
  LlmProviderSpec,
  TaskRoutingRule,
  ProjectDomainId,
  NexusWorkbenchConfig,
  VerificationLevelId,
  WorkspaceFile,
} from "../types/nexus";

export const DEFAULT_CONFIG: NexusWorkbenchConfig = {
  autonomyMode: "controlled",
  localIntegration: "local_runner",
  jupyterMode: "integrated",
  executionStrategy: "hybrid_dynamic",
  activeDomain: "MORPH",
  activeProvider: "google",
  reproducibilitySeed: 42,
  renderAvailable: true,
  localRunnerConnected: true,
};

export const DEFAULT_WORKSPACE_FILES: WorkspaceFile[] = [];

export const DEFAULT_NOTEBOOK_CELLS: NotebookCell[] = [
  {
    id: "cell-1",
    type: "code",
    source: "",
  },
];

export const LLM_PROVIDERS: LlmProviderSpec[] = [
  {
    id: "google",
    name: "Google AI Studio (Gemini)",
    role: "Razonamiento complejo, generación estructurada y análisis multimodal",
    models: ["gemini-4-hydrogen", "gemini-3.1-flash-lite"],
    quotaNote: "Activo en servidor mediante GEMINI_API_KEY.",
    deployment: "cloud",
    docsUrl: "https://ai.google.dev/gemini-api/docs",
    active: true,
  },
  {
    id: "groq",
    name: "Groq",
    role: "Inferencia rápida de modelos abiertos para explicación y parches",
    models: ["llama-3.3-70b-versatile", "qwen-2.5-coder-32b"],
    quotaNote: "Sujeto a límites de cuota RPM/TPM si está configurado.",
    deployment: "cloud",
    docsUrl: "https://console.groq.com/docs",
    active: true,
  },
  {
    id: "openrouter",
    name: "OpenRouter",
    role: "API unificada con fallback entre modelos gratuitos",
    models: ["deepseek/deepseek-r1:free", "qwen/qwen3-coder:free"],
    quotaNote: "Selecciona modelos disponibles según cuota del proveedor.",
    deployment: "cloud",
    docsUrl: "https://openrouter.ai/docs",
    active: true,
  },
  {
    id: "ollama",
    name: "Ollama (Local)",
    role: "Inferencia privada offline en hardware propio",
    models: ["qwen2.5-coder:14b", "deepseek-r1:8b"],
    quotaNote: "Depende de RAM, CPU y GPU local vía Local Runner.",
    deployment: "local",
    docsUrl: "https://ollama.com/",
    active: true,
  },
];

export const TASK_ROUTING_TABLE: TaskRoutingRule[] = [
  {
    task: "complex_code",
    label: "Crear código complejo",
    routeTarget: "LLM de mayor capacidad disponible",
    providerId: "google",
    modelId: "gemini-4-hydrogen",
    usesLlm: true,
    rationale: "Síntesis arquitectónica y algoritmos con restricciones múltiples.",
  },
  {
    task: "explain_code",
    label: "Explicar código",
    routeTarget: "Modelo rápido de baja latencia",
    providerId: "google",
    modelId: "gemini-3.1-flash-lite",
    usesLlm: true,
    rationale: "Lectura rápida optimizando latencia.",
  },
  {
    task: "detect_bugs",
    label: "Detectar errores",
    routeTarget: "Modelo especializado en código",
    providerId: "groq",
    modelId: "qwen-2.5-coder-32b",
    usesLlm: true,
    rationale: "Inspección de trazas stderr y patrones de fallo.",
  },
  {
    task: "refactor",
    label: "Refactorizar",
    routeTarget: "Modelo de código",
    providerId: "openrouter",
    modelId: "qwen/qwen3-coder:free",
    usesLlm: true,
    rationale: "Transformación sintáctica preservando contratos existentes.",
  },
  {
    task: "generate_tests",
    label: "Generar pruebas",
    routeTarget: "Modelo de código",
    providerId: "google",
    modelId: "gemini-4-hydrogen",
    usesLlm: true,
    rationale: "Propone propiedades e invariantes que luego valida el runner.",
  },
  {
    task: "math_tasks",
    label: "Resolver tareas matemáticas",
    routeTarget: "LLM + herramientas Python/SymPy",
    providerId: "google",
    modelId: "gemini-4-hydrogen",
    usesLlm: true,
    rationale: "El modelo formula hipótesis simbólicas; Python verifica el cálculo.",
  },
  {
    task: "analyze_results",
    label: "Analizar resultados",
    routeTarget: "Python + LLM",
    providerId: "google",
    modelId: "gemini-3.1-flash-lite",
    usesLlm: true,
    rationale: "Python calcula métricas exactas y el LLM sintetiza anomalías.",
  },
  {
    task: "formal_validation",
    label: "Validar formalmente",
    routeTarget: "Solvers y verificadores (NO LLM)",
    providerId: "solver",
    modelId: "Z3 · Hypothesis · CBMC · Lean 4",
    usesLlm: false,
    rationale: "La IA nunca es juez de su propio trabajo.",
  },
];

export const DOMAIN_PROFILES: Record<
  ProjectDomainId,
  {
    name: string;
    focus: string;
    requiredLevels: VerificationLevelId[];
    tools: string[];
    acceptanceNote: string;
  }
> = {
  MORPH: {
    name: "MORPH — Optimización de Grafos",
    focus: "Invariantes de grafos, comparación contra solvers exactos y benchmarks de latencia.",
    requiredLevels: ["V1", "V2", "V3", "V4", "V5", "V7"],
    tools: ["Python unittest", "Hypothesis", "C++ Reference", "Z3"],
    acceptanceNote: "Ninguna solución heurística puede violar invariantes ni superar el óptimo exacto.",
  },
  "RR-PF": {
    name: "RR-PF — Modelado Matemático",
    focus: "Propiedades matemáticas, pruebas de convergencia numérica y reproducibilidad determinista.",
    requiredLevels: ["V1", "V3", "V4", "V6", "V7"],
    tools: ["Python Math", "Lean 4", "Seed Replay"],
    acceptanceNote: "Convergencia verificada bajo tolerancia explícita y semilla fijada.",
  },
  HBAG: {
    name: "HBAG — Cálculo Numérico",
    focus: "Equivalencia numérica entre implementaciones, cotas de error y rendimiento.",
    requiredLevels: ["V1", "V2", "V3", "V5", "V7"],
    tools: ["Differential Runner", "GCC / C++", "Benchmark Harness"],
    acceptanceNote: "Diferencia numérica relativa ≤ 1e-9 respecto a referencia.",
  },
  TDCP: {
    name: "TDCP — Integridad y Criptografía",
    focus: "Pruebas criptográficas, compuertas de autorización e integridad de manifiestos.",
    requiredLevels: ["V1", "V2", "V3", "V4", "V6", "V7"],
    tools: ["Ed25519 Verifier", "CBMC", "Z3 Policy Solver"],
    acceptanceNote: "Cualquier alteración de hash o criterio de aceptación invalida la atestación.",
  },
};

export const AUTONOMY_BOUNDARIES = {
  automatic: [
    "Crear y modificar archivos dentro del workspace permitido",
    "Instalar dependencias aprobadas por política",
    "Ejecutar pruebas unitarias y property-based",
    "Generar y ejecutar celdas de Jupyter Notebook",
    "Lanzar benchmarks y comparar implementaciones",
    "Analizar stderr, proponer parches y repetir pruebas",
    "Generar informes de reproducibilidad y atestación CSG",
  ],
  requiresAuthorization: [
    "Acceder a credenciales o secretos de infraestructura",
    "Instalar herramientas fuera de las políticas permitidas",
    "Acceder a archivos fuera del directorio autorizado",
    "Utilizar proveedores no autorizados",
    "Modificar infraestructura externa",
    "Publicar versiones o promover artefactos externos",
    "Eliminar datos persistentes",
    "Modificar los criterios de aceptación o umbrales de validación",
  ],
};

export const LOCAL_RUNNER_SCRIPT = `#!/usr/bin/env python3
"""NEXUS Local Runner (conexión saliente autenticada, sin exponer puertos locales)."""
import json, os, platform, shutil, time

NEXUS_CONTROL_PLANE = os.environ.get("NEXUS_CONTROL_URL", "https://nexus-web.onrender.com")

def collect_capabilities():
    return {
        "hostname": platform.node(),
        "os": platform.system(),
        "cpu_cores": os.cpu_count() or 1,
        "python": platform.python_version(),
        "tools": {
            "git": bool(shutil.which("git")),
            "gcc": bool(shutil.which("g++")),
            "jupyter": bool(shutil.which("jupyter")),
            "z3": bool(shutil.which("z3")),
            "ollama": bool(shutil.which("ollama")),
        },
        "timestamp": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
    }

if __name__ == "__main__":
    caps = collect_capabilities()
    print("[NEXUS Local Runner] Capacidades detectadas:")
    print(json.dumps(caps, indent=2))
    print(f"[NEXUS Local Runner] Listo para conexión saliente hacia {NEXUS_CONTROL_PLANE}")
`;
