import {confirmAction} from './uiDialogs';
import { downloadAndroidUpdate, isAndroid } from './platform/android/runtime';
import { checkAndroidUpdate } from './platform/android/updates';
import { useEffect, useState } from "react";

import type { CSSProperties } from "react";

import {
  

  EmailAuthProvider,

  reauthenticateWithCredential,

} from "firebase/auth";

import {
  doc,
  getDoc,
  serverTimestamp,
  setDoc,
} from "firebase/firestore";

import { auth, db } from "./firebase";
import ClientGoogleSetup from "./ClientGoogleSetup";
import OneClickGoogleConnect from "./OneClickGoogleConnect";
import { getTenantApiUrl, removeTenantApiUrl, setTenantApiUrl, tenantSettingsPath, tenantSettingsWriteMetadata } from "./tenantApi";
import { CLIENT_BRIDGE_DOWNLOAD_URL } from "./core/clientBridge";
declare const __APP_VERSION__: string;

const CURRENT_APP_VERSION = __APP_VERSION__;
const UPDATE_MANIFEST_URL = "/version.json";

type UpdateManifest = {
  latestVersion: string;
  downloadUrl?: string;
  notes?: string;
};

type AdvancedAdminProps = { allowConnectionSettings?: boolean; isMasterOwner?: boolean; isClientAdmin?: boolean };

async function saveVerifiedBridgeUrl(uid: string, apiUrl: string) {
  if (sessionStorage.getItem("bankSetuLicenseRequired") === "true") {
    if (apiUrl && apiUrl === getTenantApiUrl()) return;
    throw new Error("Use the verified Google Sheet / Drive connection setup to change this workspace bridge. The existing connection was retained.");
  }
  await setDoc(doc(db, ...tenantSettingsPath(uid)), {
    apiUrl, ...tenantSettingsWriteMetadata(uid), updatedAt: serverTimestamp(),
  }, { merge: true });
}

function Settings(props: AdvancedAdminProps) {
  return <ConnectionSettings {...props} />;
}

function ConnectionSettings({ allowConnectionSettings = false, isMasterOwner = false, isClientAdmin = false }: AdvancedAdminProps) {

  const [apiUrl, setApiUrl] = useState("");

  const [savedUrl, setSavedUrl] = useState("");

  const [status, setStatus] = useState<

    "not-connected" | "testing" | "connected" | "error"

  >("not-connected");

  const [message, setMessage] = useState("");

  const [unlocked, setUnlocked] = useState(false);

  const [password, setPassword] = useState("");

  const [showAuthBox, setShowAuthBox] = useState(false);
  const [authMode, setAuthMode] = useState<"unlock" | "lock">("unlock");

  const [authLoading, setAuthLoading] = useState(false);

  const [removeMode, setRemoveMode] = useState(false);

  const [removeText, setRemoveText] = useState("");

  const [updateChecking, setUpdateChecking] =
    useState(false);
  const [currentVersion, setCurrentVersion] =
    useState(CURRENT_APP_VERSION);
  const [latestVersion, setLatestVersion] =
    useState(CURRENT_APP_VERSION);
  const [updateAvailable, setUpdateAvailable] =
    useState(false);
  const [updateDownloadUrl, setUpdateDownloadUrl] =
    useState("");
  const [updateNotes, setUpdateNotes] =
    useState("");
  const [updateMessage, setUpdateMessage] =
    useState("Check for a new Bank Setu version.");
  const [downloadProgress, setDownloadProgress] =
    useState<number | null>(null);

  useEffect(() => {
    const desktop = (window as typeof window & { bankSetuDesktop?: { onUpdateProgress?: (callback: (payload: { percent?: number }) => void) => (() => void) } }).bankSetuDesktop;
    if (!desktop?.onUpdateProgress) return;
    return desktop.onUpdateProgress(payload => {
      const percent = Math.max(0, Math.min(100, Number(payload?.percent || 0)));
      setDownloadProgress(percent);
      if (percent >= 100) setUpdateMessage("Update downloaded. The installer is ready.");
    });
  }, []);

  useEffect(() => {
    if (!isAndroid()) return;
    let active = true;
    void (async () => {
      try {
        const result = await Promise.race([
          checkAndroidUpdate(),
          new Promise<never>((_, reject) => setTimeout(() => reject(new Error("update-timeout")), 4000)),
        ]) as Awaited<ReturnType<typeof checkAndroidUpdate>>;
        if (!active) return;
        setCurrentVersion(result.currentVersion || CURRENT_APP_VERSION);
        setLatestVersion(result.latestVersion);
        setUpdateAvailable(result.available);
        setUpdateDownloadUrl(result.downloadUrl);
        setUpdateNotes(result.notes);
        setUpdateMessage(result.available ? `New Android version ${result.latestVersion} is available.` : "This app is already using the latest published Android build.");
      } catch {
        // Startup must not be blocked by update-server latency.
      }
    })();
    return () => { active = false; };
  }, []);

  useEffect(() => {
    let cancelled = false;

    const loadApiConnection = async () => {
      const user = auth.currentUser;
      const localUrl = getTenantApiUrl();

      if (!user) {
        if (!cancelled) {
          setSavedUrl(localUrl);
          setApiUrl(localUrl);
        }
        return;
      }

      try {
        const settingsRef = doc(db, ...tenantSettingsPath(user.uid));

        const settingsSnap =
          await getDoc(settingsRef);

        const cloudData =
          settingsSnap.exists()
            ? settingsSnap.data()
            : {};

        const cloudUrl =
          typeof cloudData.apiUrl === "string"
            ? cloudData.apiUrl.trim()
            : "";

        const finalUrl =
          cloudUrl || localUrl.trim();

        if (!cancelled) {
          setSavedUrl(finalUrl);
          setApiUrl(finalUrl);
        }

        if (finalUrl) {
          setTenantApiUrl(finalUrl);
        }

        if (!cloudUrl && localUrl.trim()) {
          await saveVerifiedBridgeUrl(user.uid, localUrl.trim());
        }
      } catch (error) {
        console.error(
          "API cloud settings load failed:",
          error
        );

        if (!cancelled) {
          setSavedUrl(localUrl);
          setApiUrl(localUrl);
        }
      }
    };

    void loadApiConnection();

    return () => {
      cancelled = true;
    };
  }, []);

  const validateUrl = (url: string) => {

    return (

      url.startsWith("https://script.google.com/") &&

      url.includes("/exec")

    );

  };

  const unlockAdminControl = async () => {

    const user = auth.currentUser;

    if (!user || !user.email) {

      setMessage(

        "Admin authentication session was not found."

      );

      return;

    }

    if (!password) {

      setMessage(

        "Enter your current admin login password."

      );

      return;

    }

    setAuthLoading(true);

    setMessage("");

    try {

      const credential =

        EmailAuthProvider.credential(

          user.email,

          password

        );

      await reauthenticateWithCredential(

        user,

        credential

      );

      if (authMode === "lock") {
        lockControl();
        setShowAuthBox(false);
        return;
      }

      setUnlocked(true);

      setShowAuthBox(false);

      setPassword("");

      setMessage(
        isClientAdmin ? "Client control unlocked successfully." : "Administrator control unlocked successfully."
      );

      /*

        Security के लिए 5 मिनट बाद

        panel फिर automatically lock हो जाएगा.

      */

      window.setTimeout(() => {

        setUnlocked(false);

        setRemoveMode(false);

        setRemoveText("");

      }, 5 * 60 * 1000);

    } catch (error) {

      console.error(error);

      setMessage(
        isClientAdmin ? "Client verification failed. Please check your password." : "Admin verification failed. Please check your password."
      );

    } finally {

      setAuthLoading(false);

    }

  };

  const lockControl = () => {
    setAuthMode("unlock");

    setUnlocked(false);

    setPassword("");

    setRemoveMode(false);

    setRemoveText("");

    setApiUrl(savedUrl);

    setMessage(
      isClientAdmin ? "Client control locked." : "Administrator control locked."
    );

  };

  const saveConnection = async () => {
    if (!unlocked) {
      setMessage(
        isClientAdmin ? "Client verification is required before changing the API connection." : "Administrator verification is required before changing the API connection."
      );
      setShowAuthBox(true);
      return;
    }

    const cleanUrl = apiUrl.trim();

    if (!cleanUrl) {
      setMessage(
        "Apps Script Web App URL is required."
      );
      return;
    }

    if (!validateUrl(cleanUrl)) {
      setMessage(
        "Enter a valid Google Apps Script Web App URL ending with /exec."
      );
      return;
    }

    const confirmed = await confirmAction(
      "Do you want to update the Bank Setu database connection?"
    );

    if (!confirmed) return;

    const user = auth.currentUser;

    if (!user) {
      setMessage(
        "Firebase login session is not available. Please login again."
      );
      return;
    }

    try {
      await saveVerifiedBridgeUrl(user.uid, cleanUrl);

      setTenantApiUrl(cleanUrl);

      setSavedUrl(cleanUrl);
      setApiUrl(cleanUrl);
      setStatus("not-connected");

      setMessage(
        "Database connection saved to Firebase Cloud successfully."
      );
    } catch (error) {
      console.error(
        "API cloud save failed:",
        error
      );

      setMessage(
        error instanceof Error && error.message.includes("verified Google Sheet / Drive connection setup")
          ? error.message
          : "Database connection could not be saved to Firebase Cloud. Please try again."
      );
    }
  };

  const testConnection = async () => {

    const url =

      savedUrl.trim() ||

      apiUrl.trim();

    if (!url) {

      setMessage(

        "No Apps Script connection is saved."

      );

      return;

    }

    if (!validateUrl(url)) {

      setMessage(

        "Saved Apps Script URL is invalid."

      );

      return;

    }

    setStatus("testing");

    setMessage(

      "Testing Google Sheet connection..."

    );

    try {

      const response = await fetch(

        `${url}?action=status`

      );

      const result =

        await response.json();

      if (result?.success) {

        setStatus("connected");

        setMessage(

          result.message ||

            "Bank Setu API connection successful."

        );

      } else {

        setStatus("error");

        setMessage(

          result?.message ||

            "Connection failed."

        );

      }

    } catch (error) {

      console.error(error);

      setStatus("error");

      setMessage(

        "Could not connect to the Bank Setu API."

      );

    }

  };

  const requestRemove = () => {

    if (!unlocked) {

      setMessage(

        "Administrator verification is required before removing the connection."

      );

      setShowAuthBox(true);

      return;

    }

    setRemoveMode(true);

    setRemoveText("");

    setMessage("");

  };

  const removeConnection = async () => {
    if (!unlocked) return;

    if (
      removeText.trim().toUpperCase() !==
      "REMOVE API"
    ) {
      setMessage(
        'Type "REMOVE API" exactly to confirm removal.'
      );
      return;
    }

    const confirmed = await confirmAction(
      "Final confirmation: removing this connection will stop Google Sheet save and search features. Continue?"
    );

    if (!confirmed) return;

    const user = auth.currentUser;

    if (!user) {
      setMessage(
        "Firebase login session is not available. Please login again."
      );
      return;
    }

    try {
      await saveVerifiedBridgeUrl(user.uid, "");

      removeTenantApiUrl();

      setSavedUrl("");
      setApiUrl("");
      setStatus("not-connected");
      setRemoveMode(false);
      setRemoveText("");
      setUnlocked(false);

      setMessage(
        "Google Sheet API connection removed from Firebase Cloud."
      );
    } catch (error) {
      console.error(
        "API cloud removal failed:",
        error
      );

      setMessage(
        "Google Sheet API connection could not be removed. Please try again."
      );
    }
  };

  const compareVersions = (
    latest: string,
    current: string
  ) => {
    const latestParts = latest
      .split(".")
      .map((part) => Number.parseInt(part, 10) || 0);

    const currentParts = current
      .split(".")
      .map((part) => Number.parseInt(part, 10) || 0);

    const length = Math.max(
      latestParts.length,
      currentParts.length
    );

    for (let index = 0; index < length; index += 1) {
      const latestValue = latestParts[index] || 0;
      const currentValue = currentParts[index] || 0;

      if (latestValue > currentValue) return 1;
      if (latestValue < currentValue) return -1;
    }

    return 0;
  };

  const checkForUpdate = async () => {
    setUpdateChecking(true);
    setUpdateMessage(
      "Checking for a new Bank Setu version..."
    );

    try {
      if (isAndroid()) {
        const result = await checkAndroidUpdate();
        setCurrentVersion(result.currentVersion || CURRENT_APP_VERSION);
        setLatestVersion(result.latestVersion);
        setUpdateAvailable(result.available);
        setUpdateDownloadUrl(result.downloadUrl);
        setUpdateNotes(result.notes);
        setUpdateMessage(
          result.available
            ? 'New Android APK available. Download it and install over the existing app to retain local data.'
            : 'This app is already using the latest published Android build.'
        );
        return;
      }
      if (window.bankSetuDesktop) {
        const manifest = await window.bankSetuDesktop.checkUpdate() as {latestVersion: string; notes?: string};
        const current = await window.bankSetuDesktop.version();
        setCurrentVersion(current);
        const available = compareVersions(manifest.latestVersion, current) > 0;
        setLatestVersion(manifest.latestVersion);setUpdateAvailable(available);setUpdateNotes(manifest.notes || "");
        setUpdateMessage(available ? `New Windows version ${manifest.latestVersion} is available.` : "Bank Setu is already up to date.");
        return;
      }
      const response = await fetch(
        `${UPDATE_MANIFEST_URL}?t=${Date.now()}`,
        { cache: "no-store" }
      );

      if (!response.ok) {
        throw new Error(
          "Update manifest could not be loaded."
        );
      }

      const manifest =
        (await response.json()) as UpdateManifest;

      const latest = String(
        manifest.latestVersion ||
          CURRENT_APP_VERSION
      ).trim();

      const hasUpdate =
        compareVersions(
          latest,
          CURRENT_APP_VERSION
        ) > 0;

      setLatestVersion(latest);
      setUpdateAvailable(hasUpdate);
      setUpdateDownloadUrl(
        String(manifest.downloadUrl || "").trim()
      );
      setUpdateNotes(
        String(manifest.notes || "").trim()
      );

      setUpdateMessage(
        hasUpdate
          ? `New version ${latest} is available.`
          : "Bank Setu is already up to date."
      );
    } catch (error) {
      console.error(
        "Update check failed:",
        error
      );

      setUpdateAvailable(false);
      setUpdateMessage(
        "Update information is not available right now."
      );
    } finally {
      setUpdateChecking(false);
    }
  };

  const installUpdate = async () => {
    if (window.bankSetuDesktop) {
      setDownloadProgress(0);
      setUpdateMessage("Downloading and verifying the signed Windows update…");
      void window.bankSetuDesktop.installUpdate().catch(error => { setDownloadProgress(null); setUpdateMessage(error instanceof Error ? error.message : "Windows update failed. Local database retained."); });
      return;
    }
    if (!updateAvailable) {
      setUpdateMessage("No new update is available.");
      return;
    }

    if (isAndroid() && updateDownloadUrl) {
      setDownloadProgress(0);
      setUpdateMessage("Downloading the Android update inside Bank Setu…");
      try {
        await downloadAndroidUpdate(updateDownloadUrl, (percent) => {
          setDownloadProgress(percent);
          setUpdateMessage(`Downloading Android update… ${percent}%`);
        });
        setDownloadProgress(100);
        setUpdateMessage("Download complete. Android installer opened; tap Install to finish.");
      } catch (error) {
        setDownloadProgress(null);
        setUpdateMessage(error instanceof Error ? error.message : "Android update download failed.");
      }
      return;
    }

    if (updateDownloadUrl) {
      window.open(updateDownloadUrl, "_blank", "noopener,noreferrer");
      return;
    }

    if ("serviceWorker" in navigator) {
      void navigator.serviceWorker.getRegistration().then(registration=>{
        if(registration?.waiting){navigator.serviceWorker.addEventListener("controllerchange",()=>window.location.reload(),{once:true});registration.waiting.postMessage("ACTIVATE_UPDATE");}
        else window.location.reload();
      });
    } else window.location.reload();
  };

  const maskedUrl = savedUrl

    ? `${savedUrl.slice(0, 34)}••••••••••••${savedUrl.slice(-8)}`

    : "";

  return (

    <div style={styles.wrapper}>

      <div style={styles.pageHeading}>

        <p style={styles.eyebrow}>

          BANK SETU SECURITY

        </p>

        <h1 style={styles.heading}>

          {isClientAdmin ? "Advanced Client Control" : "Advanced Administrator Control"}

        </h1>

      <p style={styles.subtitle}>

          Protected database and system connection settings

      </p>

      {isClientAdmin && <ClientGoogleSetup enabled placement="manage" connectionUnlocked={unlocked} />}

      </div>

      <section style={styles.securityCard}>

        <div style={styles.securityHeader}>

          <div>

            <p style={styles.sectionLabel}>

              {isClientAdmin ? "CLIENT SECURITY" : "ADMIN SECURITY"}

            </p>

            <h2 style={styles.cardTitle}>

              Protected Control

            </h2>

          </div>

          <span

            style={{

              ...styles.lockBadge,

              ...(unlocked

                ? styles.unlockedBadge

                : {}),

            }}

          >

            {unlocked

              ? "🔓 Unlocked"

              : "🔒 Locked"}

          </span>

        </div>

        <p style={styles.securityText}>
          API connection changes require the current {isClientAdmin ? "client" : "administrator"} password. The password is used only for verification and is not stored.
        </p>

        {!unlocked && (

          <button

            type="button"

            style={styles.unlockButton}

            onClick={() => { setAuthMode("unlock"); setPassword(""); setShowAuthBox(true); }}

          >

            {isClientAdmin ? "🔐 Verify Client" : "🔐 Verify Administrator"}

          </button>

        )}

        {unlocked && (

          <button

            type="button"

            style={styles.lockButton}

            onClick={() => { setAuthMode("lock"); setPassword(""); setShowAuthBox(true); }}

          >

            {isClientAdmin ? "🔒 Lock Client Control" : "🔒 Lock Administrator Control"}

          </button>

        )}

      </section>

      {showAuthBox && (

        <section style={styles.authCard}>

          <p style={styles.sectionLabel}>

            {isClientAdmin ? "CLIENT VERIFICATION" : "ADMIN VERIFICATION"}

          </p>

          <h2 style={styles.authTitle}>

            {isClientAdmin ? "Confirm Client Password" : "Confirm Administrator Password"}

          </h2>

          <p style={styles.authText}>

            Enter the password of the currently logged-in

            {isClientAdmin ? " client account." : " administrator account."}

          </p>

          <input

            type="password"

            value={password}

            placeholder={isClientAdmin ? "Current client password" : "Current admin password"}

            onChange={(e) =>

              setPassword(e.target.value)

            }

            style={styles.input}

            onKeyDown={(e) => {

              if (e.key === "Enter") {

                unlockAdminControl();

              }

            }}

          />

          <div style={styles.actions}>

            <button

              type="button"

              style={styles.verifyButton}

              onClick={unlockAdminControl}

              disabled={authLoading}

            >

              {authLoading

                ? "Verifying..."

                : authMode === "lock" ? "Verify & Lock" : "Verify & Unlock"}

            </button>

            <button

              type="button"

              style={styles.cancelButton}

              onClick={() => {

                setShowAuthBox(false);

                setPassword("");

              }}

            >

              Cancel

            </button>

          </div>

        </section>

      )}

      {allowConnectionSettings && <section style={styles.card}>
        <p style={styles.sectionLabel}>FIREBASE</p>
        <h2 style={styles.cardTitle}>Account &amp; access connection</h2>
        <p style={styles.securityText}>Firebase handles administrator sign-in and workspace permissions.</p>
        <div style={styles.savedBox}><span style={styles.savedLabel}>{auth.currentUser ? "CONNECTED" : "SIGN-IN REQUIRED"}</span><span style={styles.savedUrl}>{auth.app.options.projectId}</span></div>
      </section>}

      {isMasterOwner && (
        <OneClickGoogleConnect
          roleLabel="Master Admin"
          workspaceName="Master Workspace"
          locked={!unlocked}
        />
      )}

      {allowConnectionSettings && <section style={styles.card}>

        <div style={styles.cardHeader}>

          <div>

            <p style={styles.sectionLabel}>

              GOOGLE SHEET DATABASE

            </p>

            <h2 style={styles.cardTitle}>

              Apps Script Web App

            </h2>

          </div>

          <StatusBadge status={status} />

        </div>

        {isMasterOwner && <p style={styles.securityText}>
          Master Apps Script के existing project में updated code लगाकर उसी Web App deployment का नया version प्रकाशित करें।{" "}
          <a href={CLIENT_BRIDGE_DOWNLOAD_URL} download="BankSetu-Master-Code.gs" style={{ color: "var(--app-dark-text, #8de3c8)", fontWeight: 700 }}>Download updated Master Code.gs</a>
        </p>}

        {savedUrl && !unlocked && (

          <div style={styles.savedBox}>

            <span style={styles.savedLabel}>

              ACTIVE CONNECTION

            </span>

            <span style={styles.savedUrl}>

              {maskedUrl}

            </span>

          </div>

        )}

        {unlocked && (

          <>

            <label style={styles.label}>

              Apps Script Web App URL

            </label>

            <input

              type="url"

              value={apiUrl}

              placeholder="https://script.google.com/macros/s/.../exec"

              onChange={(e) =>

                setApiUrl(e.target.value)

              }

              style={styles.input}

            />

          </>

        )}

        {!savedUrl && !unlocked && (

          <div style={styles.noConnection}>

            No Google Sheet API connection saved.

          </div>

        )}

        {message && (

          <div

            style={{

              ...styles.message,

              ...(status === "error"

                ? styles.errorMessage

                : {}),

            }}

          >

            {message}

          </div>

        )}

        <div

          className="advanced-actions"

          style={styles.actions}

        >

          <button

            type="button"

            style={styles.testButton}

            onClick={testConnection}

          >

            {status === "testing"

              ? "Testing..."

              : "Test Connection"}

          </button>

          {unlocked && (

            <button

              type="button"

              style={styles.saveButton}

              onClick={saveConnection}

            >

              Save / Update Connection

            </button>

          )}

          {savedUrl && (

            <button

              type="button"

              style={styles.removeButton}

              onClick={requestRemove}

            >

              Remove Connection

            </button>

          )}

        </div>

        {removeMode && unlocked && (

          <div style={styles.dangerZone}>

            <p style={styles.dangerTitle}>

              ⚠ Dangerous Action

            </p>

            <p style={styles.dangerText}>

              Removing this connection will disable Google

              Sheet save, search and update functions.

            </p>

            <p style={styles.dangerText}>

              Type{" "}

              <strong>REMOVE API</strong>{" "}

              below to continue.

            </p>

            <input

              type="text"

              value={removeText}

              placeholder="Type REMOVE API"

              onChange={(e) =>

                setRemoveText(e.target.value)

              }

              style={styles.dangerInput}

            />

            <div style={styles.actions}>

              <button

                type="button"

                style={styles.finalRemoveButton}

                onClick={removeConnection}

              >

                Permanently Remove Connection

              </button>

              <button

                type="button"

                style={styles.cancelButton}

                onClick={() => {

                  setRemoveMode(false);

                  setRemoveText("");

                }}

              >

                Cancel

              </button>

            </div>

          </div>

        )}

      </section>}


      <section
      style={{
        ...styles.card,
        marginTop: "16px",
      }}
    >
      <div style={styles.cardHeader}>
        <div>
          <p style={styles.sectionLabel}>
            BANK SETU SOFTWARE
          </p>

          <h2 style={styles.cardTitle}>
            App / Software Update
          </h2>
        </div>

        <span
          style={
            updateAvailable
              ? styles.updateAvailableBadge
              : styles.statusNeutral
          }
        >
          {updateAvailable
            ? "NEW UPDATE"
            : "UP TO DATE"}
        </span>
      </div>

      <div style={styles.versionGrid}>
        <div style={styles.versionBox}>
          <span style={styles.savedLabel}>
            CURRENT VERSION
          </span>
          <strong style={styles.versionValue}>
            v{currentVersion}
          </strong>
        </div>

        <div style={styles.versionBox}>
          <span style={styles.savedLabel}>
            LATEST VERSION
          </span>
          <strong style={styles.versionValue}>
            v{latestVersion}
          </strong>
        </div>
      </div>

      <p style={styles.updateText}>
        {updateMessage}
      </p>

      {downloadProgress !== null && (
        <div style={{ margin: "14px 0", width: "100%" }}>
          <div style={{ height: "10px", borderRadius: "999px", background: "var(--app-dark-surface, rgba(255,255,255,0.10))", overflow: "hidden" }}>
            <div style={{ width: `${downloadProgress}%`, height: "100%", borderRadius: "999px", background: "linear-gradient(90deg,#35dec0,#29a8e8)", transition: "width .2s ease" }} />
          </div>
          <div style={{ marginTop: "6px", textAlign: "center", color: "var(--app-dark-text, #8eeede)", fontSize: "11px" }}>{downloadProgress}%</div>
        </div>
      )}

      {updateNotes && (
        <div style={styles.updateNotes}>
          {updateNotes}
        </div>
      )}

      <div
        className="advanced-actions"
        style={styles.actions}
      >
        <button
          type="button"
          style={styles.testButton}
          onClick={checkForUpdate}
          disabled={updateChecking}
        >
          {updateChecking
            ? "Checking..."
            : "Check for Update"}
        </button>

        {updateAvailable && (
          <button
            type="button"
            style={styles.saveButton}
            onClick={installUpdate}
          >
            Update Now
          </button>
        )}
      </div>

      <p style={styles.updateHint}>
        Web version: the latest deployed build is loaded after update.
        Future Windows/EXE or APK builds can use the same version
        manifest with an installer/download URL.
      </p>
    </section>

    <style>

        {`

          @media (max-width: 760px) {

            .advanced-actions {

              flex-direction: column !important;

            }

            .advanced-actions button {

              width: 100% !important;

            }

          }

        `}

      </style>

    </div>

  );

}

function StatusBadge({

  status,

}: {

  status:

    | "not-connected"

    | "testing"

    | "connected"

    | "error";

}) {

  let label = "Not Tested";

  let badgeStyle = styles.statusNeutral;

  if (status === "testing") {

    label = "Testing...";

    badgeStyle = styles.statusTesting;

  }

  if (status === "connected") {

    label = "Connected";

    badgeStyle = styles.statusConnected;

  }

  if (status === "error") {

    label = "Connection Error";

    badgeStyle = styles.statusError;

  }

  return (

    <span

      style={{

        ...styles.statusBadge,

        ...badgeStyle,

      }}

    >

      {label}

    </span>

  );

}

const styles: Record<string, CSSProperties> = {

  wrapper: {

    width: "100%",

    maxWidth: "1050px",

    margin: "0 auto",

  },

  pageHeading: {

    textAlign: "center",

    marginBottom: "22px",

  },

  eyebrow: {

    margin: 0,

    color: "var(--app-dark-text, #45dfc5)",

    fontSize: "8px",

    fontWeight: 800,

    letterSpacing: "1.8px",

  },

  heading: {

    margin: "6px 0",

    color: "var(--app-dark-text, #fff)",

    fontSize: "27px",

  },

  subtitle: {

    margin: 0,

    color: "var(--app-dark-text, #91a7b3)",

    fontSize: "10px",

  },

  securityCard: {

    padding: "20px",

    marginBottom: "16px",

    borderRadius: "18px",

    background:

      "linear-gradient(145deg,#0b2631,#0c313d)",

    border:

      "1px solid rgba(54,220,193,0.12)",

  },

  securityHeader: {

    display: "flex",

    justifyContent: "space-between",

    alignItems: "center",

    gap: "15px",

  },

  sectionLabel: {

    margin: 0,

    color: "var(--app-dark-text, #45dfc5)",

    fontSize: "8px",

    fontWeight: 800,

    letterSpacing: "1.4px",

  },

  cardTitle: {

    margin: "6px 0 0",

    color: "var(--app-dark-text, #fff)",

    fontSize: "19px",

  },

  securityText: {

    color: "var(--app-dark-text, #94a8b4)",

    fontSize: "9px",

    lineHeight: 1.6,

  },

  lockBadge: {

    padding: "7px 11px",

    borderRadius: "999px",

    color: "var(--app-dark-text, #f0b95d)",

    background:

      "rgba(240,185,93,0.08)",

    fontSize: "8px",

    fontWeight: 700,

  },

  unlockedBadge: {

    color: "var(--app-dark-text, #45dfc5)",

    background:

      "rgba(69,223,197,0.08)",

  },

  unlockButton: {

    height: "42px",

    padding: "0 16px",

    border: "none",

    borderRadius: "10px",

    background:

      "linear-gradient(90deg,#34dcbf,#2faade)",

    color: "var(--app-dark-text, #032229)",

    fontWeight: 800,

    cursor: "pointer",

  },

  lockButton: {

    height: "42px",

    padding: "0 16px",

    borderRadius: "10px",

    border:

      "1px solid rgba(255,255,255,0.08)",

    background:

      "var(--app-dark-surface, rgba(255,255,255,0.04))",

    color: "var(--app-dark-text, #d7e4e9)",

    cursor: "pointer",

  },

  authCard: {

    padding: "20px",

    marginBottom: "16px",

    borderRadius: "18px",

    background: "#092530",

    border:

      "1px solid rgba(255,255,255,0.06)",

  },

  authTitle: {

    margin: "6px 0",

    color: "var(--app-dark-text, #fff)",

    fontSize: "18px",

  },

  authText: {

    color: "var(--app-dark-text, #91a6b2)",

    fontSize: "9px",

  },

  card: {

    padding: "24px",

    borderRadius: "19px",

    background:

      "linear-gradient(145deg,#09232e,#0b2a36)",

    border:

      "1px solid rgba(255,255,255,0.06)",

  },

  cardHeader: {

    display: "flex",

    justifyContent: "space-between",

    alignItems: "center",

    gap: "15px",

    marginBottom: "18px",

  },

  label: {

    display: "block",

    marginBottom: "7px",

    color: "var(--app-dark-text, #dce7eb)",

    fontSize: "10px",

    fontWeight: 700,

  },

  input: {

    boxSizing: "border-box",

    width: "100%",

    height: "50px",

    padding: "0 14px",

    outline: "none",

    borderRadius: "11px",

    border:

      "1px solid rgba(255,255,255,0.08)",

    background: "#0a303c",

    color: "var(--app-dark-text, #fff)",

  },

  savedBox: {

    display: "flex",

    flexDirection: "column",

    gap: "5px",

    padding: "13px",

    borderRadius: "11px",

    background:

      "var(--app-dark-surface, rgba(255,255,255,0.035))",

  },

  savedLabel: {

    color: "var(--app-dark-text, #45dfc5)",

    fontSize: "7px",

    fontWeight: 800,

  },

  savedUrl: {

    color: "var(--app-dark-text, #a7bac4)",

    fontSize: "9px",

    wordBreak: "break-all",

  },

  noConnection: {

    padding: "15px",

    borderRadius: "11px",

    background:

      "var(--app-dark-surface, rgba(255,255,255,0.03))",

    color: "var(--app-dark-text, #8fa5b2)",

    fontSize: "9px",

  },

  actions: {

    display: "flex",

    gap: "10px",

    flexWrap: "wrap",

    marginTop: "16px",

  },

  verifyButton: {

    height: "43px",

    padding: "0 18px",

    border: "none",

    borderRadius: "10px",

    background:

      "linear-gradient(90deg,#34dcbf,#2faade)",

    color: "var(--app-dark-text, #032229)",

    fontWeight: 800,

    cursor: "pointer",

  },

  saveButton: {

    height: "43px",

    padding: "0 18px",

    border: "none",

    borderRadius: "10px",

    background:

      "linear-gradient(90deg,#34dcbf,#2faade)",

    color: "var(--app-dark-text, #032229)",

    fontWeight: 800,

    cursor: "pointer",

  },

  testButton: {

    height: "43px",

    padding: "0 18px",

    borderRadius: "10px",

    border:

      "1px solid rgba(55,220,195,0.18)",

    background:

      "rgba(55,220,195,0.06)",

    color: "var(--app-dark-text, #4be1c7)",

    cursor: "pointer",

    fontWeight: 700,

  },

  removeButton: {

    height: "43px",

    padding: "0 18px",

    borderRadius: "10px",

    border:

      "1px solid rgba(255,95,95,0.18)",

    background:

      "rgba(255,95,95,0.05)",

    color: "var(--app-dark-text, #ff9292)",

    cursor: "pointer",

    fontWeight: 700,

  },

  cancelButton: {

    height: "43px",

    padding: "0 18px",

    borderRadius: "10px",

    border:

      "1px solid rgba(255,255,255,0.08)",

    background:

      "var(--app-dark-surface, rgba(255,255,255,0.04))",

    color: "var(--app-dark-text, #c9d7de)",

    cursor: "pointer",

  },

  message: {

    marginTop: "14px",

    padding: "11px 13px",

    borderRadius: "10px",

    background:

      "rgba(55,220,195,0.07)",

    color: "var(--app-dark-text, #4be2c8)",

    fontSize: "9px",

  },

  errorMessage: {

    background:

      "rgba(255,90,90,0.07)",

    color: "var(--app-dark-text, #ff9a9a)",

  },

  dangerZone: {

    marginTop: "20px",

    padding: "17px",

    borderRadius: "13px",

    border:

      "1px solid rgba(255,80,80,0.17)",

    background:

      "rgba(255,70,70,0.045)",

  },

  dangerTitle: {

    margin: 0,

    color: "var(--app-dark-text, #ff8e8e)",

    fontWeight: 800,

  },

  dangerText: {

    color: "var(--app-dark-text, #b6a4a4)",

    fontSize: "9px",

  },

  dangerInput: {

    boxSizing: "border-box",

    width: "100%",

    height: "45px",

    padding: "0 13px",

    borderRadius: "10px",

    border:

      "1px solid rgba(255,90,90,0.18)",

    outline: "none",

    background: "#26191d",

    color: "var(--app-dark-text, #fff)",

  },

  finalRemoveButton: {

    height: "43px",

    padding: "0 18px",

    border: "none",

    borderRadius: "10px",

    background: "#c83f4c",

    color: "var(--app-dark-text, #fff)",

    fontWeight: 800,

    cursor: "pointer",

  },

  versionGrid: {
    display: "grid",
    gridTemplateColumns:
      "repeat(2, minmax(0, 1fr))",
    gap: "10px",
    marginBottom: "14px",
  },

  versionBox: {
    display: "flex",
    flexDirection: "column",
    gap: "6px",
    padding: "13px",
    borderRadius: "11px",
    background:
      "var(--app-dark-surface, rgba(255,255,255,0.035))",
  },

  versionValue: {
    color: "var(--app-dark-text, #ffffff)",
    fontSize: "16px",
  },

  updateText: {
    margin: "0",
    color: "var(--app-dark-text, #a7bac4)",
    fontSize: "10px",
    lineHeight: 1.6,
  },

  updateNotes: {
    marginTop: "12px",
    padding: "12px 13px",
    borderRadius: "10px",
    background:
      "rgba(69,223,197,0.055)",
    color: "var(--app-dark-text, #b9d9d3)",
    fontSize: "9px",
    lineHeight: 1.6,
  },

  updateHint: {
    margin: "14px 0 0",
    color: "var(--app-dark-text, #718c99)",
    fontSize: "8px",
    lineHeight: 1.6,
  },

  updateAvailableBadge: {
    padding: "7px 10px",
    borderRadius: "999px",
    fontSize: "8px",
    fontWeight: 800,
    background:
      "rgba(69,223,197,0.10)",
    color: "var(--app-dark-text, #45dfc5)",
  },

  statusBadge: {

    padding: "7px 10px",

    borderRadius: "999px",

    fontSize: "8px",

    fontWeight: 700,

  },

  statusNeutral: {

    background:

      "var(--app-dark-surface, rgba(255,255,255,0.04))",

    color: "var(--app-dark-text, #a9b9c1)",

  },

  statusTesting: {

    background:

      "rgba(239,186,86,0.08)",

    color: "var(--app-dark-text, #efba56)",

  },

  statusConnected: {

    background:

      "rgba(55,220,195,0.08)",

    color: "var(--app-dark-text, #45dfc5)",

  },

  statusError: {

    background:

      "rgba(255,100,100,0.07)",

    color: "var(--app-dark-text, #ff9090)",

  },

};

export default Settings;
