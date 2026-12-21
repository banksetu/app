import { useEffect, useState } from "react";
import { App as CapacitorApp } from "@capacitor/app";
import { doc, getDoc, serverTimestamp, setDoc } from "firebase/firestore";
import { auth, db } from "./firebase";
import { loadGoogleIdentity, requestGoogleAuthCode, requestGoogleToken } from "./googleIdentity";
import { callBankSetuWorker } from "./workerApi";
import { tenantSettingsPath, tenantSettingsWriteMetadata } from "./tenantApi";
import { isAndroid, openAndroidExternalUrl } from "./platform/android/runtime";
import { confirmAction } from "./uiDialogs";

const SHEET_HEADERS = [
  "ENDROL ID",
  "ACCOUNT NO",
  "NAME",
  "C/O NAME",
  "STATUSTUS",
  "GENDER",
  "CONTACT",
  "A/C OPENING DATE",
  "ADDRESS",
  "NOMENIEE",
  "POST OFFICE",
  "PASS BOOK",
  "UIADI NO.",
  "dbt status",
  "PURPOSE OF ADVANCE",
  "FULL ADDRESS",
  "PIN CODE",
  "PAN",
  "AOF NO",
  "PHOTO URL",
  "PDF URL",
  "CREATED AT",
  "UPDATED AT",
  "UPDATED BY",
];

const ONE_CLICK_SCOPES =
  "openid email https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/drive.readonly https://www.googleapis.com/auth/spreadsheets";

const DEFAULT_OAUTH_CLIENT_ID =
  "806744371163-c9ic7m0mjvsgfnn46bi6en1mgo68uh1s.apps.googleusercontent.com";

export type OneClickConnectionState = {
  connected: boolean;
  googleEmail: string;
  spreadsheetId: string;
  photoFolderId: string;
  connectedAt?: string;
};

type Props = {
  roleLabel: "Master Admin" | "Client Admin";
  workspaceName?: string;
  oauthClientId?: string;
  initialState?: Partial<OneClickConnectionState>;
  disabled?: boolean;
  locked?: boolean;
  onConnected?: (state: OneClickConnectionState) => Promise<void> | void;
  onDisconnected?: () => Promise<void> | void;
};

async function googleApi<T>(url: string, accessToken: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(url, {
    ...init,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      ...(init.body ? { "Content-Type": "application/json" } : {}),
      ...init.headers,
    },
  });
  const payload = (await response.json().catch(() => ({}))) as T & {
    error?: { message?: string };
  };
  if (!response.ok) {
    throw new Error(payload.error?.message || `Google API request failed (${response.status}).`);
  }
  return payload;
}

function localStorageKey(): string {
  const uid = auth.currentUser?.uid || "anonymous";
  const tenantId = sessionStorage.getItem("bankSetuTenantId")?.trim() || "master";
  return `bankSetuOneClickGoogle:${uid}:${tenantId}`;
}

function readLocalConnection(): OneClickConnectionState | null {
  try {
    const raw = localStorage.getItem(localStorageKey());
    if (!raw) return null;
    const parsed = JSON.parse(raw) as OneClickConnectionState;
    if (parsed && parsed.spreadsheetId && parsed.photoFolderId) return parsed;
  } catch {
    /* Ignore malformed local cache */
  }
  return null;
}

function saveLocalConnection(state: OneClickConnectionState | null): void {
  try {
    if (!state) localStorage.removeItem(localStorageKey());
    else localStorage.setItem(localStorageKey(), JSON.stringify(state));
  } catch {
    /* Ignore storage quota errors */
  }
}

export default function OneClickGoogleConnect({
  roleLabel,
  workspaceName,
  oauthClientId,
  initialState,
  disabled = false,
  locked = false,
  onConnected,
  onDisconnected,
}: Props) {
  const [googleReady, setGoogleReady] = useState(Boolean(window.google?.accounts?.oauth2));
  const [busy, setBusy] = useState(false);
  const [statusMessage, setStatusMessage] = useState("");
  const [errorMessage, setErrorMessage] = useState("");
  const [connection, setConnection] = useState<OneClickConnectionState>(() => {
    const cached = readLocalConnection();
    if (initialState?.spreadsheetId && initialState?.photoFolderId) {
      return {
        connected: true,
        googleEmail: initialState.googleEmail || "",
        spreadsheetId: initialState.spreadsheetId,
        photoFolderId: initialState.photoFolderId,
        connectedAt: initialState.connectedAt,
      };
    }
    return (
      cached || {
        connected: false,
        googleEmail: "",
        spreadsheetId: "",
        photoFolderId: "",
      }
    );
  });

  useEffect(() => {
    if (initialState?.spreadsheetId && initialState?.photoFolderId) {
      const next: OneClickConnectionState = {
        connected: true,
        googleEmail: initialState.googleEmail || "",
        spreadsheetId: initialState.spreadsheetId,
        photoFolderId: initialState.photoFolderId,
        connectedAt: initialState.connectedAt,
      };
      setConnection(next);
      saveLocalConnection(next);
      return;
    }
    const cached = readLocalConnection();
    if (cached) {
      setConnection(cached);
      return;
    }
    const uid = auth.currentUser?.uid;
    if (!uid) return;
    let active = true;
    void getDoc(doc(db, ...tenantSettingsPath(uid)))
      .then((snap) => {
        if (!active || !snap.exists()) return;
        const data = snap.data() as {
          spreadsheetId?: string;
          photoFolderId?: string;
          googleEmail?: string;
          connectedAt?: string;
        };
        if (data?.spreadsheetId && data?.photoFolderId) {
          const next: OneClickConnectionState = {
            connected: true,
            googleEmail: String(data.googleEmail || ""),
            spreadsheetId: String(data.spreadsheetId),
            photoFolderId: String(data.photoFolderId),
            connectedAt: data.connectedAt ? String(data.connectedAt) : undefined,
          };
          setConnection(next);
          saveLocalConnection(next);
        }
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [
    initialState?.spreadsheetId,
    initialState?.photoFolderId,
    initialState?.googleEmail,
    initialState?.connectedAt,
  ]);

  useEffect(() => {
    void loadGoogleIdentity()
      .then(() => setGoogleReady(true))
      .catch(() => setErrorMessage("Google Sign-In script लोड नहीं हो सका। इंटरनेट जांचें।"));
  }, []);

  const connectOneClick = async () => {
    if (locked) {
      setStatusMessage("");
      setErrorMessage(`पहले ऊपर '${roleLabel === "Client Admin" ? "🔐 Verify Client" : "🔐 Verify Administrator"}' बटन से अनलॉक करें, फिर 1-Click Connect दबाएँ।`);
      return;
    }
    if (disabled) {
      setStatusMessage("");
      setErrorMessage("पहले नीचे Bank Details सेव करें।");
      return;
    }
    setBusy(true);
    setErrorMessage("");
    setStatusMessage("Google अकाउंट से प्रमाणित किया जा रहा है…");

    let accessToken = "";
    let folderId = "";
    let spreadsheetId = "";
    let createdResources = false;

    try {
      const desktopBridge = (window as Window & {
        bankSetuDesktop?: { connectGoogleOAuth?: (scope?: string) => Promise<string> };
      }).bankSetuDesktop;

      if (desktopBridge?.connectGoogleOAuth) {
        setStatusMessage("सिस्टम ब्राउज़र में Google साइन-इन खुल रहा है…");
        const bridgeResult = await desktopBridge.connectGoogleOAuth(ONE_CLICK_SCOPES);
        if (bridgeResult.startsWith("code:")) {
          const exchanged = await callBankSetuWorker<{ accessToken?: string }>("/one-click-google-exchange", {
            code: bridgeResult.slice(5),
            redirectUri: "postmessage",
          });
          if (!exchanged.accessToken) throw new Error("Google OAuth token exchange failed.");
          accessToken = exchanged.accessToken;
        } else {
          accessToken = bridgeResult;
        }
      } else if (isAndroid()) {
        setStatusMessage("ब्राउज़र में Google साइन-इन खुल रहा है…");
        const androidResult = await new Promise<string>((resolve, reject) => {
          const androidState = crypto.randomUUID();
          let settled = false;
          let listenerHandle: { remove: () => Promise<void> } | undefined;
          const timer = setTimeout(() => {
            if (!settled) {
              settled = true;
              void listenerHandle?.remove();
              reject(new Error("Google sign-in timed out. Please try again."));
            }
          }, 180000);
          void CapacitorApp.addListener("appUrlOpen", ({ url }) => {
            try {
              const parsed = new URL(url);
              if (parsed.protocol !== "banksetu:" || parsed.host !== "oauth-callback") return;
              const returnedState = parsed.searchParams.get("state") || "";
              const code = parsed.searchParams.get("code") || "";
              const token = parsed.searchParams.get("access_token") || "";
              if (returnedState !== androidState || (!code && !token)) return;
              if (!settled) {
                settled = true;
                clearTimeout(timer);
                void listenerHandle?.remove();
                resolve(code ? `code:${code}` : token);
              }
            } catch {
              /* Ignore unrelated deep links */
            }
          }).then((handle) => {
            listenerHandle = handle;
            if (settled) void handle.remove();
          });
          const bridgeUrl = `https://banksetu-app.web.app/app/?oneClickAndroidState=${encodeURIComponent(
            androidState
          )}&scope=${encodeURIComponent(ONE_CLICK_SCOPES)}`;
          void openAndroidExternalUrl(bridgeUrl).catch((err) => {
            if (!settled) {
              settled = true;
              clearTimeout(timer);
              void listenerHandle?.remove();
              reject(err instanceof Error ? err : new Error("ब्राउज़र नहीं खुल सका।"));
            }
          });
        });
        if (androidResult.startsWith("code:")) {
          const exchanged = await callBankSetuWorker<{ accessToken?: string }>("/one-click-google-exchange", {
            code: androidResult.slice(5),
            redirectUri: "postmessage",
          });
          if (!exchanged.accessToken) throw new Error("Google OAuth token exchange failed.");
          accessToken = exchanged.accessToken;
        } else {
          accessToken = androidResult;
        }
      } else {
        if (!window.google?.accounts?.oauth2) {
          await loadGoogleIdentity();
          setGoogleReady(true);
        }
        const clientId = oauthClientId?.trim() || DEFAULT_OAUTH_CLIENT_ID;
        try {
          const authCode = await requestGoogleAuthCode(clientId, ONE_CLICK_SCOPES);
          const exchanged = await callBankSetuWorker<{ accessToken?: string }>("/one-click-google-exchange", {
            code: authCode,
            redirectUri: "postmessage",
          });
          if (!exchanged.accessToken) throw new Error("Google OAuth token exchange failed.");
          accessToken = exchanged.accessToken;
        } catch {
          accessToken = await requestGoogleToken(clientId, "select_account consent", ONE_CLICK_SCOPES);
        }
      }
      const profile = await googleApi<{ email?: string }>(
        "https://www.googleapis.com/oauth2/v2/userinfo",
        accessToken
      );
      const googleEmail = String(profile.email || "").trim();
      if (!googleEmail) throw new Error("Google अकाउंट का ईमेल प्राप्त नहीं हुआ।");

      setStatusMessage("Google Drive में मौजूदा फ़ोल्डर और Sheet की जाँच हो रही है…");
      const label = workspaceName?.trim() || (roleLabel === "Master Admin" ? "Master Workspace" : "Client Workspace");
      const folderName = `Bank Setu - ${label}`;
      const escapedFolderName = folderName.replace(/\\/g, "\\\\").replace(/'/g, "\\'");

      let reusedExisting = false;
      let preferredFolderId = String(initialState?.photoFolderId || connection.photoFolderId || "").trim();
      let preferredSheetId = String(initialState?.spreadsheetId || connection.spreadsheetId || "").trim();

      if (!preferredFolderId || !preferredSheetId) {
        try {
          const remoteSetup = await callBankSetuWorker<{
            photoFolderId?: string;
            spreadsheetId?: string;
          }>("/get-google-setup", {});
          if (!preferredFolderId && remoteSetup.photoFolderId) {
            preferredFolderId = String(remoteSetup.photoFolderId).trim();
          }
          if (!preferredSheetId && remoteSetup.spreadsheetId) {
            preferredSheetId = String(remoteSetup.spreadsheetId).trim();
          }
        } catch {
          /* Ignore if worker setup is not yet available */
        }
      }

      if (preferredFolderId) {
        try {
          const existingFolder = await googleApi<{ id?: string; trashed?: boolean }>(
            `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(preferredFolderId)}?fields=id,trashed`,
            accessToken
          );
          if (existingFolder.id && !existingFolder.trashed) {
            folderId = existingFolder.id;
            reusedExisting = true;
          }
        } catch {
          /* Ignore if previously saved folder is inaccessible on this Google account */
        }
      }

      if (preferredSheetId) {
        try {
          const existingSheet = await googleApi<{ id?: string; trashed?: boolean }>(
            `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(preferredSheetId)}?fields=id,trashed`,
            accessToken
          );
          if (existingSheet.id && !existingSheet.trashed) {
            spreadsheetId = existingSheet.id;
            reusedExisting = true;
          }
        } catch {
          /* Ignore if previously saved sheet is inaccessible on this Google account */
        }
      }

      if (!folderId) {
        const exactFolders = await googleApi<{ files?: Array<{ id?: string; name?: string }> }>(
          `https://www.googleapis.com/drive/v3/files?${new URLSearchParams({
            q: `name = '${escapedFolderName}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`,
            fields: "files(id,name)",
            orderBy: "createdTime asc",
            pageSize: "5",
          })}`,
          accessToken
        );

        folderId = String(exactFolders.files?.[0]?.id || "");
        if (!folderId) {
          const bankSetuFolders = await googleApi<{ files?: Array<{ id?: string; name?: string }> }>(
            `https://www.googleapis.com/drive/v3/files?${new URLSearchParams({
              q: `name contains 'Bank Setu' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`,
              fields: "files(id,name)",
              orderBy: "createdTime asc",
              pageSize: "5",
            })}`,
            accessToken
          );
          folderId = String(bankSetuFolders.files?.[0]?.id || "");
        }
      }

      if (!folderId) {
        setStatusMessage("Google Drive में नया फ़ोल्डर तैयार हो रहा है…");
        const folder = await googleApi<{ id?: string }>(
          "https://www.googleapis.com/drive/v3/files?fields=id",
          accessToken,
          {
            method: "POST",
            body: JSON.stringify({
              name: folderName,
              mimeType: "application/vnd.google-apps.folder",
            }),
          }
        );
        folderId = String(folder.id || "");
        if (!folderId) throw new Error("Google Drive फ़ोल्डर नहीं बन सका।");
        createdResources = true;
      } else if (!spreadsheetId) {
        reusedExisting = true;
        const existingSheets = await googleApi<{ files?: Array<{ id?: string; name?: string }> }>(
          `https://www.googleapis.com/drive/v3/files?${new URLSearchParams({
            q: `'${folderId}' in parents and mimeType = 'application/vnd.google-apps.spreadsheet' and trashed = false`,
            fields: "files(id,name)",
            orderBy: "createdTime asc",
            pageSize: "5",
          })}`,
          accessToken
        );
        spreadsheetId = String(existingSheets.files?.[0]?.id || "");
      }

      if (!spreadsheetId) {
        setStatusMessage("Google Sheet तैयार हो रही है…");
        const sheet = await googleApi<{ spreadsheetId?: string }>(
          "https://sheets.googleapis.com/v4/spreadsheets?fields=spreadsheetId",
          accessToken,
          {
            method: "POST",
            body: JSON.stringify({
              properties: { title: folderName },
              sheets: [{ properties: { title: "Sheet1", gridProperties: { frozenRowCount: 1 } } }],
            }),
          }
        );
        spreadsheetId = String(sheet.spreadsheetId || "");
        if (!spreadsheetId) throw new Error("Google Sheet नहीं बन सकी।");

        const fileInfo = await googleApi<{ parents?: string[] }>(
          `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(spreadsheetId)}?fields=parents`,
          accessToken
        );
        const moveQuery = new URLSearchParams({ addParents: folderId, fields: "id,parents" });
        if (fileInfo.parents?.length) moveQuery.set("removeParents", fileInfo.parents.join(","));
        await googleApi(
          `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(spreadsheetId)}?${moveQuery}`,
          accessToken,
          { method: "PATCH" }
        );

        await googleApi(
          `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/Sheet1!A1:X1?valueInputOption=RAW`,
          accessToken,
          {
            method: "PUT",
            body: JSON.stringify({ values: [SHEET_HEADERS] }),
          }
        );
        reusedExisting = false;
      }

      const nextState: OneClickConnectionState = {
        connected: true,
        googleEmail,
        spreadsheetId,
        photoFolderId: folderId,
        connectedAt: new Date().toISOString(),
      };

      try {
        await callBankSetuWorker("/one-click-google-connect", {
          spreadsheetId,
          photoFolderId: folderId,
          googleEmail,
        });
      } catch {
        const uid = auth.currentUser?.uid;
        if (uid) {
          await setDoc(
            doc(db, ...tenantSettingsPath(uid)),
            {
              spreadsheetId,
              photoFolderId: folderId,
              googleEmail,
              connectionMode: "one-click-oauth",
              oneClickConnected: true,
              ...tenantSettingsWriteMetadata(uid),
              updatedAt: serverTimestamp(),
            },
            { merge: true }
          ).catch(() => undefined);
        }
      }

      saveLocalConnection(nextState);
      setConnection(nextState);
      setStatusMessage(
        reusedExisting
          ? `1-Click री-कनेक्शन सफल! ${googleEmail} के पुराने Google Drive फ़ोल्डर और पुरानी Sheet को दोबारा जोड़ दिया गया है।`
          : `1-Click कनेक्शन सफल! ${googleEmail} के Google Drive में फ़ोल्डर और Sheet तैयार होकर जुड़ गई है।`
      );
      await onConnected?.(nextState);
    } catch (reason: unknown) {
      if (accessToken && createdResources) {
        for (const fileId of [spreadsheetId, folderId].filter(Boolean)) {
          await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}`, {
            method: "DELETE",
            headers: { Authorization: `Bearer ${accessToken}` },
          }).catch(() => undefined);
        }
      }
      setStatusMessage("");
      setErrorMessage(
        reason instanceof Error ? reason.message : "1-Click Google कनेक्शन असफल रहा। कृपया पुनः प्रयास करें।"
      );
    } finally {
      setBusy(false);
    }
  };

  const disconnectSafely = async () => {
    if (busy) return;
    if (locked) {
      setStatusMessage("");
      setErrorMessage(`पहले ऊपर '${roleLabel === "Client Admin" ? "🔐 Verify Client" : "🔐 Verify Administrator"}' बटन से अनलॉक करें, फिर कनेक्शन हटाएँ।`);
      return;
    }
    const confirmed = await confirmAction(
      "क्या आप Google Drive कनेक्शन को ऐप से हटाना चाहते हैं?\n\nनोट: आपकी Google Drive की फ़ाइलें और Sheet पूरी तरह सुरक्षित रहेंगी, कुछ भी डिलीट नहीं होगा। आप बाद में नया Google अकाउंट जोड़ सकते हैं।"
    );
    if (!confirmed) return;

    setBusy(true);
    setErrorMessage("");
    setStatusMessage("");
    try {
      try {
        await callBankSetuWorker("/one-click-google-disconnect", {});
      } catch {
        const uid = auth.currentUser?.uid;
        if (uid) {
          await setDoc(
            doc(db, ...tenantSettingsPath(uid)),
            {
              spreadsheetId: "",
              photoFolderId: "",
              googleEmail: "",
              oneClickConnected: false,
              ...tenantSettingsWriteMetadata(uid),
              updatedAt: serverTimestamp(),
            },
            { merge: true }
          ).catch(() => undefined);
        }
      }
      saveLocalConnection(null);
      setConnection({
        connected: false,
        googleEmail: "",
        spreadsheetId: "",
        photoFolderId: "",
      });
      setStatusMessage(
        "Google Drive कनेक्शन हटा दिया गया है। आपकी Google Drive की फ़ाइलें और Sheet सुरक्षित हैं — अब आप नया Google अकाउंट जोड़ सकते हैं।"
      );
      await onDisconnected?.();
    } catch (reason: unknown) {
      setErrorMessage(
        reason instanceof Error ? reason.message : "कनेक्शन हटाने में समस्या आई।"
      );
    } finally {
      setBusy(false);
    }
  };

  const testConnection = async () => {
    if (busy) return;
    setBusy(true);
    setErrorMessage("");
    setStatusMessage("Google Drive और Sheet कनेक्शन की जाँच हो रही है…");
    try {
      const setup = await callBankSetuWorker<{
        tenantId?: string;
        connectionMode?: string;
        spreadsheetId?: string;
        photoFolderId?: string;
        googleEmail?: string;
        apiUrl?: string;
        bridgeUrl?: string;
      }>("/get-google-setup", {});

      const boundSheetId = String(setup.spreadsheetId || connection.spreadsheetId || "").trim();
      const boundFolderId = String(setup.photoFolderId || connection.photoFolderId || "").trim();
      const apiUrl = String(setup.apiUrl || setup.bridgeUrl || "").trim();

      if (!boundSheetId || !boundFolderId) {
        setStatusMessage("");
        setErrorMessage(
          "अभी कोई Google Sheet या Drive Folder इस वर्कस्पेस से जुड़ा नहीं है। पहले 1-Click Connect या Manual Setup पूरा करें।"
        );
        return;
      }

      if (!apiUrl) {
        setStatusMessage(
          `Google Account (${setup.googleEmail || connection.googleEmail || "Connected"}) जुड़ा है। Sheet ID: ${boundSheetId} · Folder ID: ${boundFolderId} (Apps Script Bridge URL अभी सेट नहीं है)`
        );
        return;
      }

      const probeUrl = `${apiUrl}${apiUrl.includes("?") ? "&" : "?"}action=status`;
      const response = await fetch(probeUrl, { method: "GET" });
      const payload = (await response.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        tenantId?: string;
        spreadsheetId?: string;
        photoFolderId?: string;
        dataApiReady?: boolean;
      };

      if (!response.ok || payload.ok === false) {
        throw new Error(payload.error || `Apps Script Bridge ने HTTP ${response.status} त्रुटि दी।`);
      }

      const mismatches: string[] = [];
      if (setup.tenantId && payload.tenantId && payload.tenantId !== setup.tenantId) {
        mismatches.push(`Workspace Tenant (${payload.tenantId} ≠ ${setup.tenantId})`);
      }
      if (payload.spreadsheetId && payload.spreadsheetId !== boundSheetId) {
        mismatches.push(`Sheet ID (${payload.spreadsheetId} ≠ ${boundSheetId})`);
      }
      if (payload.photoFolderId && payload.photoFolderId !== boundFolderId) {
        mismatches.push(`Folder ID (${payload.photoFolderId} ≠ ${boundFolderId})`);
      }

      if (mismatches.length > 0) {
        setStatusMessage("");
        setErrorMessage(
          `Sync Mismatch पाया गया: ${mismatches.join(", ")}। कृपया Apps Script Bridge को इसी Sheet और Folder ID के साथ दोबारा कनेक्ट करें।`
        );
        return;
      }

      setStatusMessage(
        `✅ Connection Test सफल! Workspace (${setup.tenantId || "Active"}), Sheet ID (${boundSheetId}) और Drive Folder (${boundFolderId}) पूरी तरह सिंक हैं।`
      );
    } catch (reason: unknown) {
      setStatusMessage("");
      setErrorMessage(reason instanceof Error ? reason.message : "Connection Test असफल रहा।");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={boxStyle}>
      <div style={headerRowStyle}>
        <div>
          <span style={badgeStyle}>RECOMMENDED · 1-CLICK SETUP ({roleLabel.toUpperCase()})</span>
          <h3 style={{ margin: "6px 0 4px", color: "var(--app-dark-text, #eef7f7)", fontSize: 17 }}>
            1-Click Google Drive &amp; Sheet Connect
          </h3>
        </div>
        <span style={connection.connected ? connectedPillStyle : disconnectedPillStyle}>
          {connection.connected ? "Connected" : "Not Connected"}
        </span>
      </div>

      <p style={descStyle}>
        बिना किसी लिंक को कॉपी-पेस्ट किए और बिना Apps Script चलाए, एक क्लिक में अपने Google Drive और Google Sheet को जोड़ें।
      </p>

      {locked ? (
        <p style={warnStyle}>
          कनेक्शन बदलने या नया Google Drive जोड़ने के लिए पहले ऊपर <strong>{roleLabel === "Client Admin" ? "Verify Client" : "Verify Administrator"}</strong> से अनलॉक करें।
        </p>
      ) : null}

      {connection.connected ? (
        <div style={connectedBoxStyle}>
          <p style={{ margin: "0 0 6px", fontSize: 13 }}>
            <strong>Connected Google Account:</strong> {connection.googleEmail || "Connected"}
          </p>
          <p style={{ margin: "0 0 10px", fontSize: 12, opacity: 0.85, wordBreak: "break-all" }}>
            Sheet ID: <code>{connection.spreadsheetId}</code> · Folder ID: <code>{connection.photoFolderId}</code>
          </p>
          <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
            <button
              type="button"
              disabled={busy}
              onClick={() => void connectOneClick()}
              style={{ ...primaryButtonStyle, opacity: locked || disabled ? 0.72 : 1 }}
            >
              {busy ? "कनेक्ट हो रहा है…" : "🔄 Switch / Connect New Google Drive"}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void testConnection()}
              style={{ ...secondaryButtonStyle, opacity: busy ? 0.72 : 1 }}
            >
              {busy ? "जाँच हो रही है…" : "🧪 Test Connection"}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void disconnectSafely()}
              style={{ ...dangerButtonStyle, opacity: locked ? 0.72 : 1 }}
            >
              {busy ? "हटाया जा रहा है…" : "🔌 Remove Connection (Drive Data Safe)"}
            </button>
          </div>
        </div>
      ) : (
        <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
          <button
            type="button"
            disabled={busy}
            onClick={() => void connectOneClick()}
            style={{ ...primaryButtonStyle, opacity: locked || disabled ? 0.72 : 1 }}
          >
            {busy
              ? "कनेक्ट हो रहा है…"
              : !googleReady
                ? "⚡ 1-Click Connect Google Drive & Sheet"
                : "⚡ 1-Click Connect Google Drive & Sheet"}
          </button>
          {disabled && !locked && (
            <span style={{ fontSize: 12, color: "var(--app-dark-text, #f5c97b)" }}>
              पहले नीचे Bank Details सेव करें।
            </span>
          )}
        </div>
      )}

      {statusMessage && (
        <p role="status" style={successStyle}>
          {statusMessage}
        </p>
      )}
      {errorMessage && (
        <p role="alert" style={errorStyle}>
          {errorMessage}
        </p>
      )}
      {(window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1") && (
        <p style={{ marginTop: 10, marginBottom: 0, fontSize: 12, color: "var(--app-dark-text, #9db2bd)" }}>
          Local OAuth नोट: Google Cloud Console → OAuth 2.0 Client ID → Authorized JavaScript origins में{" "}
          <code>{window.location.origin}</code> जुड़ा होना ज़रूरी है (और ब्राउज़र में <code>http://localhost:5173</code> खोलें, <code>127.0.0.1</code> नहीं)।
        </p>
      )}
    </div>
  );
}

const boxStyle = {
  border: "1px solid rgba(99, 226, 196, 0.45)",
  borderRadius: 12,
  padding: 16,
  marginBottom: 16,
  background: "linear-gradient(135deg, rgba(11, 44, 54, 0.95), rgba(8, 31, 40, 0.98))",
  color: "var(--app-dark-text, #eef7f7)",
};

const headerRowStyle = {
  display: "flex",
  justifyContent: "space-between",
  alignItems: "flex-start",
  gap: 12,
  flexWrap: "wrap" as const,
};

const badgeStyle = {
  display: "inline-block",
  fontSize: 11,
  fontWeight: 800,
  letterSpacing: 0.8,
  color: "var(--app-dark-text, #63e2c4)",
};

const connectedPillStyle = {
  padding: "4px 10px",
  borderRadius: 999,
  fontSize: 12,
  fontWeight: 700,
  background: "rgba(99, 226, 196, 0.2)",
  color: "var(--app-dark-text, #63e2c4)",
};

const disconnectedPillStyle = {
  padding: "4px 10px",
  borderRadius: 999,
  fontSize: 12,
  fontWeight: 700,
  background: "rgba(255, 190, 110, 0.16)",
  color: "var(--app-dark-text, #f5c97b)",
};

const descStyle = {
  margin: "6px 0 12px",
  fontSize: 13,
  lineHeight: 1.55,
  color: "var(--app-dark-text, #c4d8dc)",
};

const warnStyle = {
  margin: "0 0 12px",
  fontSize: 13,
  color: "var(--app-dark-text, #f5c97b)",
};

const connectedBoxStyle = {
  padding: 12,
  borderRadius: 10,
  background: "rgba(6, 24, 32, 0.65)",
  border: "1px solid rgba(99, 226, 196, 0.25)",
};

const primaryButtonStyle = {
  padding: "11px 16px",
  border: 0,
  borderRadius: 9,
  background: "#63e2c4",
  color: "#06242a",
  fontWeight: 800,
  cursor: "pointer",
};

const secondaryButtonStyle = {
  padding: "11px 14px",
  border: "1px solid rgba(99, 226, 196, 0.45)",
  borderRadius: 9,
  background: "rgba(99, 226, 196, 0.12)",
  color: "var(--app-dark-text, #d8fff4)",
  fontWeight: 700,
  cursor: "pointer",
};

const dangerButtonStyle = {
  padding: "11px 14px",
  border: "1px solid rgba(255, 130, 130, 0.45)",
  borderRadius: 9,
  background: "rgba(180, 40, 40, 0.22)",
  color: "var(--app-dark-text, #ffd0d0)",
  fontWeight: 700,
  cursor: "pointer",
};

const successStyle = {
  marginTop: 10,
  marginBottom: 0,
  fontSize: 13,
  color: "var(--app-dark-text, #8de3c8)",
};

const errorStyle = {
  marginTop: 10,
  marginBottom: 0,
  fontSize: 13,
  color: "var(--app-dark-text, #ffaaaa)",
};
