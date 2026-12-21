type GoogleTokenResult = { access_token?: string; error?: string; error_description?: string };
type GoogleCodeResult = { code?: string; error?: string; error_description?: string };
type GoogleTokenClient = { requestAccessToken: (options?: { prompt?: string }) => void };
type GoogleCodeClient = { requestCode: () => void };

declare global {
  interface Window {
    google?: {
      accounts?: {
        oauth2?: {
          initTokenClient: (options: {
            client_id: string;
            scope: string;
            callback: (result: GoogleTokenResult) => void;
            error_callback?: (error: { type?: string; message?: string }) => void;
          }) => GoogleTokenClient;
          initCodeClient?: (options: {
            client_id: string;
            scope: string;
            ux_mode?: "popup" | "redirect";
            access_type?: "offline" | "online";
            prompt?: string;
            callback: (result: GoogleCodeResult) => void;
            error_callback?: (error: { type?: string; message?: string }) => void;
          }) => GoogleCodeClient;
        };
      };
    };
  }
}

export async function loadGoogleIdentity(): Promise<void> {
  if (window.google?.accounts?.oauth2) return;
  await new Promise<void>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>('script[data-banksetu-google-identity="true"]');
    if (existing) {
      if (existing.dataset.banksetuLoaded === "true") {
        resolve();
        return;
      }
      existing.addEventListener("load", () => resolve(), { once: true });
      existing.addEventListener("error", () => reject(new Error("Google sign-in could not be loaded.")), { once: true });
      return;
    }
    const script = document.createElement("script");
    script.src = "https://accounts.google.com/gsi/client";
    script.async = true;
    script.defer = true;
    script.dataset.banksetuGoogleIdentity = "true";
    script.onload = () => {
      script.dataset.banksetuLoaded = "true";
      resolve();
    };
    script.onerror = () => reject(new Error("Google sign-in could not be loaded."));
    document.head.appendChild(script);
  });
}

export function requestGoogleToken(
  clientId: string,
  prompt = "select_account consent",
  scope = "openid email https://www.googleapis.com/auth/drive.file"
): Promise<string> {
  const oauth2 = window.google?.accounts?.oauth2;
  if (!oauth2) return Promise.reject(new Error("Google sign-in is still loading. Please try again."));
  return new Promise((resolve, reject) => {
    const tokenClient = oauth2.initTokenClient({
      client_id: clientId,
      scope,
      callback: (result) => {
        if (result.error || !result.access_token) {
          reject(new Error(result.error_description || result.error || "Google authorization was not completed."));
          return;
        }
        resolve(result.access_token);
      },
      error_callback: (error) => reject(new Error(error.message || "Google authorization was closed.")),
    });
    tokenClient.requestAccessToken({ prompt });
  });
}

export function requestGoogleAuthCode(
  clientId: string,
  scope = "openid email https://www.googleapis.com/auth/drive.file"
): Promise<string> {
  const oauth2 = window.google?.accounts?.oauth2;
  if (!oauth2?.initCodeClient) {
    return Promise.reject(new Error("Google authorization code flow is unavailable."));
  }
  return new Promise((resolve, reject) => {
    const codeClient = oauth2.initCodeClient!({
      client_id: clientId,
      scope,
      ux_mode: "popup",
      access_type: "offline",
      prompt: "consent",
      callback: (result) => {
        if (result.error || !result.code) {
          reject(new Error(result.error_description || result.error || "Google authorization was not completed."));
          return;
        }
        resolve(result.code);
      },
      error_callback: (error) => reject(new Error(error.message || "Google authorization was closed.")),
    });
    codeClient.requestCode();
  });
}
