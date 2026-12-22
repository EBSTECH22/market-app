import { NextRequest, NextResponse } from "next/server";
import { timingSafeEqual } from "crypto";
import { denyUnless } from "@/lib/perm";
import { runRoute } from "@/lib/handler";
import { recordAudit } from "@/lib/audit";
import { enforceRateLimit, LIMITS } from "@/lib/ratelimit";
import { hashPassword, verifyPassword, adminCookie, SESSION_COOKIE_OPTIONS, SESSION_MAX_AGE_SECONDS } from "@/lib/auth";
import { getOwnerPasswordHash, getOwnerPasswordChangedAt, setOwnerPassword } from "@/lib/settings";

export const dynamic = "force-dynamic";

/**
 * Changing the shared owner password, from inside the app.
 *
 * GET  → whether a password has been set here yet, and when it last changed.
 * POST → change it.
 *
 * THE CURRENT PASSWORD IS REQUIRED even though the caller is already signed in
 * as the owner. The owner session lasts ninety days, so "signed in" can mean a
 * tablet on the counter that somebody walked up to — and the one thing that
 * must not be possible from an unattended screen is locking the actual owner
 * out of her own market. Knowing the password is the proof that matters here,
 * not holding the cookie.
 *
 * Changing it ends every other owner session. That is the entire point: this
 * gets used when somebody who knew the password should not know it any more,
 * and leaving their tablet signed in would make the change decorative.
 */

const MIN_LENGTH = 10;

function constantTimeEquals(a: string, b: string): boolean {
  const ab = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}

export async function GET() {
  return runRoute("admin/owner-password GET", async () => {
    { const denied = await denyUnless("config"); if (denied) return denied; }
    const [hash, changedAt] = await Promise.all([getOwnerPasswordHash(), getOwnerPasswordChangedAt()]);
    return NextResponse.json({
      /* False means the Vercel environment variable is still what works, which
         is worth saying on the screen rather than leaving it to be discovered
         by someone wondering why the old password still opens the door. */
      setInApp: !!hash,
      changedAt: changedAt > 0 ? new Date(changedAt * 1000).toISOString() : null,
      minLength: MIN_LENGTH,
    });
  });
}

export async function POST(req: NextRequest) {
  return runRoute("admin/owner-password POST", async () => {
    { const denied = await denyUnless("config"); if (denied) return denied; }

    /* Rate limited like the login itself: this endpoint takes the current
       password, so without a limit it is a place to guess it from. */
    const limited = await enforceRateLimit(req, "owner-password", "", LIMITS.login, "Too many attempts.");
    if (limited) return limited;

    const body = await req.json().catch(() => ({}));
    const current = String(body.currentPassword || "");
    const next = String(body.newPassword || "");
    const confirm = String(body.confirmPassword || "");

    const stored = await getOwnerPasswordHash();
    const currentOk = stored
      ? verifyPassword(current, stored)
      : !!process.env.ADMIN_PASSWORD && current.length > 0 && constantTimeEquals(current, process.env.ADMIN_PASSWORD);
    if (!currentOk) {
      return NextResponse.json({ error: "That isn't the current password." }, { status: 401 });
    }

    if (next.length < MIN_LENGTH) {
      return NextResponse.json({ error: `Make it at least ${MIN_LENGTH} characters.` }, { status: 400 });
    }
    if (next !== confirm) {
      return NextResponse.json({ error: "The two new passwords don't match." }, { status: 400 });
    }
    if (next === current) {
      return NextResponse.json({ error: "That's the password you already have." }, { status: 400 });
    }

    await setOwnerPassword(hashPassword(next));

    /* The person making the change keeps working. Their old cookie was issued
       before the change and currentRole() would now reject it, so a fresh one
       is set in the same response — otherwise changing the password would log
       out the one person who is allowed to. */
    const res = NextResponse.json({ ok: true, changedAt: new Date().toISOString() });
    const c = adminCookie();
    res.cookies.set(c.name, c.value, { ...SESSION_COOKIE_OPTIONS, maxAge: SESSION_MAX_AGE_SECONDS.admin });

    await recordAudit(
      {
        action: "SETTING_CHANGE",
        targetType: "SETTINGS",
        targetId: "ownerPassword",
        targetLabel: "Owner password",
        /* Never the password, obviously — but recording that it changed, and
           when, is what answers "who locked me out" a week later. */
        detail: "The shared owner password was changed. Every other device signed in with it has been signed out.",
      },
      req
    );

    return res;
  });
}
