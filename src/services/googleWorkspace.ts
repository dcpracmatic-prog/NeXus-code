import {
  signInWithPopup,
  GoogleAuthProvider,
  onAuthStateChanged,
  User,
} from "firebase/auth";
import { auth } from "./firebase";

export const SCOPES = [
  "https://www.googleapis.com/auth/documents",
  "https://www.googleapis.com/auth/documents.readonly",
  "https://www.googleapis.com/auth/drive",
  "https://www.googleapis.com/auth/drive.file",
  "https://www.googleapis.com/auth/drive.readonly",
] as const;

const provider = new GoogleAuthProvider();
for (const scope of SCOPES) {
  provider.addScope(scope);
}

let isSigningIn = false;
// Access token is cached strictly in JS memory (never localStorage or sessionStorage)
let cachedAccessToken: string | null = null;

export const initAuth = (
  onAuthSuccess?: (user: User, token: string) => void,
  onAuthFailure?: () => void
) => {
  return onAuthStateChanged(auth, (user: User | null) => {
    if (user) {
      if (cachedAccessToken) {
        if (onAuthSuccess) onAuthSuccess(user, cachedAccessToken);
      } else if (!isSigningIn) {
        cachedAccessToken = null;
        if (onAuthFailure) onAuthFailure();
      }
    } else {
      cachedAccessToken = null;
      if (onAuthFailure) onAuthFailure();
    }
  });
};

export const googleSignIn = async (): Promise<{
  user: User;
  accessToken: string;
}> => {
  try {
    isSigningIn = true;
    const result = await signInWithPopup(auth, provider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (!credential?.accessToken) {
      throw new Error("No se obtuvo un token de acceso válido desde Google.");
    }
    cachedAccessToken = credential.accessToken;
    return { user: result.user, accessToken: cachedAccessToken };
  } finally {
    isSigningIn = false;
  }
};

export const getAccessToken = async (): Promise<string | null> => {
  return cachedAccessToken;
};

export const logoutGoogleWorkspace = async (): Promise<void> => {
  cachedAccessToken = null;
  await auth.signOut();
};

export interface GoogleDriveDocSummary {
  id: string;
  name: string;
  modifiedTime?: string;
  webViewLink?: string;
}

export interface GoogleDocDetail {
  documentId: string;
  title: string;
  revisionId?: string;
  plainText: string;
  endIndex: number;
}

function extractParagraphText(paragraph: any): string {
  if (!Array.isArray(paragraph?.elements)) return "";
  return paragraph.elements
    .map((el: any) => el?.textRun?.content || "")
    .join("");
}

export function extractDocPlainText(doc: any): { plainText: string; endIndex: number } {
  const content: any[] = doc?.body?.content || [];
  const chunks: string[] = [];
  let maxEndIndex = 1;

  for (const item of content) {
    if (typeof item.endIndex === "number" && item.endIndex > maxEndIndex) {
      maxEndIndex = item.endIndex;
    }
    if (item.paragraph) {
      chunks.push(extractParagraphText(item.paragraph));
    } else if (item.table && Array.isArray(item.table.tableRows)) {
      for (const row of item.table.tableRows) {
        const cellTexts = (row.tableCells || []).map((cell: any) =>
          (cell.content || [])
            .map((c: any) => (c.paragraph ? extractParagraphText(c.paragraph).trim() : ""))
            .filter(Boolean)
            .join(" ")
        );
        chunks.push(cellTexts.join(" | ") + "\n");
      }
    }
  }

  return {
    plainText: chunks.join("").replace(/\n+$/, ""),
    endIndex: maxEndIndex,
  };
}

export async function listGoogleDocs(
  accessToken: string,
  searchTerm = ""
): Promise<GoogleDriveDocSummary[]> {
  const safeQuery = searchTerm.trim().replace(/'/g, "\\'");
  const qParts = [
    "mimeType='application/vnd.google-apps.document'",
    "trashed=false",
  ];
  if (safeQuery) {
    qParts.push(`name contains '${safeQuery}'`);
  }
  const params = new URLSearchParams({
    q: qParts.join(" and "),
    fields: "files(id,name,modifiedTime,webViewLink)",
    orderBy: "modifiedTime desc",
    pageSize: "25",
  });

  const res = await fetch(`https://www.googleapis.com/drive/v3/files?${params.toString()}`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data?.error?.message || `Error Drive HTTP ${res.status}`);
  }
  return Array.isArray(data.files) ? data.files : [];
}

export async function getGoogleDoc(
  accessToken: string,
  documentId: string
): Promise<GoogleDocDetail> {
  const res = await fetch(
    `https://docs.googleapis.com/v1/documents/${encodeURIComponent(documentId)}`,
    {
      headers: { Authorization: `Bearer ${accessToken}` },
    }
  );
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data?.error?.message || `Error Docs HTTP ${res.status}`);
  }
  const { plainText, endIndex } = extractDocPlainText(data);
  return {
    documentId: data.documentId,
    title: data.title || "Sin título",
    revisionId: data.revisionId,
    plainText,
    endIndex,
  };
}

export async function createGoogleDoc(
  accessToken: string,
  title: string,
  initialContent = ""
): Promise<GoogleDocDetail> {
  const createRes = await fetch("https://docs.googleapis.com/v1/documents", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ title: title.trim() || "Documento NEXUS" }),
  });
  const created = await createRes.json();
  if (!createRes.ok) {
    throw new Error(created?.error?.message || `Error creando Google Doc (${createRes.status})`);
  }

  if (initialContent.trim()) {
    const batchRes = await fetch(
      `https://docs.googleapis.com/v1/documents/${encodeURIComponent(created.documentId)}:batchUpdate`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          requests: [
            {
              insertText: {
                location: { index: 1 },
                text: initialContent,
              },
            },
          ],
        }),
      }
    );
    const batchData = await batchRes.json();
    if (!batchRes.ok) {
      throw new Error(batchData?.error?.message || `Error escribiendo contenido (${batchRes.status})`);
    }
  }

  return getGoogleDoc(accessToken, created.documentId);
}

export async function appendToGoogleDoc(
  accessToken: string,
  documentId: string,
  textToAppend: string
): Promise<GoogleDocDetail> {
  const current = await getGoogleDoc(accessToken, documentId);
  const insertAt = Math.max(1, current.endIndex - 1);
  const prefix = current.plainText.length > 0 ? "\n\n" : "";

  const res = await fetch(
    `https://docs.googleapis.com/v1/documents/${encodeURIComponent(documentId)}:batchUpdate`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        requests: [
          {
            insertText: {
              location: { index: insertAt },
              text: `${prefix}${textToAppend}`,
            },
          },
        ],
      }),
    }
  );
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data?.error?.message || `Error anexando texto (${res.status})`);
  }
  return getGoogleDoc(accessToken, documentId);
}

export async function replaceGoogleDocContent(
  accessToken: string,
  documentId: string,
  newContent: string
): Promise<GoogleDocDetail> {
  const current = await getGoogleDoc(accessToken, documentId);
  const requests: any[] = [];

  if (current.endIndex > 2) {
    requests.push({
      deleteContentRange: {
        range: {
          startIndex: 1,
          endIndex: current.endIndex - 1,
        },
      },
    });
  }

  if (newContent.length > 0) {
    requests.push({
      insertText: {
        location: { index: 1 },
        text: newContent,
      },
    });
  }

  if (requests.length > 0) {
    const res = await fetch(
      `https://docs.googleapis.com/v1/documents/${encodeURIComponent(documentId)}:batchUpdate`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ requests }),
      }
    );
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data?.error?.message || `Error actualizando documento (${res.status})`);
    }
  }

  return getGoogleDoc(accessToken, documentId);
}

export async function trashGoogleDoc(
  accessToken: string,
  documentId: string
): Promise<void> {
  const res = await fetch(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(documentId)}`,
    {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ trashed: true }),
    }
  );
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data?.error?.message || `Error moviendo documento a papelera (${res.status})`);
  }
}
