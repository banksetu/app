import { useEffect, useState } from "react";
import { loadGoogleIdentity, requestGoogleAuthCode, requestGoogleToken } from "./googleIdentity";

const DEFAULT_OAUTH_CLIENT_ID =
  "806744371163-c9ic7m0mjvsgfnn46bi6en1mgo68uh1s.apps.googleusercontent.com";

const DEFAULT_SCOPES =
  "openid email https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/drive.readonly https://www.googleapis.com/auth/spreadsheets";

export function isOneClickOAuthBridgeUrl(): boolean {
  const params = new URLSearchParams(window.location.search);
  return Boolean(
    (params.get("oneClickDesktopPort") && params.get("state")) ||
      params.get("oneClickAndroidState")
  );
}

export default function OneClickOAuthBridge() {
  const params = new URLSearchParams(window.location.search);
  const desktopPort = params.get("oneClickDesktopPort") || "";
  const desktopState = params.get("state") || "";
  const androidState = params.get("oneClickAndroidState") || "";
  const scope = params.get("scope") || DEFAULT_SCOPES;

  const [ready, setReady] = useState(Boolean(window.google?.accounts?.oauth2));
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [androidReturnUrl, setAndroidReturnUrl] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    void loadGoogleIdentity()
      .then(() => setReady(true))
      .catch(() => setError("Google Sign-In लोड नहीं हो सका। इंटरनेट जांचें।"));
  }, []);

  const startAuth = async () => {
    setBusy(true);
    setError("");
    try {
      if (!window.google?.accounts?.oauth2) {
        await loadGoogleIdentity();
        setReady(true);
      }
      let authCode = "";
      let accessToken = "";
      try {
        authCode = await requestGoogleAuthCode(DEFAULT_OAUTH_CLIENT_ID, scope);
      } catch {
        accessToken = await requestGoogleToken(
          DEFAULT_OAUTH_CLIENT_ID,
          "select_account consent",
          scope
        );
      }

      if (desktopPort && desktopState) {
        const portNum = Number(desktopPort);
        if (!Number.isInteger(portNum) || portNum < 1024 || portNum > 65535) {
          throw new Error("Invalid desktop callback port.");
        }
        const response = await fetch(`http://127.0.0.1:${portNum}/callback`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(
            authCode
              ? { state: desktopState, code: authCode }
              : { state: desktopState, access_token: accessToken }
          ),
        });
        if (!response.ok) throw new Error("डेस्कटॉप ऐप को टोकन नहीं भेजा जा सका।");
        setDone(true);
        setTimeout(() => window.close(), 600);
        return;
      }

      if (androidState) {
        const deepLink = authCode
          ? `banksetu://oauth-callback?code=${encodeURIComponent(
              authCode
            )}&state=${encodeURIComponent(androidState)}`
          : `banksetu://oauth-callback?access_token=${encodeURIComponent(
              accessToken
            )}&state=${encodeURIComponent(androidState)}`;
        setAndroidReturnUrl(deepLink);
        setDone(true);
        window.location.href = deepLink;
      }
    } catch (reason: unknown) {
      setError(
        reason instanceof Error ? reason.message : "Google ऑथेंटिकेशन असफल रहा।"
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      style={{
        minHeight: "100dvh",
        display: "grid",
        placeItems: "center",
        padding: 20,
        background: "linear-gradient(145deg, #06142b, #111d42 58%, #170c36)",
        color: "#eef7f7",
        fontFamily: "Inter, Arial, sans-serif",
      }}
    >
      <div
        style={{
          maxWidth: 440,
          width: "100%",
          padding: 24,
          borderRadius: 16,
          background: "rgba(8, 31, 40, 0.96)",
          border: "1px solid rgba(99, 226, 196, 0.45)",
          textAlign: "center",
        }}
      >
        <p style={{ margin: 0, fontSize: 12, fontWeight: 800, color: "#63e2c4" }}>
          BANK SETU · GOOGLE CONNECT
        </p>
        <h2 style={{ margin: "10px 0 8px", fontSize: 20 }}>
          {done ? "✅ कनेक्शन पूरा हो गया!" : "Google Drive & Sheet से जोड़ें"}
        </h2>
        <p style={{ fontSize: 13, color: "#c4d8dc", lineHeight: 1.6 }}>
          {done
            ? "टोकन आपके Bank Setu ऐप में भेज दिया गया है। अब आप इस ब्राउज़र टैब को बंद कर सकते हैं।"
            : "नीचे बटन दबाकर अपना Google अकाउंट चुनें और Allow करें। इसके बाद आप अपने आप Bank Setu ऐप में वापस आ जाएँगे।"}
        </p>
        {done && androidReturnUrl && (
          <a
            href={androidReturnUrl}
            style={{
              display: "inline-block",
              marginTop: 12,
              padding: "12px 20px",
              borderRadius: 10,
              background: "#63e2c4",
              color: "#06242a",
              fontWeight: 800,
              fontSize: 14,
              textDecoration: "none",
            }}
          >
            ✅ Bank Setu ऐप पर वापस जाएँ
          </a>
        )}
        {!done && (
          <button
            type="button"
            disabled={busy}
            onClick={() => void startAuth()}
            style={{
              marginTop: 12,
              padding: "12px 20px",
              borderRadius: 10,
              border: 0,
              background: "#63e2c4",
              color: "#06242a",
              fontWeight: 800,
              fontSize: 14,
              cursor: "pointer",
            }}
          >
            {busy
              ? "Google से जुड़ रहा है…"
              : ready
                ? "⚡ Continue with Google"
                : "⚡ Continue with Google"}
          </button>
        )}
        {error && (
          <p role="alert" style={{ marginTop: 14, color: "#ffaaaa", fontSize: 13 }}>
            {error}
          </p>
        )}
      </div>
    </div>
  );
}
