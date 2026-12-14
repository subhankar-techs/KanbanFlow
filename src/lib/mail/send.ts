import { adminDb } from "@/lib/supabase/admin";
import { configFromRow, describeError, smtpTransport, type AccountRow } from "./connections";

const MAX_ATTEMPTS = 5;
const STUCK_AFTER_MIN = 10;

interface Outcome {
  status: "sent" | "failed" | "uncertain" | "queued";
  error?: string;
  retryInSec?: number;
}

async function finish(job: { id: string; message_id: string; attempts: number }, o: Outcome) {
  const db = adminDb();
  const now = new Date().toISOString();
  await db
    .from("email_outbox")
    .update({
      status: o.status,
      last_error: o.error ?? null,
      locked_at: null,
      ...(o.retryInSec ? { next_attempt_at: new Date(Date.now() + o.retryInSec * 1000).toISOString() } : {}),
    })
    .eq("id", job.id);
  await db
    .from("email_messages")
    .update({ status: o.status, error: o.error ?? null, ...(o.status === "sent" ? { sent_at: now } : {}) })
    .eq("id", job.message_id);
}

function retryOrFail(attempts: number, error: string): Outcome {
  if (attempts >= MAX_ATTEMPTS) return { status: "failed", error: `${error} (gave up after ${attempts} attempts)` };
  return { status: "queued", error, retryInSec: 30 * 2 ** (attempts - 1) }; // 30s, 60s, 120s, 240s
}

/** Claims and sends one queued email. Returns false when the queue is empty. */
export async function processNextOutboxJob(): Promise<boolean> {
  const db = adminDb();
  const { data: claimed, error } = await db.rpc("claim_email_outbox_job");
  if (error) throw error;
  const job = (claimed as { id: string; message_id: string; attempts: number }[] | null)?.[0];
  if (!job) return false;

  const { data: msg } = await db.from("email_messages").select("*").eq("id", job.message_id).single();
  const { data: account } = msg
    ? await db.from("email_accounts").select("*").eq("id", msg.account_id).single<AccountRow>()
    : { data: null };

  if (!msg || !account) return finish(job, { status: "failed", error: "Message or sender account no longer exists" }).then(() => true);
  if (!account.is_active || account.smtp_status !== "verified")
    return finish(job, { status: "failed", error: "Sender account is inactive or not SMTP-verified" }).then(() => true);

  await db.from("email_messages").update({ status: "sending", error: null }).eq("id", msg.id);

  const transport = smtpTransport(configFromRow(account));
  try {
    // Connect + authenticate separately: a failure here provably sent nothing, so it is safe to retry.
    try {
      await transport.verify();
    } catch (err) {
      const e = err as { code?: string };
      const text = describeError(err);
      return finish(job, e.code === "EAUTH" ? { status: "failed", error: text } : retryOrFail(job.attempts, text)).then(() => true);
    }

    try {
      const info = await transport.sendMail({
        from: { name: account.display_name || account.email, address: account.email },
        to: msg.to_emails,
        cc: msg.cc_emails,
        bcc: msg.bcc_emails,
        subject: msg.subject,
        text: msg.text_body ?? undefined,
        html: msg.html_body ?? undefined,
        messageId: msg.message_id,
        inReplyTo: msg.in_reply_to ?? undefined,
        references: msg.references?.length ? msg.references : undefined,
      });
      const rejected = (info.rejected ?? []).map(String);
      await finish(job, {
        status: "sent",
        error: rejected.length ? `Rejected by server for: ${rejected.join(", ")}` : undefined,
      });
    } catch (err) {
      const e = err as { responseCode?: number };
      const text = describeError(err);
      if (e.responseCode && e.responseCode >= 500) await finish(job, { status: "failed", error: text });
      else if (e.responseCode && e.responseCode >= 400) await finish(job, retryOrFail(job.attempts, text));
      // No SMTP reply (timeout / dropped socket mid-transfer): the server may have accepted it. Never blind-retry.
      else await finish(job, { status: "uncertain", error: `Delivery status unknown: ${text}. Check the Sent folder in Zoho before resending.` });
    }
  } finally {
    transport.close();
  }
  return true;
}

/** Jobs left in 'sending' by a crashed worker: delivery is unknown, so mark uncertain instead of resending. */
export async function recoverAbandonedJobs() {
  const db = adminDb();
  const cutoff = new Date(Date.now() - STUCK_AFTER_MIN * 60_000).toISOString();
  const { data } = await db
    .from("email_outbox")
    .update({ status: "uncertain", last_error: "Worker stopped while sending; delivery status unknown", locked_at: null })
    .eq("status", "sending")
    .lt("locked_at", cutoff)
    .select("message_id");
  const ids = (data ?? []).map((r) => r.message_id);
  if (ids.length) {
    await db
      .from("email_messages")
      .update({ status: "uncertain", error: "Worker stopped while sending; check Zoho Sent folder before resending" })
      .in("id", ids);
  }
  return ids.length;
}
