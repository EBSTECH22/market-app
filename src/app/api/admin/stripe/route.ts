import { NextRequest, NextResponse } from "next/server";

import { db } from "@/lib/db";
import { stripe } from "@/lib/stripe";
import { denyUnless } from "@/lib/perm";
import { recordAudit, currentAuditActor } from "@/lib/audit";

export const dynamic = "force-dynamic";

/**
 * What is in Stripe, and how much of it is actually the market's.
 *
 * THE NUMBER THAT MATTERS HERE IS `safeCents`, not the balance.
 *
 * Most of a market's Stripe balance is money it owes its vendors. Reading the
 * balance as "what I have" is how a market spends the 15th's payout run on the
 * 3rd and finds out on the 15th. Nothing about Stripe's own screens tells you
 * this — Stripe has no idea the market owes anybody — so the subtraction has to
 * happen here, where the ledger is.
 *
 *   safe = what Stripe will release today − what the vendors are owed
 *
 * It is deliberately CONSERVATIVE on both sides. The vendor side counts every
 * vendor in credit at full value, including sales that haven't been settled to
 * them yet; the Stripe side counts only `available`, never `pending`. The error
 * is always in the direction of leaving too much in, because the opposite error
 * is a transfer that bounces on payout day.
 */

/** Everything the vendors are owed right now, in cents. Credits only. */
async function owedToVendorsCents(): Promise<number> {
  const rows = await db.ledgerEntry.groupBy({
    by: ["vendorId"],
    _sum: { amountCents: true },
  });
  /* A vendor in DEBIT does not subsidise one in credit: the market still owes
     the second one every cent, whatever the first one's rent arrears say. So
     negatives are floored at zero rather than netted off. */
  return rows.reduce((n, r) => n + Math.max(0, r._sum.amountCents || 0), 0);
}

export async function GET() {
  { const denied = await denyUnless("financials"); if (denied) return denied; }
  if (!stripe) return NextResponse.json({ configured: false });
  try {
    const [balance, payouts, owed] = await Promise.all([
      stripe.balance.retrieve(),
      stripe.payouts.list({ limit: 10 }),
      owedToVendorsCents(),
    ]);
    const sum = (arr: { amount: number; currency: string }[]) =>
      arr.filter((a) => a.currency === "usd").reduce((n, a) => n + a.amount, 0);
    const available = sum(balance.available);
    return NextResponse.json({
      configured: true,
      available,
      pending: sum(balance.pending),
      owedToVendorsCents: owed,
      safeCents: Math.max(0, available - owed),
      payouts: payouts.data.map((p) => ({
        id: p.id, amount: p.amount, status: p.status,
        arrival: new Date(p.arrival_date * 1000).toISOString(),
      })),
    });
  } catch (err) {
    console.error("stripe fetch failed", err);
    return NextResponse.json({ configured: true, error: "Stripe fetch failed — check STRIPE_SECRET_KEY." }, { status: 500 });
  }
}

/**
 * POST { amountCents } — send the market's own money to the market's bank.
 *
 * So that putting the account on a MANUAL payout schedule costs one click a
 * week instead of a trip to the Stripe dashboard. Manual is what keeps the
 * balance there on the 15th; this is what stops manual being a nuisance.
 *
 * It will not send more than Stripe has available, and it warns — through
 * `safeCents`, which the screen shows — before it sends more than the market
 * actually owns. It does not refuse that: a market may have a reason to dip in,
 * and a button that silently decides what the owner may do with her own bank
 * account is worse than one that tells her the truth and lets her press it.
 */
export async function POST(req: NextRequest) {
  { const denied = await denyUnless("money"); if (denied) return denied; }
  if (!stripe) return NextResponse.json({ error: "Stripe isn't connected." }, { status: 400 });

  const body = await req.json().catch(() => ({}));
  const amountCents = Math.round(Number(body.amountCents) || 0);
  if (!Number.isFinite(amountCents) || amountCents <= 0) {
    return NextResponse.json({ error: "Enter an amount to send." }, { status: 400 });
  }

  const balance = await stripe.balance.retrieve();
  const available = balance.available
    .filter((a) => a.currency === "usd")
    .reduce((n, a) => n + a.amount, 0);
  if (amountCents > available) {
    return NextResponse.json(
      { error: `Stripe only has $${(available / 100).toFixed(2)} available right now. Card sales take about two business days to clear.` },
      { status: 400 }
    );
  }

  const owed = await owedToVendorsCents();

  try {
    const payout = await stripe.payouts.create({
      amount: amountCents,
      currency: "usd",
      description: "Community Harvest — market funds",
    });

    const actor = await currentAuditActor();
    await recordAudit(
      {
        action: "PAYOUT_PAID",
        targetType: "BANK",
        targetId: payout.id,
        targetLabel: "Market bank account",
        amountCents,
        detail:
          `Sent $${(amountCents / 100).toFixed(2)} from Stripe to the market's bank` +
          ` — $${(available / 100).toFixed(2)} was available, $${(owed / 100).toFixed(2)} owed to vendors` +
          (amountCents > available - owed ? " (ABOVE what the market owns)" : ""),
      },
      req
    );
    void actor;

    return NextResponse.json({
      ok: true,
      id: payout.id,
      amount: payout.amount,
      arrival: new Date(payout.arrival_date * 1000).toISOString(),
      status: payout.status,
    });
  } catch (err) {
    const e = err as { code?: string; message?: string };
    if (e.code === "balance_insufficient") {
      return NextResponse.json({ error: "Stripe says the balance doesn't cover that any more. Reload and try again." }, { status: 400 });
    }
    console.error("[bank] payout failed", err);
    /* Stripe's own message can name the bank account, which doesn't belong on
       a screen anybody at the counter might be looking at. */
    return NextResponse.json({ error: "Stripe wouldn't send that payout. Nothing has left the balance." }, { status: 400 });
  }
}
