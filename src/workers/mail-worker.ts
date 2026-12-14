/**
 * Mail worker: sends queued SMTP mail and keeps one IDLE connection per active IMAP mailbox.
 * Run with `npm run worker:mail` (long-lived process — not inside a serverless request).
 */
import { hostname } from "node:os";
import type { ImapFlow } from "imapflow";
import { adminDb } from "@/lib/supabase/admin";
import { configFromRow, describeError, imapClient, type AccountRow } from "@/lib/mail/connections";
import { processNextOutboxJob, recoverAbandonedJobs } from "@/lib/mail/send";
import { FOLDER, syncMailbox } from "@/lib/mail/sync";

const WORKER_ID = `${hostname()}-${process.pid}`;
const POLL_MS = 60_000; // fallback poll in case the server doesn't push IDLE updates
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const log = (...args: unknown[]) => console.log(new Date().toISOString(), ...args);

let stopping = false;

class Mailbox {
  client: ImapFlow | null = null;
  stopped = false;
  backoff = 5_000;
  syncing: Promise<void> | null = null;
  syncAgain = false;
  reconnectTimer: NodeJS.Timeout | null = null;
  pollTimer: NodeJS.Timeout | null = null;

  constructor(public account: AccountRow, public key: string) {}

  async connect() {
    if (this.stopped) return;
    const client = imapClient(configFromRow(this.account));
    client.on("error", (err) => log(`[imap ${this.account.email}] error:`, describeError(err)));
    client.on("close", () => {
      if (this.client === client) this.client = null;
      if (!this.stopped) this.scheduleReconnect();
    });
    client.on("exists", () => this.requestSync());
    try {
      await client.connect();
      this.client = client;
      this.backoff = 5_000;
      log(`[imap ${this.account.email}] connected`);
      this.pollTimer ??= setInterval(() => this.requestSync(), POLL_MS);
      this.requestSync(); // selects INBOX; ImapFlow then IDLEs on it and emits 'exists' for new mail
    } catch (err) {
      const e = err as { authenticationFailed?: boolean };
      log(`[imap ${this.account.email}] connect failed:`, describeError(err));
      if (e.authenticationFailed) {
        // Don't hammer the server with bad credentials; the user must re-test the account in Settings.
        await adminDb().from("email_accounts").update({ imap_status: "failed", imap_error: describeError(err) }).eq("id", this.account.id);
        this.stopped = true;
        return;
      }
      client.close();
      this.scheduleReconnect();
    }
  }

  scheduleReconnect() {
    if (this.reconnectTimer || this.stopped) return;
    log(`[imap ${this.account.email}] reconnecting in ${this.backoff / 1000}s`);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.connect();
    }, this.backoff);
    this.backoff = Math.min(this.backoff * 2, 5 * 60_000);
  }

  /** Coalesces bursts of 'exists' events into back-to-back sync runs; never two at once per mailbox. */
  requestSync() {
    if (this.syncing) {
      this.syncAgain = true;
      return;
    }
    this.syncing = (async () => {
      do {
        this.syncAgain = false;
        if (!this.client?.usable) return;
        try {
          const n = await syncMailbox(this.client, this.account, WORKER_ID);
          if (n) log(`[imap ${this.account.email}] stored ${n} new message(s)`);
        } catch (err) {
          log(`[imap ${this.account.email}] sync failed:`, describeError(err));
        }
      } while (this.syncAgain && !this.stopped);
    })().finally(() => (this.syncing = null));
  }

  async stop() {
    this.stopped = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    if (this.pollTimer) clearInterval(this.pollTimer);
    await this.syncing;
    await this.client?.logout().catch(() => this.client?.close());
  }
}

const mailboxes = new Map<string, Mailbox>();

async function refreshMailboxes() {
  const { data, error } = await adminDb().from("email_accounts").select("*").eq("is_active", true).eq("imap_status", "verified");
  if (error) return log("[worker] could not load accounts:", error.message);
  const wanted = new Map((data as AccountRow[]).map((a) => [a.id, a]));

  for (const [id, mb] of mailboxes) {
    const a = wanted.get(id);
    const key = a && `${a.imap_host}|${a.username}|${a.encrypted_credentials}`;
    if (!a || key !== mb.key || mb.stopped) {
      mailboxes.delete(id);
      await mb.stop();
    }
  }
  for (const [id, a] of wanted) {
    if (mailboxes.has(id)) continue;
    const mb = new Mailbox(a, `${a.imap_host}|${a.username}|${a.encrypted_credentials}`);
    mailboxes.set(id, mb);
    void mb.connect();
  }
}

async function outboxLoop() {
  while (!stopping) {
    try {
      if (!(await processNextOutboxJob())) await sleep(2_000);
    } catch (err) {
      log("[smtp] outbox error:", describeError(err));
      await sleep(5_000);
    }
  }
}

async function main() {
  for (const k of ["NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "EMAIL_ENCRYPTION_KEY"])
    if (!process.env[k]) throw new Error(`${k} is not set`);

  log(`[worker] ${WORKER_ID} starting (folder ${FOLDER})`);
  const recovered = await recoverAbandonedJobs();
  if (recovered) log(`[smtp] marked ${recovered} abandoned job(s) uncertain`);

  await refreshMailboxes();
  const timers = [
    setInterval(() => void refreshMailboxes(), 30_000),
    setInterval(() => void recoverAbandonedJobs().catch(() => {}), 60_000),
  ];
  const outbox = outboxLoop();

  const shutdown = async (signal: string) => {
    if (stopping) return;
    stopping = true;
    log(`[worker] ${signal}: finishing current send, closing mailboxes`);
    timers.forEach(clearInterval);
    await outbox; // the in-flight SMTP send completes and records its status
    await Promise.all([...mailboxes.values()].map((m) => m.stop()));
    log("[worker] stopped");
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}

process.on("unhandledRejection", (err) => log("[worker] unhandled rejection:", describeError(err)));
main().catch((err) => {
  log("[worker] fatal:", describeError(err));
  process.exit(1);
});
