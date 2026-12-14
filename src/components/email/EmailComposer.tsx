"use client";

import { useState } from "react";
import { toast } from "sonner";
import { Loader2, Send } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { api, canSend, type EmailAccount } from "./types";

export interface ComposeDraft {
  accountId?: string;
  to?: string;
  subject?: string;
  threadId?: string; // set for replies: sender is locked to the conversation's mailbox
}

const splitAddrs = (s: string) => s.split(/[,;\s]+/).map((v) => v.trim()).filter(Boolean);
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function EmailComposer({
  open,
  onOpenChange,
  accounts,
  draft,
  onQueued,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  accounts: EmailAccount[];
  draft: ComposeDraft;
  onQueued: (threadId: string) => void;
}) {
  // Parent remounts this component (key) per draft, so state initializes from props.
  const senders = accounts.filter(canSend);
  const [accountId, setAccountId] = useState(draft.accountId ?? senders[0]?.id ?? "");
  const [to, setTo] = useState(draft.to ?? "");
  const [cc, setCc] = useState("");
  const [bcc, setBcc] = useState("");
  const [showCc, setShowCc] = useState(false);
  const [subject, setSubject] = useState(draft.subject ?? "");
  const [body, setBody] = useState("");
  const [isHtml, setIsHtml] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [sending, setSending] = useState(false);
  const [idemKey] = useState(() => crypto.randomUUID()); // one key per draft: double-submits create one email

  const sender = accounts.find((a) => a.id === accountId);
  const toList = splitAddrs(to);
  const ccList = splitAddrs(cc);
  const bccList = splitAddrs(bcc);

  function review(e: React.FormEvent) {
    e.preventDefault();
    if (!sender || !canSend(sender)) return toast.error("Choose an active, SMTP-verified sender");
    if (!toList.length) return toast.error("Add at least one recipient");
    const bad = [...toList, ...ccList, ...bccList].find((a) => !EMAIL_RE.test(a));
    if (bad) return toast.error(`Invalid address: ${bad}`);
    if (!body.trim() && !subject.trim()) return toast.error("Message is empty");
    setConfirming(true);
  }

  async function send() {
    setSending(true);
    try {
      const res = await api<{ thread_id: string }>("/api/email/send", {
        method: "POST",
        body: JSON.stringify({ accountId, to: toList, cc: ccList, bcc: bccList, subject, body, isHtml, threadId: draft.threadId, idempotencyKey: idemKey }),
      });
      toast.success("Queued — status updates once the SMTP server responds");
      onOpenChange(false);
      onQueued(res.thread_id);
    } catch (err) {
      toast.error((err as Error).message);
      setConfirming(false);
    } finally {
      setSending(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(v) => !sending && onOpenChange(v)}>
      <DialogContent className="sm:max-w-2xl">
        {!confirming ? (
          <form onSubmit={review} className="space-y-3">
            <DialogHeader>
              <DialogTitle>{draft.threadId ? "Reply" : "New mail"}</DialogTitle>
            </DialogHeader>

            <div className="grid grid-cols-[64px_1fr] items-center gap-2">
              <Label htmlFor="from">From</Label>
              <select
                id="from"
                value={accountId}
                disabled={!!draft.threadId}
                onChange={(e) => setAccountId(e.target.value)}
                className="h-8 rounded-lg border border-input bg-transparent px-2 text-sm dark:bg-input/30"
              >
                {!senders.length && <option value="">No verified sender — add one in Email Settings</option>}
                {accounts.map((a) => (
                  <option key={a.id} value={a.id} disabled={!canSend(a)}>
                    {a.display_name ? `${a.display_name} <${a.email}>` : a.email}
                    {!canSend(a) ? (a.is_active ? " (SMTP not verified)" : " (inactive)") : ""}
                  </option>
                ))}
              </select>

              <Label htmlFor="to">To</Label>
              <div className="flex gap-2">
                <Input id="to" value={to} onChange={(e) => setTo(e.target.value)} placeholder="name@example.com, …" autoFocus={!draft.to} />
                {!showCc && (
                  <Button type="button" variant="ghost" size="sm" onClick={() => setShowCc(true)}>
                    Cc/Bcc
                  </Button>
                )}
              </div>

              {showCc && (
                <>
                  <Label htmlFor="cc">Cc</Label>
                  <Input id="cc" value={cc} onChange={(e) => setCc(e.target.value)} />
                  <Label htmlFor="bcc">Bcc</Label>
                  <Input id="bcc" value={bcc} onChange={(e) => setBcc(e.target.value)} />
                </>
              )}

              <Label htmlFor="subject">Subject</Label>
              <Input id="subject" value={subject} onChange={(e) => setSubject(e.target.value)} maxLength={998} />
            </div>

            <Textarea
              value={body}
              onChange={(e) => setBody(e.target.value)}
              rows={12}
              autoFocus={!!draft.to}
              placeholder={isHtml ? "<p>Hello…</p>" : "Write your message…"}
              className={isHtml ? "font-mono text-xs" : ""}
            />

            <DialogFooter className="items-center sm:justify-between">
              <label className="flex items-center gap-2 text-sm text-muted-foreground">
                <Switch size="sm" checked={isHtml} onCheckedChange={setIsHtml} /> HTML
              </label>
              <Button type="submit" disabled={!senders.length}>
                <Send className="size-4" /> Review & send
              </Button>
            </DialogFooter>
          </form>
        ) : (
          <div className="space-y-4">
            <DialogHeader>
              <DialogTitle>Send this email?</DialogTitle>
              <DialogDescription>It will be sent through {sender?.email}&apos;s SMTP server.</DialogDescription>
            </DialogHeader>
            <dl className="grid grid-cols-[80px_1fr] gap-x-3 gap-y-1.5 rounded-lg border p-3 text-sm">
              <dt className="text-muted-foreground">From</dt>
              <dd className="break-all">{sender?.email}</dd>
              <dt className="text-muted-foreground">To</dt>
              <dd className="break-all">{toList.join(", ")}</dd>
              {ccList.length > 0 && (
                <>
                  <dt className="text-muted-foreground">Cc</dt>
                  <dd className="break-all">{ccList.join(", ")}</dd>
                </>
              )}
              {bccList.length > 0 && (
                <>
                  <dt className="text-muted-foreground">Bcc</dt>
                  <dd className="break-all">{bccList.join(", ")}</dd>
                </>
              )}
              <dt className="text-muted-foreground">Subject</dt>
              <dd>{subject || (draft.threadId ? "(reply subject)" : "(no subject)")}</dd>
            </dl>
            <DialogFooter>
              <Button variant="outline" onClick={() => setConfirming(false)} disabled={sending}>
                Back
              </Button>
              <Button onClick={send} disabled={sending}>
                {sending ? <Loader2 className="size-4 animate-spin" /> : <Send className="size-4" />} Send
              </Button>
            </DialogFooter>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
