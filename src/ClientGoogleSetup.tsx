// Client Google setup & onboarding (automatically hides Option B once 1-Click OAuth succeeds).
import OneClickGoogleConnect from "./OneClickGoogleConnect";
import OptionBConnection from "./OptionBConnection";
import { useEffect, useState } from "react";
import { auth } from "./firebase";
import { callBankSetuWorker } from "./workerApi";
import { setTenantApiUrl, setTenantWorkspaceReady } from "./tenantApi";
import { loadGoogleIdentity, requestGoogleToken } from "./googleIdentity";
import type { FormEvent } from "react";

type SetupConfig = {
  connectionMode: string;
  oauthClientId: string;
  apiUrl: string;
  executorEmail: string;
  tenantId: string;
  bankName: string;
  spreadsheetId: string;
  photoFolderId: string;
  googleEmail: string;
  dataApiReady: boolean;
  hasWorkspace: boolean;
  workspaceStatus: string;
  bankInfo: BankRegistration;
};

type BankRegistration = {
  bankName: string;
  passbookBank: string;
  branchName: string;
  cspCode: string;
  operatorName: string;
  address: string;
  mobile: string;
};

const EMPTY_REGISTRATION: BankRegistration = {
  bankName: "", passbookBank: "", branchName: "", cspCode: "", operatorName: "", address: "", mobile: "",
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
  const payload = await response.json().catch(() => ({})) as T & { error?: { message?: string } };
  if (!response.ok) throw new Error(payload.error?.message || `Google API request failed (${response.status}).`);
  return payload;
}

export default function ClientGoogleSetup({ enabled, placement = "onboarding", connectionUnlocked = true }: { enabled: boolean; placement?: "onboarding" | "manage"; connectionUnlocked?: boolean }) {
  const [config, setConfig] = useState<SetupConfig | null>(null);
  const [loading, setLoading] = useState(true);
  const [connecting, setConnecting] = useState(false);
  const [googleReady, setGoogleReady] = useState(Boolean(window.google?.accounts?.oauth2));
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [registration, setRegistration] = useState<BankRegistration>(EMPTY_REGISTRATION);
  const [registrationSaved, setRegistrationSaved] = useState(false);
  const [savingRegistration, setSavingRegistration] = useState(false);
  const [workspaceStatus, setWorkspaceStatus] = useState("active");
  const [shareConsent, setShareConsent] = useState(false);
  const [wizardStep,setWizardStep]=useState(0);
  const [detailsPreview,setDetailsPreview]=useState(false);
  const [completedThisSession,setCompletedThisSession]=useState(false);

  useEffect(() => {
    if (!enabled) return;
    let active = true;
    // Preload GIS before the click so the OAuth popup remains tied to the
    // browser's user gesture instead of being blocked after an async script load.
    callBankSetuWorker<SetupConfig>("/get-google-setup", {}).then((loaded) => {
      if (!active) return;
      if (loaded.hasWorkspace && loaded.connectionMode !== "option-b") {
        void loadGoogleIdentity().then(()=>{if(active)setGoogleReady(true);}).catch(()=>{if(active)setError("Legacy Google sign-in could not be loaded.");});
      }
      setConfig(loaded);
      setWorkspaceStatus(loaded.workspaceStatus || "active");
      const details = { ...EMPTY_REGISTRATION, ...(loaded.bankInfo || {}), bankName: loaded.bankName || "" };
      if(!details.operatorName)details.operatorName=auth.currentUser?.displayName||'';
      setRegistration(details);
      const saved=Boolean(details.bankName&&details.passbookBank&&details.branchName&&loaded.bankInfo?.operatorName);
      setWizardStep(saved?2:0);
      setRegistrationSaved(saved);
    }).catch((reason: unknown) => {
      if (active) setError(reason instanceof Error ? reason.message : "Unable to load Google setup.");
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, [enabled]);

  if (!enabled || loading) return null;
  if (placement === "onboarding" && config?.hasWorkspace && registrationSaved && config.dataApiReady && !completedThisSession) return null;
  if (placement === "manage" && !connectionUnlocked) return <div style={{border:"1px solid #37646c",borderRadius:10,padding:16,marginTop:16,background:"rgba(4,24,32,.72)"}}>
    <h3 style={{color:"var(--app-dark-text, #eef7f7)",marginTop:0}}>Google Sheet / Drive connection 🔒</h3>
    <p style={{lineHeight:1.6,marginBottom:0}}>यह connection सुरक्षित रूप से locked है। मौजूदा Sheet, Drive folder और bridge settings बदलने या restore करने के लिए ऊपर <strong>Verify Client</strong> करके unlock करें।</p>
    {config?.googleEmail && <p style={{fontSize:13,opacity:.85}}>Connected Google account: {config.googleEmail}</p>}
  </div>;

  const saveRegistration = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSavingRegistration(true);
    setError("");
    try {
      await callBankSetuWorker("/save-client-registration", {
        bankName: registration.bankName,
        passbookBank: registration.passbookBank,
        branchName: registration.branchName,
        cspCode: registration.cspCode,
        operatorName: registration.operatorName,
        address: registration.address, mobile: registration.mobile,
      });
      setRegistrationSaved(true);setWizardStep(2);
      setConfig((current) => current ? { ...current, bankName: registration.bankName, bankInfo: registration } : current);
      setSuccess("Bank details saved. Next, share your Sheet and folder and use Test & Connect.");
    } catch (reason: unknown) {
      setError(reason instanceof Error ? reason.message : "Bank details could not be saved.");
    } finally {
      setSavingRegistration(false);
    }
  };

  const connect = async () => {
    setConnecting(true);
    setError("");
    setSuccess("");
    let accessToken = "";
    let folderId = "";
    let spreadsheetId = "";
    let createdResources = false;
    try {
      if (!config?.oauthClientId || !config.executorEmail || !config.apiUrl || !config.tenantId) {
        throw new Error("Bank Setu setup is incomplete. Please contact the Master Admin.");
      }
      if (!registrationSaved) throw new Error("Save your bank details before connecting Google Drive.");
      if (!googleReady || !window.google?.accounts?.oauth2) throw new Error("Google sign-in is still loading. Please try again.");
      accessToken = await requestGoogleToken(config.oauthClientId);
      const profile = await googleApi<{ email?: string }>("https://www.googleapis.com/oauth2/v2/userinfo", accessToken);
      if (!profile.email) throw new Error("Google did not return the connected account email.");

      if (config.hasWorkspace && config.spreadsheetId && config.photoFolderId) {
        // Reconnect the existing isolated workspace; never create duplicates.
        folderId = config.photoFolderId;
        spreadsheetId = config.spreadsheetId;
      } else {
        const folder = await googleApi<{ id?: string }>("https://www.googleapis.com/drive/v3/files?fields=id", accessToken, {
          method: "POST",
          body: JSON.stringify({ name: `Bank Setu - ${config.bankName || "Client Workspace"}`, mimeType: "application/vnd.google-apps.folder" }),
        });
        folderId = String(folder.id || "");
        if (!folderId) throw new Error("Google Drive did not create the workspace folder.");
        createdResources = true;

        const sheet = await googleApi<{ spreadsheetId?: string }>("https://sheets.googleapis.com/v4/spreadsheets?fields=spreadsheetId", accessToken, {
          method: "POST",
          body: JSON.stringify({
            properties: { title: `Bank Setu - ${config.bankName || "Client Workspace"}` },
            sheets: [{ properties: { title: "Sheet1", gridProperties: { frozenRowCount: 1 } } }],
          }),
        });
        spreadsheetId = String(sheet.spreadsheetId || "");
        if (!spreadsheetId) throw new Error("Google Sheets did not create the workspace spreadsheet.");

        const fileInfo = await googleApi<{ parents?: string[] }>(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(spreadsheetId)}?fields=parents`, accessToken);
        const query = new URLSearchParams({ addParents: folderId, fields: "id,parents" });
        if (fileInfo.parents?.length) query.set("removeParents", fileInfo.parents.join(","));
        await googleApi(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(spreadsheetId)}?${query}`, accessToken, { method: "PATCH" });

        // Give the Apps Script deployment account access only to this workspace folder.
        await googleApi(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(folderId)}/permissions?sendNotificationEmail=false`, accessToken, {
          method: "POST",
          body: JSON.stringify({ type: "user", role: "writer", emailAddress: config.executorEmail }),
        });
      }

      const currentUser = auth.currentUser;
      if (!currentUser) throw new Error("Bank Setu login expired. Sign in again and retry setup.");
      await callBankSetuWorker("/configure-tenant-data", { tenantId: config.tenantId, spreadsheetId, photoFolderId: folderId, googleEmail: profile.email, accessToken });
      const readiness = await callBankSetuWorker<SetupConfig>("/get-google-setup", {});
      const ready = readiness.dataApiReady === true && Boolean(readiness.spreadsheetId && readiness.photoFolderId);
      setConfig({ ...readiness, hasWorkspace: true, spreadsheetId, photoFolderId: folderId, googleEmail: profile.email });
      setTenantWorkspaceReady(ready);
      if (ready) {
        setTenantApiUrl(config.apiUrl);
        setSuccess("Your Google Drive workspace is ready. The Bank Setu app received access only to this workspace folder.");
      } else {
        setSuccess("Google Drive and your private Sheet are connected. Customer data stays locked until the isolated Apps Script version is deployed.");
      }
    } catch (reason: unknown) {
      // Best effort cleanup avoids leaving half-created workspaces if setup fails.
      if (accessToken && createdResources) {
        for (const fileId of [spreadsheetId, folderId].filter(Boolean)) {
          await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}`, {
            method: "DELETE",
            headers: { Authorization: `Bearer ${accessToken}` },
          }).catch(() => undefined);
        }
      }
      setError(reason instanceof Error ? reason.message : "Google Drive setup failed. Please try again.");
    } finally {
      setConnecting(false);
    }
  };

  const finishSetup=async()=>{
    const verified=await callBankSetuWorker<SetupConfig>('/get-google-setup',{});
    if(!verified.hasWorkspace||!verified.dataApiReady||verified.workspaceStatus!=='active')throw new Error('Workspace verification is incomplete. Retry Test & Connect.');
    setConfig(verified);setCompletedThisSession(true);setWizardStep(3);
  };
  return (
    <section style={cardStyle}>
      <p style={{ margin: 0, color: "var(--app-dark-text, #63e2c4)", fontSize: 12, fontWeight: 800, letterSpacing: 1 }}>{placement === "manage" ? "CLIENT WORKSPACE SETTINGS" : "FIRST-TIME CLIENT REGISTRATION"}</p>
      <h2 style={{ margin: "8px 0", fontSize: 20, color: "var(--app-dark-text, #eef7f7)" }}>{placement === "manage" ? "Bank and Google workspace" : "Set up your bank workspace"}</h2>
      <p style={copyStyle}>Save your bank and branch details, then connect your own Sheet and Drive folder below. Existing Google connections remain available.</p>
      {placement==='onboarding'&&<>{wizardStep>0&&wizardStep<3&&<button type="button" style={buttonStyle} disabled={savingRegistration||connecting} onClick={()=>setWizardStep(wizardStep-1)}>Back</button>}<h3 style={{color:"var(--app-dark-text, #eef7f7)"}}>Welcome to Bank Setu · Step {wizardStep+1} of 4</h3><nav aria-label="Registration progress" style={{display:'flex',gap:10,flexWrap:'wrap'}}>{['Your Details','Bank Info','Google Setup','Complete'].map((label,index)=><span key={label} aria-current={wizardStep===index?'step':undefined} style={{padding:'9px 14px',borderRadius:9,background:wizardStep===index?'#6862e4':'#173b47',color:"var(--app-dark-text, #fff)"}}>{index+1}. {label}</span>)}</nav></>}
      {placement==='onboarding'&&wizardStep===0&&<form style={registrationForm} onSubmit={event=>{event.preventDefault();setDetailsPreview(true);}}><label style={registrationLabel}>Full Name<input required maxLength={120} style={registrationInput} value={registration.operatorName} onChange={event=>setRegistration({...registration,operatorName:event.target.value})}/></label><label style={registrationLabel}>Email Address<input readOnly style={registrationInput} value={auth.currentUser?.email||''}/></label><label style={registrationLabel}>Mobile Number (optional)<input type="tel" maxLength={20} pattern="[+0-9 ()-]{7,20}" style={registrationInput} value={registration.mobile} onChange={event=>setRegistration({...registration,mobile:event.target.value})}/></label><button type="submit" style={buttonStyle}>Next — Preview</button>{detailsPreview&&<div style={{gridColumn:'1 / -1'}}><h4>Review Your Details</h4><p>{registration.operatorName} · {auth.currentUser?.email} · {registration.mobile||'Mobile not supplied'}</p><button type="button" style={buttonStyle} onClick={()=>{setDetailsPreview(false);setWizardStep(1);}}>Confirm &amp; Continue to Bank Info</button></div>}</form>}
      {(placement==='manage'||wizardStep===2)&&<>
        <OneClickGoogleConnect
          roleLabel="Client Admin"
          workspaceName={registration.bankName || config?.bankName}
          oauthClientId={config?.oauthClientId}
          initialState={{
            connected: Boolean(config?.spreadsheetId && config?.photoFolderId),
            googleEmail: config?.googleEmail || "",
            spreadsheetId: config?.spreadsheetId || "",
            photoFolderId: config?.photoFolderId || "",
          }}
          disabled={!registrationSaved || workspaceStatus !== "active"}
          onConnected={async (state) => {
            setConfig((current) => current ? { ...current, hasWorkspace: true, connectionMode: "one-click-oauth", spreadsheetId: state.spreadsheetId, photoFolderId: state.photoFolderId, googleEmail: state.googleEmail } : current);
            if (placement === "onboarding") {
              try { await finishSetup(); } catch { /* Local preview or pending worker sync */ }
            }
          }}
          onDisconnected={() => {
            setConfig((current) => current ? { ...current, hasWorkspace: false, connectionMode: "", spreadsheetId: "", photoFolderId: "", googleEmail: "" } : current);
          }}
        />
        {!(config?.spreadsheetId && config?.photoFolderId && config?.connectionMode === "one-click-oauth") && (
          <OptionBConnection
            tenantId={config?.tenantId || ""}
            disabled={!registrationSaved || workspaceStatus !== "active"}
            initialSpreadsheetId={config?.spreadsheetId}
            initialPhotoFolderId={config?.photoFolderId}
            initialBridgeUrl={config?.apiUrl}
            onConnected={placement==='onboarding'?finishSetup:undefined}
          />
        )}
      </>}
      {placement==='onboarding'&&wizardStep===3&&<div role="status"><h3>Registration Complete</h3><p>Your own Sheet, Drive folder and Apps Script bridge are verified for this tenant.</p><button type="button" style={buttonStyle} onClick={()=>window.location.reload()}>Open My Workspace</button></div>}
      {(placement === "manage" || wizardStep===1) && <form onSubmit={(event) => void saveRegistration(event)} style={registrationForm}>
        <label style={registrationLabel}>Bank / CSP name<input required maxLength={120} style={registrationInput} value={registration.bankName} onChange={(event) => setRegistration((current) => ({ ...current, bankName: event.target.value }))} /></label>
        <label style={registrationLabel}>Bank for Passbook format<input required maxLength={120} style={registrationInput} value={registration.passbookBank} onChange={(event) => setRegistration((current) => ({ ...current, passbookBank: event.target.value }))} /></label>
        <label style={registrationLabel}>Branch name<input required maxLength={120} style={registrationInput} value={registration.branchName} onChange={(event) => setRegistration((current) => ({ ...current, branchName: event.target.value }))} /></label>
        <label style={registrationLabel}>CSP code (optional)<input maxLength={80} style={registrationInput} value={registration.cspCode} onChange={(event) => setRegistration((current) => ({ ...current, cspCode: event.target.value }))} /></label>
        <label style={registrationLabel}>Operator name<input required maxLength={120} style={registrationInput} value={registration.operatorName} onChange={(event) => setRegistration((current) => ({ ...current, operatorName: event.target.value }))} /></label>
        <label style={{ ...registrationLabel, gridColumn: "1 / -1" }}>Branch / CSP address<textarea maxLength={500} style={{ ...registrationInput, minHeight: 70 }} value={registration.address} onChange={(event) => setRegistration((current) => ({ ...current, address: event.target.value }))} /></label>
        <button type="submit" style={buttonStyle} disabled={savingRegistration || workspaceStatus !== "active"}>{savingRegistration ? "Saving bank details…" : placement==="onboarding"?"Save Bank Info & Continue":"Save bank details"}</button>
      </form>}
      {registrationSaved && placement === "onboarding" && <p style={{ ...copyStyle, color: "var(--app-dark-text, #8de3c8)" }}>Bank details saved for {registration.bankName}. Next step: connect your own Sheet and Drive folder.</p>}
      {config?.hasWorkspace && <p style={{ ...copyStyle, color: "var(--app-dark-text, #8de3c8)" }}>Connected Google account: {config.googleEmail || "Workspace connected"}. Reconnect uses this same Drive folder and Sheet.</p>}
      {config?.hasWorkspace && config.connectionMode !== "option-b" && registrationSaved && placement === "manage" && <label style={{ ...copyStyle, display: "flex", gap: 10, alignItems: "flex-start", margin: "12px 0", padding: 12, borderRadius: 9, background: "rgba(99,226,196,.08)" }}>
        <input type="checkbox" checked={shareConsent} onChange={(event) => setShareConsent(event.target.checked)} style={{ marginTop: 4 }} />
        <span>I understand that this workspace folder is shared with <strong>{config?.executorEmail || "the Bank Setu Apps Script account"}</strong> with writer access to save and sync my workspace data. I can remove this access in Google Drive, which will stop Bank Setu sync.</span>
      </label>}
      {config?.hasWorkspace && config.connectionMode !== "option-b" && placement === "manage" && <button type="button" style={buttonStyle} onClick={() => void connect()} disabled={connecting || !googleReady || !config?.oauthClientId || !registrationSaved || !shareConsent || workspaceStatus !== "active"}>
        {connecting ? "Connecting Google workspace…" : !googleReady ? "Loading Google sign-in…" : config?.hasWorkspace ? "Reconnect existing Google workspace" : "Connect Google and create my workspace"}
      </button>}
      {workspaceStatus !== "active" && <p role="alert" style={errorStyle}>This workspace is {workspaceStatus}. Ask the Master Admin to restore it before connecting Google or entering customer data.</p>}
      {config?.hasWorkspace && !config.dataApiReady && <p role="status" style={copyStyle}>Your private Google workspace is connected. Customer data stays locked until its tenant-isolated data API is deployed.</p>}
      {config?.hasWorkspace && config.dataApiReady && <p style={copyStyle}>Your Google workspace is connected. Save the bank details above to complete registration.</p>}
      {config?.hasWorkspace && config.connectionMode !== "option-b" && !config?.oauthClientId && <p style={errorStyle}>Google sign-in configuration is missing. Contact the Master Admin.</p>}
      {error && <p role="alert" style={errorStyle}>{error}</p>}
      {success && <p role="status" style={{ ...copyStyle, color: "var(--app-dark-text, #8de3c8)" }}>{success}{config?.dataApiReady && <><br /><button type="button" style={{ ...buttonStyle, marginTop: 10 }} onClick={() => window.location.reload()}>Open my workspace</button></>}</p>}
    </section>
  );
}

const cardStyle = {
  margin: "14px 0", padding: 18, borderRadius: 14,
  border: "1px solid rgba(99,226,196,.35)", background: "rgba(8,31,40,.96)", color: "var(--app-dark-text, #eef7f7)",
};
const copyStyle = { color: "var(--app-dark-text, #b8c9cd)", fontSize: 13, lineHeight: 1.55 };
const buttonStyle = {
  padding: "10px 15px", border: 0, borderRadius: 9, color: "var(--app-dark-text, #06242a)",
  background: "#63e2c4", fontWeight: 700, cursor: "pointer",
};
const errorStyle = { color: "var(--app-dark-text, #ffaaaa)", fontSize: 13, lineHeight: 1.5 };
const registrationForm = { display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(220px,1fr))", gap: 12, margin: "18px 0" };
const registrationLabel = { display: "grid", gap: 6, color: "var(--app-dark-text, #d8e8ea)", fontSize: 12, fontWeight: 700 };
const registrationInput = { width: "100%", minHeight: 40, padding: "9px 10px", border: "1px solid rgba(160,190,200,.32)", borderRadius: 8, background: "#0b2630", color: "var(--app-dark-text, #f2fbfc)", font: "inherit" };
