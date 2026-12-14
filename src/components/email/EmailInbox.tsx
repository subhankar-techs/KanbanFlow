"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { format, formatDistanceToNowStrict } from "date-fns";
import { AlertTriangle, ArrowLeft, Inbox, Loader2, Mail, PenSquare, Reply, Search, Send, Settings } from "lucide-react";
import { cn } from "@/lib/utils";
import { ROUTES } from "@/constants";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { EmailComposer, type ComposeDraft } from "./EmailComposer";
import { api, type EmailAccount, type EmailMessage, type MessageStatus, type ThreadSummary } from "./types";

type Folder = "inbox" | "sent" | "all";
const FOLDERS: { id: Folder; label: string; icon: typeof Inbox }[] = [
  { id: "inbox", label: "Inbox", icon: Inbox },
  { id: "sent", label: "Sent", icon: Send },
  { id: "all", label: "All Mail", icon: Mail },
];
const POLL_MS = 8_000;

/** Calls fn now and every ms while the tab is visible — how new IMAP mail shows up without a reload. */
function usePoll(fn: () => void, ms: number) {
  const ref = useRef(fn);
  useEffect(() => {
    ref.current = fn;
  });
  useEffect(() => {
    ref.current();
    const t = setInterval(() => document.visibilityState === "visible" && ref.current(), ms);
    return () => clearInterval(t);
  }, [ms]);
}

const STATUS_STYLE: Record<MessageStatus, string> = {
  queued: "bg-muted text-muted-foreground",
  sending: "bg-sky-500/15 text-sky-600 dark:text-sky-400",
  sent: "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400",
  failed: "bg-destructive/15 text-destructive",
  uncertain: "bg-amber-500/15 text-amber-600 dark:text-amber-400",
  received: "bg-primary/10 text-primary",
};

export function StatusBadge({ status }: { status: MessageStatus }) {
  return <Badge className={cn("capitalize", STATUS_STYLE[status])}>{status === "sending" && <Loader2 className="size-3 animate-spin" />}{status}</Badge>;
}

export function EmailInbox() {
  const [accounts, setAccounts] = useState<EmailAccount[]>([]);
  const [folder, setFolder] = useState<Folder>("inbox");
  const [accountFilter, setAccountFilter] = useState("");
  const [query, setQuery] = useState("");
  const [debounced, setDebounced] = useState("");
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [threads, setThreads] = useState<ThreadSummary[] | null>(null);
  const [inboxUnread, setInboxUnread] = useState(0);
  const [selected, setSelected] = useState<string | null>(null);
  const [composeOpen, setComposeOpen] = useState(false);
  const [draft, setDraft] = useState<ComposeDraft>({});
  const [composeKey, setComposeKey] = useState(0);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    document.title = "Email | KanbanFlow";
    api<{ accounts: EmailAccount[] }>("/api/email/accounts").then((r) => setAccounts(r.accounts), (e) => setError(e.message));
  }, []);

  useEffect(() => {
    const t = setTimeout(() => setDebounced(query), 300);
    return () => clearTimeout(t);
  }, [query]);

  const loadThreads = useCallback(() => {
    const p = new URLSearchParams({ folder });
    if (accountFilter) p.set("accountId", accountFilter);
    if (debounced) p.set("q", debounced);
    if (unreadOnly) p.set("unread", "1");
    api<{ threads: ThreadSummary[] }>(`/api/email/threads?${p}`).then(
      (r) => {
        setThreads(r.threads);
        if (folder === "inbox" && !debounced && !unreadOnly) setInboxUnread(r.threads.reduce((n, t) => n + t.unread, 0));
        setError(null);
      },
      (e) => setError(e.message)
    );
  }, [folder, accountFilter, debounced, unreadOnly]);

  usePoll(loadThreads, POLL_MS);

  function compose(d: ComposeDraft = {}) {
    setDraft(d);
    setComposeKey((k) => k + 1);
    setComposeOpen(true);
  }

  return (
    <div className="flex h-full min-h-0">
      {/* ---- Folder sidebar ---- */}
      <aside className={cn("w-56 shrink-0 flex-col gap-1 border-r border-border/50 p-3", selected ? "hidden lg:flex" : "hidden md:flex")}>
        <Button className="mb-2 w-full" onClick={() => compose()}>
          <PenSquare className="size-4" /> New mail
        </Button>
        {FOLDERS.map((f) => (
          <button
            key={f.id}
            onClick={() => setFolder(f.id)}
            className={cn(
              "flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium transition-colors",
              folder === f.id ? "bg-primary/10 text-primary" : "text-muted-foreground hover:bg-muted hover:text-foreground"
            )}
          >
            <f.icon className="size-4" />
            <span className="flex-1 text-left">{f.label}</span>
            {f.id === "inbox" && inboxUnread > 0 && <span className="rounded-full bg-primary px-1.5 text-xs text-primary-foreground">{inboxUnread}</span>}
          </button>
        ))}
        <div className="mt-4 space-y-1 px-1">
          <label htmlFor="acct" className="text-xs font-medium text-muted-foreground">Mailbox</label>
          <select
            id="acct"
            value={accountFilter}
            onChange={(e) => setAccountFilter(e.target.value)}
            className="h-8 w-full rounded-lg border border-input bg-transparent px-2 text-sm dark:bg-input/30"
          >
            <option value="">All mailboxes</option>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>{a.email}</option>
            ))}
          </select>
        </div>
        <Link href={ROUTES.EMAIL_SETTINGS} className="mt-auto flex items-center gap-2 rounded-lg px-3 py-2 text-sm text-muted-foreground hover:bg-muted hover:text-foreground">
          <Settings className="size-4" /> Email settings
        </Link>
      </aside>

      {/* ---- Thread list ---- */}
      <section className={cn("min-h-0 w-full flex-col border-r border-border/50 md:w-80 lg:w-96 md:shrink-0", selected ? "hidden md:flex" : "flex")}>
        <div className="space-y-2 border-b border-border/50 p-3">
          <div className="flex gap-2 md:hidden">
            <select value={folder} onChange={(e) => setFolder(e.target.value as Folder)} className="h-8 flex-1 rounded-lg border border-input bg-transparent px-2 text-sm">
              {FOLDERS.map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}
            </select>
            <Button size="sm" onClick={() => compose()}><PenSquare className="size-4" /> New</Button>
          </div>
          <div className="relative">
            <Search className="absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search mail" className="pl-8" aria-label="Search mail" />
          </div>
          <label className="flex items-center gap-2 text-xs text-muted-foreground">
            <Switch size="sm" checked={unreadOnly} onCheckedChange={setUnreadOnly} /> Unread only
          </label>
        </div>

        <div className="custom-scrollbar min-h-0 flex-1 overflow-y-auto">
          {error && <p className="p-4 text-sm text-destructive">{error}</p>}
          {!threads && !error && <div className="flex justify-center p-8"><Loader2 className="size-5 animate-spin text-muted-foreground" /></div>}
          {threads?.length === 0 && (
            <div className="p-8 text-center text-sm text-muted-foreground">
              {accounts.length === 0 ? (
                <>No mailboxes yet. <Link href={ROUTES.EMAIL_SETTINGS} className="text-primary underline">Add a Zoho account</Link>.</>
              ) : (
                "No conversations here."
              )}
            </div>
          )}
          {threads?.map((t) => (
            <button
              key={t.id}
              onClick={() => setSelected(t.id)}
              className={cn(
                "block w-full border-b border-border/40 px-4 py-3 text-left transition-colors hover:bg-muted/60",
                selected === t.id && "bg-muted"
              )}
            >
              <div className="flex items-center gap-2">
                {t.unread > 0 && <span className="size-2 shrink-0 rounded-full bg-primary" aria-label="Unread" />}
                <span className={cn("min-w-0 flex-1 truncate text-sm", t.unread ? "font-semibold" : "font-medium")}>
                  {t.contact_name || t.contact_email}
                  {t.message_count > 1 && <span className="ml-1 text-xs font-normal text-muted-foreground">{t.message_count}</span>}
                </span>
                <span className="shrink-0 text-xs text-muted-foreground">{formatDistanceToNowStrict(new Date(t.last_message_at))}</span>
              </div>
              <div className={cn("truncate text-sm", t.unread ? "font-medium" : "text-foreground/80")}>{t.subject || "(no subject)"}</div>
              <div className="flex items-center gap-2">
                <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{t.snippet}</span>
                {t.last_status && t.last_status !== "received" && t.last_status !== "sent" && <StatusBadge status={t.last_status} />}
              </div>
              {!accountFilter && accounts.length > 1 && <div className="mt-0.5 truncate text-[11px] text-muted-foreground/70">{t.account_email}</div>}
            </button>
          ))}
        </div>
      </section>

      {/* ---- Conversation ---- */}
      <section className={cn("min-h-0 min-w-0 flex-1 flex-col", selected ? "flex" : "hidden md:flex")}>
        {selected ? (
          <Conversation
            key={selected}
            threadId={selected}
            onBack={() => setSelected(null)}
            onReply={(d) => compose(d)}
            onRead={loadThreads}
          />
        ) : (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 text-muted-foreground">
            <Mail className="size-10 opacity-30" />
            <p className="text-sm">Select a conversation</p>
          </div>
        )}
      </section>

      <EmailComposer
        key={composeKey}
        open={composeOpen}
        onOpenChange={setComposeOpen}
        accounts={accounts}
        draft={draft}
        onQueued={(id) => {
          setSelected(id);
          loadThreads();
        }}
      />
    </div>
  );
}

interface ThreadDetail {
  thread: { id: string; subject: string; contact_email: string; account_id: string; email_accounts: { email: string } | null };
  messages: EmailMessage[];
}

function Conversation({ threadId, onBack, onReply, onRead }: { threadId: string; onBack: () => void; onReply: (d: ComposeDraft) => void; onRead: () => void }) {
  const [data, setData] = useState<ThreadDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const bottom = useRef<HTMLDivElement>(null);
  const count = data?.messages.length ?? 0;
  const firstLoad = useRef(true);

  usePoll(() => {
    api<ThreadDetail>(`/api/email/threads/${threadId}`).then(
      (d) => {
        setData(d);
        if (firstLoad.current) {
          firstLoad.current = false;
          onRead(); // refresh unread dots
        }
      },
      (e) => setError(e.message)
    );
  }, POLL_MS / 2);

  useEffect(() => bottom.current?.scrollIntoView({ block: "end" }), [count]);

  if (error) return <p className="p-6 text-sm text-destructive">{error}</p>;
  if (!data) return <div className="flex flex-1 items-center justify-center"><Loader2 className="size-5 animate-spin text-muted-foreground" /></div>;

  const { thread, messages } = data;
  return (
    <>
      <header className="flex items-center gap-2 border-b border-border/50 px-4 py-3">
        <Button variant="ghost" size="icon-sm" onClick={onBack} className="md:hidden" aria-label="Back"><ArrowLeft className="size-4" /></Button>
        <div className="min-w-0 flex-1">
          <h2 className="truncate font-semibold">{thread.subject || "(no subject)"}</h2>
          <p className="truncate text-xs text-muted-foreground">{thread.contact_email} · via {thread.email_accounts?.email}</p>
        </div>
        <Button size="sm" variant="outline" onClick={() => onReply({ threadId: thread.id, accountId: thread.account_id, to: thread.contact_email, subject: /^\s*re\s*:/i.test(thread.subject) ? thread.subject : `Re: ${thread.subject}` })}>
          <Reply className="size-4" /> Reply
        </Button>
      </header>

      <div className="custom-scrollbar min-h-0 flex-1 space-y-4 overflow-y-auto bg-muted/20 p-4">
        {messages.map((m) => <MessageBubble key={m.id} m={m} />)}
        <div ref={bottom} />
      </div>
    </>
  );
}

function MessageBubble({ m }: { m: EmailMessage }) {
  const out = m.direction === "outgoing";
  const when = m.received_at ?? m.sent_at ?? m.created_at;
  return (
    <article className={cn("flex", out ? "justify-end" : "justify-start")}>
      <div className={cn("w-full max-w-3xl rounded-xl border p-4 shadow-xs", out ? "border-primary/20 bg-primary/5" : "bg-card")}>
        <div className="mb-2 flex flex-wrap items-start gap-x-3 gap-y-1 text-xs">
          <div className="min-w-0 flex-1">
            <div className="truncate text-sm font-medium">{out ? "You" : m.from_name || m.from_email} <span className="font-normal text-muted-foreground">&lt;{m.from_email}&gt;</span></div>
            <div className="truncate text-muted-foreground">
              to {m.to_emails.join(", ")}
              {m.cc_emails.length > 0 && ` · cc ${m.cc_emails.join(", ")}`}
              {m.bcc_emails.length > 0 && ` · bcc ${m.bcc_emails.join(", ")}`}
            </div>
          </div>
          <time className="text-muted-foreground" dateTime={when} title={format(new Date(when), "PPpp")}>{format(new Date(when), "MMM d, HH:mm")}</time>
          <StatusBadge status={m.status} />
        </div>
        {m.error && (
          <p className={cn("mb-2 flex gap-1.5 rounded-md p-2 text-xs", m.status === "sent" ? "bg-amber-500/10 text-amber-700 dark:text-amber-400" : "bg-destructive/10 text-destructive")}>
            <AlertTriangle className="mt-px size-3.5 shrink-0" /> {m.error}
          </p>
        )}
        {!out && m.html_body ? <HtmlBody html={m.html_body} /> : <div className="whitespace-pre-wrap break-words text-sm">{m.text_body}</div>}
      </div>
    </article>
  );
}

/**
 * Incoming HTML is sanitized server-side, then rendered in a sandboxed iframe (no scripts, isolated CSS).
 * allow-same-origin without allow-scripts only lets the parent measure height.
 */
function HtmlBody({ html }: { html: string }) {
  const ref = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(80);
  // Remote images/CSS are blocked until the user opts in: they act as read receipts and leak the viewer's IP.
  const [loadRemote, setLoadRemote] = useState(false);
  const hasRemote = /\b(src|background)\s*=\s*["']?https?:|url\(\s*["']?https?:/i.test(html);
  const csp = `default-src 'none'; style-src 'unsafe-inline'; font-src data:; img-src data: cid:${loadRemote ? " https: http:" : ""}`;
  const doc = `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><base target="_blank"><style>body{margin:0;padding:8px;font:14px/1.5 system-ui,sans-serif;color:#111;background:#fff;overflow-wrap:anywhere}img{max-width:100%;height:auto}table{max-width:100%}</style>${html}`;
  return (
    <>
    {hasRemote && !loadRemote && (
      <p className="mb-2 flex items-center gap-2 rounded-md bg-muted p-2 text-xs text-muted-foreground">
        Remote images are hidden to protect your privacy.
        <button type="button" className="font-medium text-foreground underline" onClick={() => setLoadRemote(true)}>
          Load images
        </button>
      </p>
    )}
    <iframe
      key={String(loadRemote)}
      ref={ref}
      title="Email content"
      sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
      srcDoc={doc}
      onLoad={() => setHeight((ref.current?.contentDocument?.documentElement.scrollHeight ?? 80) + 4)}
      className="w-full rounded-md bg-white"
      style={{ height }}
    />
    </>
  );
}
