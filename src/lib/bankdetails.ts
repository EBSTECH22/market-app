import { createCipheriv, createDecipheriv, randomBytes, createHash } from "crypto";

/**
 * Holding a vendor's bank details without holding a liability.
 *
 * Until now Stripe held these and the market held none of the risk. Paying by
 * bank transfer moves that risk here, so this file exists to make the move as
 * small as it can be:
 *
 *   - The numbers are encrypted with AES-256-GCM before they reach the
 *     database, so a leaked dump, a stray backup or a support query that
 *     selects the wrong columns yields ciphertext.
 *   - The key lives in BANK_ENC_KEY, an environment variable, never in the
 *     database and never in the repository. Database and key have to be stolen
 *     together for the numbers to be worth anything.
 *   - GCM, not CBC: it authenticates as well as encrypts, so a ciphertext
 *     somebody has tampered with fails to decrypt instead of quietly becoming
 *     a different account number.
 *   - Every screen that merely needs to IDENTIFY an account uses the last four
 *     digits, which are stored in the clear on purpose. Nothing decrypts unless
 *     a person has asked to see the number, and that asking is logged.
 *
 * WHAT THIS DELIBERATELY DOES NOT DO is pretend to be a vault. If somebody has
 * the database and the Vercel environment they have everything. The point is
 * that the common failures — a leaked backup, a shared screen, a CSV export, a
 * subpoena of the wrong table — stop being disclosures.
 */

const ALGO = "aes-256-gcm";

/**
 * The key, from the environment.
 *
 * Thrown rather than defaulted: a fallback key would mean the first deploy that
 * forgot the variable would silently encrypt everything with a value sitting in
 * public source, and nobody would find out until it mattered.
 */
function key(): Buffer {
  const raw = process.env.BANK_ENC_KEY || "";
  if (!raw) throw new Error("BANK_ENC_KEY is not set — bank details can't be stored or read.");
  /* 64 hex characters is the intended form. Anything else is hashed to 32
     bytes rather than refused, so a pass-phrase typed into Vercel still
     produces a valid key instead of a 500 nobody can diagnose. */
  if (/^[0-9a-f]{64}$/i.test(raw)) return Buffer.from(raw, "hex");
  return createHash("sha256").update(raw).digest();
}

/** True when the app is able to store bank details at all. */
export function bankEncryptionReady(): boolean {
  return !!(process.env.BANK_ENC_KEY || "").trim();
}

/** iv:tag:ciphertext, all base64. One self-describing string per column. */
export function encryptSecret(plain: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv(ALGO, key(), iv);
  const enc = Buffer.concat([c.update(String(plain), "utf8"), c.final()]);
  return `${iv.toString("base64")}:${c.getAuthTag().toString("base64")}:${enc.toString("base64")}`;
}

export function decryptSecret(stored: string): string {
  const [ivB, tagB, dataB] = String(stored || "").split(":");
  if (!ivB || !tagB || !dataB) throw new Error("Stored value isn't in the expected form.");
  const d = createDecipheriv(ALGO, key(), Buffer.from(ivB, "base64"));
  d.setAuthTag(Buffer.from(tagB, "base64"));
  return Buffer.concat([d.update(Buffer.from(dataB, "base64")), d.final()]).toString("utf8");
}

/* ------------------------------------------------------------ validation -- */

export const digitsOnly = (s: string): string => String(s || "").replace(/\D/g, "");

/**
 * Is this a real ABA routing number?
 *
 * Nine digits with a weighted checksum — 3, 7, 1 repeating, and the total has
 * to divide by ten. Worth doing: it catches a transposed pair and a mistyped
 * digit, which is the difference between a payment that bounces back and a
 * payment that lands in a stranger's account and is gone. It cannot tell you
 * the number belongs to the vendor's bank, only that it is a number a bank
 * could have.
 */
export function validRouting(raw: string): boolean {
  const d = digitsOnly(raw);
  if (d.length !== 9) return false;
  if (/^0{9}$/.test(d)) return false;
  const w = [3, 7, 1, 3, 7, 1, 3, 7, 1];
  let sum = 0;
  for (let i = 0; i < 9; i++) sum += Number(d[i]) * w[i];
  return sum % 10 === 0;
}

/** US account numbers run roughly 4–17 digits; anything else is a typo. */
export function validAccountNumber(raw: string): boolean {
  const d = digitsOnly(raw);
  return d.length >= 4 && d.length <= 17;
}

export const last4 = (raw: string): string => digitsOnly(raw).slice(-4);

/** What a screen shows when it has no business showing the number. */
export const maskAccount = (l4: string): string => (l4 ? `••••${l4}` : "—");

export const ACCOUNT_TYPES = ["CHECKING", "SAVINGS"] as const;
export type AccountType = (typeof ACCOUNT_TYPES)[number];
export const accountTypeLabel = (t: string): string =>
  t === "SAVINGS" ? "Savings" : "Checking";

/**
 * The authorisation the vendor agrees to.
 *
 * Kept here, as one constant, because it is quoted on the form the vendor signs
 * and again on the record the office keeps — and an authorisation that doesn't
 * match what was agreed to is not an authorisation.
 */
export const ACH_AUTHORIZATION =
  "I authorize Community Harvest to send payments owed to me by electronic transfer (ACH) to the account above, " +
  "and to correct any transfer made in error. I confirm the account details are mine and are correct. " +
  "This authorization stays in effect until I change or withdraw it in my vendor portal, or tell the market office in writing.";
