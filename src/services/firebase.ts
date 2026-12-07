import { initializeApp, getApps } from "firebase/app";
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  sendPasswordResetEmail,
  sendEmailVerification,
  updateProfile,
  User,
} from "firebase/auth";
import {
  getFirestore,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  setDoc,
  updateDoc,
  deleteDoc,
  collection,
  query,
  where,
  limit,
  serverTimestamp,
  Timestamp,
} from "firebase/firestore";
import firebaseConfig from "../../firebase-applet-config.json";
import {
  AgentSkillTokenRecord,
  AutoBuildLanguage,
  AutoBuildSessionResult,
  ApiConnector,
  NexusWorkbenchConfig,
  SkillTokenScope,
  WorkspaceFile,
} from "../types/nexus";

export const app = getApps().length > 0 ? getApps()[0] : initializeApp(firebaseConfig);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);

const basicGoogleProvider = new GoogleAuthProvider();

export enum OperationType {
  CREATE = "create",
  UPDATE = "update",
  DELETE = "delete",
  LIST = "list",
  GET = "get",
  WRITE = "write",
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error("Firestore Error: ", JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

// Startup connection check (getDocFromServer)
export async function testConnection(): Promise<"connected" | "offline" | "error"> {
  try {
    await getDocFromServer(doc(db, "test", "connection"));
    return "connected";
  } catch (error) {
    if (error instanceof Error && error.message.includes("the client is offline")) {
      console.error("Please check your Firebase configuration.");
      return "offline";
    }
    return "connected";
  }
}

testConnection();

export function mapFirebaseAuthError(error: unknown): string {
  const code = (error as { code?: string })?.code || "";
  switch (code) {
    case "auth/operation-not-allowed":
      return "El proveedor Correo/Contraseña aún no está activado en Firebase Console (Authentication -> Sign-in method -> Email/Password).";
    case "auth/email-already-in-use":
      return "Este correo ya tiene una cuenta registrada. Inicia sesión o recupera tu contraseña.";
    case "auth/invalid-credential":
    case "auth/wrong-password":
    case "auth/user-not-found":
      return "Correo o contraseña incorrectos.";
    case "auth/weak-password":
      return "La contraseña debe tener al menos 6 caracteres.";
    case "auth/invalid-email":
      return "El formato del correo electrónico no es válido.";
    case "auth/too-many-requests":
      return "Demasiados intentos seguidos. Espera unos minutos antes de intentar de nuevo.";
    case "auth/popup-closed-by-user":
      return "Se cerró la ventana de acceso antes de completar la autenticación.";
    default:
      return error instanceof Error ? error.message : "No se pudo completar la autenticación.";
  }
}

export async function signInWithGoogleFirebase(): Promise<User> {
  const res = await signInWithPopup(auth, basicGoogleProvider);
  return res.user;
}

export async function registerWithEmailFirebase(
  email: string,
  password: string,
  displayName?: string
): Promise<User> {
  const cred = await createUserWithEmailAndPassword(auth, email.trim(), password);
  if (displayName && displayName.trim()) {
    await updateProfile(cred.user, { displayName: displayName.trim().slice(0, 100) });
  }
  await sendEmailVerification(cred.user);
  return cred.user;
}

export async function signInWithEmailFirebase(
  email: string,
  password: string
): Promise<User> {
  const cred = await signInWithEmailAndPassword(auth, email.trim(), password);
  return cred.user;
}

export async function sendPasswordResetFirebase(email: string): Promise<void> {
  await sendPasswordResetEmail(auth, email.trim());
}

export async function resendVerificationEmailFirebase(): Promise<void> {
  if (!auth.currentUser) {
    throw new Error("No hay una sesión activa para enviar la verificación.");
  }
  await sendEmailVerification(auth.currentUser);
}

export async function reloadCurrentUserFirebase(): Promise<User | null> {
  if (!auth.currentUser) return null;
  await auth.currentUser.reload();
  return auth.currentUser;
}

export async function signOutFirebase(): Promise<void> {
  await auth.signOut();
}

function sanitizeDocId(raw: string): string {
  return (
    raw
      .replace(/[^a-zA-Z0-9_-]/g, "_")
      .slice(0, 120) || "nexus_doc"
  );
}

export async function syncUserProfileToFirestore(
  user: User,
  config: NexusWorkbenchConfig
): Promise<void> {
  if (!user.uid || !user.emailVerified) return;
  const uid = sanitizeDocId(user.uid);
  const publicPath = `users/${uid}`;
  const privatePath = `users/${uid}/private/info`;

  try {
    const publicRef = doc(db, "users", uid);
    const existingPublic = await getDoc(publicRef);
    const displayName = (user.displayName || user.email?.split("@")[0] || "Ingeniero NEXUS").slice(0, 120);

    if (!existingPublic.exists()) {
      await setDoc(publicRef, {
        uid,
        displayName,
        activeDomain: config.activeDomain,
        autonomyMode: config.autonomyMode,
        reproducibilitySeed: Math.min(1000000, Math.max(0, Math.trunc(config.reproducibilitySeed || 42))),
        executionStrategy: config.executionStrategy,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(
        publicRef,
        {
          uid,
          displayName,
          activeDomain: config.activeDomain,
          autonomyMode: config.autonomyMode,
          reproducibilitySeed: Math.min(1000000, Math.max(0, Math.trunc(config.reproducibilitySeed || 42))),
          executionStrategy: config.executionStrategy,
          createdAt: existingPublic.data()?.createdAt || serverTimestamp(),
          updatedAt: serverTimestamp(),
        },
        { merge: false }
      );
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, publicPath);
  }

  if (user.email) {
    try {
      const privateRef = doc(db, "users", uid, "private", "info");
      const existingPriv = await getDoc(privateRef);
      await setDoc(privateRef, {
        uid,
        email: user.email.slice(0, 254),
        createdAt: existingPriv.exists()
          ? existingPriv.data()?.createdAt || serverTimestamp()
          : serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, privatePath);
    }
  }
}

export interface PersistedAutoBuildDoc {
  id: string;
  ownerId: string;
  goal: string;
  targetLanguage: AutoBuildLanguage;
  solutionFilename: string;
  solutionCode: string;
  testFilename: string;
  testCode: string;
  solutionSha256: string;
  testSha256: string;
  completed: boolean;
  testsPassed: boolean;
  staticCheckPassed: boolean;
  reproducibilityPassed: boolean;
  iterationsUsed: number;
  installedNpmPackages: string[];
  status: "completed" | "needs_review";
  createdAtIso: string;
}

export async function saveAutoBuildToFirestore(
  uid: string,
  goal: string,
  result: AutoBuildSessionResult
): Promise<string> {
  const buildId = sanitizeDocId(`build_${Date.now().toString(36)}_${uid.slice(0, 8)}`);
  const path = `autoBuilds/${buildId}`;

  try {
    await setDoc(doc(db, "autoBuilds", buildId), {
      ownerId: uid,
      goal: (goal || result.planSummary || "Construcción autónoma NEXUS").slice(0, 2000),
      targetLanguage: result.targetLanguage,
      solutionFilename: result.solutionFilename.slice(0, 180),
      solutionCode: result.solutionCode.slice(0, 65536),
      testFilename: result.testFilename.slice(0, 180),
      testCode: result.testCode.slice(0, 32768),
      solutionSha256: (result.solutionSha256 || "").slice(0, 100),
      testSha256: (result.testSha256 || "").slice(0, 100),
      completed: Boolean(result.completed),
      testsPassed: Boolean(result.testsPassed),
      staticCheckPassed: Boolean(result.staticCheckPassed),
      reproducibilityPassed: Boolean(result.reproducibilityPassed),
      iterationsUsed: Math.min(10, Math.max(1, Math.trunc(result.iterationsUsed || 1))),
      installedNpmPackages: (result.installedNpmPackages || [])
        .slice(0, 20)
        .map((p) => String(p).slice(0, 120)),
      status: result.completed ? "completed" : "needs_review",
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return buildId;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function listUserAutoBuilds(uid: string): Promise<PersistedAutoBuildDoc[]> {
  const colPath = "autoBuilds";
  try {
    const q = query(collection(db, colPath), where("ownerId", "==", uid), limit(25));
    const snap = await getDocs(q);
    return snap.docs.map((d) => {
      const data = d.data();
      const ts = data.createdAt instanceof Timestamp ? data.createdAt.toDate().toISOString() : new Date().toISOString();
      return {
        id: d.id,
        ownerId: data.ownerId,
        goal: data.goal,
        targetLanguage: data.targetLanguage,
        solutionFilename: data.solutionFilename,
        solutionCode: data.solutionCode,
        testFilename: data.testFilename,
        testCode: data.testCode,
        solutionSha256: data.solutionSha256,
        testSha256: data.testSha256,
        completed: Boolean(data.completed),
        testsPassed: Boolean(data.testsPassed),
        staticCheckPassed: Boolean(data.staticCheckPassed),
        reproducibilityPassed: Boolean(data.reproducibilityPassed),
        iterationsUsed: Number(data.iterationsUsed || 1),
        installedNpmPackages: Array.isArray(data.installedNpmPackages) ? data.installedNpmPackages : [],
        status: data.status === "completed" ? "completed" : "needs_review",
        createdAtIso: ts,
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, colPath);
  }
}

export async function deleteAutoBuildFromFirestore(buildId: string): Promise<void> {
  const safeId = sanitizeDocId(buildId);
  const path = `autoBuilds/${safeId}`;
  try {
    await deleteDoc(doc(db, "autoBuilds", safeId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function saveWorkspaceSnapshotToFirestore(
  uid: string,
  config: NexusWorkbenchConfig,
  files: WorkspaceFile[]
): Promise<number> {
  const workspaceId = sanitizeDocId(`ws_${uid}`);
  const wsPath = `workspaces/${workspaceId}`;

  try {
    const wsRef = doc(db, "workspaces", workspaceId);
    const existingWs = await getDoc(wsRef);
    await setDoc(wsRef, {
      ownerId: uid,
      name: `Workspace ${config.activeDomain}`.slice(0, 120),
      activeDomain: config.activeDomain,
      seed: Math.min(1000000, Math.max(0, Math.trunc(config.reproducibilitySeed || 42))),
      createdAt: existingWs.exists() ? existingWs.data()?.createdAt || serverTimestamp() : serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, wsPath);
  }

  let savedCount = 0;
  for (const file of files.slice(0, 20)) {
    const fileId = sanitizeDocId(file.name);
    const filePath = `${wsPath}/files/${fileId}`;
    try {
      const fileRef = doc(db, "workspaces", workspaceId, "files", fileId);
      const existingFile = await getDoc(fileRef);
      await setDoc(fileRef, {
        ownerId: uid,
        workspaceId,
        name: file.name.slice(0, 180),
        language: file.language,
        content: file.content.slice(0, 65536),
        sha256: (file.sha256 || "").slice(0, 100),
        createdAt: existingFile.exists()
          ? existingFile.data()?.createdAt || serverTimestamp()
          : serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      savedCount++;
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, filePath);
    }
  }
  return savedCount;
}

export async function loadWorkspaceFilesFromFirestore(uid: string): Promise<WorkspaceFile[]> {
  const workspaceId = sanitizeDocId(`ws_${uid}`);
  const filesPath = `workspaces/${workspaceId}/files`;
  try {
    const q = query(
      collection(db, "workspaces", workspaceId, "files"),
      where("ownerId", "==", uid),
      limit(25)
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => {
      const data = d.data();
      const ts = data.updatedAt instanceof Timestamp ? data.updatedAt.toDate().toISOString() : new Date().toISOString();
      return {
        name: data.name,
        language: data.language,
        content: data.content,
        sha256: data.sha256 || undefined,
        updatedAt: ts,
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, filesPath);
  }
}

export async function saveApiConnectorToFirestore(
  uid: string,
  connector: ApiConnector
): Promise<void> {
  if (!/^https:\/\/.*/.test(connector.baseUrl)) {
    throw new Error("La URL base debe comenzar con https:// para guardarse en Firestore.");
  }
  const connectorId = sanitizeDocId(connector.id);
  const path = `apiConnectors/${connectorId}`;

  try {
    const ref = doc(db, "apiConnectors", connectorId);
    const existing = await getDoc(ref);
    const normalizedEnvVar =
      connector.tokenEnvVar.toUpperCase().replace(/[^A-Z0-9_]/g, "_").slice(0, 80) ||
      "CONNECTOR_API_TOKEN";

    await setDoc(ref, {
      ownerId: uid,
      name: connector.name.slice(0, 120) || "Conector API",
      baseUrl: connector.baseUrl.slice(0, 500),
      authType: connector.authType,
      authHeaderName: (connector.authHeaderName || "Authorization").slice(0, 100),
      tokenEnvVar: normalizedEnvVar,
      endpointsDescription: (connector.endpointsDescription || "").slice(0, 2000),
      summary: (connector.summary || "").slice(0, 1000),
      tsCode: (connector.tsCode || "").slice(0, 32768),
      pyCode: (connector.pyCode || "").slice(0, 32768),
      createdAt: existing.exists() ? existing.data()?.createdAt || serverTimestamp() : serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function listUserApiConnectors(uid: string): Promise<ApiConnector[]> {
  const colPath = "apiConnectors";
  try {
    const q = query(collection(db, colPath), where("ownerId", "==", uid), limit(25));
    const snap = await getDocs(q);
    return snap.docs.map((d) => {
      const data = d.data();
      const createdAt =
        data.createdAt instanceof Timestamp ? data.createdAt.toDate().toISOString() : new Date().toISOString();
      const updatedAt =
        data.updatedAt instanceof Timestamp ? data.updatedAt.toDate().toISOString() : new Date().toISOString();
      return {
        id: d.id,
        name: data.name,
        baseUrl: data.baseUrl,
        authType: data.authType,
        authHeaderName: data.authHeaderName,
        tokenEnvVar: data.tokenEnvVar,
        endpointsDescription: data.endpointsDescription,
        summary: data.summary,
        tsCode: data.tsCode,
        pyCode: data.pyCode,
        suggestedPaths: [],
        createdAt,
        updatedAt,
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, colPath);
  }
}

export async function deleteApiConnectorFromFirestore(connectorId: string): Promise<void> {
  const safeId = sanitizeDocId(connectorId);
  const path = `apiConnectors/${safeId}`;
  try {
    await deleteDoc(doc(db, "apiConnectors", safeId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function saveAgentTokenMetadataToFirestore(
  uid: string,
  params: {
    tokenId: string;
    label: string;
    tokenPrefix: string;
    tokenHash: string;
    scope: SkillTokenScope;
  }
): Promise<void> {
  const safeId = sanitizeDocId(params.tokenId);
  const path = `agentTokens/${safeId}`;
  try {
    await setDoc(doc(db, "agentTokens", safeId), {
      ownerId: uid,
      label: (params.label || "Agente Externo").trim().slice(0, 80),
      tokenPrefix: params.tokenPrefix.slice(0, 24),
      tokenHash: params.tokenHash.slice(0, 100),
      scope: params.scope,
      status: "active",
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function listUserAgentTokens(uid: string): Promise<AgentSkillTokenRecord[]> {
  const colPath = "agentTokens";
  try {
    const q = query(collection(db, colPath), where("ownerId", "==", uid), limit(25));
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => {
        const data = d.data();
        const createdAt =
          data.createdAt instanceof Timestamp ? data.createdAt.toDate().toISOString() : new Date().toISOString();
        const updatedAt =
          data.updatedAt instanceof Timestamp ? data.updatedAt.toDate().toISOString() : new Date().toISOString();
        return {
          id: d.id,
          ownerId: data.ownerId,
          label: data.label,
          tokenPrefix: data.tokenPrefix,
          tokenHash: data.tokenHash,
          scope: data.scope === "verify_only" ? "verify_only" : "full_skill",
          status: data.status === "revoked" ? "revoked" : "active",
          createdAt,
          updatedAt,
        } as AgentSkillTokenRecord;
      })
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, colPath);
  }
}

export async function revokeAgentTokenInFirestore(tokenId: string): Promise<void> {
  const safeId = sanitizeDocId(tokenId);
  const path = `agentTokens/${safeId}`;
  try {
    await updateDoc(doc(db, "agentTokens", safeId), {
      status: "revoked",
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function deleteAgentTokenFromFirestore(tokenId: string): Promise<void> {
  const safeId = sanitizeDocId(tokenId);
  const path = `agentTokens/${safeId}`;
  try {
    await deleteDoc(doc(db, "agentTokens", safeId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}
