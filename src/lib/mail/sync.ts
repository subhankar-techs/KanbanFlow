import type { ImapFlow, MailboxObject } from "imapflow";
import { simpleParser, type AddressObject } from "mailparser";
import { adminDb } from "@/lib/supabase/admin";
import type { AccountRow } from "./connections";
import { htmlToText, normalizeSubject, parseMessageIds, sanitizeEmailHtml } from "./message";
import { MAX_INCOMING_BYTES } from "./validation";

export const FOLDER = "INBOX";
const INITIAL_UID_WINDOW = 200; // first sync imports roughly the latest 200 UIDs, not the whole mailbox history
const KEEP_HEADERS = ["from", "to", "cc", "reply-to", "date", "subject", "message-id", "in-reply-to", "references", "list-id"];

function addresses(a: AddressObject | AddressObject[] | undefined): string[] {
  const list = Array.isArray(a) ? a : a ? [a] : [];
  return list.flatMap((o) => o.value.map((v) => v.address?.toLowerCase()).filter((v): v is string => !!v));
}

/** True when the receiving server recorded an SPF/DKIM/DMARC failure for this message. */
function failedAuth(authResults: unknown): boolean {
  const lines = Array.isArray(authResults) ? authResults : [authResults];
  return lines.some((l) => typeof l === "string" && /\b(spf|dkim|dmarc)=fail\b/i.test(l));
}

async function findThreadId(account: AccountRow, refs: string[], from: string, subject: string, spoofSuspect: boolean): Promise<string | null> {
  const db = adminDb();
  if (refs.length) {
    // A reference only joins a thread if the sender took part in the referenced message,
    // otherwise anyone who learns a Message-ID could inject into the conversation.
    const { data } = await db
      .from("email_messages")
      .select("thread_id, from_email, to_emails, cc_emails")
      .eq("account_id", account.id)
      .in("message_id", refs.slice(-50));
    const hit = data?.find((m) =>
      [m.from_email, ...(m.to_emails ?? []), ...(m.cc_emails ?? [])].some((a: string) => a?.toLowerCase() === from),
    );
    if (hit) return hit.thread_id;
  }
  // Fallback for clients that drop In-Reply-To/References: same contact AND same base subject.
  // Skipped when sender authentication failed, since From alone is trivially forged.
  const base = normalizeSubject(subject);
  if (!base || spoofSuspect) return null;
  const { data } = await db
    .from("email_threads")
    .select("id, subject")
    .eq("account_id", account.id)
    .eq("contact_email", from)
    .order("last_message_at", { ascending: false })
    .limit(20);
  return data?.find((t) => normalizeSubject(t.subject) === base)?.id ?? null;
}

async function storeMessage(account: AccountRow, uid: number, uidValidity: string, source: Buffer | null, envelopeFallback: { subject?: string; from?: string }, internalDate?: Date) {
  const db = adminDb();
  const parsed = source ? await simpleParser(source, { skipImageLinks: true, skipTextToHtml: true }) : null;

  const messageId = parsed?.messageId || `<imap-${uidValidity}-${uid}@${account.imap_host}>`;
  const { data: dupe } = await db.from("email_messages").select("id").eq("account_id", account.id).eq("message_id", messageId).maybeSingle();
  if (dupe) return false;

  const fromAddr = parsed?.from?.value[0];
  const from = (fromAddr?.address ?? envelopeFallback.from ?? "unknown@unknown").toLowerCase();
  const subject = parsed?.subject ?? envelopeFallback.subject ?? "";
  const inReplyTo = parseMessageIds(parsed?.inReplyTo)[0] ?? null;
  const references = parseMessageIds(parsed?.references);
  const receivedAt = (parsed?.date ?? internalDate ?? new Date()).toISOString();
  const html = parsed && typeof parsed.html === "string" ? sanitizeEmailHtml(parsed.html) : null;
  const text = parsed
    ? parsed.text ?? (html ? htmlToText(html) : "")
    : `[Message larger than ${MAX_INCOMING_BYTES / 1024 / 1024} MB — open it in Zoho Mail]`;

  const spoofSuspect = failedAuth(parsed?.headers.get("authentication-results"));
  let threadId = await findThreadId(account, [...references, ...(inReplyTo ? [inReplyTo] : [])], from, subject, spoofSuspect);
  if (!threadId) {
    const { data, error } = await db
      .from("email_threads")
      .insert({ user_id: account.user_id, account_id: account.id, subject, contact_email: from, last_message_at: receivedAt })
      .select("id")
      .single();
    if (error) throw error;
    threadId = data.id as string;
  }

  const headers = parsed
    ? Object.fromEntries(parsed.headerLines.filter((h) => KEEP_HEADERS.includes(h.key)).map((h) => [h.key, h.line.slice(0, 2000)]))
    : null;

  const { error } = await db.from("email_messages").insert({
    thread_id: threadId,
    account_id: account.id,
    direction: "incoming",
    message_id: messageId,
    in_reply_to: inReplyTo,
    references,
    from_email: from,
    from_name: fromAddr?.name || null,
    to_emails: addresses(parsed?.to),
    cc_emails: addresses(parsed?.cc),
    subject,
    snippet: text.replace(/\s+/g, " ").slice(0, 200),
    text_body: text,
    html_body: html,
    headers,
    status: "received",
    imap_uid: uid,
    received_at: receivedAt,
  });
  if (error?.code === "23505") return false; // raced with another sync: unique (account_id, message_id)
  if (error) throw error;

  // Only move the thread forward in time (old messages arriving late must not reorder it).
  await db.from("email_threads").update({ last_message_at: receivedAt }).eq("id", threadId).lt("last_message_at", receivedAt);
  return true;
}

/**
 * Pulls new INBOX messages into the database. The cursor (uid_validity, last_uid) is saved after every
 * message, so a crash resumes where it stopped; duplicates are blocked by unique (account_id, message_id).
 */
export async function syncMailbox(client: ImapFlow, account: AccountRow, workerId: string): Promise<number> {
  const db = adminDb();
  const { data: locked, error: lockErr } = await db.rpc("claim_email_sync_lock", {
    p_account_id: account.id,
    p_folder: FOLDER,
    p_worker: workerId,
    p_lease_seconds: 300,
  });
  if (lockErr) throw lockErr;
  if (!locked) return 0; // another worker is syncing this mailbox

  const saveState = (patch: Record<string, unknown>) =>
    db.from("email_sync_state").update(patch).eq("account_id", account.id).eq("folder", FOLDER);

  let added = 0;
  try {
    const lock = await client.getMailboxLock(FOLDER);
    try {
      const mb = client.mailbox as MailboxObject;
      const uidValidity = String(mb.uidValidity);
      const { data: state } = await db
        .from("email_sync_state")
        .select("uid_validity, last_uid")
        .eq("account_id", account.id)
        .eq("folder", FOLDER)
        .single();

      let lastUid = Number(state?.last_uid ?? 0);
      if (state?.uid_validity !== uidValidity) {
        // New mailbox or UIDVALIDITY changed: old UIDs are meaningless. Restart the cursor; Message-ID dedupe keeps it idempotent.
        lastUid = Math.max(0, mb.uidNext - 1 - INITIAL_UID_WINDOW);
        await saveState({ uid_validity: uidValidity, last_uid: lastUid });
      }

      if (mb.exists > 0 && mb.uidNext - 1 > lastUid) {
        // Metadata first; never issue other commands from inside a fetch() loop.
        const metas = (await client.fetchAll(`${lastUid + 1}:*`, { uid: true, size: true, envelope: true, internalDate: true }, { uid: true }))
          .filter((m) => m.uid > lastUid) // "N:*" always returns the last message even when N > max UID
          .sort((a, b) => a.uid - b.uid);

        for (const m of metas) {
          const tooBig = (m.size ?? 0) > MAX_INCOMING_BYTES;
          const full = tooBig ? null : await client.fetchOne(String(m.uid), { source: true }, { uid: true });
          const env = { subject: m.envelope?.subject, from: m.envelope?.from?.[0]?.address };
          const internalDate = m.internalDate ? new Date(m.internalDate) : undefined;
          if (await storeMessage(account, m.uid, uidValidity, full ? full.source ?? null : null, env, internalDate)) added++;
          await saveState({ last_uid: m.uid });
        }
      }
      await saveState({ last_synced_at: new Date().toISOString(), last_error: null });
    } finally {
      lock.release();
    }
  } catch (err) {
    await saveState({ last_error: String((err as Error)?.message ?? err).slice(0, 500) });
    throw err;
  } finally {
    await db.from("email_sync_state").update({ locked_by: null, locked_until: null }).eq("account_id", account.id).eq("folder", FOLDER).eq("locked_by", workerId);
  }
  return added;
}
