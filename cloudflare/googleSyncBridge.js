// Cloudflare Worker Google OAuth Sync Bridge for 1-Click Client Admin setups.
// Mirrors Code.gs Sheet1 / Drive / SSA_CAMPAIGN protocol using per-tenant OAuth Refresh Tokens.

const SHEET_HEADERS = [
  "ENDROL ID", "ACCOUNT NO", "NAME", "C/O NAME", "STATUSTUS", "GENDER", "CONTACT",
  "A/C OPENING DATE", "ADDRESS", "NOMENIEE", "POST OFFICE", "PASS BOOK", "UIADI NO.",
  "dbt status", "PURPOSE OF ADVANCE", "FULL ADDRESS", "PIN CODE", "PAN", "AOF NO",
  "PHOTO URL", "PDF URL", "CREATED AT", "UPDATED AT", "UPDATED BY",
];

const SSA_TAB = "SSA_CAMPAIGN";
const SSA_HEADERS = [
  "ENTRY ID", "PERIOD", "DATE", "CUSTOMER RECORD ID", "CUSTOMER ID",
  "ACCOUNT NO", "NAME", "APY", "PMJJBY", "PMSBY",
  "CREATED AT", "UPDATED AT", "UPDATED BY", "REVISION", "OPERATION ID",
];

const tokenCache = new Map();

function cleanValue(value) {
  return value === null || value === undefined ? "" : String(value).trim();
}

function normalizeDigits(value) {
  return cleanValue(value).replace(/\D+/g, "");
}

function normalize(value) {
  return cleanValue(value).toLowerCase();
}

async function sha256Hex(text) {
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function rowToCustomer(row) {
  return {
    enrolId: cleanValue(row[0]),
    accountNo: cleanValue(row[1]),
    name: cleanValue(row[2]),
    coName: cleanValue(row[3]),
    status: cleanValue(row[4]),
    gender: cleanValue(row[5]),
    contact: cleanValue(row[6]),
    accountOpeningDate: cleanValue(row[7]),
    address: cleanValue(row[8]),
    nominee: cleanValue(row[9]),
    postOffice: cleanValue(row[10]),
    passbookStatus: cleanValue(row[11]),
    uidaiNo: normalizeDigits(row[12]),
    dbtStatus: cleanValue(row[13]),
    purposeOfAdvance: cleanValue(row[14]),
    fullAddress: cleanValue(row[15]),
    pinCode: cleanValue(row[16]),
    pan: cleanValue(row[17]).toUpperCase(),
    aofNo: cleanValue(row[18]),
    photoUrl: cleanValue(row[19]),
    pdfUrl: cleanValue(row[20]),
    createdAt: cleanValue(row[21]),
    updatedAt: cleanValue(row[22]),
    updatedBy: cleanValue(row[23]),
  };
}

function customerToRow(customer, createdAt, updatedAt, updatedBy) {
  return [
    cleanValue(customer.enrolId),
    cleanValue(customer.accountNo),
    cleanValue(customer.name),
    cleanValue(customer.coName),
    cleanValue(customer.status),
    cleanValue(customer.gender),
    cleanValue(customer.contact),
    cleanValue(customer.accountOpeningDate),
    cleanValue(customer.address),
    cleanValue(customer.nominee),
    cleanValue(customer.postOffice),
    cleanValue(customer.passbookStatus),
    normalizeDigits(customer.uidaiNo),
    cleanValue(customer.dbtStatus),
    cleanValue(customer.purposeOfAdvance),
    cleanValue(customer.fullAddress),
    cleanValue(customer.pinCode),
    cleanValue(customer.pan).toUpperCase(),
    cleanValue(customer.aofNo),
    cleanValue(customer.photoUrl),
    cleanValue(customer.pdfUrl),
    createdAt || new Date().toISOString(),
    updatedAt || new Date().toISOString(),
    cleanValue(updatedBy || customer.updatedBy),
  ];
}

async function syncCustomerObject(row, rowNumber) {
  const base = rowToCustomer(row);
  const revision = await sha256Hex(JSON.stringify(row.slice(0, 27)));
  return {
    ...base,
    recordId: cleanValue(row[24]) || `row-${rowNumber}`,
    revision,
    rowNumber,
  };
}

async function googleFetchJson(url, accessToken, init = {}) {
  const response = await fetch(url, {
    ...init,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      ...(init.body && typeof init.body === "string" ? { "Content-Type": "application/json" } : {}),
      ...init.headers,
    },
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(payload?.error?.message || `Google API request failed (${response.status}).`);
  }
  return payload;
}

export async function exchangeOAuthCode(env, code, redirectUri) {
  const clientId = String(env.BANKSETU_GOOGLE_OAUTH_CLIENT_ID || "").trim();
  const clientSecret = String(env.GOOGLE_OAUTH_CLIENT_SECRET || "").trim();
  if (!clientId || !clientSecret) {
    throw new Error("Google OAuth client credentials are not configured on the Worker.");
  }
  const body = new URLSearchParams({
    code: String(code || "").trim(),
    client_id: clientId,
    client_secret: clientSecret,
    redirect_uri: String(redirectUri || "postmessage").trim(),
    grant_type: "authorization_code",
  });
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.access_token) {
    throw new Error(data.error_description || data.error || "Google OAuth code exchange failed.");
  }
  return {
    accessToken: String(data.access_token),
    refreshToken: String(data.refresh_token || ""),
    expiresIn: Number(data.expires_in || 3600),
  };
}

export function oauthSecretPathForSettings(settingsPath) {
  const id = String(settingsPath || "").split("/").filter(Boolean).pop() || "";
  return id ? `/tenantOAuthSecrets/${id}` : "";
}

export async function getTenantOAuthAccessToken(env, settings, settingsPath, firestoreRequest, encodeFields, decodeFields) {
  const tenantKey = settingsPath;
  const cached = tokenCache.get(tenantKey);
  if (cached && Date.now() < cached.expiresAt - 60000) {
    return cached.token;
  }

  const secretPath = oauthSecretPathForSettings(settingsPath);
  let secretData = {};
  if (secretPath && decodeFields) {
    const secretDoc = await firestoreRequest(env, secretPath).catch((e) => (e.status === 404 ? null : Promise.reject(e)));
    if (secretDoc) secretData = decodeFields(secretDoc.fields || {});
  }

  const storedToken = secretData.googleAccessToken || settings.googleAccessToken;
  const storedExp = Number(secretData.googleAccessTokenExpiresAt || settings.googleAccessTokenExpiresAt || 0);
  if (storedToken && storedExp && Date.now() < storedExp - 60000) {
    const token = String(storedToken);
    tokenCache.set(tenantKey, { token, expiresAt: storedExp });
    return token;
  }

  const refreshToken = String(secretData.googleRefreshToken || settings.googleRefreshToken || "").trim();
  const clientId = String(env.BANKSETU_GOOGLE_OAUTH_CLIENT_ID || "").trim();
  const clientSecret = String(env.GOOGLE_OAUTH_CLIENT_SECRET || "").trim();
  if (!refreshToken || !clientId || !clientSecret) {
    throw new Error("Google OAuth connection expired or missing refresh token. Please reconnect via 1-Click Google Connect.");
  }

  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      refresh_token: refreshToken,
      client_id: clientId,
      client_secret: clientSecret,
      grant_type: "refresh_token",
    }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.access_token) {
    throw new Error(data.error_description || data.error || "Failed to refresh Google OAuth token.");
  }

  const token = String(data.access_token);
  const expiresAt = Date.now() + Number(data.expires_in || 3600) * 1000;
  tokenCache.set(tenantKey, { token, expiresAt });

  const targetPath = secretPath || settingsPath;
  await firestoreRequest(
    env,
    `${targetPath}?updateMask.fieldPaths=googleAccessToken&updateMask.fieldPaths=googleAccessTokenExpiresAt${secretPath ? "&updateMask.fieldPaths=googleRefreshToken" : ""}`,
    {
      method: "PATCH",
      body: JSON.stringify({
        fields: encodeFields({
          googleAccessToken: token,
          googleAccessTokenExpiresAt: expiresAt,
          ...(secretPath ? { googleRefreshToken: refreshToken } : {}),
        }),
      }),
    }
  ).catch(() => undefined);

  return token;
}

async function readSheetRows(spreadsheetId, range, accessToken) {
  const url = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}?valueRenderOption=FORMATTED_VALUE`;
  const data = await googleFetchJson(url, accessToken);
  return Array.isArray(data.values) ? data.values : [];
}

async function ensureSsaTab(spreadsheetId, accessToken) {
  const meta = await googleFetchJson(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}?fields=sheets.properties.title`,
    accessToken
  );
  const exists = (meta.sheets || []).some((s) => s?.properties?.title === SSA_TAB);
  if (!exists) {
    await googleFetchJson(
      `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}:batchUpdate`,
      accessToken,
      {
        method: "POST",
        body: JSON.stringify({
          requests: [{ addSheet: { properties: { title: SSA_TAB, gridProperties: { frozenRowCount: 1 } } } }],
        }),
      }
    );
    await googleFetchJson(
      `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(`${SSA_TAB}!A1:O1`)}?valueInputOption=RAW`,
      accessToken,
      { method: "PUT", body: JSON.stringify({ values: [SSA_HEADERS] }) }
    );
  }
}

async function uploadPhotoToDrive(folderId, filename, base64Data, accessToken) {
  const match = /^data:([^;]+);base64,(.+)$/i.exec(String(base64Data || "").trim());
  const mimeType = match ? match[1] : "image/jpeg";
  const rawBase64 = match ? match[2] : String(base64Data || "").trim();
  const binary = Uint8Array.from(atob(rawBase64), (c) => c.charCodeAt(0));

  const boundary = `banksetu_${crypto.randomUUID().replace(/-/g, "")}`;
  const metadataPart = JSON.stringify({ name: filename, parents: [folderId] });
  const enc = new TextEncoder();
  const head = enc.encode(
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadataPart}\r\n--${boundary}\r\nContent-Type: ${mimeType}\r\n\r\n`
  );
  const tail = enc.encode(`\r\n--${boundary}--`);
  const body = new Uint8Array(head.length + binary.length + tail.length);
  body.set(head, 0);
  body.set(binary, head.length);
  body.set(tail, head.length + binary.length);

  const response = await fetch(
    "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,webViewLink",
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": `multipart/related; boundary=${boundary}`,
      },
      body,
    }
  );
  const created = await response.json().catch(() => ({}));
  if (!response.ok || !created.id) {
    throw new Error(created?.error?.message || "Failed to upload photo to Google Drive.");
  }
  return {
    id: String(created.id),
    driveUrl: `https://drive.google.com/file/d/${created.id}/view`,
  };
}

function extractDriveFileId(url) {
  const m = /(?:\/d\/|[?&]id=)([A-Za-z0-9_-]{10,})/.exec(String(url || ""));
  return m ? m[1] : "";
}

async function fetchDriveImageDataUrl(fileId, accessToken) {
  if (!fileId) return "";
  const resp = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!resp.ok) return "";
  const contentType = resp.headers.get("content-type") || "image/jpeg";
  const buf = new Uint8Array(await resp.arrayBuffer());
  let bin = "";
  for (let i = 0; i < buf.length; i += 8192) {
    bin += String.fromCharCode(...buf.subarray(i, i + 8192));
  }
  return `data:${contentType};base64,${btoa(bin)}`;
}

export async function handleClientSyncBridge(request, env, helpers) {
  const { json, verifyActor, firestoreRequest, decodeFields, encodeFields } = helpers;

  if (request.method === "GET") {
    const url = new URL(request.url);
    const action = cleanValue(url.searchParams.get("action")) || "status";
    const pathTenant = url.pathname.startsWith("/client-sync-bridge/")
      ? decodeURIComponent(url.pathname.slice("/client-sync-bridge/".length)).trim()
      : "";
    const statusTenantId = cleanValue(pathTenant || url.searchParams.get("tenantId"));
    if (action === "status") {
      return json({
        success: true,
        protected: true,
        message: "Bank Setu API is running",
        tenantIsolationVersion: "v3",
        licenseEnforcementVersion: 2,
        syncProtectionVersion: 1,
        afsmVersion: 1,
        photoIndexVersion: 1,
        ssaCampaignVersion: 1,
        ...(statusTenantId ? { tenantId: statusTenantId } : {}),
        bridgeMode: "worker-oauth",
      });
    }
    return json({ success: false, message: "Protected API. Authentication required." }, 401);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return json({ success: false, message: "Invalid JSON payload." }, 400);
  }

  const headerToken = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "").trim();
  const idToken = cleanValue(headerToken || body.idToken);
  if (!idToken) {
    return json({ success: false, message: "Authentication required." }, 401);
  }

  const authRequest = new Request(request.url, {
    method: "POST",
    headers: { authorization: `Bearer ${idToken}` },
  });
  const actor = await verifyActor(authRequest, env);
  if (!actor || actor.error) {
    return json({ success: false, message: "Invalid or expired login." }, 401);
  }

  const role = cleanValue(actor.profile?.role).toLowerCase();
  const tenantId = cleanValue(actor.profile?.tenantId);
  const isMaster = ["master_owner", "admin", "master_admin"].includes(role);
  const settingsPath = isMaster
    ? `/appSettings/${encodeURIComponent(actor.uid)}`
    : tenantId
      ? `/tenantSettings/${encodeURIComponent(tenantId)}`
      : "";

  if (!settingsPath) {
    return json({ success: false, message: "Workspace configuration not found." }, 403);
  }

  const doc = await firestoreRequest(env, settingsPath).catch((e) => (e.status === 404 ? null : Promise.reject(e)));
  const settings = doc ? decodeFields(doc.fields || {}) : {};
  const spreadsheetId = cleanValue(settings.spreadsheetId);
  const photoFolderId = cleanValue(settings.photoFolderId);
  const connectionId = cleanValue(settings.connectionId || spreadsheetId);

  if (!spreadsheetId || !photoFolderId) {
    return json({ success: false, message: "Google Sheet or Drive Folder is not connected for this workspace." }, 409);
  }

  const accessToken = await getTenantOAuthAccessToken(env, settings, settingsPath, firestoreRequest, encodeFields, decodeFields);
  const action = cleanValue(body.action);

  if (action === "testTenantConnection") {
    await googleFetchJson(
      `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}?fields=spreadsheetId`,
      accessToken
    );
    return json({
      success: true,
      tenantId: tenantId || actor.uid,
      spreadsheetId,
      photoFolderId,
      ownerEmail: cleanValue(settings.googleEmail),
      bridgeMode: "worker-oauth",
    });
  }

  if (action === "getSyncProtection") {
    if (body.capabilitiesOnly === true) {
      return json({
        success: true,
        protectionVersion: 1,
        photoIndexVersion: 1,
        afsmVersion: 1,
        connectionId,
      });
    }
    const rows = await readSheetRows(spreadsheetId, "Sheet1!A2:AA", accessToken);
    const activeIds = [];
    const deletedIds = [];
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      if (!r.slice(0, 3).some((v) => cleanValue(v)) && !cleanValue(r[24])) continue;
      const rid = cleanValue(r[24]) || `row-${i + 2}`;
      if (cleanValue(r[26]) === "true") deletedIds.push(rid);
      else activeIds.push(rid);
    }
    const remoteRevision = await sha256Hex(JSON.stringify(rows));
    return json({
      success: true,
      protectionVersion: 1,
      connectionId,
      resetId: "",
      photoIndexVersion: 1,
      afsmVersion: 1,
      activeIds,
      deletedIds,
      remoteRevision,
      totalRows: rows.length,
    });
  }

  if (action === "getCustomerPage" || action === "getAllCustomers") {
    const rows = await readSheetRows(spreadsheetId, "Sheet1!A2:AA", accessToken);
    const size = Math.min(250, Math.max(1, Number(body.pageSize) || 250));
    const cursor = action === "getCustomerPage" ? Number(body.cursor || 0) : (Math.max(1, Number(body.page) || 1) - 1) * size;
    const slice = rows.slice(cursor, cursor + size);
    const customers = [];
    const deletedIds = [];
    for (let i = 0; i < slice.length; i++) {
      const r = slice[i];
      if (!r.slice(0, 3).some((v) => cleanValue(v)) && !cleanValue(r[24])) continue;
      if (cleanValue(r[26]) === "true") {
        deletedIds.push(cleanValue(r[24]) || `row-${cursor + i + 2}`);
      } else {
        customers.push(await syncCustomerObject(r, cursor + i + 2));
      }
    }
    const nextCursor = cursor + size;
    return json({
      success: true,
      customers,
      deletedIds,
      nextCursor,
      hasNextPage: nextCursor < rows.length,
      totalRows: rows.length,
    });
  }

  if (action === "getDashboardStats") {
    const rows = await readSheetRows(spreadsheetId, "Sheet1!A2:AA", accessToken);
    let totalCustomers = 0;
    let kycPending = 0;
    let passbookPending = 0;
    let inactiveAccounts = 0;
    for (const row of rows) {
      if (cleanValue(row[26]) === "true") continue;
      if (!row.slice(0, 3).some((v) => cleanValue(v))) continue;
      totalCustomers += 1;
      const acct = normalize(row[4]);
      const pb = normalize(row[11]);
      if (acct === "pending") kycPending += 1;
      if (!pb || pb === "pending") passbookPending += 1;
      if (acct === "inactive") inactiveAccounts += 1;
    }
    return json({ success: true, stats: { totalCustomers, kycPending, passbookPending, inactiveAccounts } });
  }

  if (action === "getPhotoPresence") {
    const q = `'${photoFolderId}' in parents and trashed = false`;
    const files = await googleFetchJson(
      `https://www.googleapis.com/drive/v3/files?${new URLSearchParams({
        q,
        fields: "files(id,name,modifiedTime)",
        pageSize: "1000",
      })}`,
      accessToken
    );
    const ids = new Set();
    const items = [];
    for (const f of files.files || []) {
      const name = String(f.name || "");
      const legacy = /^(.+)\.(?:jpg|jpeg|png|webp)$/i.exec(name);
      const uploaded = /^[a-f0-9-]{36}-(.+)-photo$/i.exec(name);
      const cid = legacy ? legacy[1] : uploaded ? uploaded[1] : "";
      if (cid) {
        ids.add(cid);
        items.push({ customerId: cid, fileId: f.id, modifiedTime: f.modifiedTime });
      }
    }
    return json({ success: true, connectionId, complete: true, customerIds: [...ids], items });
  }

  if (action === "getCustomerByRowNumber" || action === "searchCustomer") {
    const rows = await readSheetRows(spreadsheetId, "Sheet1!A2:AA", accessToken);
    let matches = [];
    for (let i = 0; i < rows.length; i++) {
      if (cleanValue(rows[i][26]) === "true") continue;
      const c = await syncCustomerObject(rows[i], i + 2);
      if (action === "getCustomerByRowNumber") {
        if (body.recordId ? c.recordId === String(body.recordId) : c.rowNumber === Number(body.rowNumber)) {
          matches.push(c);
        }
      } else {
        const q = normalize(body.query);
        if (q && ["enrolId", "accountNo", "name", "pan", "aofNo", "contact", "uidaiNo"].some((k) => normalize(c[k]).includes(q))) {
          matches.push(c);
        }
      }
    }
    if (!matches.length) return json({ success: false, message: "Customer not found." });
    const customer = matches[0];
    if (customer.photoUrl) {
      const preview = await fetchDriveImageDataUrl(extractDriveFileId(customer.photoUrl), accessToken);
      if (preview) customer.photoPreview = preview;
      else customer.photoNotFound = true;
    }
    return json({ success: true, customer, matches });
  }

  if (action === "syncCustomerOperation" || action === "saveCustomer" || action === "updateCustomer" || action === "deleteCustomer" || action === "markPassbookPrinted" || action === "markPassbookDelivered" || action === "markAfsmSent") {
    const op = body.operation || {
      action,
      recordId: body.recordId || crypto.randomUUID(),
      customer: body.customer || body,
      operationId: body.operationId || crypto.randomUUID(),
    };
    const rows = await readSheetRows(spreadsheetId, "Sheet1!A2:AA", accessToken);
    const targetRecordId = cleanValue(op.recordId);
    let rowIdx = rows.findIndex((r, idx) => (cleanValue(r[24]) || `row-${idx + 2}`) === targetRecordId);
    if (rowIdx < 0 && op.customer?.accountNo) {
      rowIdx = rows.findIndex((r) => cleanValue(r[1]) === cleanValue(op.customer.accountNo) && cleanValue(r[26]) !== "true");
    }

    const existingRow = rowIdx >= 0 ? rows[rowIdx] : null;
    const customer = { ...(existingRow ? rowToCustomer(existingRow) : {}), ...(op.customer || {}) };
    if (op.action === "markPassbookPrinted") customer.passbookStatus = "PRINTED";
    if (op.action === "markPassbookDelivered") customer.passbookStatus = "DELIVERED";

    if (op.photoBase64 && customer.enrolId) {
      const uploaded = await uploadPhotoToDrive(
        photoFolderId,
        `${targetRecordId || crypto.randomUUID()}-${customer.enrolId}-photo`,
        op.photoBase64,
        accessToken
      );
      customer.photoUrl = uploaded.driveUrl;
    }

    const now = new Date().toISOString();
    const createdAt = existingRow?.[21] || now;
    const baseRow = customerToRow(customer, createdAt, now, actor.email || actor.uid);
    const fullRow = [...baseRow, targetRecordId, JSON.stringify([op.operationId].filter(Boolean)), op.action === "deleteCustomer" ? "true" : ""];

    let rowNumber;
    if (rowIdx >= 0) {
      rowNumber = rowIdx + 2;
      await googleFetchJson(
        `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(`Sheet1!A${rowNumber}:AA${rowNumber}`)}?valueInputOption=RAW`,
        accessToken,
        { method: "PUT", body: JSON.stringify({ values: [fullRow] }) }
      );
    } else {
      rowNumber = rows.length + 2;
      await googleFetchJson(
        `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent("Sheet1!A:AA")}:append?valueInputOption=RAW`,
        accessToken,
        { method: "POST", body: JSON.stringify({ values: [fullRow] }) }
      );
    }

    const saved = await syncCustomerObject(fullRow, rowNumber);
    return json({
      success: true,
      rowNumber,
      revision: saved.revision,
      deleted: op.action === "deleteCustomer",
      rowDeleted: op.action === "deleteCustomer",
      driveDeleted: op.action === "deleteCustomer",
      customer: saved,
    });
  }

  if (action === "getSsaCampaignEntries") {
    await ensureSsaTab(spreadsheetId, accessToken);
    const rows = await readSheetRows(spreadsheetId, `${SSA_TAB}!A2:O`, accessToken);
    const entries = rows
      .filter((r) => cleanValue(r[0]))
      .map((r) => ({
        entryId: cleanValue(r[0]),
        period: cleanValue(r[1]),
        entryDate: cleanValue(r[2]),
        customerRecordId: cleanValue(r[3]),
        customerId: cleanValue(r[4]),
        accountNo: cleanValue(r[5]),
        customerName: cleanValue(r[6]),
        apy: cleanValue(r[7]) === "YES",
        pmjjby: cleanValue(r[8]) === "YES",
        pmsby: cleanValue(r[9]) === "YES",
        cancelled: cleanValue(r[7]) === "CANCELLED",
        createdAt: cleanValue(r[10]),
        updatedAt: cleanValue(r[11]),
        updatedBy: cleanValue(r[12]),
        revision: Number(r[13]) || 1,
        operationId: cleanValue(r[14]),
      }));
    return json({ success: true, entries, sheetName: SSA_TAB, hasMore: false });
  }

  if (action === "syncSsaCampaignEntry") {
    await ensureSsaTab(spreadsheetId, accessToken);
    const op = body.operation || {};
    const entry = op.entry || {};
    const rows = await readSheetRows(spreadsheetId, `${SSA_TAB}!A2:O`, accessToken);
    const idx = rows.findIndex((r) => cleanValue(r[0]) === cleanValue(entry.entryId));
    const current = idx >= 0 ? rows[idx] : null;
    const now = new Date().toISOString();
    const createdAt = current?.[10] || now;
    const revision = current ? (Number(current[13]) || 0) + 1 : 1;
    const allCancelled = op.mode === "update" && !entry.apy && !entry.pmjjby && !entry.pmsby;
    const row = [
      cleanValue(entry.entryId),
      cleanValue(entry.period),
      cleanValue(entry.entryDate),
      cleanValue(entry.customerRecordId),
      cleanValue(entry.customerId),
      cleanValue(entry.accountNo),
      cleanValue(entry.customerName),
      allCancelled ? "CANCELLED" : entry.apy ? "YES" : "NO",
      allCancelled ? "CANCELLED" : entry.pmjjby ? "YES" : "NO",
      allCancelled ? "CANCELLED" : entry.pmsby ? "YES" : "NO",
      createdAt,
      now,
      cleanValue(actor.email || actor.uid),
      String(revision),
      cleanValue(op.operationId),
    ];
    if (current) {
      const rowNum = idx + 2;
      await googleFetchJson(
        `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(`${SSA_TAB}!A${rowNum}:O${rowNum}`)}?valueInputOption=RAW`,
        accessToken,
        { method: "PUT", body: JSON.stringify({ values: [row] }) }
      );
    } else {
      await googleFetchJson(
        `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(`${SSA_TAB}!A:O`)}:append?valueInputOption=RAW`,
        accessToken,
        { method: "POST", body: JSON.stringify({ values: [row] }) }
      );
    }
    return json({ success: true, entry: { ...entry, cancelled: allCancelled, revision, updatedAt: now }, sheetName: SSA_TAB });
  }

  if (action === "uploadBankFormatSample") {
    const fileName = cleanValue(body.fileName) || "BankSetuSample.pdf";
    const dataUrl = String(body.dataUrl || "").trim();
    const match = /^data:([^;]+);base64,(.+)$/i.exec(dataUrl);
    if (!match) {
      return json({ success: false, message: "Invalid sample file payload." }, 400);
    }
    const mimeType = match[1].toLowerCase();
    const uploaded = await uploadPhotoToDrive(
      photoFolderId,
      `Bank Setu sample - ${fileName}`,
      dataUrl,
      accessToken
    );
    return json({ success: true, fileId: uploaded.id, fileName, mimeType });
  }

  if (action === "getBankFormatPreview") {
    const formatType = cleanValue(body.formatType);
    const sample = settings.bankFormats?.[formatType];
    const fileId = cleanValue(sample?.fileId);
    if (!fileId) {
      return json({ success: false, message: "No sample uploaded for this bank format yet." }, 404);
    }
    const dataUrl = await fetchDriveImageDataUrl(fileId, accessToken);
    const match = /^data:([^;]+);base64,(.+)$/i.exec(dataUrl);
    if (!match) {
      return json({ success: false, message: "Unable to read sample preview from Google Drive." }, 502);
    }
    return json({ success: true, mimeType: match[1], data: match[2] });
  }

  if (action === "getRecentActivities") {
    return json({ success: true, activities: [] });
  }

  return json({ success: false, message: `Unsupported sync action: ${action}` }, 400);
}
