import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { denyUnless } from "@/lib/perm";
import { runRoute } from "@/lib/handler";
import { recordAudit } from "@/lib/audit";
import { sendPayoutSetupEmail } from "@/lib/email";

export const dynamic = "force-dynamic";

/**
 * "Please fill in the direct deposit form."
 *
 * POST { vendorId }  → ask one vendor
 * POST { all: true } → ask everyone who still hasn't
 *
 * WHO COUNTS AS DONE is the form on file, not Stripe. The market pays by bank
 * transfer from its own account now, so a vendor who connected a bank through
 * Stripe months ago still has to fill this in — the market has no way to read
 * what Stripe holds. Treating a Stripe connection as "set up" would quietly
 * leave those vendors unpayable and unchased, which is the worst of both.
 *
 * WHY THERE IS NO FORM IN THE EMAIL: account numbers typed into an email are
 * account numbers sitting in two mailboxes for ever. The email points at the
 * portal, behind their own login, and says so.
 *
 * "financials" rather than "market": this is chasing money owed out.
 */
export async function POST(req: NextRequest) {
  return runRoute("admin/payout-nudge POST", async () => {
    { const denied = await denyUnless("financials"); if (denied) return denied; }

    const body = await req.json().catch(() => ({}));
    const all = body.all === true;
    const vendorId = String(body.vendorId || "").trim();
    if (!all && !vendorId) return NextResponse.json({ error: "Which vendor?" }, { status: 400 });

    const vendors = await db.vendor.findMany({
      where: all
        ? { active: true, OR: [{ bankAccount: { is: null } }, { bankAccount: { revokedAt: { not: null } } }] }
        : { id: vendorId },
      select: {
        id: true, code: true, businessName: true, email: true,
        bankAccount: { select: { revokedAt: true } },
      },
    });
    if (vendors.length === 0) {
      return NextResponse.json(
        { error: all ? "Every vendor's direct deposit form is already in." : "Vendor not found." },
        { status: 400 }
      );
    }

    /* Asking a vendor whose form is already in is a mistake, not a choice — it
       reads to them as "we can't pay you" when the market can. */
    const done = (v: { bankAccount: { revokedAt: Date | null } | null }) =>
      !!v.bankAccount && !v.bankAccount.revokedAt;
    const already = vendors.filter(done);
    const targets = vendors.filter((v) => !done(v));
    if (targets.length === 0) {
      return NextResponse.json({ error: "Their direct deposit form is already in." }, { status: 400 });
    }

    /* What each one is owed, so the email can say so. One query for the lot. */
    const balances = await db.ledgerEntry.groupBy({
      by: ["vendorId"],
      where: { vendorId: { in: targets.map((v) => v.id) } },
      _sum: { amountCents: true },
    });
    const owedOf = new Map(balances.map((b) => [b.vendorId, Math.max(0, b._sum.amountCents || 0)]));

    const sent: string[] = [];
    const failed: string[] = [];
    for (const v of targets) {
      if (!v.email) { failed.push(v.code || v.businessName); continue; }
      try {
        await sendPayoutSetupEmail(v.email, v.businessName, owedOf.get(v.id) || 0, false);
        sent.push(v.id);
      } catch {
        failed.push(v.code || v.businessName);
      }
    }

    /* Stamped only on the ones that actually went. A chase list that says
       "asked" about an email that bounced is worse than one saying nothing. */
    if (sent.length > 0) {
      await db.vendor.updateMany({ where: { id: { in: sent } }, data: { payoutNudgeAt: new Date() } });
      await recordAudit(
        {
          action: "VENDOR_EDIT",
          targetType: "VENDOR",
          targetId: all ? "ALL" : sent[0],
          targetLabel: all ? `${sent.length} vendors` : targets[0].businessName,
          detail: `Asked ${sent.length} ${sent.length === 1 ? "vendor" : "vendors"} to set up direct deposit${failed.length ? ` — ${failed.length} couldn't be emailed` : ""}`,
        },
        req
      );
    }

    return NextResponse.json({ sent: sent.length, failed, skipped: already.length, at: new Date().toISOString() });
  });
}
