import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { denyUnless } from "@/lib/perm";
import { runRoute } from "@/lib/handler";
import { recordAudit } from "@/lib/audit";
import { bankEncryptionReady, decryptSecret, accountTypeLabel } from "@/lib/bankdetails";

export const dynamic = "force-dynamic";

/**
 * The office's view of who can be paid, and how.
 *
 * GET              → the roster: every active vendor, and whether their form is in.
 * GET ?vendorId=   → one vendor's details, MASKED.
 * POST { vendorId, action: "reveal" } → the full numbers, ONCE, and logged.
 * POST { vendorId, action: "check" }  → the voided check they attached, logged.
 *
 * THE REVEAL IS A SEPARATE, AUDITED ACT and that is the whole design of this
 * file. Account numbers that render on a screen as a matter of course get read
 * by whoever is standing behind it, screenshotted into a group chat, and left
 * open on a tab at the counter. Here nothing decrypts until somebody asks for a
 * named vendor's number, and every one of those asks has a name and a time
 * against it in Activity. The office needs each number exactly once — to set
 * the vendor up as a payee at the bank — and after that the last four digits
 * answer every question anybody has.
 *
 * "money" rather than "financials": reading these is closer to moving money
 * than to reading a report.
 */

export async function GET(req: NextRequest) {
  return runRoute("admin/vendor-bank GET", async () => {
    { const denied = await denyUnless("financials"); if (denied) return denied; }

    const vendorId = (req.nextUrl.searchParams.get("vendorId") || "").trim();

    if (vendorId) {
      const row = await db.vendorBankAccount.findUnique({
        where: { vendorId },
        select: {
          accountHolder: true, bankName: true, accountType: true,
          routingLast4: true, accountLast4: true,
          authorizedName: true, authorizedAt: true, authorizedIp: true,
          checkMime: true, revokedAt: true, updatedAt: true,
        },
      });
      return NextResponse.json({
        ready: bankEncryptionReady(),
        account: row ? { ...row, hasCheck: !!row.checkMime, typeLabel: accountTypeLabel(row.accountType) } : null,
      });
    }

    /* The roster. Who can be paid by bank transfer, who still has to fill the
       form in, and who is on Stripe instead — the three answers the payout run
       needs before it starts. */
    const vendors = await db.vendor.findMany({
      where: { active: true },
      select: {
        id: true, code: true, businessName: true, contactName: true, email: true,
        payoutsEnabled: true, payoutNudgeAt: true,
        bankAccount: {
          select: { accountLast4: true, accountHolder: true, authorizedAt: true, revokedAt: true, checkMime: true },
        },
      },
      orderBy: { code: "asc" },
    });

    const rows = vendors.map((v) => {
      const bank = v.bankAccount && !v.bankAccount.revokedAt ? v.bankAccount : null;
      return {
        vendorId: v.id,
        code: v.code,
        businessName: v.businessName,
        contactName: v.contactName,
        email: v.email,
        hasForm: !!bank,
        accountLast4: bank?.accountLast4 || "",
        accountHolder: bank?.accountHolder || "",
        authorizedAt: bank?.authorizedAt || null,
        hasCheck: !!bank?.checkMime,
        stripeReady: !!v.payoutsEnabled,
        nudgedAt: v.payoutNudgeAt,
      };
    });

    return NextResponse.json({
      ready: bankEncryptionReady(),
      rows,
      missing: rows.filter((r) => !r.hasForm).length,
      noEmail: rows.filter((r) => !r.email).map((r) => r.code),
    });
  });
}

export async function POST(req: NextRequest) {
  return runRoute("admin/vendor-bank POST", async () => {
    { const denied = await denyUnless("money"); if (denied) return denied; }
    if (!bankEncryptionReady()) {
      return NextResponse.json({ error: "BANK_ENC_KEY isn't set on this deployment, so nothing can be decrypted." }, { status: 503 });
    }

    const b = await req.json().catch(() => ({}));
    const vendorId = String(b.vendorId || "").trim();
    const action = String(b.action || "reveal");
    if (!vendorId) return NextResponse.json({ error: "Which vendor?" }, { status: 400 });

    const row = await db.vendorBankAccount.findUnique({
      where: { vendorId },
      include: { vendor: { select: { code: true, businessName: true } } },
    });
    if (!row || row.revokedAt) {
      return NextResponse.json({ error: "No direct deposit details on file for them." }, { status: 404 });
    }

    const label = `${row.vendor.code} — ${row.vendor.businessName}`;

    if (action === "check") {
      if (!row.checkMime || !row.checkEnc) {
        return NextResponse.json({ error: "They didn't attach anything." }, { status: 404 });
      }
      await recordAudit(
        { action: "VENDOR_EDIT", targetType: "VENDOR", targetId: vendorId, targetLabel: label,
          detail: `Opened the voided check on file for ${label}` },
        req
      );
      return NextResponse.json({ mime: row.checkMime, dataUrl: `data:${row.checkMime};base64,${decryptSecret(row.checkEnc)}` });
    }

    /* The audit entry is written BEFORE the numbers are returned. If the log
       fails, nobody sees an account number — the opposite order would make the
       record of a disclosure optional. */
    await recordAudit(
      { action: "VENDOR_EDIT", targetType: "VENDOR", targetId: vendorId, targetLabel: label,
        detail: `Viewed the full bank details for ${label} (account ending ${row.accountLast4})` },
      req
    );

    let routingNumber = "";
    let accountNumber = "";
    try {
      routingNumber = decryptSecret(row.routingEnc);
      accountNumber = decryptSecret(row.accountEnc);
    } catch {
      /* Almost always the key changing under stored rows. Saying so beats a
         generic failure, because the fix is to restore the old key, not to ask
         every vendor to fill the form in again. */
      return NextResponse.json(
        { error: "These couldn't be decrypted — BANK_ENC_KEY has changed since they were saved. Restore the previous key, or ask them to re-enter their details." },
        { status: 500 }
      );
    }

    return NextResponse.json({
      accountHolder: row.accountHolder,
      bankName: row.bankName,
      accountType: row.accountType,
      typeLabel: accountTypeLabel(row.accountType),
      routingNumber,
      accountNumber,
      authorizedName: row.authorizedName,
      authorizedAt: row.authorizedAt,
      authorizedIp: row.authorizedIp,
    });
  });
}
