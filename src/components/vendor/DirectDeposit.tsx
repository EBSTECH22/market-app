"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  Card, Field, Input, Select, Button, Note, Badge, Checkbox, Skeleton, useToast, useDialog,
} from "@/components/ui";
import { fmtDate } from "@/lib/format";

/**
 * The vendor's direct deposit form.
 *
 * THE NUMBERS GO ONE WAY. Once saved, nothing sends them back — the card shows
 * the last four digits and that is all it will ever show, to anybody, on any
 * screen. To change an account the vendor types it again. That is a small
 * inconvenience bought at the price of a whole class of accident: a portal left
 * open at a counter, a screenshot in a group chat, a phone handed to someone.
 *
 * TYPED TWICE, CHECKED ONCE. The account number is confirmed in a second box
 * and the routing number is checksummed on the server. A wrong account number
 * is not a bounced payment — it is money that arrives in a stranger's account
 * and does not come back, so it is worth one extra field.
 */

type Account = {
  accountHolder: string;
  bankName: string;
  accountType: string;
  accountLast4: string;
  routingLast4: string;
  authorizedName: string;
  authorizedAt: string;
  hasCheck: boolean;
  updatedAt: string;
};

export function DirectDeposit({ owedCents, money }: { owedCents: number; money: (c: number) => string }) {
  const [loaded, setLoaded] = useState(false);
  const [ready, setReady] = useState(true);
  const [authorization, setAuthorization] = useState("");
  const [account, setAccount] = useState<Account | null>(null);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const dialog = useDialog();

  const [holder, setHolder] = useState("");
  const [bankName, setBankName] = useState("");
  const [accountType, setAccountType] = useState("CHECKING");
  const [routing, setRouting] = useState("");
  const [number, setNumber] = useState("");
  const [confirm, setConfirm] = useState("");
  const [signature, setSignature] = useState("");
  const [agreed, setAgreed] = useState(false);
  const [doc, setDoc] = useState<{ name: string; dataUrl: string } | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await fetch("/api/vendor/bank");
      if (!r.ok) return;
      const d = await r.json();
      setAccount(d.account || null);
      setAuthorization(String(d.authorization || ""));
      setReady(d.ready !== false);
    } finally {
      setLoaded(true);
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const clearForm = () => {
    setHolder(""); setBankName(""); setAccountType("CHECKING");
    setRouting(""); setNumber(""); setConfirm(""); setSignature("");
    setAgreed(false); setDoc(null);
    if (fileRef.current) fileRef.current.value = "";
  };

  const pickFile = (f: File | null) => {
    if (!f) { setDoc(null); return; }
    if (f.size > 3_000_000) {
      toast.error("That file's too big", "Under 3MB, please — a photo of the check is plenty.");
      return;
    }
    const reader = new FileReader();
    reader.onload = () => setDoc({ name: f.name, dataUrl: String(reader.result || "") });
    reader.onerror = () => toast.error("Couldn't read that file", "Try a different one.");
    reader.readAsDataURL(f);
  };

  const save = async () => {
    setBusy(true);
    try {
      const r = await fetch("/api/vendor/bank", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          accountHolder: holder,
          bankName,
          accountType,
          routingNumber: routing,
          accountNumber: number,
          accountNumberConfirm: confirm,
          authorizedName: signature,
          agreed,
          checkDataUrl: doc?.dataUrl || "",
        }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { toast.error("That didn't save", String(d.error || "Check the form and try again.")); return; }
      clearForm();
      setEditing(false);
      await load();
      toast.success("Direct deposit is set up", `We'll pay into the account ending ${d.accountLast4}.`);
    } finally {
      setBusy(false);
    }
  };

  const withdraw = async () => {
    const yes = await dialog.confirm({
      title: "Withdraw your bank details?",
      tone: "warn",
      body: (
        <>
          <p>The market won&rsquo;t be able to pay you until you fill the form in again.</p>
          <p style={{ marginTop: 8 }}>Anything you&rsquo;re owed stays on your account — it just sits there.</p>
        </>
      ),
      confirmLabel: "Withdraw them",
    });
    if (!yes) return;
    setBusy(true);
    try {
      const r = await fetch("/api/vendor/bank", { method: "DELETE" });
      if (!r.ok) { toast.error("Couldn't withdraw them", "Try again, or tell the office."); return; }
      await load();
      toast.success("Withdrawn", "Your account details have been removed.");
    } finally {
      setBusy(false);
    }
  };

  if (!loaded) {
    return (
      <Card title="Direct deposit" subtitle="How the market pays you.">
        <div className="stack g-2" aria-busy="true"><Skeleton height={18} /><Skeleton height={90} /></div>
      </Card>
    );
  }

  const onFile = account && !editing;

  return (
    <Card
      title="Direct deposit"
      subtitle="How the market pays you. Fill this in once — we need it before we can send you anything."
      actions={onFile ? <Badge tone="success" dot>On file</Badge> : <Badge tone="warn" dot>Needed</Badge>}
    >
      <div className="stack g-4">
        {!ready ? (
          <Note tone="warn" title="Not quite ready yet">
            The market is still switching direct deposit on. Check back shortly — anything you typed now
            wouldn&rsquo;t be saved.
          </Note>
        ) : onFile ? (
          <>
            <div className="stack g-1">
              <div className="row between wrap g-2">
                <span className="t-muted">Account</span>
                <b className="num">••••{account.accountLast4}</b>
              </div>
              <div className="row between wrap g-2">
                <span className="t-muted">Routing</span>
                <b className="num">••••{account.routingLast4}</b>
              </div>
              <div className="row between wrap g-2">
                <span className="t-muted">Name on the account</span>
                <b>{account.accountHolder}</b>
              </div>
              {account.bankName ? (
                <div className="row between wrap g-2">
                  <span className="t-muted">Bank</span>
                  <b>{account.bankName}</b>
                </div>
              ) : null}
              <div className="row between wrap g-2">
                <span className="t-muted">Type</span>
                <b>{account.accountType === "SAVINGS" ? "Savings" : "Checking"}</b>
              </div>
              <div className="row between wrap g-2">
                <span className="t-muted">Authorised</span>
                <b>{account.authorizedName} · {fmtDate(account.authorizedAt)}</b>
              </div>
            </div>

            {/* Said plainly, because a vendor who can't see their own number
                assumes something is broken rather than deliberate. */}
            <p className="t-xs t-muted">
              Only the last four digits are ever shown — to you, to us, on any screen. The full numbers are
              encrypted and come out only when the office sets you up at the bank.
              {owedCents > 0 ? <> You&rsquo;re owed <b>{money(owedCents)}</b> right now.</> : null}
            </p>

            <div className="row wrap g-2">
              <Button variant="secondary" icon="edit" disabled={busy} onClick={() => { clearForm(); setEditing(true); }}>
                Change my account
              </Button>
              <Button variant="dangerSoft" icon="close" disabled={busy} onClick={() => void withdraw()}>
                Withdraw
              </Button>
            </div>
          </>
        ) : (
          <>
            {account ? (
              <Note tone="info">
                You&rsquo;re replacing the account ending <b>••••{account.accountLast4}</b>. Nothing changes until
                you save.
              </Note>
            ) : (
              <Note tone="warn" title="We can't pay you yet">
                Everything you sell builds up on your account, but it has nowhere to go until this is filled in.
                {owedCents > 0 ? <> You&rsquo;re owed <b>{money(owedCents)}</b> already.</> : null}
              </Note>
            )}

            <div className="row wrap g-3">
              <Field label="Name on the account" hint="Often your own name, not the business." className="grow">
                {(p) => <Input {...p} value={holder} autoComplete="off" onChange={(e) => setHolder(e.target.value)} placeholder="Jane Smith" />}
              </Field>
              <Field label="Bank" hint="Optional — it helps us spot a mistake." className="grow">
                {(p) => <Input {...p} value={bankName} autoComplete="off" onChange={(e) => setBankName(e.target.value)} placeholder="First National" />}
              </Field>
            </div>

            <Field label="Account type">
              {(p) => (
                <Select {...p} value={accountType} onChange={(e) => setAccountType(e.target.value)}>
                  <option value="CHECKING">Checking</option>
                  <option value="SAVINGS">Savings</option>
                </Select>
              )}
            </Field>

            <Field label="Routing number" hint="Nine digits, bottom left of a check.">
              {(p) => (
                <Input
                  {...p}
                  value={routing}
                  inputMode="numeric"
                  autoComplete="off"
                  maxLength={11}
                  onChange={(e) => setRouting(e.target.value)}
                  placeholder="123456789"
                />
              )}
            </Field>

            <div className="row wrap g-3">
              <Field label="Account number" className="grow">
                {(p) => (
                  <Input
                    {...p}
                    value={number}
                    inputMode="numeric"
                    autoComplete="off"
                    onChange={(e) => setNumber(e.target.value)}
                  />
                )}
              </Field>
              <Field label="Account number again" hint="Type it, don't paste it." className="grow">
                {(p) => (
                  <Input
                    {...p}
                    value={confirm}
                    inputMode="numeric"
                    autoComplete="off"
                    onPaste={(e) => {
                      /* The point of a confirm box is that the same mistake
                         can't be made twice, and pasting makes exactly the
                         same mistake twice. */
                      e.preventDefault();
                      toast.warn("Type this one out", "Pasting would copy a typo straight past the check.");
                    }}
                    onChange={(e) => setConfirm(e.target.value)}
                  />
                )}
              </Field>
            </div>

            <Field label="Voided check or bank letter" hint="Optional, but it lets us double-check the numbers.">
              {(p) => (
                <input
                  {...p}
                  ref={fileRef}
                  type="file"
                  accept="image/jpeg,image/png,image/webp,application/pdf"
                  onChange={(e) => pickFile(e.target.files?.[0] || null)}
                />
              )}
            </Field>
            {doc ? <p className="t-xs t-muted">Attached: {doc.name}</p> : null}

            <div className="stack g-2" style={{ background: "var(--surface-hover)", padding: 14, borderRadius: "var(--r-md)" }}>
              <p className="t-xs t-secondary" style={{ lineHeight: 1.5 }}>{authorization}</p>
              <Checkbox
                checked={agreed}
                onCheckedChange={setAgreed}
                label="I authorise the market to send my payments to this account."
              />
              <Field label="Type your full name to sign">
                {(p) => <Input {...p} value={signature} autoComplete="off" onChange={(e) => setSignature(e.target.value)} placeholder="Jane Smith" />}
              </Field>
            </div>

            <div className="row wrap g-2">
              <Button
                icon="checkCircle"
                loading={busy}
                disabled={busy || !agreed || !holder || !routing || !number || !confirm || !signature}
                onClick={() => void save()}
              >
                Save my details
              </Button>
              {account ? (
                <Button variant="secondary" disabled={busy} onClick={() => { clearForm(); setEditing(false); }}>
                  Cancel
                </Button>
              ) : null}
            </div>

            <p className="t-xs t-muted">
              Never send these numbers by email or text — this form is the only place they belong. The market
              stores them encrypted and uses them for one thing: paying you.
            </p>
          </>
        )}
      </div>
    </Card>
  );
}
