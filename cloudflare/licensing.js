// Tenant licensing rules. No customer records or local storage are touched here.
const DAY = 86_400_000;
export const DEFAULT_FLAGS = Object.freeze({ uiEnabled: false, newClientRequired: true, existingClientEnforcement: false, verificationEnforcement: false });
export const DEFAULT_PRICING = Object.freeze({ annualPaise: 0, lifetimePaise: 0, annualAvailable: false, lifetimeAvailable: false, upgradeCreditEnabled: false, maxCreditPaise: 0, graceDays: 7, paymentInstructions: "Contact the Master Admin for payment details." });
export const DEFAULT_PAYMENT_DETAILS = Object.freeze({accountHolder:"",bankName:"",accountNumber:"",ifsc:"",upiId:""});
export function validatePaymentDetails(input) {
  if(!input || typeof input!=="object")throw new Error("Enter valid payment account details.");
  const details=Object.fromEntries(Object.keys(DEFAULT_PAYMENT_DETAILS).map(key=>[key,String(input[key]??"").trim()]));
  if(details.accountHolder.length>100||details.bankName.length>100||details.accountNumber.length>34||details.ifsc.length>11||details.upiId.length>100||
    (details.accountNumber&&!/^[0-9]{6,34}$/.test(details.accountNumber))||
    (details.ifsc&&!/^[A-Z]{4}0[A-Z0-9]{6}$/.test(details.ifsc))||
    (details.upiId&&!/^[A-Za-z0-9._-]{2,64}@[A-Za-z0-9.-]{2,35}$/.test(details.upiId))||
    ([details.accountHolder,details.bankName,details.accountNumber,details.ifsc].some(Boolean)&&![details.accountHolder,details.bankName,details.accountNumber,details.ifsc].every(Boolean)))throw new Error("Complete the holder, bank, account number and IFSC together, or leave all blank.");
  return details;
}

// Offboarding keeps the tenant document for audit and retry safety. Only a
// completed offboarding (or a deleted document) removes it from client totals.
export function currentTenantRecords(records) {
  return records.filter(item => item.status !== "offboarded" && item.deletedAt == null);
}

export function validatePricing(input) {
  const money = (value) => Number.isSafeInteger(value) && value >= 0 && value <= 100_000_000;
  if (!input || !money(input.annualPaise) || !money(input.lifetimePaise) || !money(input.maxCreditPaise) || !Number.isInteger(input.graceDays) || input.graceDays < 0 || input.graceDays > 30 || typeof input.annualAvailable !== "boolean" || typeof input.lifetimeAvailable !== "boolean" || typeof input.upgradeCreditEnabled !== "boolean" || typeof input.paymentInstructions !== "string" || input.paymentInstructions.length > 500) throw new Error("Invalid license pricing settings.");
  if ((input.annualAvailable && !input.annualPaise) || (input.lifetimeAvailable && !input.lifetimePaise)) throw new Error("Available plans require a positive price.");
  return Object.fromEntries(Object.keys(DEFAULT_PRICING).map(key => [key, input[key]]));
}

export function addCalendarYear(iso) {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) throw new Error("Invalid activation date.");
  const year = date.getUTCFullYear() + 1;
  const month = date.getUTCMonth();
  const day = Math.min(date.getUTCDate(), new Date(Date.UTC(year, month + 1, 0)).getUTCDate());
  return new Date(Date.UTC(year, month, day, date.getUTCHours(), date.getUTCMinutes(), date.getUTCSeconds(), date.getUTCMilliseconds())).toISOString();
}

export function licenseView(license, now, graceDays = 7) {
  if (!license) return { state: "pending", daysRemaining: null, canWrite: false };
  if (["pending", "expired", "suspended", "revoked"].includes(license.status)) return { state: license.status, daysRemaining: null, canWrite: false };
  if (license.status !== "active" && license.status !== "scheduled") throw new Error("Invalid license state.");
  if (license.plan === "demo") {
    const began=Date.parse(license.activatedAt),ends=Date.parse(license.expiresAt);
    if(!Number.isFinite(began)||!Number.isFinite(ends)||ends-began!==5*DAY)throw new Error("Invalid demo period.");
    return now<began?{state:"scheduled",daysRemaining:null,canWrite:false}
      :now>=ends?{state:"demo_expired",daysRemaining:0,canWrite:false}
      :{state:"demo_active",daysRemaining:Math.ceil((ends-now)/DAY),canWrite:true};
  }
  if (!["annual", "lifetime"].includes(license.plan)) throw new Error("Invalid license plan.");
  const startsAt = Date.parse(license.activatedAt);
  if (license.status === "scheduled" && !Number.isFinite(startsAt)) throw new Error("Scheduled license needs an activation date.");
  if (Number.isFinite(startsAt) && now < startsAt)
    return { state: "scheduled", daysRemaining: null, canWrite: false };
  if (license.plan === "lifetime") return { state: "active", daysRemaining: null, canWrite: true };
  const expiry = Date.parse(license.expiresAt);
  if (!Number.isFinite(expiry)) throw new Error("Invalid license expiry.");
  const days = Math.ceil((expiry - now) / DAY);
  if (days > 30) return { state: "active", daysRemaining: days, canWrite: true };
  if (days > 0) return { state: "expiring_soon", daysRemaining: days, canWrite: true };
  // The historical grace setting remains in pricing for compatibility; it never authorizes writes after expiry.
  return { state: "expired", daysRemaining: 0, canWrite: false };
}

export function addCalendarMonthsIndia(iso, months) {
  if (!Number.isInteger(months) || months < 1 || months > 120) throw new Error("Invalid license duration.");
  const instant = Date.parse(iso);
  if (!Number.isFinite(instant)) throw new Error("Invalid activation date.");
  const local = new Date(instant + 330 * 60_000);
  const year = local.getUTCFullYear(), month = local.getUTCMonth(), day = local.getUTCDate();
  const target = new Date(Date.UTC(year, month + months, 1));
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  return new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth(), Math.min(day, last), local.getUTCHours(), local.getUTCMinutes(), local.getUTCSeconds(), local.getUTCMilliseconds()) - 330 * 60_000).toISOString();
}

export function upgradeAmount(pricing, license) {
  if (!pricing.lifetimeAvailable) throw new Error("Lifetime licenses are currently unavailable.");
  const credit = pricing.upgradeCreditEnabled && license?.plan === "annual" ? Math.min(pricing.maxCreditPaise, Math.max(0, license.paidPaise || 0), pricing.lifetimePaise) : 0;
  return { duePaise: pricing.lifetimePaise - credit, creditPaise: credit };
}

export function transitionLicense(current, request, now, pricing) {
  if (!request || !["annual", "lifetime", "renewal", "upgrade"].includes(request.kind)) throw new Error("Invalid license request.");
  const previous = current || { revision: 0, status: "pending" };
  if (["renewal", "upgrade"].includes(request.kind) && ["suspended", "revoked"].includes(current?.status)) throw new Error("Reactivate the license before changing its paid plan.");
  if (request.kind === "renewal" && (current?.plan !== "annual" || current.status === "revoked")) throw new Error("Only an existing annual license can be renewed.");
  if (request.kind === "upgrade" && (current?.plan !== "annual" || current.status === "revoked")) throw new Error("Only an annual license can be upgraded.");
  if (["annual", "lifetime"].includes(request.kind) && current?.status === "active") throw new Error("This tenant already has an active license.");
  const lifetime = ["lifetime", "upgrade"].includes(request.kind);
  const start = request.startAt || now;
  if (!Number.isFinite(Date.parse(start)) || Date.parse(start) < Date.parse(now) - 60_000 || Date.parse(start) > Date.parse(now) + 2 * 365 * DAY) throw new Error("Activation date is outside the permitted range.");
  const months = request.durationMonths === undefined ? 12 : request.durationMonths;
  if (!lifetime && (!Number.isInteger(months) || months < 1 || months > 120)) throw new Error("Invalid license duration.");
  const isReassigningRevoked = current?.status === "revoked" && ["annual", "lifetime"].includes(request.kind);
  if(request.kind === "renewal" && current && licenseView(current,Date.parse(now),pricing.graceDays).canWrite && Date.parse(start)>Date.parse(current.expiresAt))throw new Error("Renewal start cannot leave a gap after the active license expires.");
  if(request.kind === "upgrade" && current && licenseView(current,Date.parse(now),pricing.graceDays).canWrite && Date.parse(start)>Date.parse(now))throw new Error("Upgrade the active annual license now to avoid pausing existing access.");
  const base = request.kind === "renewal" && Date.parse(current.expiresAt) > Date.parse(start) ? current.expiresAt : start;
  const currentlyWritable = current ? licenseView(current, Date.parse(now), pricing.graceDays).canWrite : false;
  const activatedAt = isReassigningRevoked ? start
    : request.kind === "renewal" && !currentlyWritable ? start
    : request.kind === "upgrade" && Date.parse(start) > Date.parse(now) ? start
    : current?.activatedAt || start;
  let expiresAt = lifetime ? null : addCalendarMonthsIndia(base, months);
  if (!lifetime && request.customExpiresAt) {
    const customMs = Date.parse(request.customExpiresAt);
    if (!Number.isFinite(customMs) || customMs <= Date.parse(activatedAt) || customMs > Date.parse(base) + 11 * 365 * DAY) {
      throw new Error("Custom end date must be after the start date and within 10 years.");
    }
    expiresAt = new Date(customMs).toISOString();
  }
  return {
    ...previous, plan: lifetime ? "lifetime" : "annual", status: Date.parse(activatedAt) > Date.parse(now) ? "scheduled" : "active",
    firstActivatedAt:current?.firstActivatedAt || current?.activatedAt || start,
    activatedAt, expiresAt, durationMonths: lifetime ? null : months,
    paidPaise: request.quotedPaise, revision: (previous.revision || 0) + 1,
    updatedAt: now, lastRequestId: request.id,
  };
}

export function validateInquiry(input) {
  if (!input || typeof input !== "object") throw new Error("Enter valid contact details.");
  const s = (key, max) => typeof input[key] === "string" && input[key].trim().length <= max ? input[key].trim() : null;
  const name = s("name", 100), mobile = s("mobile", 20), email = s("email", 254), bankName = s("bankName", 120);
  const location = s("location", 120), message = s("message", 500);
  if (!name || !bankName || !mobile || !/^\+?[0-9][0-9\s-]{7,18}$/.test(mobile) || !email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || location === null || message === null || !["demo", "annual", "lifetime", "undecided"].includes(input.plan) || !/^[a-f0-9-]{36}$/.test(input.requestId || "")) throw new Error("Enter valid contact details, including an email address, and a request ID.");
  return { name, mobile, email, bankName, location, message, plan: input.plan, requestId: input.requestId };
}
