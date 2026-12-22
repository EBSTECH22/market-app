import { pickupCode as pickupCodeFor } from "@/lib/pickupcode";
import { deadlineLabel } from "@/lib/nonpayment";

const RESEND_URL = "https://api.resend.com/emails";
const FROM = process.env.EMAIL_FROM || "Community Harvest <orders@dailybreadbaked.com>";

/** Where vendor replies land. Falls back to the From address. */
function replyTo(): string {
  return process.env.EMAIL_REPLY_TO || FROM;
}

function baseUrl() {
  return process.env.NEXT_PUBLIC_BASE_URL || "https://market.dailybreadbaked.com";
}

/**
 * Plain-text version of an HTML email.
 *
 * Sending HTML with no text alternative is one of the oldest spam signals
 * there is — real mail clients produce multipart messages, bulk blasters often
 * don't. It also means the email still makes sense when a client blocks images
 * or strips styling, which is what most corporate filters do.
 *
 * Derived from the HTML rather than written per template, so the two can never
 * drift apart as the templates change.
 */
function htmlToText(html: string): string {
  return html
    // links become "text (url)" so nothing is lost without markup
    .replace(/<a\s[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (_m, href, label) => {
      const text = String(label).replace(/<[^>]+>/g, "").trim();
      return text && !String(href).includes(text) ? `${text} (${href})` : String(href);
    })
    .replace(/<img\s[^>]*alt=["']([^"']*)["'][^>]*>/gi, "$1")
    .replace(/<img\b[^>]*>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    // table cells would otherwise run together as "BoothA3"
    .replace(/<\/t[dh]>\s*<t[dh][^>]*>/gi, ": ")
    .replace(/<\/(p|div|tr|h[1-6]|li)>/gi, "\n")
    .replace(/<li\b[^>]*>/gi, "- ")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&rsquo;|&#8217;/g, "\u2019")
    .replace(/&ldquo;/g, "\u201c")
    .replace(/&rdquo;/g, "\u201d")
    .replace(/&mdash;/g, "\u2014")
    .replace(/&times;/g, "x")
    .replace(/&[a-z]+;/gi, "")
    .split("\n")
    .map((line) => line.replace(/[ \t]+/g, " ").trim())
    .filter((line, i, arr) => line !== "" || arr[i - 1] !== "")
    .join("\n")
    .trim();
}

/**
 * @param opts.listUnsubscribeUrl set ONLY for mail someone can opt out of.
 *   Never on an agreement or an invoice — those aren't a subscription, and
 *   offering to unsubscribe from them would be both wrong and confusing.
 */
async function send(
  to: string,
  subject: string,
  html: string,
  opts?: { listUnsubscribeUrl?: string }
): Promise<boolean> {
  if (!process.env.RESEND_API_KEY) {
    console.warn("RESEND_API_KEY not set — email skipped:", subject);
    return false;
  }

  const headers: Record<string, string> = {};
  if (opts?.listUnsubscribeUrl) {
    headers["List-Unsubscribe"] = `<${opts.listUnsubscribeUrl}>`;
    headers["List-Unsubscribe-Post"] = "List-Unsubscribe=One-Click";
  }

  try {
    const res = await fetch(RESEND_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: FROM,
        to,
        subject,
        html,
        // Multipart: filters mark HTML-only mail down, and this is what shows
        // when images are blocked.
        text: htmlToText(html),
        reply_to: replyTo(),
        ...(Object.keys(headers).length ? { headers } : {}),
      }),
    });
    if (!res.ok) {
      // Recipient and subject included so a failure is findable in the logs
      // rather than being an anonymous "Resend error".
      console.error(`[email] FAILED to ${to} — "${subject}" — ${res.status} ${await res.text()}`);
      return false;
    }
    return true;
  } catch (err) {
    console.error(`[email] threw sending to ${to} — "${subject}":`, err);
    return false;
  }
}

function shell(inner: string) {
  const name = process.env.MARKET_NAME || "Community Harvest";
  return `
  <div style="background:#f3f4f6;padding:28px 12px;font-family:-apple-system,'Segoe UI',Helvetica,Arial,sans-serif;color:#111827;">
    <div style="max-width:480px;margin:0 auto;background:#ffffff;border:1px solid #e5e7eb;border-radius:16px;padding:32px 28px;text-align:center;box-shadow:0 1px 3px rgba(0,0,0,0.06);">
      <img src="${baseUrl()}/wordmark-email.png" alt="${name}" width="210" style="width:210px;max-width:74%;height:auto;margin:0 auto 8px;display:block;" />
      <div style="font-weight:600;font-size:10px;letter-spacing:.16em;color:#9ca3af;margin-bottom:22px;">FOOD AND CRAFT MARKET \u00b7 NOBLE, OK</div>
      ${inner}
    </div>
    <div style="max-width:480px;margin:14px auto 0;text-align:center;font-size:11px;color:#9ca3af;">
      ${name} \u00b7 510 N Main St, Noble, OK 73068 \ud83c\udf3e
    </div>
  </div>`;
}

export async function sendSaleEmail(
  vendor: { email: string; businessName: string },
  lines: { name: string; quantity: number; priceCents: number; vendorNetCents: number }[]
) {
  const rows = lines
    .map((l) => `${l.quantity}&times; ${l.name} &mdash; $${((l.priceCents * l.quantity) / 100).toFixed(2)}`)
    .join("<br>");
  const net = lines.reduce((n, l) => n + l.vendorNetCents, 0);
  const inner = `
    <h2 style="font-size:20px;font-weight:800;color:#111827;margin:0 0 8px;letter-spacing:-0.02em;">You made a sale! 🎉</h2>
    <div style="text-align:left;background:#fafafa;border:1px solid #e5e7eb;border-radius:12px;padding:16px 18px;margin-bottom:12px;">
      <div style="font-weight:600;font-size:14px;color:#111827;">${rows}</div>
      <div style="font-size:14px;font-weight:700;color:#111827;margin-top:8px;">Your net: $${(net / 100).toFixed(2)}</div>
    </div>
    <p style="font-size:12px;color:#9ca3af;margin:0;">Log in to see your live inventory and balance: <a href="${baseUrl()}">${baseUrl().replace("https://", "")}</a></p>`;
  await send(vendor.email, `You made a sale! ${lines[0].name}${lines.length > 1 ? " + more" : ""}`, shell(inner));
}

function installBlock(phoneType: string): string {
  const iphone = `
    <div style="text-align:left;background:#fafafa;border:1px solid #e5e7eb;border-radius:12px;padding:16px 18px;margin:10px 0;">
      <div style="font-weight:800;font-size:14px;margin-bottom:6px;">\ud83d\udcf1 Put the vendor app on your iPhone</div>
      <div style="font-size:13px;line-height:1.7;">
        1. Open <b>Safari</b> and go to <a href="${baseUrl()}">market.dailybreadbaked.com</a><br>
        2. Tap the <b>Share</b> button (square with the up arrow, bottom center)<br>
        3. Scroll down, tap <b>&ldquo;Add to Home Screen&rdquo;</b>, then <b>Add</b><br>
        4. Open the new icon and log in<br>
        5. For sale alerts: <b>\u2699\ufe0f SETTINGS \u2192 SALE ALERTS \u2192 TURN ON</b> (iOS 16.4+, from the icon only)
      </div>
    </div>`;
  const android = `
    <div style="text-align:left;background:#fafafa;border:1px solid #e5e7eb;border-radius:12px;padding:16px 18px;margin:10px 0;">
      <div style="font-weight:800;font-size:14px;margin-bottom:6px;">\ud83e\udd16 Put the vendor app on your Android</div>
      <div style="font-size:13px;line-height:1.7;">
        1. Open <b>Chrome</b> and go to <a href="${baseUrl()}">market.dailybreadbaked.com</a><br>
        2. Tap the <b>\u22ee menu</b> (top right)<br>
        3. Tap <b>&ldquo;Add to Home screen&rdquo;</b> (or <b>&ldquo;Install app&rdquo;</b>), then confirm<br>
        4. Open the new icon and log in<br>
        5. For sale alerts: <b>\u2699\ufe0f SETTINGS \u2192 SALE ALERTS \u2192 TURN ON</b>
      </div>
    </div>`;
  if (phoneType === "IPHONE") return iphone;
  if (phoneType === "ANDROID") return android;
  return `<p style="font-size:13px;color:#374151;">Want the portal as an app icon on your phone, with sale notifications? Follow the 2-minute guide: <a href="${baseUrl()}/guide"><b>${baseUrl().replace("https://", "")}/guide</b></a></p>`;
}

export async function sendWelcomeEmail(
  vendor: { email: string; businessName: string; code: string },
  tempPassword: string
) {
  const inner = `
    <h2 style="font-size:20px;font-weight:800;color:#111827;margin:0 0 8px;letter-spacing:-0.02em;">Welcome, ${vendor.businessName}!</h2>
    <p style="font-size:14px;color:#6b7280;">Your vendor account is ready. Log in to add items, set prices, and print your barcode labels.</p>
    <div style="text-align:left;background:#fafafa;border:1px solid #e5e7eb;border-radius:12px;padding:16px 18px;margin:10px 0;">
      <div style="font-size:14px;"><b>Login:</b> ${vendor.email}</div>
      <div style="font-size:14px;"><b>Temporary password:</b> ${tempPassword}</div>
      <div style="font-size:14px;"><b>Vendor code:</b> ${vendor.code}</div>
    </div>
    <br>
    <a href="${baseUrl()}" style="display:inline-block;background:#111827;color:#ffffff;font-weight:600;font-size:14px;padding:13px 26px;border-radius:10px;text-decoration:none;">Log in</a>
    <p style="font-size:12px;color:#9ca3af;margin-top:12px;">Please change your password after your first login.</p>`;
  await send(vendor.email, "Your vendor account is ready", shell(inner));
}

export async function sendPasswordResetEmail(
  vendor: { email: string; businessName: string },
  tempPassword: string
) {
  const inner = `
    <h2 style="font-size:20px;font-weight:800;color:#111827;margin:0 0 8px;letter-spacing:-0.02em;">Password reset</h2>
    <p style="font-size:14px;color:#6b7280;">Hi ${vendor.businessName} &mdash; here&rsquo;s your new temporary password for the vendor portal.</p>
    <div style="text-align:left;background:#fafafa;border:1px solid #e5e7eb;border-radius:12px;padding:16px 18px;margin:10px 0;">
      <div style="font-size:14px;"><b>Login:</b> ${vendor.email}</div>
      <div style="font-size:14px;"><b>Temporary password:</b> ${tempPassword}</div>
    </div>
    <br>
    <a href="${baseUrl()}" style="display:inline-block;background:#111827;color:#ffffff;font-weight:600;font-size:14px;padding:13px 26px;border-radius:10px;text-decoration:none;">Log in</a>
    <p style="font-size:12px;color:#9ca3af;margin-top:12px;">Please change it after you sign in.</p>`;
  await send(vendor.email, "Your password was reset", shell(inner));
}

/**
 * Self-serve reset: the vendor asked for this themselves from the login page,
 * and the link lets them choose their own password.
 *
 * Deliberately NOT sendPasswordResetEmail above — that one carries an
 * admin-generated temporary password the vendor then has to change. This one
 * carries no credential at all, only a link that stops working in an hour or
 * the moment the password changes.
 */
export async function sendVendorResetLinkEmail(to: string, businessName: string, link: string) {
  const inner = `
    <h2 style="font-size:20px;font-weight:800;color:#111827;margin:0 0 8px;letter-spacing:-0.02em;">Reset your password</h2>
    <p style="font-size:14px;color:#374151;">Hi ${businessName} &mdash; someone asked to reset the password for your Community Harvest vendor portal. Use the button below to choose a new one.</p>
    <p style="margin:18px 0;"><a href="${link}" style="background:#111827;color:#ffffff;padding:13px 26px;text-decoration:none;font-weight:600;font-size:14px;border-radius:10px;display:inline-block;">Choose a new password</a></p>
    <div style="text-align:left;background:#fafafa;border:1px solid #e5e7eb;border-radius:12px;padding:16px 18px;margin:10px 0;">
      <div style="font-size:13px;color:#374151;line-height:1.6;">
        <b>This link expires in one hour</b>, and it only works once &mdash; as soon as you set a new password it stops working.
      </div>
    </div>
    <p style="font-size:12px;color:#9ca3af;margin-top:12px;">Didn&rsquo;t ask for this? You can ignore this email &mdash; your password hasn&rsquo;t changed and nothing will happen.</p>
    <p style="font-size:11px;color:#9ca3af;word-break:break-all;margin-top:10px;">If the button doesn&rsquo;t work, paste this into your browser:<br><a href="${link}" style="color:#9ca3af;">${link}</a></p>`;
  await send(to, "Reset your vendor portal password", shell(inner));
}

export async function sendDailySummaryEmail(
  vendor: { email: string; businessName: string },
  day: string,
  lines: { name: string; quantity: number; grossCents: number }[],
  grossCents: number,
  netCents: number,
  refundNoteCents: number
) {
  const rows = lines
    .map((l) => `${l.quantity}&times; ${l.name} &mdash; $${(l.grossCents / 100).toFixed(2)}`)
    .join("<br>");
  const inner = `
    <h2 style="font-size:20px;font-weight:800;color:#111827;margin:0 0 8px;letter-spacing:-0.02em;">Your sales today &mdash; ${day}</h2>
    <div style="text-align:left;background:#fafafa;border:1px solid #e5e7eb;border-radius:12px;padding:16px 18px;margin-bottom:12px;">
      <div style="font-weight:600;font-size:14px;color:#111827;">${rows}</div>
      <div style="font-size:14px;color:#111827;margin-top:8px;border-top:1px solid #e5e7eb;padding-top:6px;">Gross: $${(grossCents / 100).toFixed(2)}</div>
      ${refundNoteCents > 0 ? `<div style="font-size:13px;color:#111827;">Refunds today: &minus;$${(refundNoteCents / 100).toFixed(2)}</div>` : ""}
      <div style="font-size:15px;font-weight:700;color:#111827;">Your net: $${(netCents / 100).toFixed(2)}</div>
    </div>
    <p style="font-size:12px;color:#9ca3af;margin:0;">Full detail and your running balance: <a href="${baseUrl()}">${baseUrl().replace("https://", "")}</a><br>Want instant alerts instead of this email? Log in and turn on Sale Alerts.</p>`;
  await send(vendor.email, `Your sales today at Community Harvest`, shell(inner));
}

const THREAD_LABEL: Record<string, string> = { PREORDER: "pre-order", REQUEST: "request", COMPLAINT: "complaint" };

export async function sendThreadLinkEmail(
  to: string, customerName: string, vendorName: string, type: string, token: string, isReply: boolean
) {
  const label = THREAD_LABEL[type] || "message";
  const url = `${baseUrl()}/t/${token}`;
  const inner = `
    <h2 style="font-size:20px;font-weight:800;color:#111827;margin:0 0 8px;letter-spacing:-0.02em;">${isReply ? `${vendorName} replied` : `Your ${label.toLowerCase()} was sent`}</h2>
    <p style="font-size:14px;color:#6b7280;">Hi ${customerName} &mdash; ${isReply ? `there&rsquo;s a new reply on your ${label} to ${vendorName}.` : `your ${label} went to ${vendorName}. Replies land on your private page:`}</p>
    <br>
    <a href="${url}" style="display:inline-block;background:#111827;color:#ffffff;font-weight:600;font-size:14px;padding:13px 26px;border-radius:10px;text-decoration:none;">View the conversation</a>
    <p style="font-size:12px;color:#9ca3af;margin-top:12px;">Keep this email &mdash; the link is your key to the conversation.</p>`;
  await send(to, isReply ? `${vendorName} replied to your ${label}` : `Your ${label} to ${vendorName}`, shell(inner));
}

export async function sendVendorInboxEmail(
  vendor: { email: string; businessName: string }, type: string, customerName: string
) {
  const label = THREAD_LABEL[type] || "message";
  const inner = `
    <h2 style="font-size:20px;font-weight:800;color:#111827;margin:0 0 8px;letter-spacing:-0.02em;">New ${label.toLowerCase()} 📩</h2>
    <p style="font-size:14px;color:#6b7280;">${customerName} sent you a ${label}. Reply from your vendor portal inbox.</p>
    <br>
    <a href="${baseUrl()}" style="display:inline-block;background:#111827;color:#ffffff;font-weight:600;font-size:14px;padding:13px 26px;border-radius:10px;text-decoration:none;">Open your inbox</a>`;
  await send(vendor.email, `New ${label} from ${customerName}`, shell(inner));
}

export async function sendPreorderAcceptedEmail(
  to: string, customerName: string, vendorName: string,
  description: string, totalCents: number, expectedDate: string, payToken: string, threadToken: string
) {
  const payUrl = `${baseUrl()}/pay/${payToken}`;
  const inner = `
    <h2 style="font-size:20px;font-weight:800;color:#111827;margin:0 0 8px;letter-spacing:-0.02em;">Pre-order accepted ✅</h2>
    <p style="font-size:14px;color:#6b7280;">Hi ${customerName} &mdash; ${vendorName} accepted your pre-order.</p>
    <div style="text-align:left;background:#fafafa;border:1px solid #e5e7eb;border-radius:12px;padding:16px 18px;margin:10px 0;">
      <div style="font-size:14px;">${description}</div>
      <div style="font-size:14px;margin-top:6px;"><b>Total (tax included): $${(totalCents / 100).toFixed(2)}</b></div>
      <div style="font-size:13px;">Ready/expected: <b>${expectedDate}</b></div>
    </div>
    <br>
    <a href="${payUrl}" style="display:inline-block;background:#111827;color:#ffffff;font-weight:600;font-size:14px;padding:13px 26px;border-radius:10px;text-decoration:none;">Pay now &mdash; secure online</a>
    <p style="font-size:12px;color:#9ca3af;margin-top:12px;">Card payment is handled by Stripe. Conversation: <a href="${baseUrl()}/t/${threadToken}">reply here</a>.</p>`;
  await send(to, `Pre-order accepted by ${vendorName} — pay online`, shell(inner));
}

export async function sendPreorderPaidEmail(
  to: string, customerName: string, vendorName: string,
  description: string, totalCents: number, expectedDate: string, threadToken: string
) {
  const inner = `
    <h2 style="font-size:20px;font-weight:800;color:#111827;margin:0 0 8px;letter-spacing:-0.02em;">Payment received ✅</h2>
    <p style="font-size:14px;color:#6b7280;">Thanks ${customerName} &mdash; your pre-order with ${vendorName} is paid and confirmed.</p>
    <div style="text-align:left;background:#fafafa;border:1px solid #e5e7eb;border-radius:12px;padding:16px 18px;margin:10px 0;">
      <div style="font-size:14px;">${description}</div>
      <div style="font-size:14px;margin-top:6px;"><b>Paid: $${(totalCents / 100).toFixed(2)}</b> (tax included)</div>
      <div style="font-size:13px;">Ready/expected: <b>${expectedDate}</b></div>
    </div>
    <p style="font-size:12px;color:#9ca3af;">Questions? <a href="${baseUrl()}/t/${threadToken}">Message ${vendorName} here</a>. Pick up at Community Harvest, Noble OK.</p>`;
  await send(to, `Paid ✓ — your pre-order with ${vendorName}`, shell(inner));
}

export async function sendApplicationReceivedEmail(
  to: string,
  contactName: string,
  businessName: string,
  space?: { spaceName?: string; terms?: string; waitlistPosition?: number }
) {
  const pos = space?.waitlistPosition || 0;
  const what = space?.spaceName
    ? `<p style="font-size:14px;color:#374151;">You asked about <b>${space.spaceName}</b>${space.terms ? ` &mdash; ${space.terms}` : ""}.</p>`
    : "";
  /* Told plainly, and told now. Somebody who finds out weeks later that they
     were on a list the whole time is right to be annoyed. */
  const queue = pos > 0
    ? `<p style="font-size:14px;color:#92400e;background:#fffbeb;border:1px solid #fde68a;border-radius:10px;padding:12px 14px;text-align:left;">That one is full at the moment, so you&rsquo;re on the <b>waiting list at number ${pos}</b>. We work down the list in the order applications arrive, and we&rsquo;ll be in touch the moment a space frees up.</p>`
    : `<p style="font-size:14px;color:#6b7280;">We review every application personally and you&rsquo;ll hear back from us soon.</p>`;
  const inner = `
    <h2 style="font-size:20px;font-weight:800;color:#111827;margin:0 0 8px;letter-spacing:-0.02em;">${pos > 0 ? "You&rsquo;re on the list" : "Application received ✅"}</h2>
    <p style="font-size:14px;color:#6b7280;">Hi ${esc(contactName)} &mdash; we got your vendor application for <b>${esc(businessName)}</b>.</p>
    ${what}
    ${queue}`;
  await send(
    to,
    pos > 0 ? "You're on the waiting list — Community Harvest" : "We got your vendor application — Community Harvest",
    shell(inner)
  );
}

export async function sendApplicationDecisionEmail(to: string, contactName: string, businessName: string, accepted: boolean, reason: string) {
  const inner = accepted
    ? `
    <h2 style="font-size:20px;font-weight:800;color:#111827;margin:0 0 8px;letter-spacing:-0.02em;">Welcome to Community Harvest 🎉</h2>
    <p style="font-size:14px;color:#6b7280;">Hi ${contactName} &mdash; great news: <b>${businessName}</b> has been accepted as a vendor!</p>
    <div style="text-align:left;background:#fafafa;border:1px solid #e5e7eb;border-radius:12px;padding:16px 18px;margin:10px 0;">
      <b style="font-size:14px;">What happens next</b>
      <div style="font-size:13.5;margin-top:4px;">Someone from the market will be <b>calling you shortly</b> to get you set up with next steps &mdash; your booth, your vendor account, barcode labels, and your first market day.</div>
    </div>
    <p style="font-size:12px;color:#9ca3af;">Community Harvest — Food and Craft Market · Noble, Oklahoma</p>`
    : `
    <h2 style="font-size:20px;font-weight:800;color:#111827;margin:0 0 8px;letter-spacing:-0.02em;">About your application</h2>
    <p style="font-size:14px;color:#6b7280;">Hi ${contactName} &mdash; thank you for applying to Community Harvest with <b>${businessName}</b>. After careful review we aren&rsquo;t able to offer a booth right now.${reason ? `<br><br>${reason}` : ""}</p>
    <p style="font-size:13px;color:#6b7280;">Our vendor mix changes through the year &mdash; you&rsquo;re welcome to apply again down the road.</p>`;
  await send(to, accepted ? "You're in! Next steps — Community Harvest" : "Your Community Harvest application", shell(inner));
}

export async function sendTentConfirmEmail(to: string, name: string, date: string, token: string, viaCredit: boolean) {
  const inner = `
    <h2 style="font-size:20px;font-weight:800;color:#111827;margin:0 0 8px;letter-spacing:-0.02em;">Tent spot confirmed ⛺</h2>
    <p style="font-size:14px;color:#6b7280;">Hi ${name} &mdash; your outdoor tent spot at Community Harvest is booked for:</p>
    <div style="display:inline-block;background:#fafafa;border:1px solid #e5e7eb;border-radius:12px;padding:14px 20px;margin:8px 0;">
      <div style="font-size:17px;font-weight:900;">${date}</div>
      <div style="font-size:13px;margin-top:4px;">${viaCredit ? "Booked with your weather credit &mdash; deposit already covered." : "Deposit paid: $12.50"}</div>
      <div style="font-size:13px;"><b>Balance due at the front desk when you set up: $12.50</b> (day rate $25 total)</div>
    </div>
    <p style="font-size:12.5px;color:#6b7280;"><b>Bring your own tent and tables</b> &mdash; the market doesn&rsquo;t supply them. Your tent must be manned by you all day &mdash; outdoor sales are yours, hand to hand.
    Weather looking bad? If we call a weather day, your deposit converts to a credit good for any future date.</p>
    <p style="font-size:11px;color:#9ca3af;">Keep this email &mdash; your booking link: ${baseUrl()}/tents?manage=${token}</p>`;
  await send(to, `Tent spot confirmed — ${date}`, shell(inner));
}

export async function sendTentWeatherCreditEmail(to: string, name: string, date: string, token: string) {
  const inner = `
    <h2 style="font-size:20px;font-weight:800;color:#111827;margin:0 0 8px;letter-spacing:-0.02em;">Weather day — your deposit is safe ⛈</h2>
    <p style="font-size:14px;color:#6b7280;">Hi ${name} &mdash; we called a weather day for <b>${date}</b>, so outdoor tents are off.
    Your $12.50 deposit is now a <b>credit good for any future tent date</b> &mdash; pick a new day and it books with no new deposit:</p>
    <br>
    <a href="${baseUrl()}/tents?credit=${token}" style="display:inline-block;background:#111827;color:#ffffff;font-weight:600;font-size:14px;padding:13px 26px;border-radius:10px;text-decoration:none;">Pick a new date</a>`;
  await send(to, `Weather day — your tent deposit became a credit`, shell(inner));
}

export async function sendSelfCheckoutReceiptEmail(
  to: string, number: number,
  lines: { name: string; quantity: number; priceCents: number }[],
  subtotalCents: number, taxCents: number, totalCents: number
) {
  const rows = lines.map((l) => `<div style="display:flex;justify-content:space-between;font-size:13.5px;padding:3px 0;"><span>${l.quantity}&times; ${l.name}</span><b>$${((l.priceCents * l.quantity) / 100).toFixed(2)}</b></div>`).join("");
  const inner = `
    <h2 style="font-size:20px;font-weight:800;color:#111827;margin:0 0 8px;letter-spacing:-0.02em;">Receipt #${number} ✅</h2>
    <p style="font-size:14px;color:#6b7280;">Thanks for shopping Community Harvest! Here&rsquo;s your self-checkout receipt.</p>
    <div style="text-align:left;background:#fafafa;border:1px solid #e5e7eb;border-radius:12px;padding:16px 18px;margin:8px 0;min-width:240px;">
      ${rows}
      <div style="border-top:1px solid #e5e7eb;margin-top:6px;padding-top:6px;font-size:13.5px;display:flex;justify-content:space-between;"><span>Subtotal</span><b>$${(subtotalCents / 100).toFixed(2)}</b></div>
      <div style="font-size:13.5px;display:flex;justify-content:space-between;"><span>Sales tax</span><b>$${(taxCents / 100).toFixed(2)}</b></div>
      <div style="font-size:15px;display:flex;justify-content:space-between;"><span><b>TOTAL</b></span><b>$${(totalCents / 100).toFixed(2)}</b></div>
    </div>
    <p style="font-size:12px;color:#9ca3af;">Community Harvest — Food and Craft Market · Noble, Oklahoma</p>`;
  await send(to, `Receipt #${number} — Community Harvest`, shell(inner + `<p style="font-size:11px;color:#9ca3af;margin:14px 0 0;">All sales final — no refunds or exchanges.</p>`));
}

export async function sendContractSignEmail(to: string, businessName: string, link: string) {
  const inner = `
    <h2 style="font-size:20px;font-weight:800;color:#111827;margin:0 0 8px;letter-spacing:-0.02em;">Your booth agreement is ready \u270d\ufe0f</h2>
    <p style="font-size:14px;color:#374151;">Hi ${businessName} — your Community Harvest booth rental agreement is ready to review and sign. The packet includes your agreement, your application, and the Market Rules.</p>
    <p style="margin:18px 0;"><a href="${link}" style="background:#111827;color:#ffffff;padding:13px 26px;text-decoration:none;font-weight:600;font-size:14px;border-radius:10px;display:inline-block;">Review &amp; sign</a></p>
    <p style="font-size:12px;color:#9ca3af;">Sign right on your phone with your finger. This link is private to you — don&rsquo;t forward it. Questions? Just reply to this email.</p>`;
  await send(to, "Your booth agreement is ready to sign — Community Harvest", shell(inner + `<p style="font-size:11px;color:#9ca3af;margin:14px 0 0;">All sales final — no refunds or exchanges.</p>`));
  const marketCopy = process.env.MARKET_NOTIFY_EMAIL || "";
  if (marketCopy) {
    try { await send(marketCopy, `[Market copy] Agreement sent to ${businessName}`, shell(`<p style="font-size:14px;color:#374151;">A signing link was just emailed to <b>${businessName}</b> (${to}). Their private link, for your records:</p><p style="font-size:12px;word-break:break-all;"><a href="${link}">${link}</a></p><p style="font-size:12px;color:#9ca3af;">You&rsquo;ll get a push the moment they open it.</p>`)); } catch {}
  }
}

/**
 * Nudge for an agreement that's been sent but not signed.
 *
 * Firm and specific about what's actually at stake — the booth isn't held —
 * without naming a deadline the market would then have to enforce.
 */
export async function sendAgreementReminderEmail(
  to: string,
  businessName: string,
  link: string,
  boothLabel: string,
  monthlyRentCents: number,
  sentDaysAgo: number
) {
  const rent = `$${(monthlyRentCents / 100).toFixed(2)}`;
  const when =
    sentDaysAgo <= 1 ? "yesterday"
    : sentDaysAgo < 14 ? `${sentDaysAgo} days ago`
    : sentDaysAgo < 60 ? `about ${Math.round(sentDaysAgo / 7)} weeks ago`
    : "a while back";
  const inner = `
    <h2 style="font-size:20px;font-weight:800;color:#111827;margin:0 0 8px;letter-spacing:-0.02em;">Still holding a spot for you</h2>
    <p style="font-size:14px;color:#374151;">Hi ${businessName} — we sent your booth agreement ${when} and haven&rsquo;t seen it come back yet. It only takes a minute, and you can sign right on your phone with your finger.</p>
    <div style="background:#fffbeb;border:1px solid #fde68a;border-radius:12px;padding:14px 16px;margin:18px 0;text-align:left;">
      <div style="font-size:13px;font-weight:700;color:#b45309;margin-bottom:4px;">Your booth isn&rsquo;t reserved yet</div>
      <div style="font-size:13px;color:#92400e;line-height:1.55;">Booth space isn&rsquo;t held until the agreement is signed <b>and</b> the first month is paid. Spaces are assigned first come, first served — so until both are done, someone else can take it.</div>
    </div>
    <table role="presentation" style="width:100%;font-size:13px;color:#374151;margin:0 0 18px;">
      <tr><td style="text-align:left;padding:3px 0;color:#6b7280;">Booth</td><td style="text-align:right;padding:3px 0;font-weight:600;">${boothLabel}</td></tr>
      <tr><td style="text-align:left;padding:3px 0;color:#6b7280;">Monthly rent</td><td style="text-align:right;padding:3px 0;font-weight:600;">${rent}</td></tr>
    </table>
    <p style="margin:18px 0;"><a href="${link}" style="background:#111827;color:#ffffff;padding:13px 26px;text-decoration:none;font-weight:600;font-size:14px;border-radius:10px;display:inline-block;">Review &amp; sign my agreement</a></p>
    <p style="font-size:12px;color:#9ca3af;">Changed your mind, or need different terms? Just reply to this email and let us know — no hard feelings either way.</p>`;
  await send(to, `Reminder: your booth agreement is still waiting — ${process.env.MARKET_NAME || "Community Harvest"}`, shell(inner));
}

export async function sendExecutedContractEmail(to: string, businessName: string, link: string, phoneType: string = "") {
  const inner = `
    <h2 style="font-size:20px;font-weight:800;color:#111827;margin:0 0 8px;letter-spacing:-0.02em;">Your agreement is fully signed \u2705</h2>
    <p style="font-size:14px;color:#374151;">Hi ${businessName} — both you and Community Harvest have signed your booth rental agreement. It&rsquo;s official! Your copy (agreement, application, and Market Rules, with both signatures) is at the link below — open it anytime, and use the print button to save a PDF for your records.</p>
    <p style="margin:18px 0;"><a href="${link}" style="background:#111827;color:#ffffff;padding:13px 26px;text-decoration:none;font-weight:600;font-size:14px;border-radius:10px;display:inline-block;">View &amp; print my signed agreement</a></p>
    <p style="font-size:12px;color:#9ca3af;">Welcome to the vendor family. \ud83c\udf3e</p>
    ${installBlock(phoneType)}
    <p style="font-size:12px;color:#9ca3af;">Full guide for either phone, anytime: <a href="${baseUrl()}/guide">${baseUrl().replace("https://", "")}/guide</a></p>`;
  await send(to, "Fully signed — your Community Harvest booth agreement \u2705", shell(inner + `<p style="font-size:11px;color:#9ca3af;margin:14px 0 0;">All sales final — no refunds or exchanges.</p>`));
}

export async function sendSetupGuideEmail(to: string, businessName: string, phoneType: string = "") {
  const inner = `
    <h2 style="font-size:20px;font-weight:800;color:#111827;margin:0 0 8px;letter-spacing:-0.02em;">Your vendor setup guide \ud83c\udf3e</h2>
    <p style="font-size:14px;color:#374151;">Hi ${businessName} — here&rsquo;s your Community Harvest setup guide again: how to put the vendor app on your phone, add products, print barcode labels, and run your booth.</p>
    <p style="margin:14px 0 4px;"><a href="${baseUrl()}" style="background:#111827;color:#ffffff;padding:13px 26px;text-decoration:none;font-weight:600;font-size:14px;border-radius:10px;display:inline-block;">🔑 Open your vendor portal</a></p>
    ${installBlock(phoneType)}
    <p style="margin:16px 0;"><a href="${baseUrl()}/guide" style="background:#111827;color:#ffffff;padding:13px 26px;text-decoration:none;font-weight:600;font-size:14px;border-radius:10px;display:inline-block;">Open the full guide</a></p>
    <p style="font-size:12px;color:#9ca3af;">Covers everything: products, labels (and which sticker sheets to buy), restocking, pre-orders, your public page, and getting paid. Stuck? Just reply to this email.</p>`;
  await send(to, "Your vendor setup guide — Community Harvest", shell(inner + `<p style="font-size:11px;color:#9ca3af;margin:14px 0 0;">All sales final — no refunds or exchanges.</p>`));
}

export async function sendCustomerReceiptEmail(
  to: string, number: number,
  lines: { name: string; quantity: number; priceCents: number }[],
  subtotalCents: number, taxCents: number, discountCents: number, totalCents: number, points: number, saleSavingsCents: number = 0
) {
  const rows = lines.map((l) => `<div style="display:flex;justify-content:space-between;font-size:13.5px;padding:3px 0;"><span>${l.quantity}&times; ${l.name}</span><b>$${((l.priceCents * l.quantity) / 100).toFixed(2)}</b></div>`).join("");
  const toGo = Math.max(0, 100 - (points % 100));
  const inner = `
    <h2 style="font-size:20px;font-weight:800;color:#111827;margin:0 0 8px;letter-spacing:-0.02em;">Receipt #${number} \u2705</h2>
    <p style="font-size:14px;color:#6b7280;margin:0 0 14px;">Thanks for shopping local!</p>
    <div style="text-align:left;background:#fafafa;border:1px solid #e5e7eb;border-radius:12px;padding:16px 18px;margin-bottom:14px;">
      ${rows}
      <div style="border-top:1px solid #e5e7eb;margin-top:8px;padding-top:8px;font-size:13.5px;display:flex;justify-content:space-between;"><span>Subtotal</span><b>$${((subtotalCents + saleSavingsCents) / 100).toFixed(2)}</b></div>
      ${saleSavingsCents > 0 ? `<div style="font-size:13.5px;display:flex;justify-content:space-between;color:#b91c1c;"><span>\ud83c\udff7\ufe0f Sale savings</span><b>\u2212$${(saleSavingsCents / 100).toFixed(2)}</b></div>` : ""}
      <div style="font-size:13.5px;display:flex;justify-content:space-between;"><span>Sales tax</span><b>$${(taxCents / 100).toFixed(2)}</b></div>
      ${discountCents > 0 ? `<div style="font-size:13.5px;display:flex;justify-content:space-between;color:#15803d;"><span>Rewards discount</span><b>\u2212$${(discountCents / 100).toFixed(2)}</b></div>` : ""}
      <div style="font-size:15px;display:flex;justify-content:space-between;"><span><b>Total</b></span><b>$${(totalCents / 100).toFixed(2)}</b></div>
    </div>
    <div style="background:#f0fdf4;border:1px solid #bbf7d0;border-radius:12px;padding:12px 16px;">
      <div style="font-size:14px;color:#15803d;"><b>\u2b50 You have ${points} reward points</b></div>
      <div style="font-size:12px;color:#374151;margin-top:2px;">${points >= 100 ? "You&rsquo;ve earned $5 off — just say so at the register!" : `${toGo} more points and $5 comes off your next visit. You earn 1 point per $2.`}</div>
    </div>`;
  await send(to, `Receipt #${number} — Community Harvest`, shell(inner + `<p style="font-size:11px;color:#9ca3af;margin:14px 0 0;">All sales final — no refunds or exchanges.</p>`));
}

export async function sendFollowConfirmEmail(to: string, businessName: string, code: string, token: string) {
  const inner = `
    <div style="font-size:34px;line-height:1;">\ud83d\udd14</div>
    <h2 style="font-size:20px;font-weight:800;color:#111827;margin:6px 0 8px;letter-spacing:-0.02em;">You&rsquo;re following ${businessName}</h2>
    <p style="font-size:14px;color:#6b7280;margin:0 0 16px;">We&rsquo;ll email you when they restock at Community Harvest — at most one heads-up a day, only when there&rsquo;s something on the shelf.</p>
    <a href="${baseUrl()}/v/${code}" style="display:inline-block;background:#111827;color:#ffffff;font-weight:600;font-size:14px;padding:13px 26px;border-radius:10px;text-decoration:none;">See their booth</a>
    <p style="font-size:11px;color:#9ca3af;margin:16px 0 0;"><a href="${baseUrl()}/u/${token}" style="color:#9ca3af;">Unsubscribe from all alerts</a></p>`;
  await send(to, `Following ${businessName} — Community Harvest`, shell(inner + `<p style="font-size:11px;color:#9ca3af;margin:14px 0 0;">All sales final — no refunds or exchanges.</p>`));
}

export async function sendRestockAlertEmail(to: string, businessName: string, code: string, items: { name: string; priceCents: number }[], token: string) {
  const rows = items.map((i) => `<div style="font-size:13.5px;padding:3px 0;display:flex;justify-content:space-between;"><span>${i.name}</span><b>$${(i.priceCents / 100).toFixed(2)}</b></div>`).join("");
  const inner = `
    <div style="font-size:34px;line-height:1;">\ud83c\udf3e</div>
    <h2 style="font-size:20px;font-weight:800;color:#111827;margin:6px 0 8px;letter-spacing:-0.02em;">${businessName} just restocked!</h2>
    <p style="font-size:14px;color:#6b7280;margin:0 0 14px;">Fresh on the shelf right now at Community Harvest, Mon&ndash;Sat 8&ndash;6:</p>
    <div style="text-align:left;background:#fafafa;border:1px solid #e5e7eb;border-radius:12px;padding:16px 18px;margin-bottom:16px;">${rows}</div>
    <a href="${baseUrl()}/v/${code}" style="display:inline-block;background:#111827;color:#ffffff;font-weight:600;font-size:14px;padding:13px 26px;border-radius:10px;text-decoration:none;">See what&rsquo;s on their shelf</a>
    <p style="font-size:11px;color:#9ca3af;margin:16px 0 0;"><a href="${baseUrl()}/u/${token}" style="color:#9ca3af;">Unsubscribe</a></p>`;
  await send(to, `${businessName} just restocked \ud83c\udf3e`, shell(inner));
}

export async function sendRentChargedEmail(to: string, businessName: string, dueCents: number, feeCents: number, totalCents: number, last4: string) {
  const inner = `
    <h2 style="font-size:20px;font-weight:800;color:#111827;margin:0 0 8px;letter-spacing:-0.02em;">Rent settled \u2705</h2>
    <p style="font-size:14px;color:#6b7280;margin:0 0 14px;">Hi ${businessName} — your sales balance didn&rsquo;t fully cover this period&rsquo;s rent, so the remainder was charged to your card on file, per your vendor agreement.</p>
    <div style="text-align:left;background:#fafafa;border:1px solid #e5e7eb;border-radius:12px;padding:16px 18px;margin-bottom:14px;">
      <div style="font-size:13.5px;display:flex;justify-content:space-between;"><span>Rent balance due</span><b>$${(dueCents / 100).toFixed(2)}</b></div>
      <div style="font-size:13.5px;display:flex;justify-content:space-between;"><span>Card-processing adjustment (3%)</span><b>$${(feeCents / 100).toFixed(2)}</b></div>
      <div style="border-top:1px solid #e5e7eb;margin-top:8px;padding-top:8px;font-size:15px;display:flex;justify-content:space-between;"><span><b>Charged to card \u00b7\u00b7\u00b7\u00b7${last4}</b></span><b>$${(totalCents / 100).toFixed(2)}</b></div>
    </div>
    <p style="font-size:12px;color:#9ca3af;">Avoid the adjustment anytime by covering rent with sales or paying cash/check at the market. Your full statement is in your portal under \ud83d\udcb5 MONEY.</p>`;
  await send(to, "Rent settled — Community Harvest", shell(inner));
}

export async function sendFirstRentEmail(to: string, businessName: string, booth: string, monthlyCents: number, proratedCents: number, daysCharged: number, daysInMonth: number, startStr: string, hasCard: boolean, payToken: string = "") {
  const inner = `
    <h2 style="font-size:20px;font-weight:800;color:#111827;margin:0 0 8px;letter-spacing:-0.02em;">Your first month&rsquo;s rent \ud83e\uddfe</h2>
    <p style="font-size:14px;color:#6b7280;margin:0 0 14px;">Hi ${businessName} — your agreement is fully signed, so here&rsquo;s your first rent, prorated to your start date. It&rsquo;s posted to your vendor balance, not charged to a card.</p>
    <div style="text-align:left;background:#fafafa;border:1px solid #e5e7eb;border-radius:12px;padding:16px 18px;margin-bottom:14px;">
      <div style="font-size:13.5px;display:flex;justify-content:space-between;"><span>Booth ${booth} \u00b7 monthly rent</span><b>$${(monthlyCents / 100).toFixed(2)}</b></div>
      <div style="font-size:13.5px;display:flex;justify-content:space-between;"><span>Starting ${startStr} \u2192 ${daysCharged} of ${daysInMonth} days</span><b>\u00d7 ${daysCharged}/${daysInMonth}</b></div>
      <div style="border-top:1px solid #e5e7eb;margin-top:8px;padding-top:8px;font-size:15px;display:flex;justify-content:space-between;"><span><b>First month (prorated)</b></span><b>$${(proratedCents / 100).toFixed(2)}</b></div>
    </div>
    ${payToken ? `<p style="margin:2px 0 12px;"><a href="${baseUrl()}/rent/${payToken}" style="display:inline-block;background:#111827;color:#ffffff;font-weight:600;font-size:15px;padding:14px 30px;border-radius:10px;text-decoration:none;">\ud83d\udcb3 Pay &amp; set up autopay</a></p>` : ""}
    <p style="font-size:13px;color:#374151;"><b>One card payment covers your first month AND saves your card for automatic settlement going forward</b> (3% card-processing adjustment on card payments; cash or check at the market is fee-free). Your sales pay it down automatically — every sale credits your balance first. Whatever&rsquo;s left at settlement you can cover with cash or check (no fee)${hasCard ? ", or it can charge to your card on file (3% processing adjustment on the charged amount)" : ", or save a card on file in your portal for automatic settlement (3% processing adjustment applies only to card-charged amounts)"}. From next month, full rent posts on the 1st automatically.</p>
    <p style="margin:14px 0 0;"><a href="${baseUrl()}" style="display:inline-block;background:#111827;color:#ffffff;font-weight:600;font-size:14px;padding:13px 26px;border-radius:10px;text-decoration:none;">See my balance</a></p>`;
  await send(to, `First month's rent — booth ${booth} \u00b7 Community Harvest`, shell(inner));
}

export async function sendRentLinkEmail(to: string, businessName: string, booth: string, dueCents: number, feeCents: number, token: string) {
  const inner = dueCents > 0 ? `
    <h2 style="font-size:20px;font-weight:800;color:#111827;margin:0 0 8px;letter-spacing:-0.02em;">Your rent payment link \ud83d\udcb3</h2>
    <p style="font-size:14px;color:#6b7280;margin:0 0 14px;">Hi ${businessName} — here&rsquo;s the payment link for booth ${booth}. One card payment covers what&rsquo;s due AND saves your card for automatic settlement going forward.</p>
    <div style="text-align:left;background:#fafafa;border:1px solid #e5e7eb;border-radius:12px;padding:16px 18px;margin-bottom:14px;">
      <div style="font-size:13.5px;display:flex;justify-content:space-between;"><span>Rent due</span><b>$${(dueCents / 100).toFixed(2)}</b></div>
      <div style="font-size:13.5px;display:flex;justify-content:space-between;"><span>Card-processing adjustment (3%)</span><b>$${(feeCents / 100).toFixed(2)}</b></div>
      <div style="border-top:1px solid #e5e7eb;margin-top:8px;padding-top:8px;font-size:15px;display:flex;justify-content:space-between;"><span><b>Total</b></span><b>$${((dueCents + feeCents) / 100).toFixed(2)}</b></div>
    </div>
    <a href="${baseUrl()}/rent/${token}" style="display:inline-block;background:#111827;color:#ffffff;font-weight:600;font-size:15px;padding:14px 30px;border-radius:10px;text-decoration:none;">\ud83d\udcb3 Pay &amp; set up autopay</a>
    <p style="font-size:12px;color:#9ca3af;margin:16px 0 0;">Prefer cash or check? Pay at the market — no fee. Secure payment by Stripe.</p>` : `
    <h2 style="font-size:20px;font-weight:800;color:#111827;margin:0 0 8px;letter-spacing:-0.02em;">You&rsquo;re all paid up \u2705</h2>
    <p style="font-size:14px;color:#6b7280;margin:0 0 14px;">Hi ${businessName} — nothing is due for booth ${booth} right now. If you&rsquo;d like automatic settlement anyway, save a card in your portal under \ud83d\udcb5 MONEY.</p>`;
  await send(to, `Rent payment link — booth ${booth} \u00b7 Community Harvest`, shell(inner));
}

/**
 * "Connect your bank so we can pay you."
 *
 * There was no email for this at all, which is why most of the market still
 * had no direct deposit: the only way to ask was to catch somebody in person.
 *
 * NO LINK TO STRIPE IN HERE, deliberately. Stripe's onboarding links are
 * single-use, expire within minutes, and are minted against the vendor's own
 * logged-in session — one pasted into an email is dead before they read it.
 * So this points at their portal, where the button mints a fresh one.
 */
export async function sendPayoutSetupEmail(
  to: string,
  businessName: string,
  owedCents: number,
  unfinished: boolean
) {
  /* `unfinished` used to mean "Stripe is still waiting on a document". The
     market pays by bank transfer now, so it means "started the form and never
     finished it" — the wording differs, the signature doesn't, and no caller
     had to change. */
  void unfinished;

  const owedLine =
    owedCents > 0
      ? `<div style="text-align:left;background:#fffbeb;border:1px solid #fde68a;border-radius:12px;padding:14px 16px;margin-bottom:16px;font-size:14px;color:#92400e;">
           You have <b>$${(owedCents / 100).toFixed(2)}</b> waiting. It stays on your account until there&rsquo;s somewhere to send it.
         </div>`
      : "";

  const inner = `
    <div style="font-size:34px;line-height:1;">\ud83c\udfe6</div>
    <h2 style="font-size:20px;font-weight:800;color:#111827;margin:6px 0 8px;letter-spacing:-0.02em;">Set up direct deposit</h2>
    <p style="font-size:14px;color:#6b7280;margin:0 0 14px;">Hi ${businessName} — we need your bank details so we can pay you what you sell. It takes two minutes, and it&rsquo;s a one-off.</p>
    ${owedLine}
    <div style="text-align:left;background:#fafafa;border:1px solid #e5e7eb;border-radius:12px;padding:16px 18px;margin-bottom:16px;font-size:13.5px;color:#374151;">
      <b style="display:block;margin-bottom:8px;">How to do it</b>
      1. Log in to your vendor portal<br>
      2. Open the <b>Money</b> tab<br>
      3. Fill in the <b>Direct deposit</b> form — the two numbers along the bottom of a check<br>
      4. Type your name at the bottom to authorise the transfers
    </div>
    <a href="${baseUrl()}/vendor#money" style="display:inline-block;background:#111827;color:#ffffff;font-weight:600;font-size:15px;padding:14px 30px;border-radius:10px;text-decoration:none;">Open my Money tab</a>
    <p style="font-size:12px;color:#9ca3af;margin:16px 0 0;">Please don&rsquo;t send bank details by email or text — the form in your portal is the only place to put them. The market stores them encrypted and uses them for one thing: paying you.</p>`;
  await send(to, `Set up direct deposit \u00b7 Community Harvest`, shell(inner));
}

/**
 * A vendor's statement for a period, emailed.
 *
 * Deliberately a SUMMARY with the detail behind a link rather than every line
 * inline: a busy month is hundreds of rows, which no mail client renders well
 * and nobody reads on a phone. The figures that matter — what sold, what the
 * market took, what they were charged, where the account stands — are in the
 * body, and the line-by-line sits on the page they can print.
 */
export async function sendVendorStatementEmail(s: {
  vendor: { code: string; businessName: string; email: string };
  from: string;
  to: string;
  openingBalanceCents: number;
  closingBalanceCents: number;
  totals: {
    salesGrossCents: number; marketShareCents: number; refundsCents: number;
    rentChargedCents: number; rentPaidCents: number; paidOutCents: number;
    adjustmentsCents: number; unitsSold: number;
  };
  /** Built by buildVendorStatement, from the market's own payout day. */
  settlementNote: string;
  sales: unknown[];
  lines: unknown[];
}) {
  const m = (c: number) => `$${(c / 100).toFixed(2)}`;
  const nice = (iso: string) =>
    new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });

  const row = (label: string, value: string, strong = false) => `
    <div style="display:flex;justify-content:space-between;font-size:13.5px;padding:5px 0;${strong ? "border-top:1px solid #d1d5db;font-weight:700;margin-top:4px;padding-top:8px;" : ""}">
      <span>${label}</span><b>${value}</b>
    </div>`;

  const owed = s.closingBalanceCents;
  const standing =
    owed > 0
      ? `<div style="text-align:left;background:#ecfdf5;border:1px solid #a7f3d0;border-radius:12px;padding:14px 16px;margin:14px 0;font-size:14px;color:#065f46;">
           The market owes you <b>${m(owed)}</b> as of ${nice(s.to)}.
           <div style="font-size:12.5px;margin-top:6px;color:#047857;">${s.settlementNote}</div>
         </div>`
      : owed < 0
        ? `<div style="text-align:left;background:#fffbeb;border:1px solid #fde68a;border-radius:12px;padding:14px 16px;margin:14px 0;font-size:14px;color:#92400e;">
             Your account is <b>${m(-owed)}</b> behind as of ${nice(s.to)}.
           </div>`
        : `<div style="text-align:left;background:#fafafa;border:1px solid #e5e7eb;border-radius:12px;padding:14px 16px;margin:14px 0;font-size:14px;color:#374151;">
             Your account is square as of ${nice(s.to)}.
           </div>`;

  const inner = `
    <h2 style="font-size:20px;font-weight:800;color:#111827;margin:0 0 4px;letter-spacing:-0.02em;">Your statement</h2>
    <p style="font-size:13px;color:#6b7280;margin:0 0 14px;">${nice(s.from)} to ${nice(s.to)} \u00b7 ${s.vendor.businessName} (${s.vendor.code})</p>
    ${standing}
    <div style="text-align:left;background:#fafafa;border:1px solid #e5e7eb;border-radius:12px;padding:16px 18px;">
      ${row("Balance at the start", m(s.openingBalanceCents))}
      ${row(`Sold at the market${s.totals.unitsSold ? ` (${s.totals.unitsSold} item${s.totals.unitsSold === 1 ? "" : "s"})` : ""}`, m(s.totals.salesGrossCents))}
      ${row("Less the market's share", `\u2212${m(s.totals.marketShareCents)}`)}
      ${s.totals.refundsCents ? row("Refunds to customers", `\u2212${m(s.totals.refundsCents)}`) : ""}
      ${s.totals.rentChargedCents ? row("Booth rent charged", `\u2212${m(s.totals.rentChargedCents)}`) : ""}
      ${s.totals.rentPaidCents ? row("Rent you paid", `+${m(s.totals.rentPaidCents)}`) : ""}
      ${s.totals.adjustmentsCents ? row("Adjustments", `${s.totals.adjustmentsCents > 0 ? "+" : "\u2212"}${m(Math.abs(s.totals.adjustmentsCents))}`) : ""}
      ${s.totals.paidOutCents ? row("Already paid out to you", `\u2212${m(s.totals.paidOutCents)}`) : ""}
      ${row("Balance at the end", m(s.closingBalanceCents), true)}
    </div>
    <p style="margin:18px 0 6px;"><a href="${baseUrl()}/vendor#money" style="background:#111827;color:#ffffff;padding:13px 26px;text-decoration:none;font-weight:600;font-size:14px;border-radius:10px;display:inline-block;">See every line in your portal</a></p>
    <p style="font-size:12px;color:#9ca3af;margin:14px 0 0;">Every sale, refund and charge with its date and time is in your portal under \ud83d\udcb5 MONEY. This is a record of what moved through the market\u2019s books for you \u2014 it isn\u2019t tax advice and it isn\u2019t a 1099. Anything that looks wrong, tell the office and we\u2019ll go through it with you.</p>`;

  await send(s.vendor.email, `Your statement \u00b7 ${nice(s.from)} to ${nice(s.to)}`, shell(inner));
}

export async function sendViewingEmail(to: string, contactName: string, businessName: string, when: string) {
  const inner = `
    <div style="font-size:34px;line-height:1;">\ud83d\udccd</div>
    <h2 style="font-size:20px;font-weight:800;color:#111827;margin:6px 0 8px;letter-spacing:-0.02em;">Your booth viewing is set</h2>
    <p style="font-size:14px;color:#6b7280;margin:0 0 14px;">Hi ${contactName} — we&rsquo;d love to show ${businessName} around. Here&rsquo;s your viewing time:</p>
    <div style="display:inline-block;background:#fafafa;border:1px solid #e5e7eb;border-radius:12px;padding:14px 22px;font-size:16px;font-weight:800;margin-bottom:14px;">${when}</div>
    <p style="font-size:13px;color:#374151;">Community Harvest \u2014 <b>510 N Main St, Noble, OK 73068</b>. You&rsquo;ll see the booth spaces, the register setup, and how restocking works. Bring your questions! Need a different time? Just reply to this email.</p>`;
  await send(to, `Booth viewing \u2014 ${when} \u00b7 Community Harvest`, shell(inner));
}

/**
 * Their sign-in details for the market system.
 *
 * Sent when an owner or manager account is created or its password is reset.
 * The password is included because there is nowhere else to get it — it is
 * hashed the moment it's generated and never stored in readable form, so if
 * this email doesn't arrive, the only fix is to generate another one.
 *
 * `tempPassword` is omitted when only the role or email changed, so the same
 * template covers "here's your account" and "your access changed" without
 * mailing a password nobody asked to have reissued.
 */
export async function sendStaffAccessEmail(
  to: string,
  name: string,
  roleLabel: string,
  tempPassword: string,
  loginUrl: string
) {
  const inner = `
    <h2 style="font-size:20px;font-weight:800;color:#111827;margin:0 0 8px;letter-spacing:-0.02em;">Your Community Harvest sign-in</h2>
    <p style="font-size:14px;color:#374151;">Hi ${name} — your account for the market system is ready. You're set up as <b>${roleLabel}</b>.</p>
    <table role="presentation" style="width:100%;text-align:left;background:#fafafa;border:1px solid #e5e7eb;border-radius:12px;padding:4px 14px;margin:14px 0;font-size:13.5px;color:#374151;">
      <tr><td style="padding:6px 0;">Email</td><td style="padding:6px 0;text-align:right;"><b>${to}</b></td></tr>
      ${tempPassword
        ? `<tr><td style="padding:6px 0;">Password</td><td style="padding:6px 0;text-align:right;"><b style="font-family:'IBM Plex Mono',monospace;letter-spacing:0.04em;">${tempPassword}</b></td></tr>`
        : ""}
    </table>
    ${tempPassword
      ? `<p style="font-size:13px;color:#92400e;background:#fffbeb;border:1px solid #fde68a;border-radius:10px;padding:12px 14px;text-align:left;">Change this password once you&rsquo;re in — use the <b>My account</b> button at the bottom of the sidebar. Until you do, anyone who sees this email can sign in as you.</p>`
      : ""}
    <p style="margin:18px 0;"><a href="${loginUrl}" style="background:#111827;color:#ffffff;padding:13px 26px;text-decoration:none;font-weight:600;font-size:14px;border-radius:10px;display:inline-block;">Sign in</a></p>
    <p style="font-size:12px;color:#9ca3af;">Pick <b>Owner or manager</b> on the sign-in screen, not Employee — that tab is for the register PIN.</p>`;
  await send(to, `Your sign-in for ${process.env.MARKET_NAME || "Community Harvest"}`, shell(inner));
}

/**
 * A vendor's news, to the customers who asked to hear from that vendor.
 *
 * Only ever sent to people who explicitly followed this vendor, and never to
 * anyone who has unsubscribed — the caller filters, and the List-Unsubscribe
 * header below gives every recipient a one-click way out. This is the one place
 * in the app where a vendor can reach customers directly, so it is also the one
 * that most needs to stay welcome.
 */
export async function sendVendorNewsEmail(
  to: string,
  businessName: string,
  body: string,
  vendorUrl: string,
  unsubscribeUrl: string
) {
  const inner = `
    <h2 style="font-size:20px;font-weight:800;color:#111827;margin:0 0 8px;letter-spacing:-0.02em;">News from ${businessName}</h2>
    <p style="font-size:14px;color:#374151;white-space:pre-wrap;text-align:left;">${body.replace(/</g, "&lt;")}</p>
    <p style="margin:18px 0;"><a href="${vendorUrl}" style="background:#111827;color:#ffffff;padding:13px 26px;text-decoration:none;font-weight:600;font-size:14px;border-radius:10px;display:inline-block;">See what they have in</a></p>
    <p style="font-size:11px;color:#9ca3af;margin:14px 0 0;">You're getting this because you followed ${businessName} at Community Harvest.</p>`;
  await send(to, `${businessName} — what's new at the market`, shell(inner), { listUnsubscribeUrl: unsubscribeUrl });
}

/* ---------------------------------------------------------- online orders -- */

const money2 = (c: number) => `$${(c / 100).toFixed(2)}`;

function orderLinesHtml(lines: { name: string; unitLabel?: string; quantity: number; priceCents: number }[]) {
  return lines
    .map(
      (l) =>
        `<tr><td style="padding:4px 0;text-align:left;">${l.quantity}× ${l.name}${l.unitLabel ? ` <span style="color:#9ca3af">(${l.unitLabel})</span>` : ""}</td><td style="padding:4px 0;text-align:right;">${money2(l.priceCents * l.quantity)}</td></tr>`
    )
    .join("");
}

/**
 * The customer's receipt for an online order.
 *
 * Says who is actually fulfilling it, because they bought from a vendor
 * THROUGH the market — and if they turn up at the counter expecting staff to
 * know about it, somebody has a bad morning.
 */
export async function sendOrderConfirmEmail(
  to: string,
  opts: {
    number: number; vendorName: string; fulfillment: string; token: string;
    lines: { name: string; unitLabel?: string; quantity: number; priceCents: number }[];
    subtotalCents: number; shippingCents: number; taxCents: number; totalCents: number;
  }
) {
  const link = `${baseUrl()}/order/${opts.token}`;
  return send(
    to,
    `Order #${opts.number} confirmed — ${opts.vendorName}`,
    shell(`
      <h1 style="font-size:20px;margin:0 0 6px;">Thanks — pre-order #${opts.number}</h1>
      <p style="color:#4b5563;margin:0 0 18px;">${opts.vendorName} is making this up for you and will let you know when it's ${opts.fulfillment === "SHIP" ? "on its way" : "ready to collect"}.${opts.fulfillment === "SHIP" ? "" : " Please wait for that email before coming — it isn't waiting on their shelf yet."}</p>
      <table style="width:100%;font-size:14px;border-collapse:collapse;margin-bottom:10px;">
        ${orderLinesHtml(opts.lines)}
        <tr><td style="padding-top:8px;border-top:1px solid #e5e7eb;text-align:left;">Subtotal</td><td style="padding-top:8px;border-top:1px solid #e5e7eb;text-align:right;">${money2(opts.subtotalCents)}</td></tr>
        ${opts.shippingCents ? `<tr><td style="text-align:left;">Shipping</td><td style="text-align:right;">${money2(opts.shippingCents)}</td></tr>` : ""}
        ${opts.taxCents ? `<tr><td style="text-align:left;">Sales tax</td><td style="text-align:right;">${money2(opts.taxCents)}</td></tr>` : ""}
        <tr><td style="font-weight:700;text-align:left;padding-top:4px;">Total paid</td><td style="font-weight:700;text-align:right;padding-top:4px;">${money2(opts.totalCents)}</td></tr>
      </table>
      <p style="margin:18px 0 0;"><a href="${link}" style="display:inline-block;background:#111827;color:#fff;text-decoration:none;padding:12px 20px;border-radius:10px;font-weight:600;">Track this order</a></p>
      <p style="color:#9ca3af;font-size:12px;margin-top:16px;">
        ${opts.fulfillment === "SHIP"
          ? "Shipping is handled by the vendor — they'll add tracking when it goes out."
          : "Collect it at Community Harvest, 510 N Main St, Noble. Bring your order number."}
      </p>
    `)
  );
}

/** The vendor's "you've sold something" email. */
export async function sendVendorOrderEmail(
  to: string,
  opts: {
    number: number; customerName: string; fulfillment: string; netCents: number;
    lines: { name: string; quantity: number }[];
  }
) {
  return send(
    to,
    `New online order #${opts.number} — ${opts.fulfillment === "SHIP" ? "to post" : "for collection"}`,
    shell(`
      <h1 style="font-size:20px;margin:0 0 6px;">You've sold something</h1>
      <p style="color:#4b5563;margin:0 0 14px;">Order #${opts.number} from ${opts.customerName}.</p>
      <p style="text-align:left;font-size:14px;margin:0 0 14px;">${opts.lines.map((l) => `${l.quantity}× ${l.name}`).join("<br>")}</p>
      <p style="margin:0 0 6px;font-size:15px;"><b>${money2(opts.netCents)}</b> to your balance${opts.fulfillment === "SHIP" ? " (including shipping)" : ""}.</p>
      <p style="margin:14px 0 0;"><a href="${baseUrl()}/vendor" style="display:inline-block;background:#111827;color:#fff;text-decoration:none;padding:12px 20px;border-radius:10px;font-weight:600;">Open my orders</a></p>
      <p style="color:#9ca3af;font-size:12px;margin-top:14px;">${opts.fulfillment === "SHIP" ? "Post it, then add the tracking number in your portal." : "Pack it and mark it ready — the customer gets an email to come and collect."}</p>
    `)
  );
}

/** Ready for collection, or posted with tracking. */
export async function sendOrderStatusEmail(
  to: string,
  opts: { number: number; vendorName: string; status: string; token: string; carrier?: string; tracking?: string }
) {
  const link = `${baseUrl()}/order/${opts.token}`;
  const ready = opts.status === "READY";
  return send(
    to,
    ready ? `Order #${opts.number} is ready to collect` : `Order #${opts.number} is on its way`,
    shell(`
      <h1 style="font-size:20px;margin:0 0 6px;">${ready ? "Ready when you are" : "It's posted"}</h1>
      <p style="color:#4b5563;margin:0 0 16px;">
        ${ready
          ? `${opts.vendorName} has order #${opts.number} packed and waiting at Community Harvest, 510 N Main St, Noble. Show the code below at the counter.`
          : `${opts.vendorName} has sent order #${opts.number}.${opts.tracking ? ` ${opts.carrier || "Tracking"}: <b>${opts.tracking}</b>` : ""}`}
      </p>
      ${ready ? `
      <!-- Hosted PNG, not an inline SVG or a data: URI: Gmail and Outlook drop
           both. The code is repeated as text underneath because a good share of
           inboxes block remote images until the reader taps "show pictures",
           and somebody standing at a counter should not have to. -->
      <table role="presentation" style="width:100%;border-collapse:collapse;margin:0 0 18px;">
        <tr><td align="center" style="padding:18px;border:1px solid #e5e7eb;border-radius:12px;background:#ffffff;">
          <img src="${baseUrl()}/api/public/order/${opts.token}/barcode" width="418" height="120" alt="Collection barcode ${pickupCodeFor(opts.number, opts.token)}" style="display:block;width:100%;max-width:418px;height:auto;margin:0 auto 10px;image-rendering:pixelated;" />
          <div style="font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:20px;letter-spacing:0.08em;font-weight:700;color:#111827;">${pickupCodeFor(opts.number, opts.token)}</div>
          <div style="font-size:12px;color:#6b7280;margin-top:6px;">Let them scan it at the counter, or read the code out.</div>
        </td></tr>
      </table>` : ""}
      <p style="margin:0;"><a href="${link}" style="display:inline-block;background:#111827;color:#fff;text-decoration:none;padding:12px 20px;border-radius:10px;font-weight:600;">See my order</a></p>
    `)
  );
}

/**
 * What the monthly rent run just charged, to whoever runs the market.
 *
 * The run posts a debit on every active booth at one in the morning. Before
 * this, the only way to find out what it did was to notice the balances had
 * changed — which usually means finding out from the vendor who noticed first.
 */
export async function sendRentRunEmail(opts: {
  monthLabel: string;
  totalCents: number;
  lines: { vendorName: string; boothLabel: string; amountCents: number; reason: string }[];
}): Promise<boolean> {
  const to = process.env.MARKET_NOTIFY_EMAIL || "";
  if (!to) return false;

  const rows = opts.lines
    .map(
      (l) =>
        `<tr>
           <td style="padding:6px 0;text-align:left;">${l.vendorName}<div style="color:#9ca3af;font-size:12px;">Booth ${l.boothLabel} — ${l.reason}</div></td>
           <td style="padding:6px 0;text-align:right;vertical-align:top;">${money2(l.amountCents)}</td>
         </tr>`
    )
    .join("");

  return send(
    to,
    `Rent posted for ${opts.monthLabel} — ${money2(opts.totalCents)}`,
    shell(`
      <h1 style="font-size:20px;margin:0 0 6px;">${opts.monthLabel} rent has posted</h1>
      <p style="color:#4b5563;margin:0 0 18px;">
        ${opts.lines.length === 1 ? "One booth was" : `${opts.lines.length} booths were`} charged, ${money2(opts.totalCents)} in total.
        Nothing has been taken from anyone's card — these are charges on their ledger, and their invoices reflect it now.
      </p>
      <table style="width:100%;font-size:14px;border-collapse:collapse;">
        ${rows}
        <tr><td style="padding-top:10px;border-top:1px solid #e5e7eb;font-weight:700;text-align:left;">Total charged</td><td style="padding-top:10px;border-top:1px solid #e5e7eb;font-weight:700;text-align:right;">${money2(opts.totalCents)}</td></tr>
      </table>
      <p style="color:#9ca3af;font-size:12px;margin-top:16px;">
        You can see next month's run, to the cent, on the Bank &amp; payouts page before it happens.
      </p>
    `)
  );
}


/** Who a non-payment notice is signed by. The email is the market's; the person is the owner. */
export function noticeSigner(): string {
  return process.env.MARKET_OWNER_NAME || "Kalie Lightfoot";
}

const esc = (v: string) =>
  String(v).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/**
 * The written notice the vendor agreement requires before a space is released
 * for nonpayment (Section 13: notice by email to the address on file).
 *
 * Deliberately plainer than the other templates — no emoji, no "all paid up"
 * cheer — because this is the one email that may be read back later by
 * somebody deciding whether proper notice was given.
 */
export async function sendNonPaymentNoticeEmail(opts: {
  to: string;
  greetName: string;
  businessName: string;
  booth: string;
  amountCents: number;
  deadline: string;
  token: string;
  signer: string;
}): Promise<boolean> {
  const amount = `$${(opts.amountCents / 100).toFixed(2)}`;
  const link = `${baseUrl()}/rent/${opts.token}`;
  const inner = `
    <h2 style="font-size:20px;font-weight:800;color:#111827;margin:0 0 14px;letter-spacing:-0.02em;">Payment needed to keep your booth</h2>
    <div style="text-align:left;font-size:14.5px;line-height:1.6;color:#111827;">
      <p style="margin:0 0 12px;">Hi ${esc(opts.greetName)},</p>
      <p style="margin:0 0 12px;">Your Community Harvest vendor agreement for booth <b>${esc(opts.booth)}</b> is signed, but we haven&rsquo;t received your payment of <b>${amount}</b>.</p>
      <p style="margin:0 0 12px;">Please pay by <b>${deadlineLabel(opts.deadline)}</b>.</p>
    </div>
    <a href="${link}" style="display:inline-block;background:#111827;color:#ffffff;font-weight:600;font-size:15px;padding:14px 30px;border-radius:10px;text-decoration:none;margin:4px 0 16px;">Pay ${amount}</a>
    <div style="text-align:left;font-size:14.5px;line-height:1.6;color:#111827;">
      <p style="margin:0 0 12px;">If payment isn&rsquo;t received by then, your agreement will be ended for nonpayment under Section 4 and your space offered to the next vendor on our waiting list.</p>
      <p style="margin:0 0 12px;">Cash or check at the market works too. If something has come up, reply to this email before the deadline and we&rsquo;ll talk.</p>
      <p style="margin:0;">Thank you,<br/>${esc(opts.signer)}<br/>Community Harvest</p>
    </div>`;
  return send(opts.to, `Payment due by ${deadlineLabel(opts.deadline)} to keep booth ${opts.booth}`, shell(inner));
}


/**
 * Their booth has gone back on the market because the invoice wasn't paid.
 *
 * Careful with the wording: this is NOT a termination. The agreement stands,
 * the balance is still owed, and paying can still get the space back — but
 * somebody else can take it in the meantime, and saying that plainly is the
 * whole point of the email.
 */
export async function sendSpaceReleasedEmail(opts: {
  to: string;
  greetName: string;
  booth: string;
  spaceName: string;
  amountCents: number;
  token: string;
  signer: string;
}): Promise<boolean> {
  const amount = `$${(opts.amountCents / 100).toFixed(2)}`;
  const link = `${baseUrl()}/rent/${opts.token}`;
  const kind = opts.spaceName ? opts.spaceName.toLowerCase() : "space";
  const inner = `
    <h2 style="font-size:20px;font-weight:800;color:#111827;margin:0 0 14px;letter-spacing:-0.02em;">Your booth is no longer being held</h2>
    <div style="text-align:left;font-size:14.5px;line-height:1.6;color:#111827;">
      <p style="margin:0 0 12px;">Hi ${esc(opts.greetName)},</p>
      <p style="margin:0 0 12px;">We haven&rsquo;t received your payment of <b>${amount}</b>, so we&rsquo;ve released the hold on <b>${esc(opts.booth)}</b> and it&rsquo;s being offered to vendors on our waiting list.</p>
      <p style="margin:0 0 12px;"><b>You can still pay and take it back</b> — as long as one ${esc(kind)} is still free. The moment the last one is let, this invoice closes and we won&rsquo;t be able to take payment for it.</p>
    </div>
    <a href="${link}" style="display:inline-block;background:#111827;color:#ffffff;font-weight:600;font-size:15px;padding:14px 30px;border-radius:10px;text-decoration:none;margin:4px 0 16px;">Pay ${amount} and take it back</a>
    <div style="text-align:left;font-size:14.5px;line-height:1.6;color:#111827;">
      <p style="margin:0 0 12px;">Cash or check at the market works too. Your agreement hasn&rsquo;t been cancelled — if something has come up, reply to this email and tell us.</p>
      <p style="margin:0;">Thank you,<br/>${esc(opts.signer)}<br/>Community Harvest</p>
    </div>`;
  return send(opts.to, `${opts.booth} is no longer being held \u2014 Community Harvest`, shell(inner));
}


/** "We're keeping one for you" — the promise, in writing, with its end date. */
export async function sendSpaceHeldEmail(opts: {
  to: string;
  greetName: string;
  spaceName: string;
  holdUntil: Date | null;
  signer: string;
}): Promise<boolean> {
  const until = opts.holdUntil
    ? opts.holdUntil.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", timeZone: "America/Chicago" })
    : "";
  const inner = `
    <h2 style="font-size:20px;font-weight:800;color:#111827;margin:0 0 14px;letter-spacing:-0.02em;">We&rsquo;re holding a space for you</h2>
    <div style="text-align:left;font-size:14.5px;line-height:1.6;color:#111827;">
      <p style="margin:0 0 12px;">Hi ${esc(opts.greetName)},</p>
      <p style="margin:0 0 12px;">As promised, we&rsquo;re holding a <b>${esc(opts.spaceName)}</b> for you at Community Harvest${until ? ` until <b>${until}</b>` : ""}.</p>
      ${until
        ? `<p style="margin:0 0 12px;">It&rsquo;s off our available list until then. If we haven&rsquo;t heard from you by ${until}, it goes back to the next vendor waiting.</p>`
        : `<p style="margin:0 0 12px;">It&rsquo;s off our available list while we sort out the details.</p>`}
      <p style="margin:0 0 12px;">Just reply to this email when you&rsquo;re ready and we&rsquo;ll get your agreement over to you.</p>
      <p style="margin:0;">Thank you,<br/>${esc(opts.signer)}<br/>Community Harvest</p>
    </div>`;
  return send(opts.to, `We\u2019re holding a ${opts.spaceName.toLowerCase()} for you \u2014 Community Harvest`, shell(inner));
}

/**
 * A message from the market office. Line breaks kept, and a button back into
 * the vendor's Messages tab where they can reply and where it's marked read.
 */
export async function sendVendorMessageEmail(
  to: string,
  contactName: string,
  title: string,
  message: string
): Promise<boolean> {
  const greeting = contactName ? `Hi ${esc(contactName.split(" ")[0])},` : "Hi,";
  const body = esc(message).replace(/\r?\n/g, "<br>");
  const inner = `
    <h2 style="font-size:20px;font-weight:800;color:#111827;margin:0 0 12px;letter-spacing:-0.02em;">${esc(title || "A message from the market")}</h2>
    <div style="text-align:left;font-size:14.5px;line-height:1.6;color:#374151;margin:0 0 18px;">
      <p style="margin:0 0 10px;">${greeting}</p>
      <p style="margin:0;">${body}</p>
    </div>
    <a href="${baseUrl()}/vendor#messages" style="display:inline-block;background:#111827;color:#ffffff;font-weight:600;font-size:14px;padding:13px 26px;border-radius:10px;text-decoration:none;">Read and reply</a>
    <p style="font-size:12px;color:#9ca3af;margin:16px 0 0;">From the Community Harvest office. Reply in your vendor portal under Messages.</p>`;
  return send(to, title ? `${title} — Community Harvest` : "A message from Community Harvest", shell(inner));
}

/** "We got your application" to someone applying for a job at the market. */
export async function sendJobApplicationReceivedEmail(to: string, name: string, position: string) {
  const inner = `
    <h2 style="font-size:20px;font-weight:800;color:#111827;margin:0 0 8px;letter-spacing:-0.02em;">Application received ✅</h2>
    <p style="font-size:14px;color:#6b7280;">Hi ${esc(name)} &mdash; thanks for applying to be a <b>${esc(position.toLowerCase())}</b> at Community Harvest.</p>
    <p style="font-size:14px;color:#6b7280;">We read every application ourselves. If it looks like a fit, we&rsquo;ll call or email you to set up a time to talk.</p>`;
  return send(to, `We got your application — Community Harvest`, shell(inner));
}

/** The owner's copy of a new job application, so it isn't only in the app. */
export async function sendJobApplicationNotifyEmail(a: {
  name: string; position: string; email: string; phone: string; days: string; hours: string; startDate: string; experience: string;
}) {
  /* The notify address, plus every owner and office manager with an email on
     their staff account — hiring isn't only the owner's job. */
  const { db } = await import("@/lib/db");
  const staff = await db.employee.findMany({
    where: { active: true, role: { in: ["OWNER", "MANAGER"] }, email: { not: "" } },
    select: { email: true },
  }).catch(() => [] as { email: string }[]);
  const to = [...new Set([process.env.MARKET_NOTIFY_EMAIL || "", ...staff.map((s) => s.email)].map((e) => e.trim().toLowerCase()).filter(Boolean))];
  if (!to.length) return false;
  const row = (k: string, v: string) => v ? `<tr><td style="padding:5px 0;color:#6b7280;text-align:left;vertical-align:top;width:120px;">${k}</td><td style="padding:5px 0;text-align:left;">${esc(v)}</td></tr>` : "";
  const inner = `
    <h2 style="font-size:20px;font-weight:800;color:#111827;margin:0 0 12px;">New ${esc(a.position.toLowerCase())} applicant</h2>
    <table style="width:100%;font-size:14px;border-collapse:collapse;">
      ${row("Name", a.name)}${row("Phone", a.phone)}${row("Email", a.email)}
      ${row("Shifts", a.days)}${row("Hours", a.hours)}${row("Can start", a.startDate)}${row("Experience", a.experience.slice(0, 400))}
    </table>
    <a href="${baseUrl()}/admin/jobs" style="display:inline-block;margin-top:18px;background:#111827;color:#ffffff;font-weight:600;font-size:14px;padding:13px 26px;border-radius:10px;text-decoration:none;">Open the application</a>`;
  let ok = false;
  for (const t of to) ok = (await send(t, `New ${a.position.toLowerCase()} applicant: ${a.name}`, shell(inner))) || ok;
  return ok;
}
