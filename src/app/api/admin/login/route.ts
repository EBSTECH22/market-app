import { NextRequest, NextResponse } from "next/server";
import { timingSafeEqual } from "crypto";
import { adminCookie, SESSION_COOKIE_OPTIONS, SESSION_MAX_AGE_SECONDS, clearStaffSession, clearAllStaffSessions } from "@/lib/auth";
import { enforceRateLimit, LIMITS } from "@/lib/ratelimit";
import { getOwnerPasswordHash } from "@/lib/settings";
import { verifyPassword } from "@/lib/auth";
import { runRoute } from "@/lib/handler";

function constantTimeEquals(a: string, b: string): boolean {
  const ab = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}

export async function POST(req: NextRequest) {
  return runRoute("admin/login POST", async () => {
    const limited = await enforceRateLimit(req, "admin-login", "", LIMITS.login, "Too many sign-in attempts.");
    if (limited) return limited;

    const { password } = await req.json();
    if (typeof password !== "string") {
      return NextResponse.json({ error: "Wrong password." }, { status: 401 });
    }

    /* A password set in the app wins outright. Falling back to the environment
       variable when a stored one exists would mean the old password still
       worked after it had been changed, which is the opposite of changing it.
       The variable is only the starting state, and the way back in before
       anybody has set one. */
    const stored = await getOwnerPasswordHash().catch(() => "");
    const ok = stored
      ? verifyPassword(password, stored)
      : !!process.env.ADMIN_PASSWORD && constantTimeEquals(password, process.env.ADMIN_PASSWORD);
    if (!ok) {
      return NextResponse.json({ error: "Wrong password." }, { status: 401 });
    }
    const res = NextResponse.json({ ok: true });
    clearStaffSession(res);
    const c = adminCookie();
    res.cookies.set(c.name, c.value, { ...SESSION_COOKIE_OPTIONS, maxAge: SESSION_MAX_AGE_SECONDS.admin });
    return res;
  });
}

/** Sign out of the owner password — which, until now, nothing could do. */
export async function DELETE() {
  const res = NextResponse.json({ ok: true });
  clearAllStaffSessions(res);
  return res;
}
