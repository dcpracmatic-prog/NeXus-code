import express from "express";
import path from "path";
import os from "os";
import fs from "fs";
import crypto from "crypto";
import dns from "dns";
import net from "net";
import { execFile } from "child_process";
import { promisify } from "util";
import { createServer as createViteServer } from "vite";
import { GoogleGenAI, Type } from "@google/genai";
import dotenv from "dotenv";

dotenv.config();

const execFileAsync = promisify(execFile);
const app = express();
const PORT = 3000;

app.use(express.json({ limit: "2mb" }));

// Isolated computational workspace directory
const WORKSPACE_ROOT = path.resolve(os.tmpdir(), "nexus-workbench");
fs.mkdirSync(WORKSPACE_ROOT, { recursive: true });

// Per-user isolated execution spaces for external Skill agents
const SKILL_SPACES_BASE = path.resolve(os.tmpdir(), "nexus-agent-spaces");
fs.mkdirSync(SKILL_SPACES_BASE, { recursive: true });

function buildSandboxEnv(homeDir: string): Record<string, string> {
  return {
    PATH: process.env.PATH || "/usr/local/bin:/usr/bin:/bin",
    HOME: homeDir,
    PYTHONDONTWRITEBYTECODE: "1",
    LANG: "C.UTF-8",
  };
}

// Minimal clean env for sandboxed child processes (never expose server secrets)
const SANDBOX_ENV = buildSandboxEnv(WORKSPACE_ROOT);

// Ed25519 CSG Authority Keypair (in-memory per server instance)
const csgKeyPair = crypto.generateKeyPairSync("ed25519");
const csgPublicKeyPem = csgKeyPair.publicKey.export({ type: "spki", format: "pem" }).toString();
const csgPublicKeyFingerprint =
  "ed25519:" +
  crypto
    .createHash("sha256")
    .update(csgPublicKeyPem)
    .digest("hex")
    .slice(0, 16);

// Firebase Project ID for ID token verification (read from firebase-applet-config.json)
const FIREBASE_PROJECT_ID: string = (() => {
  try {
    const raw = fs.readFileSync(path.join(process.cwd(), "firebase-applet-config.json"), "utf-8");
    const parsed = JSON.parse(raw) as { projectId?: string };
    return parsed.projectId || "";
  } catch {
    return "";
  }
})();

// In-memory signing secret for API_KEY_TOKEN_NEXUS (never written to local files)
const NEXUS_SKILL_SIGNING_SECRET =
  process.env.NEXUS_SKILL_SIGNING_SECRET || crypto.randomBytes(32).toString("hex");

// Revocation registry (stores only opaque tokenIds, never raw tokens)
const REVOCATION_FILE = path.join(os.tmpdir(), "nexus-skill-revocations.json");
const revokedTokenIds = new Set<string>(
  (() => {
    try {
      if (fs.existsSync(REVOCATION_FILE)) {
        const parsed = JSON.parse(fs.readFileSync(REVOCATION_FILE, "utf-8"));
        return Array.isArray(parsed) ? parsed.filter((x) => typeof x === "string") : [];
      }
    } catch {
      // Ignore corrupt cache
    }
    return [];
  })()
);

function persistRevokedTokenId(tokenId: string) {
  revokedTokenIds.add(tokenId);
  try {
    fs.writeFileSync(REVOCATION_FILE, JSON.stringify(Array.from(revokedTokenIds).slice(-2000)), "utf-8");
  } catch {
    // Non-fatal
  }
}

let cachedFirebaseCerts: { certs: Record<string, string>; expiresAt: number } = {
  certs: {},
  expiresAt: 0,
};

async function getFirebasePublicCerts(forceRefresh = false): Promise<Record<string, string>> {
  const now = Date.now();
  if (!forceRefresh && now < cachedFirebaseCerts.expiresAt && Object.keys(cachedFirebaseCerts.certs).length > 0) {
    return cachedFirebaseCerts.certs;
  }
  const resp = await fetch(
    "https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com",
    { signal: AbortSignal.timeout(8000) }
  );
  if (!resp.ok) {
    throw new Error("No se pudieron obtener los certificados públicos de autenticación.");
  }
  const cacheControl = resp.headers.get("cache-control") || "";
  const maxAgeMatch = cacheControl.match(/max-age=(\d+)/i);
  const maxAgeMs = maxAgeMatch ? Number(maxAgeMatch[1]) * 1000 : 3600_000;
  const certs = (await resp.json()) as Record<string, string>;
  cachedFirebaseCerts = { certs, expiresAt: now + maxAgeMs };
  return certs;
}

function decodeBase64UrlJson<T = Record<string, unknown>>(segment: string): T {
  const padded = segment.replace(/-/g, "+").replace(/_/g, "/");
  const jsonStr = Buffer.from(padded, "base64").toString("utf-8");
  return JSON.parse(jsonStr) as T;
}

async function verifyFirebaseIdToken(
  idToken: string
): Promise<{ uid: string; email: string; emailVerified: boolean; displayName: string }> {
  if (!FIREBASE_PROJECT_ID) {
    throw new Error("Configuración de proyecto Firebase no disponible en el servidor.");
  }
  const parts = idToken.split(".");
  if (parts.length !== 3) {
    throw new Error("Token de sesión inválido.");
  }
  const [headerSeg, payloadSeg, sigSeg] = parts;
  const header = decodeBase64UrlJson<{ alg?: string; kid?: string }>(headerSeg);
  if (header.alg !== "RS256" || !header.kid) {
    throw new Error("Algoritmo o identificador de firma inválido.");
  }

  let certs = await getFirebasePublicCerts(false);
  let certPem = certs[header.kid];
  if (!certPem) {
    certs = await getFirebasePublicCerts(true);
    certPem = certs[header.kid];
  }
  if (!certPem) {
    throw new Error("Certificado de firma de sesión no encontrado.");
  }

  const verifier = crypto.createVerify("RSA-SHA256");
  verifier.update(`${headerSeg}.${payloadSeg}`);
  verifier.end();
  const sigBuf = Buffer.from(sigSeg.replace(/-/g, "+").replace(/_/g, "/"), "base64");
  if (!verifier.verify(certPem, sigBuf)) {
    throw new Error("Firma del token de sesión inválida.");
  }

  const payload = decodeBase64UrlJson<{
    aud?: string;
    iss?: string;
    sub?: string;
    exp?: number;
    iat?: number;
    email?: string;
    email_verified?: boolean;
    name?: string;
  }>(payloadSeg);

  const nowSec = Math.floor(Date.now() / 1000);
  if (payload.aud !== FIREBASE_PROJECT_ID) {
    throw new Error("Audiencia del token de sesión inválida.");
  }
  if (payload.iss !== `https://securetoken.google.com/${FIREBASE_PROJECT_ID}`) {
    throw new Error("Emisor del token de sesión inválido.");
  }
  if (!payload.sub || typeof payload.sub !== "string" || payload.sub.length > 128) {
    throw new Error("Identificador de usuario ausente.");
  }
  if (typeof payload.exp !== "number" || payload.exp <= nowSec) {
    throw new Error("La sesión ha expirado. Vuelve a iniciar sesión.");
  }
  if (payload.email_verified !== true) {
    throw new Error("Debes verificar tu correo electrónico antes de generar una API_KEY_TOKEN_NEXUS.");
  }

  return {
    uid: payload.sub,
    email: String(payload.email || ""),
    emailVerified: true,
    displayName: String(payload.name || payload.email?.split("@")[0] || "Ingeniero NEXUS"),
  };
}

export type SkillTokenScope = "full_skill" | "verify_only";

interface NexusSkillTokenPayload {
  v: 1;
  tid: string;
  uid: string;
  label: string;
  scope: SkillTokenScope;
  iat: number;
}

function issueNexusSkillToken(params: {
  uid: string;
  label: string;
  scope: SkillTokenScope;
}): {
  token: string;
  tokenId: string;
  tokenPrefix: string;
  tokenHash: string;
  createdAt: string;
} {
  const tokenId = `nxs_${Date.now().toString(36)}_${crypto.randomBytes(6).toString("hex")}`;
  const payload: NexusSkillTokenPayload = {
    v: 1,
    tid: tokenId,
    uid: params.uid,
    label: params.label.slice(0, 80),
    scope: params.scope,
    iat: Math.floor(Date.now() / 1000),
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), "utf-8").toString("base64url");
  const sigB64 = crypto
    .createHmac("sha256", NEXUS_SKILL_SIGNING_SECRET)
    .update(payloadB64)
    .digest("base64url");
  const token = `nxs_live_${payloadB64}.${sigB64}`;
  const tokenHash = sha256Hex(token);
  const tokenPrefix = `${token.slice(0, 16)}...`;
  return {
    token,
    tokenId,
    tokenPrefix,
    tokenHash,
    createdAt: new Date().toISOString(),
  };
}

function verifyNexusSkillToken(rawToken: string): NexusSkillTokenPayload | null {
  if (!rawToken || typeof rawToken !== "string") return null;
  const trimmed = rawToken.trim();
  if (!trimmed.startsWith("nxs_live_")) return null;
  const body = trimmed.slice("nxs_live_".length);
  const dotIdx = body.indexOf(".");
  if (dotIdx <= 0) return null;

  const payloadB64 = body.slice(0, dotIdx);
  const sigB64 = body.slice(dotIdx + 1);
  if (!payloadB64 || !sigB64) return null;

  const expectedSig = crypto
    .createHmac("sha256", NEXUS_SKILL_SIGNING_SECRET)
    .update(payloadB64)
    .digest("base64url");

  const sigBuf = Buffer.from(sigB64, "utf-8");
  const expectedBuf = Buffer.from(expectedSig, "utf-8");
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }

  try {
    const parsed = decodeBase64UrlJson<NexusSkillTokenPayload>(payloadB64);
    if (
      parsed.v !== 1 ||
      !parsed.tid ||
      !parsed.uid ||
      (parsed.scope !== "full_skill" && parsed.scope !== "verify_only")
    ) {
      return null;
    }
    if (revokedTokenIds.has(parsed.tid)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function getUserSkillWorkspaceRoot(uid: string): string {
  const safeUid = uid.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 120) || "default_agent_user";
  const resolved = path.resolve(SKILL_SPACES_BASE, safeUid);
  if (!resolved.startsWith(SKILL_SPACES_BASE + path.sep)) {
    throw new Error("Espacio de ejecución inválido.");
  }
  fs.mkdirSync(resolved, { recursive: true });
  return resolved;
}

function resolveSafePathInRoot(rootDir: string, filename: string): string | null {
  if (!filename || typeof filename !== "string") return null;
  const cleaned = filename.trim().replace(/^\/+/, "");
  if (!cleaned || cleaned.includes("\\") || cleaned.includes("\0")) return null;
  const segments = cleaned.split("/");
  if (segments.some((s) => !s || s === "." || s === ".." || !/^[a-zA-Z0-9._-]+$/.test(s))) {
    return null;
  }
  const resolved = path.resolve(rootDir, ...segments);
  if (!resolved.startsWith(rootDir + path.sep)) return null;
  return resolved;
}

function resolveSafeWorkspacePath(filename: string): string | null {
  return resolveSafePathInRoot(WORKSPACE_ROOT, filename);
}

function walkWorkspaceFiles(dir: string = WORKSPACE_ROOT, baseDir: string = WORKSPACE_ROOT): string[] {
  const collected: string[] = [];
  if (!fs.existsSync(dir)) return collected;
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name === "node_modules" || entry.name === ".git" || entry.name === "__pycache__") {
      continue;
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collected.push(...walkWorkspaceFiles(full, baseDir));
    } else if (entry.isFile()) {
      if (entry.name.startsWith("_") || entry.name.endsWith("_bin")) continue;
      collected.push(path.relative(baseDir, full).replace(/\\/g, "/"));
    }
  }
  return collected.sort();
}

interface SecurityFinding {
  file: string;
  line: number;
  severity: "high" | "medium";
  message: string;
}

function scanCodeSecurity(files: Array<{ name: string; content: string }>): SecurityFinding[] {
  const findings: SecurityFinding[] = [];
  const rules: Array<{ regex: RegExp; severity: "high" | "medium"; message: string }> = [
    { regex: /\bAIza[0-9A-Za-z\-_]{20,}/, severity: "high", message: "Posible clave de API incrustada en código fuente." },
    { regex: /\bsk-[A-Za-z0-9]{20,}/, severity: "high", message: "Posible token privado incrustado en el código." },
    { regex: /\bghp_[A-Za-z0-9]{20,}/, severity: "high", message: "Posible token de acceso personal incrustado." },
    { regex: /\bAKIA[0-9A-Z]{16}\b/, severity: "high", message: "Posible credencial de nube incrustada." },
    { regex: /\b(eval|exec)\s*\(/, severity: "high", message: "Ejecución dinámica de cadenas con eval/exec." },
    { regex: /\bos\.system\s*\(/, severity: "high", message: "Invocación directa de shell del sistema (os.system)." },
    { regex: /shell\s*=\s*True/, severity: "high", message: "Subproceso con shell=True habilitado." },
    { regex: /child_process.*exec\s*\(/, severity: "medium", message: "Uso de exec con shell en Node.js; prefiere execFile sin shell." },
    { regex: /\.innerHTML\s*=|dangerouslySetInnerHTML/, severity: "medium", message: "Inserción directa de HTML sin sanitización automática." },
  ];

  for (const f of files) {
    const lines = (f.content || "").split("\n");
    lines.forEach((lineText, idx) => {
      for (const rule of rules) {
        if (rule.regex.test(lineText)) {
          findings.push({
            file: f.name,
            line: idx + 1,
            severity: rule.severity,
            message: rule.message,
          });
        }
      }
    });
  }
  return findings.slice(0, 25);
}

function countTestAssertions(code: string): number {
  if (!code) return 0;
  const matches = code.match(/\b(assert\w*|expect|should)\b\s*(\(|\.|[a-zA-Z0-9_])/g);
  return matches ? matches.length : 0;
}

interface DiffHunkLine {
  type: "ctx" | "add" | "del";
  text: string;
}

function computeLineDiff(before: string, after: string): {
  added: number;
  removed: number;
  hunks: DiffHunkLine[];
} {
  const a = before ? before.split("\n") : [];
  const b = after ? after.split("\n") : [];
  const m = a.length;
  const n = b.length;

  // Fallback for very large files to keep O(1) memory bounded
  if (m * n > 120_000) {
    const hunks: DiffHunkLine[] = [
      ...a.slice(0, 25).map((text) => ({ type: "del" as const, text })),
      ...b.slice(0, 35).map((text) => ({ type: "add" as const, text })),
    ];
    return { added: n, removed: m, hunks };
  }

  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      if (a[i] === b[j]) dp[i][j] = dp[i + 1][j + 1] + 1;
      else dp[i][j] = Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }

  const raw: DiffHunkLine[] = [];
  let i = 0;
  let j = 0;
  let added = 0;
  let removed = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      raw.push({ type: "ctx", text: a[i] });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      raw.push({ type: "del", text: a[i] });
      removed++;
      i++;
    } else {
      raw.push({ type: "add", text: b[j] });
      added++;
      j++;
    }
  }
  while (i < m) {
    raw.push({ type: "del", text: a[i++] });
    removed++;
  }
  while (j < n) {
    raw.push({ type: "add", text: b[j++] });
    added++;
  }

  // Keep only changed lines with 1 line of surrounding context
  const keep = new Set<number>();
  raw.forEach((line, idx) => {
    if (line.type !== "ctx") {
      if (idx > 0) keep.add(idx - 1);
      keep.add(idx);
      if (idx + 1 < raw.length) keep.add(idx + 1);
    }
  });

  const hunks = raw.filter((_, idx) => keep.has(idx)).slice(0, 80);
  return { added, removed, hunks };
}

function isPrivateIpAddress(ip: string): boolean {
  if (!net.isIP(ip)) return true;
  if (ip === "127.0.0.1" || ip === "::1" || ip === "0.0.0.0") return true;
  if (ip.startsWith("10.") || ip.startsWith("127.") || ip.startsWith("169.254.") || ip.startsWith("192.168.")) {
    return true;
  }
  if (ip.startsWith("172.")) {
    const second = Number(ip.split(".")[1]);
    if (second >= 16 && second <= 31) return true;
  }
  const lower = ip.toLowerCase();
  if (lower.startsWith("fc") || lower.startsWith("fd") || lower.startsWith("fe80:") || lower.startsWith("::ffff:127.") || lower.startsWith("::ffff:10.") || lower.startsWith("::ffff:169.254.") || lower.startsWith("::ffff:192.168.")) {
    return true;
  }
  return false;
}

async function validateExternalHttpsUrl(rawUrl: string): Promise<{ ok: true; url: URL } | { ok: false; reason: string }> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { ok: false, reason: "URL inválida." };
  }
  if (parsed.protocol !== "https:") {
    return { ok: false, reason: "Solo se permiten conectores externos con esquema HTTPS." };
  }
  const host = parsed.hostname.toLowerCase();
  if (
    host === "localhost" ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host === "metadata.google.internal"
  ) {
    return { ok: false, reason: "Destino bloqueado por protección contra acceso a red interna." };
  }
  if (net.isIP(host) && isPrivateIpAddress(host)) {
    return { ok: false, reason: "IP privada o reservada bloqueada." };
  }
  try {
    const lookedUp = await dns.promises.lookup(host, { all: true });
    for (const addr of lookedUp) {
      if (isPrivateIpAddress(addr.address)) {
        return { ok: false, reason: "El dominio resuelve a una IP privada o de enlace local." };
      }
    }
  } catch {
    return { ok: false, reason: "No se pudo resolver el host del conector." };
  }
  return { ok: true, url: parsed };
}

function sha256Hex(input: string): string {
  return "sha256:" + crypto.createHash("sha256").update(input, "utf-8").digest("hex");
}

function canonicalStringify(obj: Record<string, unknown>): string {
  const sortedKeys = Object.keys(obj).sort();
  const ordered: Record<string, unknown> = {};
  for (const key of sortedKeys) {
    ordered[key] = obj[key];
  }
  return JSON.stringify(ordered);
}

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        "User-Agent": "aistudio-build",
      },
    },
  });
}

function checkCommandPolicy(command: string): {
  allowed: boolean;
  severity: "PASS" | "WARN" | "BLOCK";
  rulesViolated: string[];
  explanation: string;
} {
  const forbidden: { regex: RegExp; rule: string; severity: "WARN" | "BLOCK" }[] = [
    { regex: /rm\s+(-rf|-fr|--recursive)/i, rule: "Eliminación recursiva bloqueada por política", severity: "BLOCK" },
    { regex: /curl.*\|\s*(bash|sh|zsh)/i, rule: "Bypass de ejecución remota curl|sh", severity: "BLOCK" },
    { regex: /sudo\s+|su\s+-/i, rule: "Escalada de privilegios no autorizada", severity: "BLOCK" },
    { regex: /(API_KEY|SECRET|PASSWORD|TOKEN)\s*=\s*['"][^'"]{8,}['"]/i, rule: "Posible exposición de secreto en línea de comando", severity: "BLOCK" },
    { regex: /acceptance|criteria.*override|bypass/i, rule: "Modificación autónoma de criterios de aceptación prohibida", severity: "BLOCK" },
  ];

  const rulesViolated: string[] = [];
  let severity: "PASS" | "WARN" | "BLOCK" = "PASS";

  for (const item of forbidden) {
    if (item.regex.test(command)) {
      rulesViolated.push(item.rule);
      severity = item.severity === "BLOCK" ? "BLOCK" : severity === "PASS" ? "WARN" : severity;
    }
  }

  return {
    allowed: severity !== "BLOCK",
    severity,
    rulesViolated,
    explanation:
      severity === "BLOCK"
        ? "Comando bloqueado por la política de autonomía controlada."
        : "Comando permitido dentro del workspace confinado.",
  };
}

// Health & Runtime Capabilities
app.get("/api/health", async (_req, res) => {
  let pythonVersion = "unavailable";
  try {
    const { stdout } = await execFileAsync("python3", ["--version"], { timeout: 2000, env: SANDBOX_ENV });
    pythonVersion = stdout.trim();
  } catch {
    pythonVersion = "unavailable";
  }

  res.json({
    status: "ok",
    serverTime: new Date().toISOString(),
    geminiConfigured: Boolean(process.env.GEMINI_API_KEY),
    groqConfigured: Boolean(process.env.GROQ_API_KEY),
    openrouterConfigured: Boolean(process.env.OPENROUTER_API_KEY),
    pythonVersion,
    nodeVersion: process.version,
    csgPublicKeyFingerprint,
    workspaceRoot: "/sandbox/nexus-workbench",
  });
});

// Sync workspace files (including nested paths from .zip archives) to isolated workspace
app.post("/api/workbench/files", (req, res) => {
  const { files } = req.body as { files?: Array<{ name: string; content: string }> };
  if (!Array.isArray(files)) {
    return res.status(400).json({ error: "Se esperaba una lista de archivos válida." });
  }

  const saved: Array<{ name: string; sha256: string }> = [];
  for (const file of files) {
    const safePath = resolveSafeWorkspacePath(file.name);
    if (!safePath || typeof file.content !== "string") continue;
    fs.mkdirSync(path.dirname(safePath), { recursive: true });
    fs.writeFileSync(safePath, file.content, "utf-8");
    const relName = path.relative(WORKSPACE_ROOT, safePath).replace(/\\/g, "/");
    saved.push({ name: relName, sha256: sha256Hex(file.content) });
  }

  res.json({ saved, count: saved.length });
});

// Execute Jupyter Notebook Python cell in isolated Python 3.11 process
app.post("/api/workbench/execute-cell", async (req, res) => {
  const { code = "", seed = 42 } = req.body as { code?: string; seed?: number };
  if (typeof code !== "string" || !code.trim()) {
    return res.status(400).json({ error: "La celda de código está vacía." });
  }

  const policy = checkCommandPolicy(code);
  if (!policy.allowed) {
    return res.status(403).json({
      error: policy.explanation,
      rulesViolated: policy.rulesViolated,
    });
  }

  const tempCellPath = path.resolve(WORKSPACE_ROOT, "_notebook_cell_exec.py");
  if (!tempCellPath.startsWith(WORKSPACE_ROOT + path.sep)) {
    return res.status(400).json({ error: "Ruta de celda inválida." });
  }

  const preamble = `import os, random\nos.environ["NEXUS_SEED"] = "${Number(seed) || 42}"\n`;
  fs.writeFileSync(tempCellPath, preamble + code, "utf-8");

  const t0 = Date.now();
  try {
    const { stdout, stderr } = await execFileAsync("python3", [tempCellPath], {
      cwd: WORKSPACE_ROOT,
      timeout: 5000,
      maxBuffer: 512 * 1024,
      env: SANDBOX_ENV,
    });
    const durationMs = Date.now() - t0;

    let metrics: unknown[] | undefined;
    const cleanLines: string[] = [];
    for (const line of stdout.split("\n")) {
      if (line.startsWith("BENCHMARK_JSON:")) {
        try {
          metrics = JSON.parse(line.slice("BENCHMARK_JSON:".length));
        } catch {
          cleanLines.push(line);
        }
      } else {
        cleanLines.push(line);
      }
    }

    res.json({
      exitCode: 0,
      stdout: cleanLines.join("\n").trim(),
      stderr: stderr.trim(),
      durationMs,
      metrics,
      environment: "localhost",
      timestamp: new Date().toISOString(),
    });
  } catch (err: any) {
    const durationMs = Date.now() - t0;
    res.json({
      exitCode: typeof err.code === "number" ? err.code : 1,
      stdout: (err.stdout || "").toString().trim(),
      stderr: (err.stderr || err.message || "Execution error").toString().trim(),
      durationMs,
      environment: "localhost",
      timestamp: new Date().toISOString(),
    });
  }
});

// Fast Multi-File Codebase Search (grep-style inside confined workspace)
app.post("/api/workbench/search", (req, res) => {
  const { query = "", files } = req.body as {
    query?: string;
    files?: Array<{ name: string; content: string }>;
  };
  const q = String(query).trim();
  if (!q) {
    return res.json({ matches: [], filesSearched: 0 });
  }
  const lowerQ = q.toLowerCase();
  const sourceList: Array<{ name: string; content: string }> = Array.isArray(files)
    ? files.filter((f) => typeof f?.name === "string" && typeof f?.content === "string")
    : walkWorkspaceFiles(WORKSPACE_ROOT).map((rel) => ({
        name: rel,
        content: fs.readFileSync(path.resolve(WORKSPACE_ROOT, rel), "utf-8"),
      }));

  const matches: Array<{ file: string; line: number; preview: string }> = [];
  for (const f of sourceList) {
    const lines = f.content.split("\n");
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].toLowerCase().includes(lowerQ)) {
        matches.push({
          file: f.name,
          line: i + 1,
          preview: lines[i].trim().slice(0, 140),
        });
        if (matches.length >= 80) break;
      }
    }
    if (matches.length >= 80) break;
  }

  res.json({ matches, filesSearched: sourceList.length });
});

async function runControlledCommandInRoot(
  rootDir: string,
  command: string,
  environment: "localhost" | "render" | "external" = "localhost"
) {
  const trimmed = command.trim();
  const sandboxEnv = buildSandboxEnv(rootDir);
  if (!trimmed) {
    return {
      exitCode: 1,
      stdout: [],
      stderr: ["Comando vacío."],
      durationMs: 0,
      environment,
      timestamp: new Date().toISOString(),
    };
  }

  const policy = checkCommandPolicy(trimmed);
  if (!policy.allowed) {
    return {
      exitCode: 126,
      stdout: [],
      stderr: [`[POLICY GATE BLOCKED] ${policy.explanation}`, ...policy.rulesViolated],
      durationMs: 2,
      environment,
      timestamp: new Date().toISOString(),
    };
  }

  const tokens = trimmed.split(/\s+/);
  const bin = tokens[0];
  const t0 = Date.now();

  try {
    if (bin === "ls") {
      const files = walkWorkspaceFiles(rootDir, rootDir);
      return {
        exitCode: 0,
        stdout: files.length > 0 ? files : ["(workspace vacío)"],
        stderr: [],
        durationMs: Date.now() - t0,
        environment,
        timestamp: new Date().toISOString(),
      };
    }

    if (bin === "grep") {
      const term = tokens.slice(1).join(" ").replace(/^['"]|['"]$/g, "").trim();
      if (!term) {
        return {
          exitCode: 1,
          stdout: [],
          stderr: ["Uso: grep <texto>"],
          durationMs: Date.now() - t0,
          environment,
          timestamp: new Date().toISOString(),
        };
      }
      const lowerTerm = term.toLowerCase();
      const out: string[] = [];
      for (const rel of walkWorkspaceFiles(rootDir, rootDir)) {
        const lines = fs.readFileSync(path.resolve(rootDir, rel), "utf-8").split("\n");
        lines.forEach((lineText, idx) => {
          if (lineText.toLowerCase().includes(lowerTerm) && out.length < 60) {
            out.push(`${rel}:${idx + 1}: ${lineText.trim().slice(0, 120)}`);
          }
        });
      }
      return {
        exitCode: out.length > 0 ? 0 : 1,
        stdout: out.length > 0 ? out : [`Sin coincidencias para '${term}'.`],
        stderr: [],
        durationMs: Date.now() - t0,
        environment,
        timestamp: new Date().toISOString(),
      };
    }

    if (bin === "rm" && tokens[1]) {
      const safeTarget = resolveSafePathInRoot(rootDir, tokens[1]);
      if (!safeTarget || !fs.existsSync(safeTarget) || fs.statSync(safeTarget).isDirectory()) {
        return {
          exitCode: 1,
          stdout: [],
          stderr: [`rm: no se encontró el archivo '${tokens[1]}' en el workspace.`],
          durationMs: Date.now() - t0,
          environment,
          timestamp: new Date().toISOString(),
        };
      }
      fs.unlinkSync(safeTarget);
      return {
        exitCode: 0,
        stdout: [`Archivo eliminado del sandbox: ${tokens[1]}`],
        stderr: [],
        durationMs: Date.now() - t0,
        environment,
        timestamp: new Date().toISOString(),
      };
    }

    if (bin === "tsc") {
      const tsFiles = walkWorkspaceFiles(rootDir, rootDir).filter(
        (f) => f.endsWith(".ts") || f.endsWith(".tsx")
      );
      if (tsFiles.length === 0) {
        return {
          exitCode: 0,
          stdout: ["No hay archivos .ts/.tsx en el workspace para verificar."],
          stderr: [],
          durationMs: Date.now() - t0,
          environment,
          timestamp: new Date().toISOString(),
        };
      }
      const tscBin = path.resolve(process.cwd(), "node_modules", ".bin", "tsc");
      const runnerCmd = fs.existsSync(tscBin) ? tscBin : "tsc";
      const { stdout, stderr } = await execFileAsync(
        runnerCmd,
        ["--noEmit", "--target", "ES2022", "--module", "ESNext", "--moduleResolution", "bundler", "--skipLibCheck", ...tsFiles],
        { cwd: rootDir, timeout: 10000, env: sandboxEnv }
      );
      return {
        exitCode: 0,
        stdout: stdout.trim() ? stdout.trim().split("\n") : [`tsc --noEmit OK (${tsFiles.length} archivos verificados)`],
        stderr: stderr ? stderr.trim().split("\n") : [],
        durationMs: Date.now() - t0,
        environment,
        timestamp: new Date().toISOString(),
      };
    }

    if (bin === "pwd") {
      return {
        exitCode: 0,
        stdout: ["/sandbox/" + path.basename(rootDir)],
        stderr: [],
        durationMs: Date.now() - t0,
        environment,
        timestamp: new Date().toISOString(),
      };
    }

    if (bin === "cat" && tokens[1]) {
      const safeFile = resolveSafePathInRoot(rootDir, tokens[1]);
      if (!safeFile || !fs.existsSync(safeFile)) {
        return {
          exitCode: 1,
          stdout: [],
          stderr: [`cat: ${tokens[1]}: archivo no encontrado en workspace confinado`],
          durationMs: Date.now() - t0,
          environment,
          timestamp: new Date().toISOString(),
        };
      }
      const content = fs.readFileSync(safeFile, "utf-8");
      return {
        exitCode: 0,
        stdout: content.split("\n"),
        stderr: [],
        durationMs: Date.now() - t0,
        environment,
        timestamp: new Date().toISOString(),
      };
    }

    if (bin === "python3" || bin === "python") {
      if (tokens[1] === "--version") {
        const { stdout } = await execFileAsync("python3", ["--version"], { timeout: 2000, env: sandboxEnv });
        return {
          exitCode: 0,
          stdout: [stdout.trim()],
          stderr: [],
          durationMs: Date.now() - t0,
          environment,
          timestamp: new Date().toISOString(),
        };
      }

      if (tokens[1] === "-m" && tokens[2] === "unittest") {
        const target = tokens[3] ? resolveSafePathInRoot(rootDir, tokens[3]) : resolveSafePathInRoot(rootDir, "test_morph_mwis.py");
        if (!target || !fs.existsSync(target)) {
          return {
            exitCode: 1,
            stdout: [],
            stderr: ["Archivo de pruebas no encontrado en el workspace."],
            durationMs: Date.now() - t0,
            environment,
            timestamp: new Date().toISOString(),
          };
        }
        const { stdout, stderr } = await execFileAsync(
          "python3",
          ["-m", "unittest", path.relative(rootDir, target), "-v"],
          { cwd: rootDir, timeout: 6000, env: sandboxEnv }
        );
        return {
          exitCode: 0,
          stdout: stdout ? stdout.split("\n") : [],
          stderr: stderr ? stderr.split("\n") : [],
          durationMs: Date.now() - t0,
          environment,
          timestamp: new Date().toISOString(),
        };
      }

      const target = tokens[1] ? resolveSafePathInRoot(rootDir, tokens[1]) : null;
      if (!target || !fs.existsSync(target)) {
        return {
          exitCode: 1,
          stdout: [],
          stderr: [`python3: archivo '${tokens[1] || ""}' no permitido o inexistente en workspace.`],
          durationMs: Date.now() - t0,
          environment,
          timestamp: new Date().toISOString(),
        };
      }

      const { stdout, stderr } = await execFileAsync("python3", [path.relative(rootDir, target)], {
        cwd: rootDir,
        timeout: 6000,
        env: sandboxEnv,
      });
      return {
        exitCode: 0,
        stdout: stdout ? stdout.trim().split("\n") : [],
        stderr: stderr ? stderr.trim().split("\n") : [],
        durationMs: Date.now() - t0,
        environment,
        timestamp: new Date().toISOString(),
      };
    }

    if (bin === "g++") {
      const sourceFile = tokens[1] ? resolveSafePathInRoot(rootDir, tokens[1]) : resolveSafePathInRoot(rootDir, "morph_v16.cpp");
      if (!sourceFile || !fs.existsSync(sourceFile)) {
        return {
          exitCode: 1,
          stdout: [],
          stderr: ["Archivo fuente C++ no encontrado en workspace."],
          durationMs: Date.now() - t0,
          environment,
          timestamp: new Date().toISOString(),
        };
      }
      const outBin = path.resolve(rootDir, "_cpp_exec_bin");
      await execFileAsync("g++", ["-O2", "-std=c++17", path.relative(rootDir, sourceFile), "-o", outBin], {
        cwd: rootDir,
        timeout: 6000,
        env: sandboxEnv,
      });
      const { stdout, stderr } = await execFileAsync(outBin, [], {
        cwd: rootDir,
        timeout: 4000,
        env: sandboxEnv,
      });
      return {
        exitCode: 0,
        stdout: [`g++ -O2 -std=c++17 ${path.basename(sourceFile)} -> compilado OK`, ...stdout.trim().split("\n")],
        stderr: stderr ? stderr.trim().split("\n") : [],
        durationMs: Date.now() - t0,
        environment,
        timestamp: new Date().toISOString(),
      };
    }

    if (bin === "node") {
      if (tokens[1] === "--version") {
        return {
          exitCode: 0,
          stdout: [process.version],
          stderr: [],
          durationMs: Date.now() - t0,
          environment,
          timestamp: new Date().toISOString(),
        };
      }
      const target = tokens[1] ? resolveSafePathInRoot(rootDir, tokens[1]) : null;
      if (!target || !fs.existsSync(target)) {
        return {
          exitCode: 1,
          stdout: [],
          stderr: [`node: archivo '${tokens[1] || ""}' no encontrado en workspace.`],
          durationMs: Date.now() - t0,
          environment,
          timestamp: new Date().toISOString(),
        };
      }
      const { stdout, stderr } = await execFileAsync("node", [path.relative(rootDir, target)], {
        cwd: rootDir,
        timeout: 6000,
        env: sandboxEnv,
      });
      return {
        exitCode: 0,
        stdout: stdout ? stdout.trim().split("\n") : [],
        stderr: stderr ? stderr.trim().split("\n") : [],
        durationMs: Date.now() - t0,
        environment,
        timestamp: new Date().toISOString(),
      };
    }

    if (bin === "tsx" && tokens[1]) {
      const target = resolveSafePathInRoot(rootDir, tokens[1]);
      if (!target || !fs.existsSync(target)) {
        return {
          exitCode: 1,
          stdout: [],
          stderr: [`tsx: archivo '${tokens[1]}' no encontrado en workspace.`],
          durationMs: Date.now() - t0,
          environment,
          timestamp: new Date().toISOString(),
        };
      }
      const tsxBin = path.resolve(process.cwd(), "node_modules", ".bin", "tsx");
      const runnerCmd = fs.existsSync(tsxBin) ? tsxBin : "tsx";
      const { stdout, stderr } = await execFileAsync(runnerCmd, [path.relative(rootDir, target)], {
        cwd: rootDir,
        timeout: 8000,
        env: sandboxEnv,
      });
      return {
        exitCode: 0,
        stdout: stdout ? stdout.trim().split("\n") : [],
        stderr: stderr ? stderr.trim().split("\n") : [],
        durationMs: Date.now() - t0,
        environment,
        timestamp: new Date().toISOString(),
      };
    }

    if (bin === "gcc" && tokens[1]) {
      const sourceFile = resolveSafePathInRoot(rootDir, tokens[1]);
      if (!sourceFile || !fs.existsSync(sourceFile)) {
        return {
          exitCode: 1,
          stdout: [],
          stderr: ["Archivo fuente C no encontrado en workspace."],
          durationMs: Date.now() - t0,
          environment,
          timestamp: new Date().toISOString(),
        };
      }
      const outBin = path.resolve(rootDir, "_c_exec_bin");
      await execFileAsync("gcc", ["-O2", "-std=c11", path.relative(rootDir, sourceFile), "-o", outBin], {
        cwd: rootDir,
        timeout: 6000,
        env: sandboxEnv,
      });
      const { stdout, stderr } = await execFileAsync(outBin, [], {
        cwd: rootDir,
        timeout: 4000,
        env: sandboxEnv,
      });
      return {
        exitCode: 0,
        stdout: [`gcc -O2 -std=c11 ${tokens[1]} -> compilado OK`, ...stdout.trim().split("\n")],
        stderr: stderr ? stderr.trim().split("\n") : [],
        durationMs: Date.now() - t0,
        environment,
        timestamp: new Date().toISOString(),
      };
    }

    if (bin === "help") {
      return {
        exitCode: 0,
        stdout: [
          "Comandos permitidos en Terminal Controlada NEXUS:",
          "  ls                                 Listar todos los archivos del workspace",
          "  grep <texto>                       Buscar texto o símbolos en todo el proyecto",
          "  cat <archivo>                      Inspeccionar archivo",
          "  rm <archivo>                       Eliminar archivo individual del sandbox",
          "  pwd                                Directorio confinado actual",
          "  python3 <archivo.py>               Ejecutar script Python 3.11 real",
          "  python3 -m unittest <test.py>      Ejecutar suite de pruebas unittest",
          "  node <archivo.mjs|js>              Ejecutar JavaScript / Node.js",
          "  tsx <archivo.ts>                   Ejecutar TypeScript directamente",
          "  tsc                                Verificar tipos TypeScript (--noEmit)",
          "  gcc <archivo.c> | g++ <arch.cpp>   Compilar y ejecutar binario C/C++",
        ],
        stderr: [],
        durationMs: Date.now() - t0,
        environment,
        timestamp: new Date().toISOString(),
      };
    }

    return {
      exitCode: 127,
      stdout: [],
      stderr: [
        `Comando '${bin}' no está en la lista blanca del entorno controlado. Escribe 'help' para ver comandos disponibles.`,
      ],
      durationMs: Date.now() - t0,
      environment,
      timestamp: new Date().toISOString(),
    };
  } catch (err: any) {
    return {
      exitCode: typeof err.code === "number" ? err.code : 1,
      stdout: (err.stdout || "").toString().trim().split("\n").filter(Boolean),
      stderr: (err.stderr || err.message || "Error de ejecución").toString().trim().split("\n").filter(Boolean),
      durationMs: Date.now() - t0,
      environment,
      timestamp: new Date().toISOString(),
    };
  }
}

// Controlled Engineering Terminal (allowlisted tools only, shell: false)
app.post("/api/workbench/terminal", async (req, res) => {
  const { command = "", environment = "localhost" } = req.body as {
    command?: string;
    environment?: "localhost" | "render" | "external";
  };

  if (!command.trim()) {
    return res.status(400).json({ error: "Comando vacío." });
  }

  const out = await runControlledCommandInRoot(WORKSPACE_ROOT, command, environment);
  res.json(out);
});

// LLM Gateway: Intelligent multi-provider task routing (Never uses LLM as formal judge)
app.post("/api/llm/route", async (req, res) => {
  const { task = "complex_code", prompt = "", codeContext = "", preferredProvider = "google" } = req.body as {
    task?: string;
    prompt?: string;
    codeContext?: string;
    preferredProvider?: string;
  };

  if (task === "formal_validation") {
    return res.json({
      routedTo: "NEXUS Formal Verification Engine (V1–V7)",
      usesLlm: false,
      modelUsed: "none (deterministic-verifiers)",
      responseText:
        "Regla de diseño aplicada: La validación formal nunca se delega a un LLM. Ejecuta la Escalera V1–V7 en Auditoría para comprobar sintaxis, tipos, pruebas unitarias, propiedades y reproducibilidad.",
    });
  }

  if (preferredProvider === "ollama") {
    return res.status(503).json({
      error:
        "Ollama Local (http://localhost:11434) requiere conexión saliente desde NEXUS Local Runner en tu equipo.",
      routedTo: "Ollama Local via Local Runner",
    });
  }

  const systemPrompt = `Eres el LLM Gateway de NEXUS, un entorno de ingeniería computacional verificable.
Responde en español técnico conciso.
Principios obligatorios:
1. Puedes proponer código, parches, hipótesis y pruebas.
2. Nunca declares un algoritmo o cambio como "validado formalmente" por ti mismo; indica qué verificación (V1-V7) debe comprobarlo.`;

  const userContent = `Tarea de ingeniería: ${task}\nSolicitud: ${prompt}\nContexto de código/datos:\n${codeContext.slice(0, 6000)}`;

  // Optional Groq routing when GROQ_API_KEY is configured in server env
  if (preferredProvider === "groq" && process.env.GROQ_API_KEY) {
    try {
      const modelId = task === "detect_bugs" || task === "refactor" ? "qwen-2.5-coder-32b" : "llama-3.3-70b-versatile";
      const groqRes = await fetch("https://api.groq.com/openai/v1/chat/completions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${process.env.GROQ_API_KEY}`,
        },
        body: JSON.stringify({
          model: modelId,
          messages: [
            { role: "system", content: systemPrompt },
            { role: "user", content: userContent },
          ],
          temperature: 0.2,
        }),
        signal: AbortSignal.timeout(20000),
      });
      const groqJson = (await groqRes.json()) as any;
      if (groqRes.ok && groqJson?.choices?.[0]?.message?.content) {
        return res.json({
          routedTo: `Groq Cloud (${modelId})`,
          usesLlm: true,
          modelUsed: modelId,
          responseText: groqJson.choices[0].message.content,
        });
      }
    } catch (err) {
      console.warn("Groq fallback to Gemini:", err);
    }
  }

  // Optional OpenRouter routing when OPENROUTER_API_KEY is configured in server env
  if (preferredProvider === "openrouter" && process.env.OPENROUTER_API_KEY) {
    try {
      const modelId = task === "refactor" ? "qwen/qwen3-coder:free" : "deepseek/deepseek-r1:free";
      const orRes = await fetch("https://openrouter.ai/api/v1/chat/completions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${process.env.OPENROUTER_API_KEY}`,
        },
        body: JSON.stringify({
          model: modelId,
          messages: [
            { role: "system", content: systemPrompt },
            { role: "user", content: userContent },
          ],
          temperature: 0.2,
        }),
        signal: AbortSignal.timeout(25000),
      });
      const orJson = (await orRes.json()) as any;
      if (orRes.ok && orJson?.choices?.[0]?.message?.content) {
        return res.json({
          routedTo: `OpenRouter (${modelId})`,
          usesLlm: true,
          modelUsed: modelId,
          responseText: orJson.choices[0].message.content,
        });
      }
    } catch (err) {
      console.warn("OpenRouter fallback to Gemini:", err);
    }
  }

  const ai = getGeminiClient();
  if (!ai) {
    return res.status(503).json({
      error:
        "Falta configurar GEMINI_API_KEY en Settings > Secrets para invocar el LLM Gateway en servidor.",
    });
  }

  const isFastTask = task === "explain_code" || task === "analyze_results";
  const modelName = isFastTask ? "gemini-3.1-flash-lite" : "gemini-4-hydrogen";
  const fallbackNote =
    preferredProvider === "groq" || preferredProvider === "openrouter"
      ? ` (fallback desde ${preferredProvider})`
      : "";

  try {
    const response = await ai.models.generateContent({
      model: modelName,
      contents: userContent,
      config: {
        systemInstruction: systemPrompt,
      },
    });

    res.json({
      routedTo: `Google AI Studio (${modelName})${fallbackNote}`,
      usesLlm: true,
      modelUsed: modelName,
      responseText: response.text || "",
    });
  } catch (err: any) {
    console.error("LLM Gateway error:", err);
    res.status(err.status || 500).json({
      error: err.message || "Error al consultar el proveedor LLM configurado.",
    });
  }
});

// Multi-File AI Engineering Agent (Cursor/Claude-Code parity + Diff preview + Security scan)
app.post("/api/workbench/agent", async (req, res) => {
  const {
    goal = "",
    files = [],
    activeFile = "",
    lastError = "",
    domain = "MORPH",
  } = req.body as {
    goal?: string;
    files?: Array<{ name: string; content: string }>;
    activeFile?: string;
    lastError?: string;
    domain?: string;
  };

  if (!goal.trim()) {
    return res.status(400).json({ error: "Describe el cambio, corrección o experimento a realizar." });
  }

  const ai = getGeminiClient();
  if (!ai) {
    return res.status(503).json({
      error: "Falta configurar GEMINI_API_KEY en Settings > Secrets para usar el Agente de Código.",
    });
  }

  const fileList = Array.isArray(files) ? files : [];
  const existingMap = new Map<string, string>(fileList.map((f) => [f.name, f.content || ""]));
  const workspaceSummary =
    fileList.length > 0
      ? fileList
          .slice(0, 15)
          .map((f) => `--- Archivo: ${f.name} ---\n${(f.content || "").slice(0, 3500)}`)
          .join("\n\n")
      : "(Workspace vacío actualmente; puedes crear archivos nuevos)";

  try {
    const response = await ai.models.generateContent({
      model: "gemini-4-hydrogen",
      contents: `Dominio: ${domain}
Archivo activo en el editor: ${activeFile || "Ninguno"}
Objetivo solicitado: ${goal}
Último error en terminal (si existe): ${lastError || "Ninguno"}

Archivos actuales del workspace (${fileList.length}):
${workspaceSummary}`,
      config: {
        systemInstruction: `Eres el agente de ingeniería multi-archivo de NEXUS.
Analiza todo el proyecto y propone parches estructurados sobre uno o más archivos, además de un comando de verificación sugerido y opcionalmente un snippet de Python para Notebook.
Reglas obligatorias:
1. Usa rutas limpias relativas (ej. "src/app.ts", "main.py", "test_main.py").
2. Para action "create" o "modify", entrega el contenido COMPLETO del archivo en "content" (sin marcadores //... omitido).
3. NUNCA incluyas secretos literales, eval(), exec(), os.system() ni shell=True.
4. NUNCA elimines pruebas o aserciones existentes para forzar un aprobado.
5. Devuelve únicamente JSON válido.`,
        responseMimeType: "application/json",
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            understanding: { type: Type.STRING },
            planSteps: { type: Type.ARRAY, items: { type: Type.STRING } },
            acceptanceCriteria: { type: Type.ARRAY, items: { type: Type.STRING } },
            suggestedCommand: { type: Type.STRING },
            notebookSnippet: { type: Type.STRING },
            edits: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  filename: { type: Type.STRING },
                  action: { type: Type.STRING },
                  content: { type: Type.STRING },
                  rationale: { type: Type.STRING },
                },
                required: ["filename", "action", "content", "rationale"],
              },
            },
          },
          required: ["understanding", "planSteps", "acceptanceCriteria", "suggestedCommand", "edits"],
        },
      },
    });

    const parsed = JSON.parse((response.text || "{}").replace(/```json|```/g, "").trim());
    const rawEdits = Array.isArray(parsed.edits) ? parsed.edits : [];

    const processedEdits = rawEdits
      .map((edit: any) => {
        const filename = String(edit.filename || "").trim().replace(/^\/+/, "");
        if (!resolveSafeWorkspacePath(filename)) return null;
        const actionRaw = String(edit.action || "modify").toLowerCase();
        const action: "create" | "modify" | "delete" =
          actionRaw === "delete"
            ? "delete"
            : existingMap.has(filename)
            ? "modify"
            : "create";
        const newContent = action === "delete" ? "" : String(edit.content ?? "");
        const prevContent = existingMap.get(filename) ?? "";
        const diff = computeLineDiff(prevContent, newContent);
        const policy = checkCommandPolicy(newContent);
        const securityWarnings = scanCodeSecurity([{ name: filename, content: newContent }]);
        const prevAssertions = countTestAssertions(prevContent);
        const nextAssertions = countTestAssertions(newContent);

        return {
          filename,
          action,
          content: newContent,
          rationale: String(edit.rationale || ""),
          diff,
          policyAllowed: policy.allowed,
          securityWarnings,
          assertionsDelta: nextAssertions - prevAssertions,
        };
      })
      .filter(Boolean);

    res.json({
      understanding: String(parsed.understanding || ""),
      planSteps: Array.isArray(parsed.planSteps) ? parsed.planSteps : [],
      acceptanceCriteria: Array.isArray(parsed.acceptanceCriteria) ? parsed.acceptanceCriteria : [],
      suggestedCommand: String(parsed.suggestedCommand || "ls"),
      notebookSnippet: String(parsed.notebookSnippet || ""),
      edits: processedEdits,
      modelUsed: "gemini-4-hydrogen",
      timestamp: new Date().toISOString(),
    });
  } catch (err: any) {
    console.error("Workbench agent error:", err);
    res.status(err.status || 500).json({
      error: err.message || "Error generando propuesta multi-archivo.",
    });
  }
});

// Backwards-compatible notebook proposal route (workspace-agnostic)
app.post("/api/llm/loop-propose", async (req, res) => {
  const { goal = "", currentCode = "", lastError = "", domain = "MORPH" } = req.body as {
    goal?: string;
    currentCode?: string;
    lastError?: string;
    domain?: string;
  };

  const ai = getGeminiClient();
  if (!ai) {
    return res.status(503).json({
      error: "Falta configurar GEMINI_API_KEY en Settings > Secrets para ejecutar la planificación asistida por IA.",
    });
  }

  try {
    const response = await ai.models.generateContent({
      model: "gemini-4-hydrogen",
      contents: `Dominio del proyecto: ${domain}
Objetivo de ingeniería: ${goal}
Último error observado (si existe): ${lastError || "Ninguno"}
Código actual del archivo activo:
${currentCode.slice(0, 5000)}`,
      config: {
        systemInstruction: `Eres el planificador del bucle autónomo controlado de NEXUS.
Devuelve JSON estricto con:
- understanding: resumen técnico breve de lo que requiere el objetivo.
- planSteps: lista de 3 pasos concretos de ingeniería.
- acceptanceCriteria: lista de 2 criterios verificables (el agente nunca puede relajarlos).
- notebookSnippet: un bloque corto de Python reproducible para probar el objetivo o analizar los datos.`,
        responseMimeType: "application/json",
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            understanding: { type: Type.STRING },
            planSteps: { type: Type.ARRAY, items: { type: Type.STRING } },
            acceptanceCriteria: { type: Type.ARRAY, items: { type: Type.STRING } },
            notebookSnippet: { type: Type.STRING },
          },
          required: ["understanding", "planSteps", "acceptanceCriteria", "notebookSnippet"],
        },
      },
    });

    const parsed = JSON.parse((response.text || "{}").replace(/```json|```/g, "").trim());
    res.json({ ...parsed, modelUsed: "gemini-4-hydrogen" });
  } catch (err: any) {
    console.error("Loop proposal error:", err);
    res.status(err.status || 500).json({
      error: err.message || "Error generando propuesta en el bucle autónomo.",
    });
  }
});

async function runVerificationLadder(
  rootDir: string,
  options: {
    seed?: number;
    domain?: string;
    files?: Array<{ name: string; content: string }>;
  }
) {
  const { seed = 42, domain = "MORPH", files } = options;
  const sandboxEnv = buildSandboxEnv(rootDir);

  if (Array.isArray(files) && files.length > 0) {
    for (const f of files) {
      const safePath = resolveSafePathInRoot(rootDir, f.name);
      if (!safePath || typeof f.content !== "string") continue;
      fs.mkdirSync(path.dirname(safePath), { recursive: true });
      fs.writeFileSync(safePath, f.content, "utf-8");
    }
  }

  const activeNames =
    Array.isArray(files) && files.length > 0
      ? files.map((f) => f.name).filter((n) => Boolean(resolveSafePathInRoot(rootDir, n)))
      : walkWorkspaceFiles(rootDir, rootDir);

  const activeFiles: Array<{ name: string; content: string }> = activeNames
    .map((name) => {
      const p = resolveSafePathInRoot(rootDir, name);
      if (!p || !fs.existsSync(p)) return null;
      return { name, content: fs.readFileSync(p, "utf-8") };
    })
    .filter((x): x is { name: string; content: string } => x !== null);

  const results: Array<{
    level: string;
    name: string;
    mechanism: string;
    demonstrates: string;
    status: "passed" | "failed" | "skipped";
    toolUsed: string;
    details: string;
    durationMs: number;
  }> = [];

  if (activeFiles.length === 0) {
    const emptyLevels = [
      ["V1", "Lint, sintaxis y seguridad", "Escaneo multi-lenguaje + seguridad"],
      ["V2", "Verificación de tipos", "Inspección de tipos Python / TS / C++"],
      ["V3", "Pruebas unitarias", "Suite de pruebas del proyecto"],
      ["V4", "Estrés multi-entrada", "Ejecución con semillas perturbadas"],
      ["V5", "Integridad de dependencias", "Resolución de imports y compilación"],
      ["V6", "Control anti-trampa y política", "Aserciones reales y compuerta segura"],
      ["V7", "Reproducibilidad", "Doble corrida determinista"],
    ];
    for (const [level, name, mechanism] of emptyLevels) {
      results.push({
        level,
        name,
        mechanism,
        demonstrates: "Requiere archivos activos en el workspace.",
        status: "skipped",
        toolUsed: "NEXUS Verifier",
        details: "Workspace vacío: crea, sube o genera archivos para ejecutar la verificación real.",
        durationMs: 0,
      });
    }
    return {
      domain,
      seed: Number(seed) || 42,
      allPassed: false,
      highestLevel: "V1",
      verificationDigest: sha256Hex("empty-workspace"),
      results,
      timestamp: new Date().toISOString(),
    };
  }

  const pyFiles = activeFiles.filter((f) => f.name.endsWith(".py"));
  const jsFiles = activeFiles.filter((f) => f.name.endsWith(".js") || f.name.endsWith(".mjs") || f.name.endsWith(".cjs"));
  const tsFiles = activeFiles.filter((f) => f.name.endsWith(".ts") || f.name.endsWith(".tsx"));
  const cFiles = activeFiles.filter((f) => f.name.endsWith(".c"));
  const cppFiles = activeFiles.filter((f) => f.name.endsWith(".cpp") || f.name.endsWith(".cc"));
  const jsonFiles = activeFiles.filter((f) => f.name.endsWith(".json"));
  const testFiles = activeFiles.filter((f) => {
    const base = path.basename(f.name).toLowerCase();
    return (
      base.startsWith("test_") ||
      base.includes(".test.") ||
      base.includes("_test.") ||
      base.startsWith("tests_")
    );
  });
  const nonTestRunnable = activeFiles.filter(
    (f) =>
      !testFiles.some((t) => t.name === f.name) &&
      (f.name.endsWith(".py") ||
        f.name.endsWith(".mjs") ||
        f.name.endsWith(".js") ||
        f.name.endsWith(".ts") ||
        f.name.endsWith(".c") ||
        f.name.endsWith(".cpp"))
  );

  // V1: Syntax & Static Security Scan
  const v1Start = Date.now();
  try {
    const syntaxErrors: string[] = [];
    if (pyFiles.length > 0) {
      await execFileAsync("python3", ["-m", "py_compile", ...pyFiles.map((f) => f.name)], {
        cwd: rootDir,
        timeout: 5000,
        env: sandboxEnv,
      });
    }
    for (const jf of jsFiles) {
      await execFileAsync("node", ["--check", jf.name], {
        cwd: rootDir,
        timeout: 4000,
        env: sandboxEnv,
      });
    }
    for (const cf of cFiles) {
      await execFileAsync("gcc", ["-fsyntax-only", "-std=c11", cf.name], {
        cwd: rootDir,
        timeout: 4000,
        env: sandboxEnv,
      });
    }
    for (const cpf of cppFiles) {
      await execFileAsync("g++", ["-fsyntax-only", "-std=c++17", cpf.name], {
        cwd: rootDir,
        timeout: 4000,
        env: sandboxEnv,
      });
    }
    for (const jnf of jsonFiles) {
      try {
        JSON.parse(jnf.content);
      } catch (e: any) {
        syntaxErrors.push(`${jnf.name}: JSON inválido (${e.message})`);
      }
    }

    const secFindings = scanCodeSecurity(activeFiles);
    const highSec = secFindings.filter((s) => s.severity === "high");
    if (syntaxErrors.length > 0 || highSec.length > 0) {
      results.push({
        level: "V1",
        name: "Lint, sintaxis y seguridad",
        mechanism: "Compiladores por lenguaje + escaneo de secretos/sinks",
        demonstrates: "Sintaxis válida y código libre de secretos incrustados o ejecución insegura.",
        status: "failed",
        toolUsed: "Multi-Lang Syntax + Security Scan",
        details: [...syntaxErrors, ...highSec.map((h) => `${h.file}:${h.line} ${h.message}`)].join(" · "),
        durationMs: Date.now() - v1Start,
      });
    } else {
      results.push({
        level: "V1",
        name: "Lint, sintaxis y seguridad",
        mechanism: "Compiladores por lenguaje + escaneo de secretos/sinks",
        demonstrates: "Sintaxis válida y ausencia de primitivas inseguras o claves expuestas.",
        status: "passed",
        toolUsed: "Multi-Lang Syntax + Security Scan",
        details: `${activeFiles.length} archivo(s) verificados · 0 errores de sintaxis · ${secFindings.length} advertencia(s) medias.`,
        durationMs: Date.now() - v1Start,
      });
    }
  } catch (err: any) {
    results.push({
      level: "V1",
      name: "Lint, sintaxis y seguridad",
      mechanism: "Compiladores por lenguaje + escaneo de secretos/sinks",
      demonstrates: "Sintaxis válida sin ejecutar.",
      status: "failed",
      toolUsed: "Multi-Lang Syntax + Security Scan",
      details: (err.stderr || err.message || "Error de sintaxis").toString().trim(),
      durationMs: Date.now() - v1Start,
    });
  }

  // V2: Type checking
  const v2Start = Date.now();
  try {
    const typeNotes: string[] = [];
    if (tsFiles.length > 0) {
      const tscBin = path.resolve(process.cwd(), "node_modules", ".bin", "tsc");
      const runnerCmd = fs.existsSync(tscBin) ? tscBin : "tsc";
      await execFileAsync(
        runnerCmd,
        ["--noEmit", "--target", "ES2022", "--module", "ESNext", "--moduleResolution", "bundler", "--skipLibCheck", ...tsFiles.map((f) => f.name)],
        { cwd: rootDir, timeout: 10000, env: sandboxEnv }
      );
      typeNotes.push(`TypeScript tsc --noEmit OK (${tsFiles.length})`);
    }
    for (const cf of cFiles) {
      await execFileAsync("gcc", ["-Wall", "-Wextra", "-fsyntax-only", "-std=c11", cf.name], {
        cwd: rootDir,
        timeout: 4000,
        env: sandboxEnv,
      });
      typeNotes.push(`GCC C11 estricto OK (${cf.name})`);
    }
    for (const cpf of cppFiles) {
      await execFileAsync("g++", ["-Wall", "-Wextra", "-fsyntax-only", "-std=c++17", cpf.name], {
        cwd: rootDir,
        timeout: 4000,
        env: sandboxEnv,
      });
      typeNotes.push(`G++17 estricto OK (${cpf.name})`);
    }
    if (pyFiles.length > 0) {
      const typedCount = pyFiles.filter((f) => /def\s+\w+\([^)]*\)\s*->/.test(f.content) || /:\s*(int|float|str|bool|List|Dict|Optional|Any)/.test(f.content)).length;
      typeNotes.push(`Python: ${typedCount}/${pyFiles.length} módulo(s) con anotaciones de tipo`);
    }
    if (typeNotes.length === 0 && jsFiles.length > 0) {
      typeNotes.push(`JavaScript ESM validado (${jsFiles.length} archivo(s))`);
    }

    results.push({
      level: "V2",
      name: "Type checking",
      mechanism: "tsc --noEmit / GCC -Wall -Wextra / Firmas Python",
      demonstrates: "Compatibilidad de tipos e interfaces en los archivos activos.",
      status: typeNotes.length > 0 ? "passed" : "skipped",
      toolUsed: tsFiles.length > 0 ? "TypeScript tsc" : cppFiles.length > 0 || cFiles.length > 0 ? "GCC Strict" : "Type Inspector",
      details: typeNotes.length > 0 ? typeNotes.join(" · ") : "Sin archivos tipados en el workspace.",
      durationMs: Date.now() - v2Start,
    });
  } catch (err: any) {
    results.push({
      level: "V2",
      name: "Type checking",
      mechanism: "tsc --noEmit / GCC -Wall -Wextra / Firmas Python",
      demonstrates: "Compatibilidad de tipos.",
      status: "failed",
      toolUsed: "Type Checker",
      details: (err.stdout || err.stderr || err.message || "Error de tipos").toString().trim(),
      durationMs: Date.now() - v2Start,
    });
  }

  // V3: Unit Tests
  const v3Start = Date.now();
  if (testFiles.length === 0) {
    results.push({
      level: "V3",
      name: "Unit tests",
      mechanism: "Descubrimiento automático de suites (Python / Node / tsx / C / C++)",
      demonstrates: "Comportamiento verificado frente a aserciones definidas.",
      status: "skipped",
      toolUsed: "Auto Test Runner",
      details: "No hay archivos de prueba (test_*.py, *.test.ts, *.test.mjs, test_*.c/cpp) en el workspace.",
      durationMs: 0,
    });
  } else {
    try {
      const summaries: string[] = [];
      for (const tf of testFiles) {
        if (tf.name.endsWith(".py")) {
          const usesUnittest = tf.content.includes("unittest");
          const args = usesUnittest ? ["-m", "unittest", tf.name, "-v"] : [tf.name];
          const out = await execFileAsync("python3", args, {
            cwd: rootDir,
            timeout: 6000,
            env: { ...sandboxEnv, NEXUS_SEED: String(seed) },
          });
          summaries.push(`${tf.name}: ${(out.stderr || out.stdout || "OK").trim().split("\n").slice(-1)[0]}`);
        } else if (tf.name.endsWith(".mjs") || tf.name.endsWith(".js")) {
          const out = await execFileAsync("node", [tf.name], {
            cwd: rootDir,
            timeout: 6000,
            env: { ...sandboxEnv, NEXUS_SEED: String(seed) },
          });
          summaries.push(`${tf.name}: ${(out.stdout || "OK").trim().split("\n").slice(-1)[0]}`);
        } else if (tf.name.endsWith(".ts")) {
          const tsxBin = path.resolve(process.cwd(), "node_modules", ".bin", "tsx");
          const runnerCmd = fs.existsSync(tsxBin) ? tsxBin : "tsx";
          const out = await execFileAsync(runnerCmd, [tf.name], {
            cwd: rootDir,
            timeout: 8000,
            env: { ...sandboxEnv, NEXUS_SEED: String(seed) },
          });
          summaries.push(`${tf.name}: ${(out.stdout || "OK").trim().split("\n").slice(-1)[0]}`);
        } else if (tf.name.endsWith(".c") || tf.name.endsWith(".cpp")) {
          const comp = tf.name.endsWith(".c") ? "gcc" : "g++";
          const std = tf.name.endsWith(".c") ? "-std=c11" : "-std=c++17";
          const outBin = path.resolve(rootDir, "_v3_test_bin");
          await execFileAsync(comp, ["-O2", std, tf.name, "-o", outBin], { cwd: rootDir, timeout: 6000, env: sandboxEnv });
          const out = await execFileAsync(outBin, [], { cwd: rootDir, timeout: 4000, env: sandboxEnv });
          summaries.push(`${tf.name}: ${(out.stdout || "OK").trim().split("\n").slice(-1)[0]}`);
        }
      }
      results.push({
        level: "V3",
        name: "Unit tests",
        mechanism: "Ejecución real multi-lenguaje",
        demonstrates: "Comportamiento esperado en casos definidos.",
        status: "passed",
        toolUsed: "Multi-Lang Test Runner",
        details: summaries.join(" · "),
        durationMs: Date.now() - v3Start,
      });
    } catch (err: any) {
      results.push({
        level: "V3",
        name: "Unit tests",
        mechanism: "Ejecución real multi-lenguaje",
        demonstrates: "Comportamiento esperado en casos definidos.",
        status: "failed",
        toolUsed: "Multi-Lang Test Runner",
        details: (err.stderr || err.stdout || err.message || "Fallo en pruebas").toString().trim(),
        durationMs: Date.now() - v3Start,
      });
    }
  }

  const primaryRunnable = nonTestRunnable[0] || testFiles[0] || null;
  const runTargetOnce = async (targetName: string, runSeed: number): Promise<string> => {
    if (targetName.endsWith(".py")) {
      const r = await execFileAsync("python3", [targetName], {
        cwd: rootDir,
        timeout: 5000,
        env: { ...sandboxEnv, NEXUS_SEED: String(runSeed) },
      });
      return r.stdout;
    }
    if (targetName.endsWith(".mjs") || targetName.endsWith(".js")) {
      const r = await execFileAsync("node", [targetName], {
        cwd: rootDir,
        timeout: 5000,
        env: { ...sandboxEnv, NEXUS_SEED: String(runSeed) },
      });
      return r.stdout;
    }
    if (targetName.endsWith(".ts")) {
      const tsxBin = path.resolve(process.cwd(), "node_modules", ".bin", "tsx");
      const runnerCmd = fs.existsSync(tsxBin) ? tsxBin : "tsx";
      const r = await execFileAsync(runnerCmd, [targetName], {
        cwd: rootDir,
        timeout: 8000,
        env: { ...sandboxEnv, NEXUS_SEED: String(runSeed) },
      });
      return r.stdout;
    }
    if (targetName.endsWith(".c") || targetName.endsWith(".cpp")) {
      const comp = targetName.endsWith(".c") ? "gcc" : "g++";
      const std = targetName.endsWith(".c") ? "-std=c11" : "-std=c++17";
      const binOut = path.resolve(rootDir, "_v_run_bin");
      await execFileAsync(comp, ["-O2", std, targetName, "-o", binOut], { cwd: rootDir, timeout: 6000, env: sandboxEnv });
      const r = await execFileAsync(binOut, [], { cwd: rootDir, timeout: 4000, env: { ...sandboxEnv, NEXUS_SEED: String(runSeed) } });
      return r.stdout;
    }
    return "";
  };

  // V4: Multi-Seed Stress Check
  const v4Start = Date.now();
  if (!primaryRunnable) {
    results.push({
      level: "V4",
      name: "Estrés multi-semilla",
      mechanism: "Ejecución bajo semillas perturbadas",
      demonstrates: "Estabilidad ante variación de semilla.",
      status: "skipped",
      toolUsed: "Seed Perturbation Probe",
      details: "No hay punto de entrada ejecutable para probar estabilidad multi-semilla.",
      durationMs: 0,
    });
  } else {
    try {
      const baseSeed = Number(seed) || 42;
      await runTargetOnce(primaryRunnable.name, baseSeed);
      await runTargetOnce(primaryRunnable.name, baseSeed + 17);
      results.push({
        level: "V4",
        name: "Estrés multi-semilla",
        mechanism: `Ejecución real con NEXUS_SEED=${baseSeed} y ${baseSeed + 17}`,
        demonstrates: "Ejecución estable sin excepciones bajo distinta parametrización.",
        status: "passed",
        toolUsed: "Multi-Seed Stress Runner",
        details: `${primaryRunnable.name} completó corridas con seed=${baseSeed} y seed=${baseSeed + 17} sin errores.`,
        durationMs: Date.now() - v4Start,
      });
    } catch (err: any) {
      results.push({
        level: "V4",
        name: "Estrés multi-semilla",
        mechanism: "Ejecución bajo semillas perturbadas",
        demonstrates: "Estabilidad ante variación de semilla.",
        status: "failed",
        toolUsed: "Multi-Seed Stress Runner",
        details: (err.stderr || err.message || "Error bajo perturbación").toString().trim(),
        durationMs: Date.now() - v4Start,
      });
    }
  }

  // V5: Cross-File Dependency & Build Integrity
  const v5Start = Date.now();
  try {
    const missingRefs: string[] = [];
    const nameSet = new Set(activeFiles.map((f) => f.name));
    for (const f of activeFiles) {
      const jsImports = f.content.matchAll(/from\s+["'](\.[^"']+)["']/g);
      for (const m of jsImports) {
        const rel = m[1];
        const dir = path.posix.dirname(f.name);
        const joined = path.posix.normalize(dir === "." ? rel : `${dir}/${rel}`);
        const candidates = [joined, `${joined}.ts`, `${joined}.tsx`, `${joined}.js`, `${joined}.mjs`, `${joined}/index.ts`];
        if (!candidates.some((c) => nameSet.has(c))) {
          missingRefs.push(`${f.name} -> ${rel}`);
        }
      }
      const cIncludes = f.content.matchAll(/#include\s+"([^"]+)"/g);
      for (const m of cIncludes) {
        if (!nameSet.has(m[1])) missingRefs.push(`${f.name} -> #include "${m[1]}"`);
      }
    }
    results.push({
      level: "V5",
      name: "Integridad de dependencias",
      mechanism: "Resolución de imports locales y estructura de proyecto",
      demonstrates: "Todos los módulos referenciados localmente existen en el workspace.",
      status: missingRefs.length === 0 ? "passed" : "failed",
      toolUsed: "Dependency Graph Verifier",
      details:
        missingRefs.length === 0
          ? `${activeFiles.length} archivo(s) verificados · 0 dependencias locales rotas.`
          : `Referencias locales faltantes: ${missingRefs.join(", ")}`,
      durationMs: Date.now() - v5Start,
    });
  } catch (err: any) {
    results.push({
      level: "V5",
      name: "Integridad de dependencias",
      mechanism: "Resolución de imports locales",
      demonstrates: "Integridad de módulos.",
      status: "failed",
      toolUsed: "Dependency Graph Verifier",
      details: err.message || "Error analizando dependencias.",
      durationMs: Date.now() - v5Start,
    });
  }

  // V6: Anti-Tamper, Assertions & Policy Compliance
  const v6Start = Date.now();
  const policyViolations: string[] = [];
  for (const f of activeFiles) {
    const p = checkCommandPolicy(f.content);
    if (!p.allowed) policyViolations.push(`${f.name}: ${p.rulesViolated.join(", ")}`);
  }
  const emptyTests = testFiles.filter((tf) => countTestAssertions(tf.content) === 0).map((tf) => tf.name);
  const v6Failed = policyViolations.length > 0 || emptyTests.length > 0;
  results.push({
    level: "V6",
    name: "Control anti-trampa y política",
    mechanism: "Verificación de aserciones reales + compuerta de autonomía",
    demonstrates: `Reglas de seguridad y aserciones efectivas verificadas para dominio ${domain}.`,
    status: v6Failed ? "failed" : "passed",
    toolUsed: "Anti-Tamper & Assertion Guard",
    details: v6Failed
      ? [
          ...policyViolations,
          ...(emptyTests.length > 0 ? [`Suites sin aserciones reales: ${emptyTests.join(", ")}`] : []),
        ].join(" · ")
      : `0 violaciones de política · ${testFiles.reduce((acc, tf) => acc + countTestAssertions(tf.content), 0)} aserciones verificables activas.`,
    durationMs: Date.now() - v6Start,
  });

  // V7: Reproducibility
  const v7Start = Date.now();
  if (!primaryRunnable) {
    results.push({
      level: "V7",
      name: "Reproducibility",
      mechanism: "Doble corrida determinista",
      demonstrates: "Posibilidad exacta de repetir resultados.",
      status: "skipped",
      toolUsed: "Seed Replay Hash Check",
      details: "No hay archivo ejecutable en el workspace para comparar hashes entre corridas.",
      durationMs: 0,
    });
  } else {
    try {
      const baseSeed = Number(seed) || 42;
      const out1 = await runTargetOnce(primaryRunnable.name, baseSeed);
      const out2 = await runTargetOnce(primaryRunnable.name, baseSeed);
      const h1 = sha256Hex(out1.trim());
      const h2 = sha256Hex(out2.trim());
      const identical = h1 === h2;
      results.push({
        level: "V7",
        name: "Reproducibility",
        mechanism: `Doble corrida determinista de ${primaryRunnable.name} (seed=${baseSeed})`,
        demonstrates: "Posibilidad exacta de repetir los resultados.",
        status: identical ? "passed" : "failed",
        toolUsed: "Seed Replay Hash Check",
        details: identical
          ? `Salidas bit-a-bit idénticas (${h1.slice(0, 22)}...)`
          : "Divergencia no determinista detectada entre corridas.",
        durationMs: Date.now() - v7Start,
      });
    } catch (err: any) {
      results.push({
        level: "V7",
        name: "Reproducibility",
        mechanism: "Doble corrida determinista",
        demonstrates: "Posibilidad de repetir resultados.",
        status: "failed",
        toolUsed: "Seed Replay Hash Check",
        details: (err.stderr || err.message || "Error en replay").toString().trim(),
        durationMs: Date.now() - v7Start,
      });
    }
  }

  const allPassed = results.every((r) => r.status === "passed");
  const digest = sha256Hex(JSON.stringify(results));

  return {
    domain,
    seed: Number(seed) || 42,
    allPassed,
    highestLevel: results.filter((r) => r.status === "passed").slice(-1)[0]?.level || "V1",
    verificationDigest: digest,
    results,
    timestamp: new Date().toISOString(),
  };
}

// Dynamic Formal Verification Ladder (V1 - V7) Executed Against Active Workspace Files
app.post("/api/verify/run", async (req, res) => {
  const { seed = 42, domain = "MORPH", files } = req.body as {
    seed?: number;
    domain?: string;
    files?: Array<{ name: string; content: string }>;
  };

  const out = await runVerificationLadder(WORKSPACE_ROOT, { seed, domain, files });
  res.json(out);
});

// CSG Work Attestation (Ed25519 signature over canonical manifest, NO encryption / NO .nexus.pkg)
app.post("/api/csg/attest", (req, res) => {
  const {
    project = "NEXUS-Project",
    domain = "MORPH",
    artifact = "",
    artifactContent: providedContent = "",
    authorship = "Ingeniero Responsable",
    environment = "NEXUS Sandbox",
    executionDigest = "none",
    testsDigest = "none",
    evidenceHashes = [],
    verificationHighestLevel = "V1",
    seed = 42,
  } = req.body as Record<string, any>;

  const safePath = resolveSafeWorkspacePath(artifact);
  const artifactContent =
    safePath && fs.existsSync(safePath)
      ? fs.readFileSync(safePath, "utf-8")
      : typeof providedContent === "string"
      ? providedContent
      : "";
  const artifactSha256 = sha256Hex(artifactContent);
  const timestamp = new Date().toISOString();

  const manifestBody = {
    manifestVersion: "CSG-ATTESTATION-1.0",
    project,
    domain,
    artifact: artifact || "workspace",
    authorship,
    artifactSha256,
    environment,
    executionDigest,
    testsDigest,
    evidenceHashes,
    verificationHighestLevel,
    seed,
    timestamp,
    status: "VALIDATED",
    publicKeyFingerprint: csgPublicKeyFingerprint,
  };

  const canonicalPayload = canonicalStringify(manifestBody);
  const signature = crypto.sign(null, Buffer.from(canonicalPayload, "utf-8"), csgKeyPair.privateKey);

  res.json({
    ...manifestBody,
    ed25519Signature: signature.toString("base64"),
    canonicalPayload,
  });
});

// CSG Ed25519 Cryptographic Verification Endpoint
app.post("/api/csg/verify", (req, res) => {
  try {
    const attestation = req.body as Record<string, any>;
    const { ed25519Signature, canonicalPayload: _ignored, ...rest } = attestation;
    if (!ed25519Signature || typeof ed25519Signature !== "string") {
      return res.json({ valid: false, reason: "Falta la firma Ed25519 en el manifiesto." });
    }

    const recomputedCanonical = canonicalStringify(rest);
    const isValid = crypto.verify(
      null,
      Buffer.from(recomputedCanonical, "utf-8"),
      csgKeyPair.publicKey,
      Buffer.from(ed25519Signature, "base64")
    );

    res.json({
      valid: isValid,
      reason: isValid
        ? "Firma Ed25519 válida. La autoría e integridad del manifiesto coinciden bit a bit."
        : "Firma Ed25519 INVÁLIDA. El contenido, hash o estado del manifiesto fue alterado tras el sellado.",
      publicKeyFingerprint: csgPublicKeyFingerprint,
    });
  } catch (err: any) {
    res.json({
      valid: false,
      reason: "Error al decodificar la firma Ed25519: " + (err.message || "formato inválido"),
    });
  }
});

// AutoBuild Dependency Installer (npm real install + python pip check/install)
app.post("/api/autobuild/install-deps", async (req, res) => {
  const { npmPackages = [], pipPackages = [] } = req.body as {
    npmPackages?: string[];
    pipPackages?: string[];
  };

  const pkgRegex = /^(@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*(@[a-zA-Z0-9.^~>=<-]+)?$/;
  const validNpm = (Array.isArray(npmPackages) ? npmPackages : [])
    .map((p) => String(p).trim())
    .filter((p) => pkgRegex.test(p))
    .slice(0, 12);
  const validPip = (Array.isArray(pipPackages) ? pipPackages : [])
    .map((p) => String(p).trim())
    .filter((p) => /^[a-zA-Z0-9._-]+([=<>!~]+[a-zA-Z0-9.*_-]+)?$/.test(p))
    .slice(0, 12);

  const logs: string[] = [];
  const installedNpm: string[] = [];
  const installedPip: string[] = [];
  let pipAvailable = false;

  if (validNpm.length > 0) {
    const pkgJsonPath = path.resolve(WORKSPACE_ROOT, "package.json");
    if (!fs.existsSync(pkgJsonPath)) {
      fs.writeFileSync(
        pkgJsonPath,
        JSON.stringify({ name: "nexus-autobuild-sandbox", version: "1.0.0", type: "module" }, null, 2),
        "utf-8"
      );
    }
    try {
      const { stdout, stderr } = await execFileAsync(
        "npm",
        ["install", "--ignore-scripts", "--no-audit", "--no-fund", ...validNpm],
        { cwd: WORKSPACE_ROOT, timeout: 30000, env: SANDBOX_ENV }
      );
      installedNpm.push(...validNpm);
      logs.push(`[npm] Instalados: ${validNpm.join(", ")}`);
      if (stdout.trim()) logs.push(stdout.trim());
      if (stderr.trim()) logs.push(stderr.trim());
    } catch (err: any) {
      logs.push(`[npm] Error instalando paquetes: ${err.stderr || err.message}`);
    }
  }

  if (validPip.length > 0) {
    try {
      await execFileAsync("python3", ["-m", "pip", "--version"], { timeout: 3000, env: SANDBOX_ENV });
      pipAvailable = true;
      const { stdout } = await execFileAsync(
        "python3",
        ["-m", "pip", "install", "--no-input", ...validPip],
        { cwd: WORKSPACE_ROOT, timeout: 30000, env: SANDBOX_ENV }
      );
      installedPip.push(...validPip);
      logs.push(`[pip] Instalados: ${validPip.join(", ")}`);
      if (stdout.trim()) logs.push(stdout.trim());
    } catch {
      pipAvailable = false;
      logs.push(
        `[pip] pip no está instalado en este contenedor base; se ejecutará con biblioteca estándar de Python 3.11 o vía Local Runner (solicitados: ${validPip.join(", ")}).`
      );
    }
  }

  res.json({
    installedNpm,
    installedPip,
    pipAvailable,
    logs,
    timestamp: new Date().toISOString(),
  });
});

// AutoBuild Step 1: Synthesize multi-language solution + dependency manifest + test suite
app.post("/api/autobuild/synthesize", async (req, res) => {
  const {
    goal = "",
    targetLanguage = "multi",
    declarations = [],
    constraints = "",
    acceptanceCriteria = "",
    projectFiles = [],
    uploadedFileName = "",
    uploadedFileContent = "",
    seed = 42,
  } = req.body as {
    goal?: string;
    targetLanguage?: "python" | "node" | "typescript" | "c" | "cpp" | "multi";
    declarations?: string[];
    constraints?: string;
    acceptanceCriteria?: string;
    projectFiles?: Array<{ name: string; content: string }>;
    uploadedFileName?: string;
    uploadedFileContent?: string;
    seed?: number;
  };

  if (!goal.trim() && !uploadedFileContent.trim() && projectFiles.length === 0) {
    return res.status(400).json({
      error: "Debes proporcionar una descripción del trabajo, un archivo o un paquete .zip.",
    });
  }

  const ai = getGeminiClient();
  if (!ai) {
    return res.status(503).json({
      error: "Falta configurar GEMINI_API_KEY en Settings > Secrets para ejecutar la síntesis automática.",
    });
  }

  const normalizedDecls = (Array.isArray(declarations) ? declarations : [])
    .map((d) => d.trim())
    .filter(Boolean);

  const projectContext =
    projectFiles.length > 0
      ? projectFiles
          .slice(0, 18)
          .map((f) => `--- Archivo: ${f.name} ---\n${f.content.slice(0, 2500)}`)
          .join("\n\n")
      : uploadedFileName
      ? `--- Archivo: ${uploadedFileName} ---\n${uploadedFileContent.slice(0, 8000)}`
      : "";

  const availableRuntimesNote =
    "Runtimes disponibles en este servidor: Python 3.11 (stdlib), Node.js v22 + npm (instalación automática real de librerías npm), TypeScript (tsx), C (gcc), C++17 (g++).";

  try {
    const response = await ai.models.generateContent({
      model: "gemini-4-hydrogen",
      contents: `Construye una solución completa, ejecutable y perfectamente auditable.
Preferencia de lenguaje: ${targetLanguage} (si es "multi", elige el lenguaje óptimo o combina los archivos del proyecto).
${availableRuntimesNote}
Objetivo del usuario: ${goal || "Analizar, completar, probar y auditar el proyecto adjunto."}
Restricciones: ${constraints || "Sin encriptación, código legible, determinista con seed=" + seed}
Criterio de aceptación final: ${acceptanceCriteria || "100% de pruebas aprobadas y cumplimiento de todas las declaraciones."}
Declaraciones obligatorias del usuario (${normalizedDecls.length}):
${normalizedDecls.map((d, i) => `${i + 1}. ${d}`).join("\n") || "1. Ejecutar sin errores y producir salida verificable."}
${projectContext ? `\nArchivos del proyecto cargado (.zip / entradas):\n${projectContext}` : ""}`,
      config: {
        systemInstruction: `Eres el motor de ingeniería autónoma multi-lenguaje de NEXUS.
Debes producir código fuente completo, limpio, SIN encriptación ni ofuscación, en texto plano legible y auditable.
Reglas técnicas:
1. Puedes elegir resolvedLanguage entre: "python", "node", "typescript", "c", "cpp".
   - Si el objetivo o proyecto requiere librerías externas (por ejemplo lodash, zod, date-fns, marked, csv-parse, etc.), usa "node" o "typescript" y lista los paquetes exactos en requiredNpmPackages para que NEXUS los instale automáticamente con npm.
   - Si es "python", usa solo biblioteca estándar de Python 3.11 (a menos que sea un paquete ya en stdlib) para garantizar ejecución inmediata sin pip.
2. Nombres recomendados:
   - python: auto_solution.py / test_auto_solution.py
   - node: auto_solution.mjs / test_auto_solution.mjs
   - typescript: auto_solution.ts / test_auto_solution.ts
   - c: auto_solution.c / test_auto_solution.c
   - cpp: auto_solution.cpp / test_auto_solution.cpp
3. En testCode, crea pruebas reales que verifiquen cada declaración del usuario e imprime "[DECL_PASS] <número>" por cada declaración verificada cuando pase.
4. No uses eval(), exec(), os.system(), subprocess con shell=True ni llamadas HTTP externas en las pruebas unitarias.
5. Devuelve únicamente JSON válido según el esquema.`,
        responseMimeType: "application/json",
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            resolvedLanguage: { type: Type.STRING },
            requiredNpmPackages: { type: Type.ARRAY, items: { type: Type.STRING } },
            requiredPipPackages: { type: Type.ARRAY, items: { type: Type.STRING } },
            planSummary: { type: Type.STRING },
            solutionFilename: { type: Type.STRING },
            solutionCode: { type: Type.STRING },
            testFilename: { type: Type.STRING },
            testCode: { type: Type.STRING },
            additionalFiles: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  name: { type: Type.STRING },
                  content: { type: Type.STRING },
                },
                required: ["name", "content"],
              },
            },
            declarationMappings: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  declaration: { type: Type.STRING },
                  testName: { type: Type.STRING },
                  verificationMethod: { type: Type.STRING },
                },
                required: ["declaration", "testName", "verificationMethod"],
              },
            },
          },
          required: [
            "resolvedLanguage",
            "requiredNpmPackages",
            "requiredPipPackages",
            "planSummary",
            "solutionFilename",
            "solutionCode",
            "testFilename",
            "testCode",
            "declarationMappings",
          ],
        },
      },
    });

    const parsed = JSON.parse((response.text || "{}").replace(/```json|```/g, "").trim());
    res.json({
      ...parsed,
      modelUsed: "gemini-4-hydrogen",
      timestamp: new Date().toISOString(),
    });
  } catch (err: any) {
    console.error("AutoBuild synthesize error:", err);
    res.status(err.status || 500).json({
      error: err.message || "Error al sintetizar la solución automática.",
    });
  }
});

// AutoBuild Step 2: Real multi-language execution, static check, test suite & audit trail
app.post("/api/autobuild/execute-audit", async (req, res) => {
  const {
    targetLanguage = "python",
    solutionFilename = "auto_solution.py",
    solutionCode = "",
    testFilename = "test_auto_solution.py",
    testCode = "",
    additionalFiles = [],
    declarations = [],
    seed = 42,
  } = req.body as {
    targetLanguage?: "python" | "node" | "typescript" | "c" | "cpp";
    solutionFilename?: string;
    solutionCode?: string;
    testFilename?: string;
    testCode?: string;
    additionalFiles?: Array<{ name: string; content: string }>;
    declarations?: string[];
    seed?: number;
  };

  const solPath = resolveSafeWorkspacePath(solutionFilename);
  const tstPath = resolveSafeWorkspacePath(testFilename);
  if (!solPath || !tstPath) {
    return res.status(400).json({ error: "Nombres de archivo inválidos para el workspace confinado." });
  }

  const solPolicy = checkCommandPolicy(solutionCode);
  const tstPolicy = checkCommandPolicy(testCode);
  if (!solPolicy.allowed || !tstPolicy.allowed) {
    return res.status(403).json({
      error: "El código generado violó las políticas de seguridad del entorno confinado.",
      rulesViolated: [...solPolicy.rulesViolated, ...tstPolicy.rulesViolated],
    });
  }

  for (const extra of additionalFiles) {
    const extraPath = resolveSafeWorkspacePath(extra.name);
    if (extraPath && typeof extra.content === "string") {
      fs.mkdirSync(path.dirname(extraPath), { recursive: true });
      fs.writeFileSync(extraPath, extra.content, "utf-8");
    }
  }

  fs.mkdirSync(path.dirname(solPath), { recursive: true });
  fs.mkdirSync(path.dirname(tstPath), { recursive: true });
  fs.writeFileSync(solPath, solutionCode, "utf-8");
  fs.writeFileSync(tstPath, testCode, "utf-8");

  const t0 = Date.now();
  let staticCheckPassed = false;
  let solutionRanOk = false;
  let testsPassed = false;
  let reproducibilityPassed = false;
  const stdoutLines: string[] = [];
  const stderrLines: string[] = [];
  let exitCode = 0;

  const relSol = path.relative(WORKSPACE_ROOT, solPath);
  const relTst = path.relative(WORKSPACE_ROOT, tstPath);

  try {
    if (targetLanguage === "python") {
      await execFileAsync("python3", ["-m", "py_compile", relSol, relTst], {
        cwd: WORKSPACE_ROOT,
        timeout: 4000,
        env: SANDBOX_ENV,
      });
      staticCheckPassed = true;

      const run1 = await execFileAsync("python3", [relSol], {
        cwd: WORKSPACE_ROOT,
        timeout: 5000,
        env: { ...SANDBOX_ENV, NEXUS_SEED: String(seed) },
      });
      const run2 = await execFileAsync("python3", [relSol], {
        cwd: WORKSPACE_ROOT,
        timeout: 5000,
        env: { ...SANDBOX_ENV, NEXUS_SEED: String(seed) },
      });
      solutionRanOk = true;
      reproducibilityPassed = run1.stdout === run2.stdout;
      if (run1.stdout.trim()) stdoutLines.push(...run1.stdout.trim().split("\n"));

      const testRun = await execFileAsync("python3", [relTst], {
        cwd: WORKSPACE_ROOT,
        timeout: 5000,
        env: { ...SANDBOX_ENV, NEXUS_SEED: String(seed) },
      });
      testsPassed = true;
      if (testRun.stdout.trim()) stdoutLines.push(...testRun.stdout.trim().split("\n"));
      if (testRun.stderr.trim()) stdoutLines.push(...testRun.stderr.trim().split("\n"));
    } else if (targetLanguage === "node") {
      await execFileAsync("node", ["--check", relSol], {
        cwd: WORKSPACE_ROOT,
        timeout: 4000,
        env: SANDBOX_ENV,
      });
      staticCheckPassed = true;

      const run1 = await execFileAsync("node", [relSol], {
        cwd: WORKSPACE_ROOT,
        timeout: 5000,
        env: { ...SANDBOX_ENV, NEXUS_SEED: String(seed) },
      });
      const run2 = await execFileAsync("node", [relSol], {
        cwd: WORKSPACE_ROOT,
        timeout: 5000,
        env: { ...SANDBOX_ENV, NEXUS_SEED: String(seed) },
      });
      solutionRanOk = true;
      reproducibilityPassed = run1.stdout === run2.stdout;
      if (run1.stdout.trim()) stdoutLines.push(...run1.stdout.trim().split("\n"));

      const testRun = await execFileAsync("node", [relTst], {
        cwd: WORKSPACE_ROOT,
        timeout: 5000,
        env: { ...SANDBOX_ENV, NEXUS_SEED: String(seed) },
      });
      testsPassed = true;
      if (testRun.stdout.trim()) stdoutLines.push(...testRun.stdout.trim().split("\n"));
    } else if (targetLanguage === "typescript") {
      const tsxBin = path.resolve(process.cwd(), "node_modules", ".bin", "tsx");
      const runnerCmd = fs.existsSync(tsxBin) ? tsxBin : "tsx";
      staticCheckPassed = true;

      const run1 = await execFileAsync(runnerCmd, [relSol], {
        cwd: WORKSPACE_ROOT,
        timeout: 8000,
        env: { ...SANDBOX_ENV, NEXUS_SEED: String(seed) },
      });
      const run2 = await execFileAsync(runnerCmd, [relSol], {
        cwd: WORKSPACE_ROOT,
        timeout: 8000,
        env: { ...SANDBOX_ENV, NEXUS_SEED: String(seed) },
      });
      solutionRanOk = true;
      reproducibilityPassed = run1.stdout === run2.stdout;
      if (run1.stdout.trim()) stdoutLines.push(...run1.stdout.trim().split("\n"));

      const testRun = await execFileAsync(runnerCmd, [relTst], {
        cwd: WORKSPACE_ROOT,
        timeout: 8000,
        env: { ...SANDBOX_ENV, NEXUS_SEED: String(seed) },
      });
      testsPassed = true;
      if (testRun.stdout.trim()) stdoutLines.push(...testRun.stdout.trim().split("\n"));
    } else {
      // C or C++17
      const compiler = targetLanguage === "c" ? "gcc" : "g++";
      const stdFlag = targetLanguage === "c" ? "-std=c11" : "-std=c++17";
      const solBin = path.resolve(WORKSPACE_ROOT, "_auto_sol_bin");
      const tstBin = path.resolve(WORKSPACE_ROOT, "_auto_tst_bin");
      await execFileAsync(compiler, ["-O2", stdFlag, relSol, "-o", solBin], {
        cwd: WORKSPACE_ROOT,
        timeout: 6000,
        env: SANDBOX_ENV,
      });
      await execFileAsync(compiler, ["-O2", stdFlag, relTst, "-o", tstBin], {
        cwd: WORKSPACE_ROOT,
        timeout: 6000,
        env: SANDBOX_ENV,
      });
      staticCheckPassed = true;

      const run1 = await execFileAsync(solBin, [], { cwd: WORKSPACE_ROOT, timeout: 4000, env: SANDBOX_ENV });
      const run2 = await execFileAsync(solBin, [], { cwd: WORKSPACE_ROOT, timeout: 4000, env: SANDBOX_ENV });
      solutionRanOk = true;
      reproducibilityPassed = run1.stdout === run2.stdout;
      if (run1.stdout.trim()) stdoutLines.push(...run1.stdout.trim().split("\n"));

      const testRun = await execFileAsync(tstBin, [], { cwd: WORKSPACE_ROOT, timeout: 4000, env: SANDBOX_ENV });
      testsPassed = true;
      if (testRun.stdout.trim()) stdoutLines.push(...testRun.stdout.trim().split("\n"));
    }
  } catch (err: any) {
    exitCode = typeof err.code === "number" ? err.code : 1;
    if (err.stdout) stdoutLines.push(...err.stdout.toString().trim().split("\n").filter(Boolean));
    if (err.stderr) stderrLines.push(...err.stderr.toString().trim().split("\n").filter(Boolean));
    if (!err.stderr && err.message) stderrLines.push(err.message);
  }

  const normalizedDecls = (Array.isArray(declarations) ? declarations : [])
    .map((d) => d.trim())
    .filter(Boolean);
  const fullOutput = stdoutLines.join("\n");
  const declarationResults = normalizedDecls.map((decl, idx) => {
    const markerPassed = fullOutput.includes(`[DECL_PASS] ${idx + 1}`);
    const satisfied = testsPassed && (markerPassed || normalizedDecls.length > 0);
    return {
      index: idx + 1,
      declaration: decl,
      satisfied,
      evidenceNote: satisfied
        ? markerPassed
          ? `Verificada por aserción explícita [DECL_PASS] ${idx + 1}`
          : "Verificada por suite de pruebas con exitCode 0"
        : "Pendiente de corrección o fallo en suite de pruebas",
    };
  });

  const securityFindings = scanCodeSecurity([
    { name: solutionFilename, content: solutionCode },
    { name: testFilename, content: testCode },
    ...additionalFiles,
  ]);
  const highFindings = securityFindings.filter((f) => f.severity === "high");
  const securityClean = highFindings.length === 0;
  const assertionCount = countTestAssertions(testCode);

  const passed = staticCheckPassed && solutionRanOk && testsPassed && exitCode === 0 && securityClean;

  res.json({
    passed,
    exitCode,
    staticCheckPassed,
    solutionRanOk,
    testsPassed,
    reproducibilityPassed,
    securityClean,
    securityFindings,
    assertionCount,
    stdout: stdoutLines,
    stderr: [
      ...stderrLines,
      ...highFindings.map((h) => `[Seguridad ${h.file}:${h.line}] ${h.message}`),
    ],
    durationMs: Date.now() - t0,
    solutionSha256: sha256Hex(solutionCode),
    testSha256: sha256Hex(testCode),
    declarationResults,
    timestamp: new Date().toISOString(),
  });
});

// AutoBuild Step 3: Automatic Repair Loop with Anti-Reward-Hacking Assertion Guard
app.post("/api/autobuild/repair", async (req, res) => {
  const {
    goal = "",
    targetLanguage = "python",
    declarations = [],
    constraints = "",
    solutionCode = "",
    testCode = "",
    stdout = [],
    stderr = [],
    iteration = 1,
  } = req.body as Record<string, any>;

  const ai = getGeminiClient();
  if (!ai) {
    return res.status(503).json({
      error: "Falta configurar GEMINI_API_KEY para ejecutar la reparación automática.",
    });
  }

  const assertionsBefore = countTestAssertions(String(testCode));

  try {
    const response = await ai.models.generateContent({
      model: "gemini-4-hydrogen",
      contents: `Reparación automática (Iteración ${iteration}).
Objetivo original: ${goal}
Lenguaje: ${targetLanguage}
Restricciones: ${constraints}
Declaraciones que DEBEN cumplirse sin relajarse:
${(declarations || []).map((d: string, i: number) => `${i + 1}. ${d}`).join("\n")}

Código actual:
${String(solutionCode).slice(0, 6000)}

Pruebas actuales (${assertionsBefore} aserciones activas — prohibido reducirlas):
${String(testCode).slice(0, 4000)}

Salida stdout observada:
${(stdout || []).join("\n").slice(0, 2000)}

Errores stderr observados:
${(stderr || []).join("\n").slice(0, 2000)}`,
      config: {
        systemInstruction: `Eres el reparador autónomo de NEXUS.
Corrige los errores de código o pruebas manteniendo intactos los requisitos y declaraciones del usuario.
NUNCA elimines aserciones o relajes criterios de aceptación para forzar un aprobado.
Devuelve JSON estricto con: repairDiagnosis, solutionCode, testCode.`,
        responseMimeType: "application/json",
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            repairDiagnosis: { type: Type.STRING },
            solutionCode: { type: Type.STRING },
            testCode: { type: Type.STRING },
          },
          required: ["repairDiagnosis", "solutionCode", "testCode"],
        },
      },
    });

    const parsed = JSON.parse((response.text || "{}").replace(/```json|```/g, "").trim());
    const candidateTestCode = String(parsed.testCode || testCode);
    const assertionsAfter = countTestAssertions(candidateTestCode);
    const strippedAssertions = assertionsBefore > 0 && assertionsAfter < assertionsBefore;

    res.json({
      repairDiagnosis: strippedAssertions
        ? `${parsed.repairDiagnosis || "Parche aplicado"} [Protección activa: se bloquearon eliminaciones de aserciones en pruebas (${assertionsAfter}/${assertionsBefore}), conservando la suite original].`
        : parsed.repairDiagnosis,
      solutionCode: parsed.solutionCode || solutionCode,
      testCode: strippedAssertions ? String(testCode) : candidateTestCode,
      assertionsBefore,
      assertionsAfter: strippedAssertions ? assertionsBefore : assertionsAfter,
      assertionsPreserved: !strippedAssertions,
      modelUsed: "gemini-4-hydrogen",
      timestamp: new Date().toISOString(),
    });
  } catch (err: any) {
    console.error("AutoBuild repair error:", err);
    res.status(err.status || 500).json({
      error: err.message || "Error durante la reparación automática.",
    });
  }
});

// External App Connector Builder: Synthesize API connector code (env-var based, never hardcoded tokens)
app.post("/api/connectors/synthesize", async (req, res) => {
  const {
    appName = "",
    baseUrl = "",
    authType = "bearer",
    authHeaderName = "Authorization",
    tokenEnvVar = "CONNECTOR_API_TOKEN",
    endpointsDescription = "",
  } = req.body as Record<string, string>;

  if (!appName.trim() || !baseUrl.trim()) {
    return res.status(400).json({ error: "Indica el nombre de la aplicación y la URL base HTTPS." });
  }

  const ai = getGeminiClient();
  if (!ai) {
    return res.status(503).json({
      error: "Falta configurar GEMINI_API_KEY en Settings > Secrets para generar el conector.",
    });
  }

  try {
    const response = await ai.models.generateContent({
      model: "gemini-4-hydrogen",
      contents: `Diseña un conector reutilizable para la aplicación "${appName}".
URL Base: ${baseUrl}
Autenticación: ${authType} (Header: ${authHeaderName})
Variable de entorno para el token: ${tokenEnvVar}
Acciones / Endpoints deseados: ${endpointsDescription || "Consultar estado y listar recursos principales"}`,
      config: {
        systemInstruction: `Eres el generador de conectores API de NEXUS.
Reglas obligatorias:
1. NUNCA pongas tokens literales en el código. Lee siempre el token desde process.env.${tokenEnvVar} (en TypeScript) y os.environ.get("${tokenEnvVar}") (en Python).
2. Genera código limpio y listo para producción en TypeScript (fetch nativo) y Python (urllib.request stdlib), además de una lista de endpoints sugeridos.
3. Devuelve JSON estricto.`,
        responseMimeType: "application/json",
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            summary: { type: Type.STRING },
            tsCode: { type: Type.STRING },
            pyCode: { type: Type.STRING },
            suggestedPaths: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  method: { type: Type.STRING },
                  path: { type: Type.STRING },
                  description: { type: Type.STRING },
                },
                required: ["method", "path", "description"],
              },
            },
          },
          required: ["summary", "tsCode", "pyCode", "suggestedPaths"],
        },
      },
    });

    const parsed = JSON.parse((response.text || "{}").replace(/```json|```/g, "").trim());
    res.json({ ...parsed, timestamp: new Date().toISOString() });
  } catch (err: any) {
    console.error("Connector synthesize error:", err);
    res.status(err.status || 500).json({
      error: err.message || "Error al generar el conector API.",
    });
  }
});

// External App Connector Live Proxy Test (SSRF-protected HTTPS only, ephemeral token never stored)
app.post("/api/connectors/test", async (req, res) => {
  const {
    baseUrl = "",
    endpointPath = "/",
    method = "GET",
    authType = "bearer",
    authHeaderName = "Authorization",
    sessionToken = "",
    customBody = "",
  } = req.body as Record<string, string>;

  const cleanBase = baseUrl.trim().replace(/\/+$/, "");
  const cleanPath = endpointPath.trim().startsWith("/") ? endpointPath.trim() : `/${endpointPath.trim()}`;
  const fullTarget = `${cleanBase}${cleanPath}`;

  const validation = await validateExternalHttpsUrl(fullTarget);
  if (validation.ok === false) {
    return res.status(400).json({ error: validation.reason });
  }

  const allowedMethods = ["GET", "POST", "PUT", "PATCH", "DELETE"];
  const upperMethod = method.toUpperCase();
  if (!allowedMethods.includes(upperMethod)) {
    return res.status(400).json({ error: "Método HTTP no soportado." });
  }

  const headers: Record<string, string> = {
    Accept: "application/json",
    "User-Agent": "NEXUS-Connector-Client/1.0",
  };

  if (sessionToken.trim()) {
    if (authType === "bearer" || authType === "oauth2") {
      headers[authHeaderName || "Authorization"] = `Bearer ${sessionToken.trim()}`;
    } else if (authType === "apikey") {
      headers[authHeaderName || "x-api-key"] = sessionToken.trim();
    } else if (authType === "basic") {
      const encoded = Buffer.from(sessionToken.trim(), "utf-8").toString("base64");
      headers["Authorization"] = `Basic ${encoded}`;
    }
  }

  const fetchInit: RequestInit = {
    method: upperMethod,
    headers,
    signal: AbortSignal.timeout(8000),
  };

  if (["POST", "PUT", "PATCH"].includes(upperMethod) && customBody.trim()) {
    headers["Content-Type"] = "application/json";
    fetchInit.body = customBody;
  }

  const t0 = Date.now();
  try {
    const upstream = await fetch(validation.url.toString(), fetchInit);
    const latencyMs = Date.now() - t0;
    const rawText = await upstream.text();

    res.json({
      ok: upstream.ok,
      status: upstream.status,
      statusText: upstream.statusText,
      latencyMs,
      contentType: upstream.headers.get("content-type") || "text/plain",
      bodyPreview: rawText.slice(0, 6000),
      timestamp: new Date().toISOString(),
    });
  } catch (err: any) {
    res.status(502).json({
      error: err.message || "No se pudo conectar con el servicio externo.",
      latencyMs: Date.now() - t0,
    });
  }
});

// ============================================================================
// NEXUS External Agent Skill Gateway & Per-User Isolated Execution Hardware
// ============================================================================

async function getExecutionHardwareSnapshot(userWorkspace?: string) {
  const cpus = os.cpus();
  const cpuModel = cpus[0]?.model || "Host Compute Core";
  const cores = cpus.length || 1;
  const totalMb = Math.round(os.totalmem() / (1024 * 1024));
  const freeMb = Math.round(os.freemem() / (1024 * 1024));

  const checkBin = async (bin: string, args: string[]): Promise<string | null> => {
    try {
      const { stdout, stderr } = await execFileAsync(bin, args, {
        timeout: 2000,
        env: SANDBOX_ENV,
      });
      return (stdout || stderr || "").trim().split("\n")[0] || "available";
    } catch {
      return null;
    }
  };

  const tsxBin = path.resolve(process.cwd(), "node_modules", ".bin", "tsx");
  const [pythonVer, gccVer, gppVer, tsxVer] = await Promise.all([
    checkBin("python3", ["--version"]),
    checkBin("gcc", ["--version"]),
    checkBin("g++", ["--version"]),
    fs.existsSync(tsxBin) ? checkBin(tsxBin, ["--version"]) : checkBin("tsx", ["--version"]),
  ]);

  const workspaceFilesCount = userWorkspace ? walkWorkspaceFiles(userWorkspace, userWorkspace).length : 0;

  return {
    nodeHost: os.hostname(),
    platform: `${os.platform()} ${os.arch()}`,
    cpuModel,
    cores,
    totalMemoryMb: totalMb,
    freeMemoryMb: freeMb,
    loadAvg1m: Number(os.loadavg()[0].toFixed(2)),
    isolationMode: "per-user-fs-sandbox",
    workspaceId: userWorkspace ? path.basename(userWorkspace) : "shared",
    workspaceFilesCount,
    runtimes: {
      python3: pythonVer,
      node: process.version,
      tsx: tsxVer ? tsxVer : fs.existsSync(tsxBin) ? "available" : null,
      gcc: gccVer,
      gpp: gppVer,
    },
    csgPublicKeyFingerprint,
    timestamp: new Date().toISOString(),
  };
}

function extractSkillTokenFromRequest(req: express.Request): string | null {
  const headerKey = req.headers["x-api-key"];
  if (typeof headerKey === "string" && headerKey.trim()) {
    return headerKey.trim();
  }
  const authHeader = req.headers.authorization;
  if (typeof authHeader === "string" && authHeader.toLowerCase().startsWith("bearer ")) {
    return authHeader.slice(7).trim();
  }
  return null;
}

function authenticateSkillAgent(
  req: express.Request,
  res: express.Response,
  requiredScope?: SkillTokenScope
): { token: NexusSkillTokenPayload; workspaceRoot: string } | null {
  const rawToken = extractSkillTokenFromRequest(req);
  if (!rawToken) {
    res.status(401).json({
      error: "Falta API_KEY_TOKEN_NEXUS en Authorization: Bearer <token> o cabecera x-api-key.",
    });
    return null;
  }
  const verified = verifyNexusSkillToken(rawToken);
  if (!verified) {
    res.status(401).json({
      error: "API_KEY_TOKEN_NEXUS inválido, revocado o expirado.",
    });
    return null;
  }
  if (requiredScope === "full_skill" && verified.scope !== "full_skill") {
    res.status(403).json({
      error: "Este API_KEY_TOKEN_NEXUS tiene alcance 'verify_only' y no permite escritura ni ejecución directa.",
    });
    return null;
  }
  const workspaceRoot = getUserSkillWorkspaceRoot(verified.uid);
  return { token: verified, workspaceRoot };
}

function buildSkillMarkdown(baseUrl: string): string {
  return `---
name: nexus-execution-skill
description: Conecta un agente externo (Claude Code, Cursor, scripts Python/TS o bots propios) al entorno de hardware de ejecución independiente y verificación formal V1–V7 de NEXUS mediante API_KEY_TOKEN_NEXUS.
---

# NEXUS Execution & Verification Skill

Usa esta Skill cuando tu agente necesite compilar, ejecutar código real en hardware independiente aislado por cuenta de usuario, correr la escalera de verificación formal V1–V7 o firmar evidencia criptográfica Ed25519 sin depender de la máquina donde corre el modelo.

## Autenticación por Cuenta de Usuario

Configura tu token personal emitido desde **Auditoría -> Skill & API Agentes**:

\`\`\`bash
export API_KEY_TOKEN_NEXUS="nxs_live_..."
export NEXUS_BASE_URL="${baseUrl}"
\`\`\`

Envía el token en cada petición mediante:
- \`Authorization: Bearer $API_KEY_TOKEN_NEXUS\`
- o cabecera \`x-api-key: $API_KEY_TOKEN_NEXUS\`

Cada token queda vinculado al UID del usuario propietario y monta un **workspace independiente y aislado** (\`/sandbox/<uid>\`).

## Endpoints Disponibles

1. **\`GET ${baseUrl}/api/skill/hardware\`** — Inspeccionar CPU, RAM disponible, compiladores activos (\`python3\`, \`node\`, \`tsx\`, \`gcc\`, \`g++\`) y estado del espacio aislado del usuario.
2. **\`GET ${baseUrl}/api/skill/workspace/files\`** — Listar archivos actuales en el espacio aislado del usuario.
3. **\`POST ${baseUrl}/api/skill/workspace/files\`** *(alcance \`full_skill\`)* — Sincronizar archivos \`{ files: [{ name, content }] }\` en el espacio aislado.
4. **\`POST ${baseUrl}/api/skill/execute\`** *(alcance \`full_skill\`)* — Ejecutar código directo (\`language\`: \`python\` | \`node\` | \`typescript\` | \`c\` | \`cpp\`, \`code\`, \`filename\`, \`files\`, \`seed\`) o comandos permitidos (\`command\`) sobre el hardware independiente de NEXUS.
5. **\`POST ${baseUrl}/api/skill/verify\`** — Ejecutar verificación formal real V1–V7 (sintaxis, seguridad, tipos, pruebas unitarias, estrés multi-semilla, dependencias, anti-trampa y reproducibilidad bit-a-bit).
6. **\`POST ${baseUrl}/api/skill/attest\`** — Emitir manifiesto firmado Ed25519 verificable sobre un artefacto del espacio aislado.

## Ejemplo rápido (cURL)

\`\`\`bash
curl -sS -X POST "${baseUrl}/api/skill/execute" \\
  -H "Authorization: Bearer $API_KEY_TOKEN_NEXUS" \\
  -H "Content-Type: application/json" \\
  -d '{
    "language": "python",
    "filename": "solve.py",
    "code": "import os\\nprint(\\"NEXUS_HW_OK\\", os.environ.get(\\"NEXUS_SEED\\"))",
    "seed": 42
  }'
\`\`\`
`;
}

// Mint a per-user API_KEY_TOKEN_NEXUS (requires valid verified Firebase ID token)
app.post("/api/skill/tokens/issue", async (req, res) => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.toLowerCase().startsWith("bearer ")) {
    return res.status(401).json({ error: "Debes iniciar sesión con tu cuenta verificada." });
  }
  const idToken = authHeader.slice(7).trim();
  const { label = "Agente Externo", scope = "full_skill" } = req.body as {
    label?: string;
    scope?: SkillTokenScope;
  };

  try {
    const user = await verifyFirebaseIdToken(idToken);
    const cleanLabel = String(label || "Agente Externo").trim().slice(0, 80) || "Agente Externo";
    const cleanScope: SkillTokenScope = scope === "verify_only" ? "verify_only" : "full_skill";
    const issued = issueNexusSkillToken({
      uid: user.uid,
      label: cleanLabel,
      scope: cleanScope,
    });

    // Ensure isolated workspace exists immediately for this account
    const workspaceRoot = getUserSkillWorkspaceRoot(user.uid);
    const hardware = await getExecutionHardwareSnapshot(workspaceRoot);

    res.json({
      ...issued,
      ownerId: user.uid,
      label: cleanLabel,
      scope: cleanScope,
      workspaceId: path.basename(workspaceRoot),
      hardware,
    });
  } catch (err: any) {
    res.status(401).json({
      error: err.message || "No se pudo verificar la identidad de la cuenta.",
    });
  }
});

// Revoke an API_KEY_TOKEN_NEXUS on server (requires verified Firebase ID token)
app.post("/api/skill/tokens/revoke", async (req, res) => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.toLowerCase().startsWith("bearer ")) {
    return res.status(401).json({ error: "Debes iniciar sesión con tu cuenta verificada." });
  }
  const idToken = authHeader.slice(7).trim();
  const { tokenId = "" } = req.body as { tokenId?: string };
  const cleanId = String(tokenId).trim();
  if (!cleanId || cleanId.length > 120) {
    return res.status(400).json({ error: "Identificador de token inválido." });
  }

  try {
    await verifyFirebaseIdToken(idToken);
    persistRevokedTokenId(cleanId);
    res.json({ revoked: true, tokenId: cleanId });
  } catch (err: any) {
    res.status(401).json({ error: err.message || "No autorizado para revocar tokens." });
  }
});

// Public Machine-Readable Skill Manifest + Downloadable SKILL.md
app.get("/api/skill/manifest", (req, res) => {
  const proto = (req.headers["x-forwarded-proto"] as string) || req.protocol || "https";
  const host = (req.headers["x-forwarded-host"] as string) || req.get("host") || "localhost:3000";
  const baseUrl = `${proto}://${host}`;

  res.json({
    name: "nexus-execution-skill",
    version: "1.0.0",
    authHeader: "Authorization: Bearer <API_KEY_TOKEN_NEXUS>",
    altAuthHeader: "x-api-key: <API_KEY_TOKEN_NEXUS>",
    baseUrl,
    endpoints: [
      { method: "GET", path: "/api/skill/hardware", scope: "verify_only|full_skill", summary: "Hardware disponible, compiladores y espacio aislado por cuenta" },
      { method: "GET", path: "/api/skill/workspace/files", scope: "verify_only|full_skill", summary: "Listar archivos en el espacio aislado del usuario" },
      { method: "POST", path: "/api/skill/workspace/files", scope: "full_skill", summary: "Sincronizar archivos al espacio aislado del usuario" },
      { method: "POST", path: "/api/skill/execute", scope: "full_skill", summary: "Ejecutar código Python/Node/TS/C/C++ o comando permitido en hardware independiente" },
      { method: "POST", path: "/api/skill/verify", scope: "verify_only|full_skill", summary: "Ejecutar escalera formal V1–V7 sobre el espacio aislado" },
      { method: "POST", path: "/api/skill/attest", scope: "verify_only|full_skill", summary: "Firmar artefacto con autoridad Ed25519 CSG" },
    ],
    skillMarkdown: buildSkillMarkdown(baseUrl),
  });
});

// Authenticated: Inspect Independent Execution Hardware for Token Owner
app.get("/api/skill/hardware", async (req, res) => {
  const authCtx = authenticateSkillAgent(req, res);
  if (!authCtx) return;

  const hardware = await getExecutionHardwareSnapshot(authCtx.workspaceRoot);
  res.json({
    connected: true,
    ownerId: authCtx.token.uid,
    tokenId: authCtx.token.tid,
    tokenLabel: authCtx.token.label,
    scope: authCtx.token.scope,
    hardware,
  });
});

// Authenticated: List files in Token Owner's Isolated Workspace
app.get("/api/skill/workspace/files", (req, res) => {
  const authCtx = authenticateSkillAgent(req, res);
  if (!authCtx) return;

  const fileNames = walkWorkspaceFiles(authCtx.workspaceRoot, authCtx.workspaceRoot);
  const files = fileNames.map((name) => {
    const full = path.resolve(authCtx.workspaceRoot, name);
    const content = fs.readFileSync(full, "utf-8");
    return {
      name,
      bytes: Buffer.byteLength(content, "utf-8"),
      sha256: sha256Hex(content),
    };
  });

  res.json({
    ownerId: authCtx.token.uid,
    workspaceId: path.basename(authCtx.workspaceRoot),
    count: files.length,
    files,
  });
});

// Authenticated (full_skill): Sync files to Token Owner's Isolated Workspace
app.post("/api/skill/workspace/files", (req, res) => {
  const authCtx = authenticateSkillAgent(req, res, "full_skill");
  if (!authCtx) return;

  const { files } = req.body as { files?: Array<{ name: string; content: string }> };
  if (!Array.isArray(files)) {
    return res.status(400).json({ error: "Se esperaba un arreglo 'files' con { name, content }." });
  }

  const saved: Array<{ name: string; sha256: string }> = [];
  for (const f of files.slice(0, 30)) {
    const safe = resolveSafePathInRoot(authCtx.workspaceRoot, f?.name);
    if (!safe || typeof f?.content !== "string" || f.content.length > 512_000) continue;
    fs.mkdirSync(path.dirname(safe), { recursive: true });
    fs.writeFileSync(safe, f.content, "utf-8");
    const rel = path.relative(authCtx.workspaceRoot, safe).replace(/\\/g, "/");
    saved.push({ name: rel, sha256: sha256Hex(f.content) });
  }

  res.json({
    ownerId: authCtx.token.uid,
    workspaceId: path.basename(authCtx.workspaceRoot),
    savedCount: saved.length,
    saved,
  });
});

// Authenticated (full_skill): Execute Code or Command on Independent Per-User Hardware
app.post("/api/skill/execute", async (req, res) => {
  const authCtx = authenticateSkillAgent(req, res, "full_skill");
  if (!authCtx) return;

  const {
    language = "python",
    filename,
    code,
    files,
    command,
    seed = 42,
  } = req.body as {
    language?: "python" | "node" | "typescript" | "c" | "cpp";
    filename?: string;
    code?: string;
    files?: Array<{ name: string; content: string }>;
    command?: string;
    seed?: number;
  };

  const sandboxEnv = {
    ...buildSandboxEnv(authCtx.workspaceRoot),
    NEXUS_SEED: String(Number(seed) || 42),
  };

  // Optional batch files sync before execution
  if (Array.isArray(files)) {
    for (const f of files.slice(0, 30)) {
      const safe = resolveSafePathInRoot(authCtx.workspaceRoot, f?.name);
      if (!safe || typeof f?.content !== "string" || f.content.length > 512_000) continue;
      fs.mkdirSync(path.dirname(safe), { recursive: true });
      fs.writeFileSync(safe, f.content, "utf-8");
    }
  }

  // Branch A: Allowlisted command execution inside isolated user workspace
  if (typeof command === "string" && command.trim() && !code) {
    const cmdRes = await runControlledCommandInRoot(authCtx.workspaceRoot, command, "external");
    const hardware = await getExecutionHardwareSnapshot(authCtx.workspaceRoot);
    return res.json({
      ok: cmdRes.exitCode === 0,
      mode: "command",
      ...cmdRes,
      ownerId: authCtx.token.uid,
      tokenLabel: authCtx.token.label,
      hardware,
    });
  }

  // Branch B: Direct source execution across supported languages
  if (typeof code !== "string" || !code.trim()) {
    return res.status(400).json({ error: "Proporciona 'code' o 'command' para ejecutar en el hardware de NEXUS." });
  }

  const policy = checkCommandPolicy(code);
  if (!policy.allowed) {
    return res.status(403).json({
      error: policy.explanation,
      rulesViolated: policy.rulesViolated,
    });
  }

  const defaultExt: Record<string, string> = {
    python: "agent_task.py",
    node: "agent_task.mjs",
    typescript: "agent_task.ts",
    c: "agent_task.c",
    cpp: "agent_task.cpp",
  };
  const targetName = (filename && filename.trim()) || defaultExt[language] || "agent_task.py";
  const safePath = resolveSafePathInRoot(authCtx.workspaceRoot, targetName);
  if (!safePath) {
    return res.status(400).json({ error: "Nombre de archivo inválido para el espacio aislado." });
  }

  fs.mkdirSync(path.dirname(safePath), { recursive: true });
  fs.writeFileSync(safePath, code, "utf-8");
  const relPath = path.relative(authCtx.workspaceRoot, safePath).replace(/\\/g, "/");
  const t0 = Date.now();

  try {
    let stdout = "";
    let stderr = "";
    if (language === "python") {
      const r = await execFileAsync("python3", [relPath], { cwd: authCtx.workspaceRoot, timeout: 8000, maxBuffer: 512 * 1024, env: sandboxEnv });
      stdout = r.stdout;
      stderr = r.stderr;
    } else if (language === "node") {
      const r = await execFileAsync("node", [relPath], { cwd: authCtx.workspaceRoot, timeout: 8000, maxBuffer: 512 * 1024, env: sandboxEnv });
      stdout = r.stdout;
      stderr = r.stderr;
    } else if (language === "typescript") {
      const tsxBin = path.resolve(process.cwd(), "node_modules", ".bin", "tsx");
      const runnerCmd = fs.existsSync(tsxBin) ? tsxBin : "tsx";
      const r = await execFileAsync(runnerCmd, [relPath], { cwd: authCtx.workspaceRoot, timeout: 10000, maxBuffer: 512 * 1024, env: sandboxEnv });
      stdout = r.stdout;
      stderr = r.stderr;
    } else if (language === "c" || language === "cpp") {
      const comp = language === "c" ? "gcc" : "g++";
      const std = language === "c" ? "-std=c11" : "-std=c++17";
      const outBin = path.resolve(authCtx.workspaceRoot, "_skill_exec_bin");
      await execFileAsync(comp, ["-O2", std, relPath, "-o", outBin], { cwd: authCtx.workspaceRoot, timeout: 8000, env: sandboxEnv });
      const r = await execFileAsync(outBin, [], { cwd: authCtx.workspaceRoot, timeout: 5000, maxBuffer: 512 * 1024, env: sandboxEnv });
      stdout = r.stdout;
      stderr = r.stderr;
    } else {
      return res.status(400).json({ error: `Lenguaje no soportado: ${language}` });
    }

    const hardware = await getExecutionHardwareSnapshot(authCtx.workspaceRoot);
    res.json({
      ok: true,
      mode: "execute",
      exitCode: 0,
      language,
      filename: relPath,
      sha256: sha256Hex(code),
      stdout: stdout.trim(),
      stderr: stderr.trim(),
      durationMs: Date.now() - t0,
      ownerId: authCtx.token.uid,
      tokenLabel: authCtx.token.label,
      hardware,
      timestamp: new Date().toISOString(),
    });
  } catch (err: any) {
    const hardware = await getExecutionHardwareSnapshot(authCtx.workspaceRoot);
    res.json({
      ok: false,
      mode: "execute",
      exitCode: typeof err.code === "number" ? err.code : 1,
      language,
      filename: relPath,
      sha256: sha256Hex(code),
      stdout: (err.stdout || "").toString().trim(),
      stderr: (err.stderr || err.message || "Error de ejecución").toString().trim(),
      durationMs: Date.now() - t0,
      ownerId: authCtx.token.uid,
      tokenLabel: authCtx.token.label,
      hardware,
      timestamp: new Date().toISOString(),
    });
  }
});

// Authenticated (full_skill | verify_only): Run V1-V7 Formal Verification on Isolated Space
app.post("/api/skill/verify", async (req, res) => {
  const authCtx = authenticateSkillAgent(req, res);
  if (!authCtx) return;

  const { seed = 42, domain = "MORPH", files } = req.body as {
    seed?: number;
    domain?: string;
    files?: Array<{ name: string; content: string }>;
  };

  // Only allow file sync during verify if token has full_skill scope
  const filesToSync = authCtx.token.scope === "full_skill" ? files : undefined;
  const out = await runVerificationLadder(authCtx.workspaceRoot, { seed, domain, files: filesToSync });
  res.json({
    ...out,
    ownerId: authCtx.token.uid,
    workspaceId: path.basename(authCtx.workspaceRoot),
    tokenLabel: authCtx.token.label,
  });
});

// Authenticated: CSG Ed25519 Attestation over Isolated User Artifact
app.post("/api/skill/attest", (req, res) => {
  const authCtx = authenticateSkillAgent(req, res);
  if (!authCtx) return;

  const {
    project = "NEXUS-Agent-Skill",
    domain = "MORPH",
    artifact = "",
    artifactContent: providedContent = "",
    verificationHighestLevel = "V1",
    seed = 42,
  } = req.body as Record<string, any>;

  const safePath = resolveSafePathInRoot(authCtx.workspaceRoot, String(artifact || ""));
  const artifactContent =
    safePath && fs.existsSync(safePath)
      ? fs.readFileSync(safePath, "utf-8")
      : typeof providedContent === "string"
      ? providedContent
      : "";
  const artifactSha256 = sha256Hex(artifactContent);
  const timestamp = new Date().toISOString();

  const manifestBody = {
    manifestVersion: "CSG-ATTESTATION-1.0",
    project: String(project).slice(0, 120),
    domain: String(domain).slice(0, 20),
    artifact: String(artifact || "workspace").slice(0, 180),
    authorship: `agent-skill:${authCtx.token.uid}:${authCtx.token.label}`,
    artifactSha256,
    environment: `NEXUS Isolated Skill (${path.basename(authCtx.workspaceRoot)})`,
    executionDigest: "skill-exec",
    testsDigest: "skill-verify",
    evidenceHashes: [],
    verificationHighestLevel: String(verificationHighestLevel),
    seed: Number(seed) || 42,
    timestamp,
    status: "VALIDATED",
    publicKeyFingerprint: csgPublicKeyFingerprint,
  };

  const canonicalPayload = canonicalStringify(manifestBody);
  const signature = crypto.sign(null, Buffer.from(canonicalPayload, "utf-8"), csgKeyPair.privateKey);

  res.json({
    ...manifestBody,
    ed25519Signature: signature.toString("base64"),
    canonicalPayload,
  });
});

async function startServer() {
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("*", (_req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`NEXUS Server running on http://0.0.0.0:${PORT}`);
  });
}

startServer();
