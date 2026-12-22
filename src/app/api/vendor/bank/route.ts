import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { currentVendorId } from "@/lib/auth";
import { runRoute } from "@/lib/handler";
import {
  bankEncryptionReady, encryptSecret, digitsOnly, validRouting, validAccountNumber,
  last4, ACCOUNT_TYPES, ACH_AUTHORIZATION,
} from "@/lib/bankdetails";

export const dynamic = "force-dynamic";

/**
 * The vendor's own direct deposit form.
 *
 * GET    → whether they've filled it in, and the last four digits. Never more.
 * POST   → store (or replace) the account and their authorisation.
 * DELETE → withdraw it.
 *
 * THE NUMBERS NEVER COME BACK OUT OF THIS ROUTE, not even to the vendor who
 * typed them. A portal that will redisplay an account number turns every
 * borrowed phone and every shared screen into a disclosure, and the vendor
 * already knows their own account number. To correct a typo they enter it
 * again, which is two minutes of inconvenience set against a category of
 * accident that otherwise cannot happen.
 */

const MAX_DOC_BYTES = 3_000_000;
const DOC_TYPES = ["image/jpeg", "image/png", "image/webp", "application/pdf"];

export async function GET() {
  return runRoute("vendor/bank GET", async () => {
    const vendorId = currentVendorId();
    if (!vendorId) return NextResponse.json({ error: "Not logged in." }, { status: 401 });

    const row = await db.vendorBankAccount.findUnique({
      where: { vendorId },
      select: {
        accountHolder: true, bankName: true, accountType: true, accountLast4: true,
        routingLast4: true, authorizedName: true, authorizedAt: true, checkMime: true,
        revokedAt: true, updatedAt: true,
      },
    });

    return NextResponse.json({
      authorization: ACH_AUTHORIZATION,
      ready: bankEncryptionReady(),
      account: row && !row.revokedAt ? { ...row, hasCheck: !!row.checkMime } : null,
    });
  });
}

export async function POST(req: NextRequest) {
  return runRoute("vendor/bank POST", async () => {
    const vendorId = currentVendorId();
    if (!vendorId) return NextResponse.json({ error: "Not logged in." }, { status: 401 });
    if (!bankEncryptionReady()) {
      /* Said plainly rather than failing oddly: without the key this would
         store nothing, and a vendor would believe they were set up. */
      return NextResponse.json(
        { error: "The market hasn't finished switching direct deposit on. Tell the office — nothing you type here would be saved." },
        { status: 503 }
      );
    }

    const b = await req.json().catch(() => ({}));
    const accountHolder = String(b.accountHolder || "").trim().slice(0, 120);
    const bankName = String(b.bankName || "").trim().slice(0, 120);
    const accountType = ACCOUNT_TYPES.includes(String(b.accountType || "")as "CHECKING" | "SAVINGS")
      ? String(b.accountType) : "CHECKING";
    const routing = digitsOnly(b.routingNumber);
    const account = digitsOnly(b.accountNumber);
    const confirm = digitsOnly(b.accountNumberConfirm);
    const authorizedName = String(b.authorizedName || "").trim().slice(0, 120);

    if (!accountHolder) return NextResponse.json({ error: "Whose name is on the account?" }, { status: 400 });
    if (!validRouting(routing)) {
      /* The checksum, not just the length — this is the error that stops money
         going to a stranger, so it is worth saying what's wrong. */
      return NextResponse.json(
        { error: routing.length !== 9
            ? "A routing number is nine digits — check the number on the bottom left of a check."
            : "That routing number doesn't check out. It's nine digits from the bottom left of a check — worth reading it again digit by digit." },
        { status: 400 }
      );
    }
    if (!validAccountNumber(account)) {
      return NextResponse.json({ error: "That account number doesn't look right — it should be between 4 and 17 digits." }, { status: 400 });
    }
    if (account !== confirm) {
      return NextResponse.json({ error: "The two account numbers don't match. Type the second one again rather than pasting it." }, { status: 400 });
    }
    if (!authorizedName) {
      return NextResponse.json({ error: "Type your name at the bottom to authorise the transfers." }, { status: 400 });
    }
    if (b.agreed !== true) {
      return NextResponse.json({ error: "Tick the box to authorise the market to send money to this account." }, { status: 400 });
    }

    /* The optional voided check. Encrypted like the numbers and kept on this
       row, never in the photo gallery — that one is served publicly. */
    let checkMime = "";
    let checkEnc = "";
    const doc = String(b.checkDataUrl || "");
    if (doc) {
      const m = doc.match(/^data:([^;,]+);base64,(.+)$/);
      if (!m || !DOC_TYPES.includes(m[1])) {
        return NextResponse.json({ error: "Attach a photo or a PDF — JPEG, PNG, WEBP or PDF." }, { status: 400 });
      }
      if (Buffer.byteLength(m[2], "base64") > MAX_DOC_BYTES) {
        return NextResponse.json({ error: "That file is too big — under 3MB, please." }, { status: 400 });
      }
      checkMime = m[1];
      checkEnc = encryptSecret(m[2]);
    }

    const ip =
      (req.headers.get("x-forwarded-for") || "").split(",")[0].trim() ||
      req.headers.get("x-real-ip") || "";

    const data = {
      accountHolder,
      bankName,
      accountType,
      routingEnc: encryptSecret(routing),
      routingLast4: last4(routing),
      accountEnc: encryptSecret(account),
      accountLast4: last4(account),
      authorizedName,
      authorizedAt: new Date(),
      authorizedIp: ip.slice(0, 60),
      revokedAt: null,
    };

    /* An existing attachment survives a details-only edit: re-uploading a
       voided check to fix a typo in the bank's name is a pointless errand. */
    await db.vendorBankAccount.upsert({
      where: { vendorId },
      create: { vendorId, ...data, checkMime, checkEnc },
      update: checkMime ? { ...data, checkMime, checkEnc } : data,
    });

    return NextResponse.json({ ok: true, accountLast4: last4(account) });
  });
}

export async function DELETE() {
  return runRoute("vendor/bank DELETE", async () => {
    const vendorId = currentVendorId();
    if (!vendorId) return NextResponse.json({ error: "Not logged in." }, { status: 401 });
    /* Marked withdrawn, and the numbers actually cleared. Keeping ciphertext
       for an account somebody has asked us to stop using is holding a risk for
       no reason — the authorisation record stays, which is what has to be
       keepable. */
    await db.vendorBankAccount.updateMany({
      where: { vendorId },
      data: { revokedAt: new Date(), routingEnc: "", accountEnc: "", checkEnc: "", checkMime: "" },
    });
    return NextResponse.json({ ok: true });
  });
}
