import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { reholdOnPayment } from "@/lib/spacehold";

import { denyUnless } from "@/lib/perm";
import { recordAudit } from "@/lib/audit";
import { centralInputToDate } from "@/lib/time";

export const dynamic = "force-dynamic";

export async function GET(_req: NextRequest, { params }: { params: { id: string } }) {
  { const denied = await denyUnless("money"); if (denied) return denied; }
  const entries = await db.ledgerEntry.findMany({
    where: { vendorId: params.id },
    orderBy: { createdAt: "desc" },
    take: 100,
  });
  const balance = (await db.ledgerEntry.aggregate({ where: { vendorId: params.id }, _sum: { amountCents: true } }))._sum.amountCents || 0;
  return NextResponse.json({ entries, balance });
}

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  { const denied = await denyUnless("money"); if (denied) return denied; }
  const { type, amountDollars, note, paidOn } = await req.json();
  /* RENT_PAYMENT is how rent paid in cash, by check or by bank transfer gets
     recorded. Before this existed the only options were RENT (another charge),
     PAYOUT (money out) and ADJUST — so a vendor who handed over cash was
     booked as an adjustment, which zeroes their balance without ever counting
     as a payment. Their invoice then sat there saying unpaid, because as far
     as the books were concerned it was. */
  if (!["RENT", "RENT_PAYMENT", "PAYOUT", "ADJUST"].includes(type)) {
    return NextResponse.json({ error: "Invalid entry type." }, { status: 400 });
  }
  const raw = Math.round(Number(amountDollars) * 100);
  if (!raw || Number.isNaN(raw)) return NextResponse.json({ error: "Enter a valid amount." }, { status: 400 });

  // RENT and PAYOUT reduce the vendor's balance, RENT_PAYMENT credits it, and
  // ADJUST uses the sign as entered.
  const amountCents =
    type === "ADJUST" ? raw
    : type === "RENT_PAYMENT" ? Math.abs(raw)
    : -Math.abs(raw);

  /* THE DATE IT HAPPENED, not the date it was typed.
   *
   * A check written on 15 November and entered on 22 December belongs in
   * November — on the vendor's November statement, in November's month-end,
   * and inside the period of a November payout run. Every one of those reads
   * `createdAt`, so setting it here is what puts the entry in the right month
   * everywhere at once rather than in three places separately.
   *
   * Midday Central, not midnight: a date with no time lands mid-afternoon UTC,
   * safely inside the same Central day whichever way the clocks are, and well
   * away from a month boundary that an hour either side could cross.
   *
   * Refused if it's in the future — a payment that hasn't happened yet is not
   * a payment, and a ledger that can be dated forwards is a ledger whose
   * balance means nothing until that date passes. */
  let createdAt: Date | undefined;
  const day = String(paidOn || "").trim();
  if (day) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) {
      return NextResponse.json({ error: "Use a date like 2026-11-15." }, { status: 400 });
    }
    const when = centralInputToDate(`${day}T12:00`);
    if (Number.isNaN(when.getTime())) {
      return NextResponse.json({ error: "That date doesn't look right." }, { status: 400 });
    }
    if (when.getTime() > Date.now() + 60 * 60 * 1000) {
      return NextResponse.json({ error: "That date is in the future — enter it once it's actually been paid." }, { status: 400 });
    }
    createdAt = when;
  }

  const entry = await db.ledgerEntry.create({
    data: {
      vendorId: params.id,
      type,
      amountCents,
      note: (note || "").trim(),
      ...(createdAt ? { createdAt } : {}),
    },
  });

  const vendor = await db.vendor.findUnique({ where: { id: params.id }, select: { code: true, businessName: true } });
  await recordAudit(
    {
      action: "VENDOR_LEDGER",
      targetType: "VENDOR",
      targetId: params.id,
      targetLabel: vendor ? `${vendor.code} — ${vendor.businessName}` : params.id,
      /* Signed so the log reads as money out. A payout or a negative adjustment
         is money leaving; rent charged is money owed TO the market, so it lands
         negative and doesn't inflate the "handed back" total. */
      amountCents: -amountCents,
      /* A backdated entry says so in the log. Moving money into a month that
         has already been reported on is a legitimate thing to do and a thing
         somebody will later want to find. */
      detail: `${type === "ADJUST" ? "Balance adjusted" : type === "PAYOUT" ? "Payout recorded" : type === "RENT_PAYMENT" ? "Rent payment recorded" : "Rent charged"}: ${(Math.abs(amountCents) / 100).toFixed(2)}${(note || "").trim() ? ` — ${(note || "").trim()}` : ""}${createdAt ? ` · dated ${day}` : ""}`,
      after: { type, amountCents },
    },
    req
  );

  /* Cash or a check settles the same debt a card would, so it takes the space
     back the same way. */
  try { await reholdOnPayment(params.id); } catch {}

  return NextResponse.json({ entry });
}
