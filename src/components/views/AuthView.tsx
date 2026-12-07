import React, { useState } from "react";
import {
  AutonomyMode,
  CsgWorkAttestation,
  NexusWorkbenchConfig,
  NotebookCell,
  ProjectDomainId,
  VerificationLevelResult,
  WorkspaceFile,
} from "../../types/nexus";
import { useFirebase } from "../../contexts/FirebaseContext";
import { mapFirebaseAuthError } from "../../services/firebase";
import { GoogleSignInButton } from "../GoogleSignInButton";
import { downloadWorkspaceRepositoryZip } from "../../utils/repoExport";
import {
  AlertCircle,
  CheckCircle2,
  Eye,
  EyeOff,
  FileArchive,
  KeyRound,
  LogOut,
  Mail,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  UserPlus,
} from "lucide-react";

interface AuthViewProps {
  config: NexusWorkbenchConfig;
  onUpdateConfig: (next: NexusWorkbenchConfig) => void;
  files: WorkspaceFile[];
  cells: NotebookCell[];
  verificationResults: VerificationLevelResult[];
  attestation: CsgWorkAttestation | null;
  onResetWorkspace: () => void;
  onAuthComplete?: () => void;
}

type AuthMode = "login" | "register" | "recover";

export const AuthView: React.FC<AuthViewProps> = ({
  config,
  onUpdateConfig,
  files,
  cells,
  verificationResults,
  attestation,
  onResetWorkspace,
  onAuthComplete,
}) => {
  const {
    user,
    signingIn,
    emailVerified,
    signIn,
    signInWithEmail,
    registerWithEmail,
    sendPasswordReset,
    resendVerification,
    refreshUser,
    signOut,
  } = useFirebase();

  const [mode, setMode] = useState<AuthMode>("login");
  const [displayName, setDisplayName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [downloadingRepo, setDownloadingRepo] = useState(false);
  const [confirmResetOpen, setConfirmResetOpen] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);

  const switchMode = (next: AuthMode) => {
    setMode(next);
    setErrorMsg(null);
    setNoticeMsg(null);
  };

  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setNoticeMsg(null);
    if (!email.trim() || !password) {
      setErrorMsg("Ingresa tu correo electrónico y contraseña.");
      return;
    }
    setSubmitting(true);
    try {
      await signInWithEmail(email, password);
      setPassword("");
      setNoticeMsg("Sesión iniciada correctamente.");
      if (onAuthComplete) onAuthComplete();
    } catch (err) {
      setErrorMsg(mapFirebaseAuthError(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleRegisterSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setNoticeMsg(null);
    if (!email.trim() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      setErrorMsg("Ingresa un correo electrónico válido.");
      return;
    }
    if (password.length < 6) {
      setErrorMsg("La contraseña debe tener al menos 6 caracteres.");
      return;
    }
    if (password !== confirmPassword) {
      setErrorMsg("Las contraseñas no coinciden.");
      return;
    }
    setSubmitting(true);
    try {
      await registerWithEmail(email, password, displayName);
      setPassword("");
      setConfirmPassword("");
      setNoticeMsg(
        "Cuenta creada. Enviamos un enlace de verificación a tu correo para habilitar el guardado en Firestore."
      );
    } catch (err) {
      setErrorMsg(mapFirebaseAuthError(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleRecoverSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setNoticeMsg(null);
    if (!email.trim() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      setErrorMsg("Ingresa el correo electrónico de tu cuenta.");
      return;
    }
    setSubmitting(true);
    try {
      await sendPasswordReset(email);
      setNoticeMsg(
        `Si existe una cuenta asociada a ${email.trim()}, recibirás un correo para restablecer tu contraseña.`
      );
    } catch (err) {
      setErrorMsg(mapFirebaseAuthError(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleGoogleAccess = async () => {
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      await signIn();
      if (onAuthComplete) onAuthComplete();
    } catch (err) {
      setErrorMsg(mapFirebaseAuthError(err));
    }
  };

  const handleResendVerification = async () => {
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      await resendVerification();
      setNoticeMsg("Correo de verificación reenviado. Revisa tu bandeja de entrada o spam.");
    } catch (err) {
      setErrorMsg(mapFirebaseAuthError(err));
    }
  };

  const handleRefreshStatus = async () => {
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const updated = await refreshUser();
      if (updated?.emailVerified) {
        setNoticeMsg("Correo verificado correctamente. Ya puedes guardar en Firestore.");
      } else {
        setErrorMsg("Tu correo aún figura sin verificar. Haz clic en el enlace recibido e intenta de nuevo.");
      }
    } catch (err) {
      setErrorMsg(mapFirebaseAuthError(err));
    }
  };

  const handleDownloadFullRepo = async () => {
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

  if (user) {
    return (
      <div className="max-w-3xl mx-auto space-y-6">
        <div className="pb-4 border-b border-zinc-800/80 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1">
            <h1 className="text-xl font-semibold tracking-tight text-zinc-50">
              Cuenta y Configuración de NEXUS
            </h1>
            <p className="text-sm text-zinc-400">
              Gestiona tu sesión, descarga el repositorio completo y configura los parámetros del entorno.
            </p>
          </div>
          <button
            type="button"
            onClick={() => signOut()}
            className="inline-flex items-center gap-2 px-3.5 py-2 rounded-md border border-zinc-700 text-xs font-medium text-zinc-200 hover:bg-zinc-800 transition-colors self-start"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Cerrar sesión</span>
          </button>
        </div>

        {errorMsg && (
          <div className="p-3.5 rounded-lg border border-red-800/60 bg-red-950/20 text-xs text-red-300 flex items-start gap-2">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{errorMsg}</span>
          </div>
        )}

        {noticeMsg && (
          <div className="p-3.5 rounded-lg border border-emerald-800/60 bg-emerald-950/20 text-xs text-emerald-300 flex items-start gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{noticeMsg}</span>
          </div>
        )}

        {/* Account Identity */}
        <div className="border border-zinc-800 rounded-lg bg-zinc-900/30 p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="space-y-1">
              <div className="text-sm font-semibold text-zinc-100">
                {user.displayName || user.email || "Usuario NEXUS"}
              </div>
              <div className="text-xs font-mono text-zinc-400">
                {user.email || user.uid}
              </div>
            </div>
            <div className="text-xs font-mono">
              {emailVerified ? (
                <span className="inline-flex items-center gap-1.5 text-emerald-400">
                  <ShieldCheck className="w-4 h-4" />
                  <span>Correo verificado</span>
                </span>
              ) : (
                <span className="inline-flex items-center gap-1.5 text-amber-400">
                  <AlertCircle className="w-4 h-4" />
                  <span>Verificación pendiente</span>
                </span>
              )}
            </div>
          </div>

          {!emailVerified && (
            <div className="p-4 rounded-md border border-amber-800/60 bg-amber-950/20 space-y-3 text-xs">
              <p className="text-amber-200 leading-relaxed">
                Verifica tu dirección de correo electrónico para habilitar el respaldo de construcciones, archivos y conectores en Firestore.
              </p>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={handleResendVerification}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-amber-500 hover:bg-amber-400 text-zinc-950 font-semibold transition-colors"
                >
                  <Mail className="w-3.5 h-3.5" />
                  <span>Reenviar correo de verificación</span>
                </button>
                <button
                  type="button"
                  onClick={handleRefreshStatus}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-zinc-700 text-zinc-200 hover:bg-zinc-800 transition-colors"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>Comprobar estado</span>
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Workspace Configuration & Full Repository Download */}
        <div className="border border-zinc-800 rounded-lg bg-zinc-900/30 p-5 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-zinc-100">
                Parámetros del Entorno y Descarga del Repositorio
              </h2>
              <p className="text-xs text-zinc-400">
                Exporta todos los archivos, notebooks Jupyter y reportes actuales en un único archivo .zip.
              </p>
            </div>
            <button
              type="button"
              onClick={handleDownloadFullRepo}
              disabled={downloadingRepo}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-md bg-zinc-100 hover:bg-white text-zinc-950 text-xs font-semibold transition-colors disabled:opacity-50 shrink-0"
            >
              <FileArchive className="w-4 h-4" />
              <span>{downloadingRepo ? "Empaquetando..." : "Descargar Repositorio (.zip)"}</span>
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 text-xs pt-3 border-t border-zinc-800/80">
            <label className="space-y-1.5">
              <span className="text-zinc-400 block">Dominio activo</span>
              <select
                value={config.activeDomain}
                onChange={(e) =>
                  onUpdateConfig({ ...config, activeDomain: e.target.value as ProjectDomainId })
                }
                className="w-full bg-zinc-950 border border-zinc-800 rounded-md px-2.5 py-2 text-zinc-100"
              >
                <option value="MORPH">MORPH (Grafos)</option>
                <option value="RR-PF">RR-PF (Convergencia)</option>
                <option value="HBAG">HBAG (Numérico)</option>
                <option value="TDCP">TDCP (Criptografía)</option>
              </select>
            </label>

            <label className="space-y-1.5">
              <span className="text-zinc-400 block">Autonomía</span>
              <select
                value={config.autonomyMode}
                onChange={(e) =>
                  onUpdateConfig({ ...config, autonomyMode: e.target.value as AutonomyMode })
                }
                className="w-full bg-zinc-950 border border-zinc-800 rounded-md px-2.5 py-2 text-zinc-100"
              >
                <option value="controlled">Controlada</option>
                <option value="high">Alta</option>
                <option value="assisted">Asistida</option>
              </select>
            </label>

            <label className="space-y-1.5">
              <span className="text-zinc-400 block">Seed determinista</span>
              <input
                type="number"
                value={config.reproducibilitySeed}
                onChange={(e) =>
                  onUpdateConfig({
                    ...config,
                    reproducibilitySeed: Number(e.target.value) || 42,
                  })
                }
                className="w-full bg-zinc-950 border border-zinc-800 rounded-md px-2.5 py-2 font-mono tabular-nums text-zinc-100"
              />
            </label>
          </div>

          <div className="pt-3 border-t border-zinc-800/80 flex items-center justify-between text-xs">
            <span className="text-zinc-500">
              Archivos en sesión actual: <strong className="text-zinc-300 tabular-nums">{files.length}</strong>
            </span>
            {!confirmResetOpen ? (
              <button
                type="button"
                onClick={() => setConfirmResetOpen(true)}
                className="inline-flex items-center gap-1.5 text-zinc-400 hover:text-red-400 transition-colors"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Limpiar workspace local</span>
              </button>
            ) : (
              <div className="flex items-center gap-2">
                <span className="text-amber-300">¿Confirmar limpieza local?</span>
                <button
                  type="button"
                  onClick={() => {
                    onResetWorkspace();
                    setConfirmResetOpen(false);
                    setNoticeMsg("Workspace local restablecido.");
                  }}
                  className="px-2.5 py-1 rounded-md bg-red-600 hover:bg-red-500 text-white font-semibold"
                >
                  Confirmar
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmResetOpen(false)}
                  className="px-2.5 py-1 rounded-md border border-zinc-700 text-zinc-300 hover:bg-zinc-800"
                >
                  Cancelar
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-md mx-auto py-4 space-y-6">
      <div className="space-y-1 text-center">
        <h1 className="text-xl font-semibold tracking-tight text-zinc-50">
          {mode === "login"
            ? "Iniciar sesión en NEXUS"
            : mode === "register"
            ? "Crear cuenta nueva"
            : "Recuperar contraseña"}
        </h1>
        <p className="text-xs text-zinc-400">
          {mode === "login"
            ? "Accede para sincronizar tus proyectos, construcciones y conectores."
            : mode === "register"
            ? "Regístrate con correo y contraseña para guardar tu historial."
            : "Te enviaremos un enlace seguro para restablecer tu contraseña."}
        </p>
      </div>

      {/* Mode Selector */}
      <div className="grid grid-cols-3 gap-1 p-1 bg-zinc-900/70 border border-zinc-800 rounded-md text-xs">
        <button
          type="button"
          onClick={() => switchMode("login")}
          className={`py-2 rounded-sm font-medium transition-colors ${
            mode === "login" ? "bg-zinc-800 text-zinc-50" : "text-zinc-400 hover:text-zinc-200"
          }`}
        >
          Iniciar sesión
        </button>
        <button
          type="button"
          onClick={() => switchMode("register")}
          className={`py-2 rounded-sm font-medium transition-colors ${
            mode === "register" ? "bg-zinc-800 text-zinc-50" : "text-zinc-400 hover:text-zinc-200"
          }`}
        >
          Registro
        </button>
        <button
          type="button"
          onClick={() => switchMode("recover")}
          className={`py-2 rounded-sm font-medium transition-colors ${
            mode === "recover" ? "bg-zinc-800 text-zinc-50" : "text-zinc-400 hover:text-zinc-200"
          }`}
        >
          Recuperar
        </button>
      </div>

      <div className="border border-zinc-800 rounded-lg bg-zinc-900/30 p-6 space-y-5 text-xs">
        {errorMsg && (
          <div className="p-3 rounded-md border border-red-800/60 bg-red-950/20 text-red-300 flex items-start gap-2">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{errorMsg}</span>
          </div>
        )}

        {noticeMsg && (
          <div className="p-3 rounded-md border border-emerald-800/60 bg-emerald-950/20 text-emerald-300 flex items-start gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{noticeMsg}</span>
          </div>
        )}

        {mode === "login" && (
          <form onSubmit={handleLoginSubmit} className="space-y-4">
            <label className="block space-y-1">
              <span className="text-zinc-400 block">Correo electrónico</span>
              <input
                type="email"
                autoComplete="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="nombre@dominio.com"
                className="w-full bg-zinc-950 border border-zinc-800 rounded-md px-3 py-2 text-zinc-100 focus-visible:outline-2 focus-visible:outline-cyan-500"
              />
            </label>

            <label className="block space-y-1">
              <div className="flex items-center justify-between">
                <span className="text-zinc-400">Contraseña</span>
                <button
                  type="button"
                  onClick={() => switchMode("recover")}
                  className="text-cyan-400 hover:underline"
                >
                  ¿Olvidaste tu contraseña?
                </button>
              </div>
              <div className="relative">
                <input
                  type={showPassword ? "text" : "password"}
                  autoComplete="current-password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  className="w-full bg-zinc-950 border border-zinc-800 rounded-md pl-3 pr-9 py-2 text-zinc-100 focus-visible:outline-2 focus-visible:outline-cyan-500"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label="Mostrar u ocultar contraseña"
                  className="absolute right-2.5 top-2 text-zinc-500 hover:text-zinc-200"
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </label>

            <button
              type="submit"
              disabled={submitting || signingIn}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-md bg-emerald-500 hover:bg-emerald-400 text-zinc-950 font-semibold transition-colors disabled:opacity-50"
            >
              <KeyRound className="w-4 h-4" />
              <span>{submitting ? "Ingresando..." : "Iniciar sesión"}</span>
            </button>
          </form>
        )}

        {mode === "register" && (
          <form onSubmit={handleRegisterSubmit} className="space-y-4">
            <label className="block space-y-1">
              <span className="text-zinc-400 block">Nombre completo</span>
              <input
                type="text"
                autoComplete="name"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="Tu nombre"
                className="w-full bg-zinc-950 border border-zinc-800 rounded-md px-3 py-2 text-zinc-100 focus-visible:outline-2 focus-visible:outline-cyan-500"
              />
            </label>

            <label className="block space-y-1">
              <span className="text-zinc-400 block">Correo electrónico</span>
              <input
                type="email"
                autoComplete="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="nombre@dominio.com"
                className="w-full bg-zinc-950 border border-zinc-800 rounded-md px-3 py-2 text-zinc-100 focus-visible:outline-2 focus-visible:outline-cyan-500"
              />
            </label>

            <label className="block space-y-1">
              <span className="text-zinc-400 block">Contraseña (mínimo 6 caracteres)</span>
              <div className="relative">
                <input
                  type={showPassword ? "text" : "password"}
                  autoComplete="new-password"
                  required
                  minLength={6}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  className="w-full bg-zinc-950 border border-zinc-800 rounded-md pl-3 pr-9 py-2 text-zinc-100 focus-visible:outline-2 focus-visible:outline-cyan-500"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label="Mostrar u ocultar contraseña"
                  className="absolute right-2.5 top-2 text-zinc-500 hover:text-zinc-200"
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </label>

            <label className="block space-y-1">
              <span className="text-zinc-400 block">Confirmar contraseña</span>
              <input
                type={showPassword ? "text" : "password"}
                autoComplete="new-password"
                required
                minLength={6}
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="••••••••"
                className="w-full bg-zinc-950 border border-zinc-800 rounded-md px-3 py-2 text-zinc-100 focus-visible:outline-2 focus-visible:outline-cyan-500"
              />
            </label>

            <button
              type="submit"
              disabled={submitting || signingIn}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-md bg-emerald-500 hover:bg-emerald-400 text-zinc-950 font-semibold transition-colors disabled:opacity-50"
            >
              <UserPlus className="w-4 h-4" />
              <span>{submitting ? "Creando cuenta..." : "Crear cuenta"}</span>
            </button>
          </form>
        )}

        {mode === "recover" && (
          <form onSubmit={handleRecoverSubmit} className="space-y-4">
            <label className="block space-y-1">
              <span className="text-zinc-400 block">Correo electrónico registrado</span>
              <input
                type="email"
                autoComplete="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="nombre@dominio.com"
                className="w-full bg-zinc-950 border border-zinc-800 rounded-md px-3 py-2 text-zinc-100 focus-visible:outline-2 focus-visible:outline-cyan-500"
              />
            </label>

            <button
              type="submit"
              disabled={submitting}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-md bg-cyan-500 hover:bg-cyan-400 text-zinc-950 font-semibold transition-colors disabled:opacity-50"
            >
              <Mail className="w-4 h-4" />
              <span>{submitting ? "Enviando enlace..." : "Enviar correo de recuperación"}</span>
            </button>
          </form>
        )}

        <div className="relative pt-2">
          <div className="absolute inset-x-0 top-5 border-t border-zinc-800" />
          <div className="relative flex justify-center">
            <span className="bg-zinc-950 px-2 text-[11px] text-zinc-500">o continúa con</span>
          </div>
        </div>

        <div className="flex justify-center">
          <GoogleSignInButton
            onClick={handleGoogleAccess}
            disabled={signingIn || submitting}
            label={signingIn ? "Conectando..." : "Sign in with Google"}
          />
        </div>
      </div>

      {/* Also allow direct repo export even before signing in */}
      <div className="flex justify-center">
        <button
          type="button"
          onClick={handleDownloadFullRepo}
          disabled={downloadingRepo}
          className="inline-flex items-center gap-2 px-3.5 py-2 rounded-md border border-zinc-800 text-xs text-zinc-300 hover:bg-zinc-900 transition-colors"
        >
          <FileArchive className="w-3.5 h-3.5" />
          <span>{downloadingRepo ? "Empaquetando..." : "Descargar Repositorio actual (.zip)"}</span>
        </button>
      </div>
    </div>
  );
};
