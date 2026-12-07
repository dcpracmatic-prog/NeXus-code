import React, { useState, useEffect, useCallback } from "react";
import { User } from "firebase/auth";
import {
  initAuth,
  googleSignIn,
  logoutGoogleWorkspace,
  listGoogleDocs,
  getGoogleDoc,
  createGoogleDoc,
  appendToGoogleDoc,
  replaceGoogleDocContent,
  trashGoogleDoc,
  GoogleDriveDocSummary,
  GoogleDocDetail,
} from "../services/googleWorkspace";
import { WorkspaceFile } from "../types/nexus";
import { GoogleSignInButton } from "./GoogleSignInButton";
import { ConfirmGoogleDocActionModal } from "./modals/ConfirmGoogleDocActionModal";
import {
  FileText,
  RefreshCw,
  Search,
  Plus,
  Save,
  Trash2,
  ArrowRight,
  LogOut,
  AlertCircle,
  CheckCircle2,
  FilePlus2,
  Download,
} from "lucide-react";
import { downloadTextFile } from "../utils/repoExport";

interface GoogleDocsPanelProps {
  onSendFilesToWorkbench: (files: WorkspaceFile[]) => void;
  onNavigateToWorkbench: () => void;
  onImportDocToAuto: (file: WorkspaceFile) => void;
}

type PendingMutation =
  | { type: "replace"; docId: string; docTitle: string; content: string }
  | { type: "append"; docId: string; docTitle: string; content: string }
  | { type: "trash"; docId: string; docTitle: string }
  | null;

function sanitizeDocSlug(title: string): string {
  return (
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "") || "google_doc"
  );
}

export const GoogleDocsPanel: React.FC<GoogleDocsPanelProps> = ({
  onSendFilesToWorkbench,
  onNavigateToWorkbench,
  onImportDocToAuto,
}) => {
  const [needsAuth, setNeedsAuth] = useState(true);
  const [user, setUser] = useState<User | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [isLoggingIn, setIsLoggingIn] = useState(false);

  const [docs, setDocs] = useState<GoogleDriveDocSummary[]>([]);
  const [searchTerm, setSearchTerm] = useState("");
  const [loadingDocs, setLoadingDocs] = useState(false);

  const [selectedDoc, setSelectedDoc] = useState<GoogleDocDetail | null>(null);
  const [editorText, setEditorText] = useState("");
  const [appendText, setAppendText] = useState("");
  const [loadingDocContent, setLoadingDocContent] = useState(false);

  const [newDocTitle, setNewDocTitle] = useState("");
  const [newDocBody, setNewDocBody] = useState("");
  const [showCreateBox, setShowCreateBox] = useState(false);
  const [creatingDoc, setCreatingDoc] = useState(false);

  const [pendingMutation, setPendingMutation] = useState<PendingMutation>(null);
  const [mutating, setMutating] = useState(false);

  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);

  const loadDocsList = useCallback(
    async (activeToken: string, query = searchTerm) => {
      setLoadingDocs(true);
      setErrorMsg(null);
      try {
        const files = await listGoogleDocs(activeToken, query);
        setDocs(files);
      } catch (err: any) {
        setErrorMsg(err.message || "Error al listar documentos de Google Docs.");
      } finally {
        setLoadingDocs(false);
      }
    },
    [searchTerm]
  );

  useEffect(() => {
    const unsubscribe = initAuth(
      (signedInUser, accessToken) => {
        setUser(signedInUser);
        setToken(accessToken);
        setNeedsAuth(false);
      },
      () => {
        setUser(null);
        setToken(null);
        setNeedsAuth(true);
      }
    );
    return () => unsubscribe();
  }, []);

  const handleLogin = async () => {
    setIsLoggingIn(true);
    setErrorMsg(null);
    try {
      const res = await googleSignIn();
      setUser(res.user);
      setToken(res.accessToken);
      setNeedsAuth(false);
      await loadDocsList(res.accessToken, "");
    } catch (err: any) {
      setErrorMsg(err.message || "No se pudo completar el inicio de sesión con Google.");
    } finally {
      setIsLoggingIn(false);
    }
  };

  const handleLogout = async () => {
    await logoutGoogleWorkspace();
    setUser(null);
    setToken(null);
    setNeedsAuth(true);
    setDocs([]);
    setSelectedDoc(null);
    setEditorText("");
    setNoticeMsg(null);
  };

  const handleSelectDoc = async (docId: string) => {
    if (!token) {
      setNeedsAuth(true);
      return;
    }
    setLoadingDocContent(true);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const detail = await getGoogleDoc(token, docId);
      setSelectedDoc(detail);
      setEditorText(detail.plainText);
    } catch (err: any) {
      setErrorMsg(err.message || "No se pudo leer el contenido del documento.");
    } finally {
      setLoadingDocContent(false);
    }
  };

  const handleCreateDoc = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token) {
      setNeedsAuth(true);
      return;
    }
    if (!newDocTitle.trim()) {
      setErrorMsg("Indica un título para el nuevo documento de Google Docs.");
      return;
    }
    setCreatingDoc(true);
    setErrorMsg(null);
    try {
      const created = await createGoogleDoc(token, newDocTitle, newDocBody);
      setSelectedDoc(created);
      setEditorText(created.plainText);
      setNewDocTitle("");
      setNewDocBody("");
      setShowCreateBox(false);
      setNoticeMsg(`Documento "${created.title}" creado en Google Docs.`);
      await loadDocsList(token);
    } catch (err: any) {
      setErrorMsg(err.message || "Error creando el documento.");
    } finally {
      setCreatingDoc(false);
    }
  };

  const handleExecuteConfirmedMutation = async () => {
    if (!pendingMutation || !token) return;
    setMutating(true);
    setErrorMsg(null);
    try {
      if (pendingMutation.type === "replace") {
        const updated = await replaceGoogleDocContent(
          token,
          pendingMutation.docId,
          pendingMutation.content
        );
        setSelectedDoc(updated);
        setEditorText(updated.plainText);
        setNoticeMsg(`Contenido actualizado en "${updated.title}".`);
      } else if (pendingMutation.type === "append") {
        const updated = await appendToGoogleDoc(
          token,
          pendingMutation.docId,
          pendingMutation.content
        );
        setSelectedDoc(updated);
        setEditorText(updated.plainText);
        setAppendText("");
        setNoticeMsg(`Texto agregado al final de "${updated.title}".`);
      } else if (pendingMutation.type === "trash") {
        await trashGoogleDoc(token, pendingMutation.docId);
        setSelectedDoc(null);
        setEditorText("");
        setNoticeMsg(`Documento "${pendingMutation.docTitle}" movido a la papelera de Drive.`);
        await loadDocsList(token);
      }
    } catch (err: any) {
      setErrorMsg(err.message || "Error aplicando cambios en Google Docs.");
    } finally {
      setMutating(false);
      setPendingMutation(null);
    }
  };

  const handleSendDocToWorkbench = () => {
    if (!selectedDoc) return;
    const filename = `${sanitizeDocSlug(selectedDoc.title)}.md`;
    onSendFilesToWorkbench([
      {
        name: filename,
        language: "markdown",
        content: `# ${selectedDoc.title}\n\n${editorText}`,
        updatedAt: new Date().toISOString(),
      },
    ]);
    setNoticeMsg(`Documento enviado al Workbench como ${filename}.`);
  };

  const handleImportDocToAutoWork = () => {
    if (!selectedDoc) return;
    const filename = `${sanitizeDocSlug(selectedDoc.title)}.md`;
    onImportDocToAuto({
      name: filename,
      language: "markdown",
      content: `# ${selectedDoc.title}\n\n${editorText}`,
      updatedAt: new Date().toISOString(),
    });
  };

  if (needsAuth || !token) {
    return (
      <div className="border border-zinc-800 rounded-lg bg-zinc-900/30 p-8 text-center space-y-4">
        <div className="space-y-1.5 max-w-lg mx-auto">
          <h2 className="text-base font-semibold text-zinc-100">
            Conectar Google Docs & Google Drive
          </h2>
          <p className="text-xs text-zinc-400 leading-relaxed">
            Inicia sesión con tu cuenta de Google para leer especificaciones desde Google Docs, editar documentos con confirmación explícita y exportar informes auditables generados por NEXUS. El token de acceso permanece únicamente en memoria durante tu sesión.
          </p>
        </div>

        {errorMsg && (
          <div className="max-w-md mx-auto p-3 rounded-md border border-red-800/60 bg-red-950/20 text-xs text-red-300 flex items-center gap-2 text-left">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}

        <div className="flex justify-center pt-1">
          <GoogleSignInButton
            onClick={handleLogin}
            disabled={isLoggingIn}
            label={isLoggingIn ? "Conectando con Google..." : "Sign in with Google"}
          />
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* Account Status Bar */}
      <div className="border border-zinc-800 rounded-lg bg-zinc-900/40 px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
        <div className="flex items-center gap-3">
          <span className="font-medium text-emerald-400">Sesión Google Workspace activa</span>
          <span className="text-zinc-400 font-mono">
            {user?.displayName || user?.email || "Usuario conectado"}
          </span>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setShowCreateBox((v) => !v)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-zinc-100 hover:bg-white text-zinc-950 font-semibold transition-colors"
          >
            <FilePlus2 className="w-3.5 h-3.5" />
            <span>Nuevo Google Doc</span>
          </button>
          <button
            type="button"
            onClick={handleLogout}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-zinc-700 text-zinc-300 hover:bg-zinc-800 transition-colors"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Desconectar</span>
          </button>
        </div>
      </div>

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
            Ir al Workbench
          </button>
        </div>
      )}

      {/* Create New Doc Box */}
      {showCreateBox && (
        <form
          onSubmit={handleCreateDoc}
          className="border border-zinc-800 rounded-lg bg-zinc-900/30 p-4 space-y-3 text-xs"
        >
          <div className="font-semibold text-zinc-200">Crear nuevo documento en Google Docs</div>
          <input
            type="text"
            value={newDocTitle}
            onChange={(e) => setNewDocTitle(e.target.value)}
            placeholder="Título del documento..."
            className="w-full bg-zinc-950 border border-zinc-800 rounded-md px-3 py-2 text-zinc-100"
          />
          <textarea
            value={newDocBody}
            onChange={(e) => setNewDocBody(e.target.value)}
            rows={4}
            placeholder="Contenido inicial en texto plano o especificación..."
            className="w-full bg-zinc-950 border border-zinc-800 rounded-md p-3 text-zinc-100"
          />
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowCreateBox(false)}
              className="px-3 py-1.5 rounded-md border border-zinc-700 text-zinc-300 hover:bg-zinc-800"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={creatingDoc}
              className="px-3.5 py-1.5 rounded-md bg-emerald-500 hover:bg-emerald-400 text-zinc-950 font-semibold disabled:opacity-50"
            >
              {creatingDoc ? "Creando..." : "Crear en Google Docs"}
            </button>
          </div>
        </form>
      )}

      {/* Main Split: Docs List (4 cols) + Inspector & Editor (8 cols) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left: Google Drive Docs Browser */}
        <div className="lg:col-span-4 border border-zinc-800 rounded-lg bg-zinc-900/30 p-4 space-y-3 text-xs">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              loadDocsList(token, searchTerm);
            }}
            className="flex gap-2"
          >
            <div className="relative flex-1">
              <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-2.5 top-2.5" />
              <input
                type="text"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="Buscar Google Docs..."
                className="w-full bg-zinc-950 border border-zinc-800 rounded-md pl-8 pr-2.5 py-2 text-zinc-100"
              />
            </div>
            <button
              type="submit"
              disabled={loadingDocs}
              aria-label="Actualizar lista"
              className="px-2.5 py-2 rounded-md border border-zinc-700 text-zinc-300 hover:bg-zinc-800 disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingDocs ? "animate-spin" : ""}`} />
            </button>
          </form>

          <div className="space-y-1.5 max-h-[420px] overflow-y-auto">
            {docs.length === 0 ? (
              <div className="p-4 text-center text-zinc-500">
                {loadingDocs
                  ? "Consultando Google Drive..."
                  : "No se encontraron documentos. Usa el botón de actualizar o crea uno nuevo."}
              </div>
            ) : (
              docs.map((doc) => {
                const isSelected = selectedDoc?.documentId === doc.id;
                return (
                  <button
                    key={doc.id}
                    type="button"
                    onClick={() => handleSelectDoc(doc.id)}
                    className={`w-full text-left px-3 py-2.5 rounded-md border transition-colors ${
                      isSelected
                        ? "bg-zinc-800/80 border-cyan-500/60 text-zinc-50"
                        : "bg-zinc-950/60 border-zinc-800 text-zinc-300 hover:border-zinc-700"
                    }`}
                  >
                    <div className="flex items-center gap-2 font-medium truncate">
                      <FileText className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
                      <span className="truncate">{doc.name}</span>
                    </div>
                    {doc.modifiedTime && (
                      <div className="text-[11px] font-mono text-zinc-500 mt-0.5 tabular-nums">
                        {new Date(doc.modifiedTime).toLocaleString()}
                      </div>
                    )}
                  </button>
                );
              })
            )}
          </div>
        </div>

        {/* Right: Document Content Viewer & Controlled Editor */}
        <div className="lg:col-span-8 border border-zinc-800 rounded-lg bg-zinc-900/30 overflow-hidden">
          {!selectedDoc ? (
            <div className="p-10 text-center text-xs text-zinc-400">
              {loadingDocContent
                ? "Cargando contenido desde Google Docs..."
                : "Selecciona un documento de la lista izquierda para leer su contenido, enviarlo a Trabajo Automático o editarlo con confirmación."}
            </div>
          ) : (
            <div className="divide-y divide-zinc-800">
              <div className="px-4 py-3 bg-zinc-900/60 flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-sm font-semibold text-zinc-100 truncate">
                    {selectedDoc.title}
                  </div>
                  <div className="text-[11px] font-mono text-zinc-500 truncate">
                    ID: {selectedDoc.documentId}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <button
                    type="button"
                    onClick={handleImportDocToAutoWork}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-emerald-500 hover:bg-emerald-400 text-zinc-950 font-semibold transition-colors"
                  >
                    <ArrowRight className="w-3.5 h-3.5" />
                    <span>Usar en Automático</span>
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      downloadTextFile(
                        `${sanitizeDocSlug(selectedDoc.title)}.md`,
                        `# ${selectedDoc.title}\n\n${editorText}`
                      )
                    }
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border border-zinc-700 text-zinc-200 hover:bg-zinc-800 transition-colors"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Descargar (.md)</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleSendDocToWorkbench}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border border-zinc-700 text-zinc-200 hover:bg-zinc-800 transition-colors"
                  >
                    <ArrowRight className="w-3.5 h-3.5" />
                    <span>Enviar a Workbench</span>
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setPendingMutation({
                        type: "trash",
                        docId: selectedDoc.documentId,
                        docTitle: selectedDoc.title,
                      })
                    }
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-red-900/70 text-red-300 hover:bg-red-950/30 transition-colors"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Papelera</span>
                  </button>
                </div>
              </div>

              <div className="p-4 space-y-4 text-xs">
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="text-zinc-400 font-medium">
                      Contenido del documento (texto extraído)
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        setPendingMutation({
                          type: "replace",
                          docId: selectedDoc.documentId,
                          docTitle: selectedDoc.title,
                          content: editorText,
                        })
                      }
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-zinc-100 hover:bg-white text-zinc-950 font-semibold transition-colors"
                    >
                      <Save className="w-3.5 h-3.5" />
                      <span>Guardar cambios en Google Docs</span>
                    </button>
                  </div>
                  <textarea
                    value={editorText}
                    onChange={(e) => setEditorText(e.target.value)}
                    rows={12}
                    className="w-full bg-zinc-950 border border-zinc-800 rounded-md p-3 font-mono text-zinc-200 leading-relaxed focus-visible:outline-2 focus-visible:outline-cyan-500"
                  />
                </div>

                {/* Append Paragraph Section */}
                <div className="pt-3 border-t border-zinc-800 space-y-2">
                  <span className="text-zinc-400 block">Agregar nota o sección al final del documento</span>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={appendText}
                      onChange={(e) => setAppendText(e.target.value)}
                      placeholder="Texto adicional para anexar..."
                      className="flex-1 bg-zinc-950 border border-zinc-800 rounded-md px-3 py-2 text-zinc-100"
                    />
                    <button
                      type="button"
                      disabled={!appendText.trim()}
                      onClick={() =>
                        setPendingMutation({
                          type: "append",
                          docId: selectedDoc.documentId,
                          docTitle: selectedDoc.title,
                          content: appendText,
                        })
                      }
                      className="inline-flex items-center gap-1 px-3 py-2 rounded-md border border-zinc-700 text-zinc-200 hover:bg-zinc-800 disabled:opacity-50"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Anexar</span>
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Explicit Confirmation Modal for ALL Mutating / Destructive Operations */}
      <ConfirmGoogleDocActionModal
        isOpen={pendingMutation !== null}
        title={
          pendingMutation?.type === "trash"
            ? "¿Mover documento a la papelera de Google Drive?"
            : pendingMutation?.type === "replace"
            ? "¿Sobrescribir contenido del documento en Google Docs?"
            : "¿Agregar texto al documento en Google Docs?"
        }
        description={
          pendingMutation?.type === "trash"
            ? "Esta acción enviará el documento seleccionado a la papelera de Google Drive."
            : pendingMutation?.type === "replace"
            ? "Se reemplazará el texto actual del documento en Google Docs con el contenido del editor."
            : "Se agregará un nuevo bloque de texto al final del documento seleccionado en Google Docs."
        }
        targetName={pendingMutation?.docTitle || ""}
        confirmLabel={
          pendingMutation?.type === "trash"
            ? "Mover a papelera"
            : pendingMutation?.type === "replace"
            ? "Sobrescribir documento"
            : "Anexar texto"
        }
        isDestructive={pendingMutation?.type === "trash" || pendingMutation?.type === "replace"}
        busy={mutating}
        onConfirm={handleExecuteConfirmedMutation}
        onCancel={() => setPendingMutation(null)}
      />
    </div>
  );
};
