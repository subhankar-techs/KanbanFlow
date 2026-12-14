"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { formatDistanceToNowStrict } from "date-fns";
import { toast } from "sonner";
import { CheckCircle2, CircleDashed, Loader2, Mail, Pencil, Plus, Trash2, XCircle } from "lucide-react";
import { cn } from "@/lib/utils";
import { ROUTES } from "@/constants";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { api, type ConnStatus, type EmailAccount } from "./types";

// Zoho data centres: the account's region decides the hostname.
const DATA_CENTRES = [
  { id: "zoho.com", label: "US — zoho.com" },
  { id: "zoho.eu", label: "EU — zoho.eu" },
  { id: "zoho.in", label: "India — zoho.in" },
  { id: "zoho.com.au", label: "Australia — zoho.com.au" },
  { id: "zoho.jp", label: "Japan — zoho.jp" },
  { id: "zohocloud.ca", label: "Canada — zohocloud.ca" },
  { id: "zoho.sa", label: "Saudi Arabia — zoho.sa" },
  { id: "zoho.uk", label: "UK — zoho.uk" },
  { id: "zoho.com.cn", label: "China — zoho.com.cn" },
];

interface FormState {
  email: string;
  displayName: string;
  smtpHost: string;
  smtpSecurity: "ssl" | "starttls";
  imapHost: string;
  username: string;
  password: string;
}

const emptyForm: FormState = { email: "", displayName: "", smtpHost: "smtp.zoho.com", smtpSecurity: "ssl", imapHost: "imap.zoho.com", username: "", password: "" };
const selectCls = "h-8 w-full rounded-lg border border-input bg-transparent px-2 text-sm dark:bg-input/30";

function StatusPill({ label, status, error }: { label: string; status: ConnStatus | "testing"; error?: string | null }) {
  const Icon = status === "verified" ? CheckCircle2 : status === "failed" ? XCircle : status === "testing" ? Loader2 : CircleDashed;
  return (
    <span
      title={error ?? undefined}
      className={cn(
        "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium",
        status === "verified" && "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400",
        status === "failed" && "bg-destructive/15 text-destructive",
        (status === "unverified" || status === "testing") && "bg-muted text-muted-foreground"
      )}
    >
      <Icon className={cn("size-3", status === "testing" && "animate-spin")} /> {label} {status === "testing" ? "testing…" : status}
    </span>
  );
}

export function EmailAccountsSettings() {
  const [accounts, setAccounts] = useState<EmailAccount[] | null>(null);
  const [editing, setEditing] = useState<EmailAccount | "new" | null>(null);
  const [removing, setRemoving] = useState<EmailAccount | null>(null);
  const [testing, setTesting] = useState<Record<string, boolean>>({});

  const load = () => api<{ accounts: EmailAccount[] }>("/api/email/accounts").then((r) => setAccounts(r.accounts), (e) => toast.error(e.message));
  useEffect(() => {
    document.title = "Email Settings | KanbanFlow";
    load();
  }, []);

  const upsert = (a: EmailAccount) => setAccounts((list) => (list ?? []).some((x) => x.id === a.id) ? list!.map((x) => (x.id === a.id ? a : x)) : [...(list ?? []), a]);

  async function retest(a: EmailAccount, target: "smtp" | "imap") {
    const k = `${a.id}:${target}`;
    setTesting((t) => ({ ...t, [k]: true }));
    try {
      const r = await api<{ ok: boolean; error?: string }>("/api/email/accounts/test", { method: "POST", body: JSON.stringify({ accountId: a.id, target }) });
      if (r.ok) toast.success(`${target.toUpperCase()} connection OK`);
      else toast.error(`${target.toUpperCase()}: ${r.error}`);
      await load();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setTesting((t) => ({ ...t, [k]: false }));
    }
  }

  async function toggleActive(a: EmailAccount, isActive: boolean) {
    try {
      const r = await api<{ account: EmailAccount }>(`/api/email/accounts/${a.id}`, { method: "PATCH", body: JSON.stringify({ isActive }) });
      upsert(r.account);
    } catch (e) {
      toast.error((e as Error).message);
    }
  }

  async function remove(a: EmailAccount) {
    try {
      await api(`/api/email/accounts/${a.id}`, { method: "DELETE" });
      setAccounts((l) => l?.filter((x) => x.id !== a.id) ?? null);
      toast.success("Account removed");
    } catch (e) {
      toast.error((e as Error).message);
    }
    setRemoving(null);
  }

  return (
    <div className="mx-auto max-w-4xl p-4 sm:p-6 lg:p-8">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Email accounts</h1>
          <p className="text-sm text-muted-foreground">Connect Zoho mailboxes over SMTP (sending) and IMAP (receiving). Passwords are encrypted and never sent back to the browser.</p>
        </div>
        <div className="flex gap-2">
          <Link href={ROUTES.EMAIL}><Button variant="outline"><Mail className="size-4" /> Open inbox</Button></Link>
          <Button onClick={() => setEditing("new")}><Plus className="size-4" /> Add account</Button>
        </div>
      </div>

      {!accounts && <div className="flex justify-center p-10"><Loader2 className="size-5 animate-spin text-muted-foreground" /></div>}
      {accounts?.length === 0 && (
        <div className="rounded-xl border border-dashed p-10 text-center text-sm text-muted-foreground">
          No email accounts yet. Add a Zoho mailbox to start sending and receiving.
        </div>
      )}

      <div className="space-y-3">
        {accounts?.map((a) => {
          const sync = a.email_sync_state?.[0];
          return (
            <div key={a.id} className={cn("rounded-xl border bg-card p-4", !a.is_active && "opacity-60")}>
              <div className="flex flex-wrap items-start gap-3">
                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium">{a.display_name || a.email}</div>
                  <div className="truncate text-sm text-muted-foreground">{a.email}</div>
                  <div className="mt-1 text-xs text-muted-foreground">
                    SMTP {a.smtp_host}:{a.smtp_port} ({a.smtp_secure ? "SSL" : "STARTTLS"}) · IMAP {a.imap_host}:{a.imap_port} (SSL)
                  </div>
                </div>
                <label className="flex items-center gap-2 text-sm text-muted-foreground">
                  {a.is_active ? "Active" : "Inactive"}
                  <Switch checked={a.is_active} onCheckedChange={(v) => toggleActive(a, v)} />
                </label>
              </div>

              <div className="mt-3 flex flex-wrap items-center gap-2">
                <StatusPill label="SMTP" status={testing[`${a.id}:smtp`] ? "testing" : a.smtp_status} error={a.smtp_error} />
                <StatusPill label="IMAP" status={testing[`${a.id}:imap`] ? "testing" : a.imap_status} error={a.imap_error} />
                <span className="text-xs text-muted-foreground">
                  {sync?.last_error
                    ? `Sync error: ${sync.last_error}`
                    : sync?.last_synced_at
                      ? `Synced ${formatDistanceToNowStrict(new Date(sync.last_synced_at))} ago`
                      : a.imap_status === "verified" && a.is_active
                        ? "Waiting for the mail worker to sync"
                        : ""}
                </span>
              </div>
              {(a.smtp_error || a.imap_error) && (
                <div className="mt-2 space-y-1 text-xs text-destructive">
                  {a.smtp_error && <p>SMTP: {a.smtp_error}</p>}
                  {a.imap_error && <p>IMAP: {a.imap_error}</p>}
                </div>
              )}

              <div className="mt-3 flex flex-wrap gap-2">
                <Button size="sm" variant="outline" disabled={testing[`${a.id}:smtp`]} onClick={() => retest(a, "smtp")}>Test SMTP</Button>
                <Button size="sm" variant="outline" disabled={testing[`${a.id}:imap`]} onClick={() => retest(a, "imap")}>Test IMAP</Button>
                <Button size="sm" variant="ghost" onClick={() => setEditing(a)}><Pencil className="size-3.5" /> Edit</Button>
                <Button size="sm" variant="destructive" onClick={() => setRemoving(a)}><Trash2 className="size-3.5" /> Remove</Button>
              </div>
            </div>
          );
        })}
      </div>

      <AccountDialog
        target={editing}
        onClose={() => setEditing(null)}
        onSaved={(a) => {
          upsert(a);
          setEditing(null);
        }}
      />

      <Dialog open={!!removing} onOpenChange={(v) => !v && setRemoving(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Remove {removing?.email}?</DialogTitle>
            <DialogDescription>This deletes the account, its stored credentials and all synced conversations from this app. Mail in Zoho is not affected.</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRemoving(null)}>Cancel</Button>
            <Button variant="destructive" onClick={() => removing && remove(removing)}>Remove</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function AccountDialog({ target, onClose, onSaved }: { target: EmailAccount | "new" | null; onClose: () => void; onSaved: (a: EmailAccount) => void }) {
  const isNew = target === "new";
  const [f, setF] = useState<FormState>(emptyForm);
  const [saving, setSaving] = useState(false);
  const [tests, setTests] = useState<Record<"smtp" | "imap", { state: ConnStatus | "testing"; error?: string }>>({ smtp: { state: "unverified" }, imap: { state: "unverified" } });

  useEffect(() => {
    if (!target) return;
    setTests({ smtp: { state: "unverified" }, imap: { state: "unverified" } });
    setF(
      target === "new"
        ? emptyForm
        : { email: target.email, displayName: target.display_name, smtpHost: target.smtp_host, smtpSecurity: target.smtp_secure ? "ssl" : "starttls", imapHost: target.imap_host, username: target.username, password: "" }
    );
  }, [target]);

  const set = <K extends keyof FormState>(k: K, v: FormState[K]) => {
    setF((s) => ({ ...s, [k]: v }));
    setTests({ smtp: { state: "unverified" }, imap: { state: "unverified" } });
  };
  const dc = DATA_CENTRES.find((d) => f.smtpHost.endsWith(`.${d.id}`))?.id ?? "zoho.com";
  const pro = f.smtpHost.startsWith("smtppro.");
  const setRegion = (region: string, isPro: boolean) => {
    setF((s) => ({ ...s, smtpHost: `smtp${isPro ? "pro" : ""}.${region}`, imapHost: `imap${isPro ? "pro" : ""}.${region}` }));
    setTests({ smtp: { state: "unverified" }, imap: { state: "unverified" } });
  };

  const payload = () => ({
    email: f.email,
    displayName: f.displayName,
    smtpHost: f.smtpHost,
    smtpPort: f.smtpSecurity === "ssl" ? 465 : 587,
    smtpSecurity: f.smtpSecurity,
    imapHost: f.imapHost,
    imapPort: 993,
    username: f.username || f.email,
    password: f.password,
  });

  async function test(t: "smtp" | "imap") {
    if (!f.password) return toast.error(isNew ? "Enter the password first" : "Use the Test buttons on the account card to test saved credentials, or enter a new password");
    setTests((s) => ({ ...s, [t]: { state: "testing" } }));
    try {
      const r = await api<{ ok: boolean; error?: string }>("/api/email/accounts/test", { method: "POST", body: JSON.stringify({ ...payload(), target: t }) });
      setTests((s) => ({ ...s, [t]: { state: r.ok ? "verified" : "failed", error: r.error } }));
    } catch (e) {
      setTests((s) => ({ ...s, [t]: { state: "failed", error: (e as Error).message } }));
    }
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      const r = isNew
        ? await api<{ account: EmailAccount }>("/api/email/accounts", { method: "POST", body: JSON.stringify(payload()) })
        : await api<{ account: EmailAccount }>(`/api/email/accounts/${(target as EmailAccount).id}`, { method: "PATCH", body: JSON.stringify({ ...payload(), password: f.password || undefined }) });
      const a = r.account;
      if (a.smtp_status === "verified" && a.imap_status === "verified") toast.success("Account saved — SMTP and IMAP verified");
      else toast.warning("Account saved, but a connection failed. See the errors on the account card.");
      onSaved(a);
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={!!target} onOpenChange={(v) => !v && !saving && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
        <form onSubmit={save} className="space-y-4">
          <DialogHeader>
            <DialogTitle>{isNew ? "Add Zoho account" : "Edit account"}</DialogTitle>
            <DialogDescription>
              Enable IMAP access in Zoho Mail (Settings → Mail Accounts → IMAP). With two-factor authentication on, use an application-specific password.
            </DialogDescription>
          </DialogHeader>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <Label htmlFor="em">Email address</Label>
              <Input id="em" type="email" required disabled={!isNew} value={f.email} onChange={(e) => set("email", e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="dn">Display name</Label>
              <Input id="dn" value={f.displayName} onChange={(e) => set("displayName", e.target.value)} maxLength={100} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="dc">Zoho data centre</Label>
              <select id="dc" className={selectCls} value={dc} onChange={(e) => setRegion(e.target.value, pro)}>
                {DATA_CENTRES.map((d) => <option key={d.id} value={d.id}>{d.label}</option>)}
              </select>
            </div>
            <label className="flex items-end gap-2 pb-1.5 text-sm">
              <Switch checked={pro} onCheckedChange={(v) => setRegion(dc, v)} /> Organization (custom domain) account
            </label>
          </div>

          <fieldset className="grid gap-3 rounded-lg border p-3 sm:grid-cols-[1fr_160px]">
            <legend className="px-1 text-sm font-medium">SMTP (outgoing)</legend>
            <div className="space-y-1">
              <Label htmlFor="sh">Host</Label>
              <Input id="sh" required value={f.smtpHost} onChange={(e) => set("smtpHost", e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="ss">Port / security</Label>
              <select id="ss" className={selectCls} value={f.smtpSecurity} onChange={(e) => set("smtpSecurity", e.target.value as FormState["smtpSecurity"])}>
                <option value="ssl">465 · SSL</option>
                <option value="starttls">587 · STARTTLS</option>
              </select>
            </div>
          </fieldset>

          <fieldset className="grid gap-3 rounded-lg border p-3 sm:grid-cols-[1fr_160px]">
            <legend className="px-1 text-sm font-medium">IMAP (incoming)</legend>
            <div className="space-y-1">
              <Label htmlFor="ih">Host</Label>
              <Input id="ih" required value={f.imapHost} onChange={(e) => set("imapHost", e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label>Port / security</Label>
              <div className="flex h-8 items-center rounded-lg border border-input px-2 text-sm text-muted-foreground">993 · SSL</div>
            </div>
          </fieldset>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <Label htmlFor="un">Username</Label>
              <Input id="un" placeholder={f.email || "Usually your email address"} value={f.username} onChange={(e) => set("username", e.target.value)} autoComplete="off" />
            </div>
            <div className="space-y-1">
              <Label htmlFor="pw">{isNew ? "Password / app password" : "New password (blank = keep)"}</Label>
              <Input id="pw" type="password" required={isNew} value={f.password} onChange={(e) => set("password", e.target.value)} autoComplete="new-password" />
            </div>
          </div>

          <div className="space-y-2 rounded-lg bg-muted/40 p-3">
            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" size="sm" variant="outline" onClick={() => test("smtp")} disabled={tests.smtp.state === "testing"}>Test SMTP</Button>
              <Button type="button" size="sm" variant="outline" onClick={() => test("imap")} disabled={tests.imap.state === "testing"}>Test IMAP</Button>
              <StatusPill label="SMTP" status={tests.smtp.state} />
              <StatusPill label="IMAP" status={tests.imap.state} />
            </div>
            {tests.smtp.error && <p className="text-xs text-destructive">SMTP: {tests.smtp.error}</p>}
            {tests.imap.error && <p className="text-xs text-destructive">IMAP: {tests.imap.error}</p>}
            <p className="text-xs text-muted-foreground">Saving re-tests both connections. Only accounts with a verified SMTP connection can send.</p>
          </div>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={saving}>Cancel</Button>
            <Button type="submit" disabled={saving}>{saving && <Loader2 className="size-4 animate-spin" />} {saving ? "Testing & saving…" : "Save"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
