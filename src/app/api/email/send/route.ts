import { NextResponse } from "next/server";
import { adminDb } from "@/lib/supabase/admin";
import { currentUser, fail } from "@/lib/mail/api";
import { htmlToText, newMessageId, replyHeaders, replySubject, sanitizeEmailHtml, textToHtml } from "@/lib/mail/message";
import { firstIssue, sendSchema } from "@/lib/mail/validation";

/**
 * Queues an email. The worker does the actual SMTP send; this only writes the message + outbox job,
 * so the status starts as "queued" and only the worker can mark it "sent".
 */
export async function POST(req: Request) {
  const user = await currentUser();
  if (!user) return fail(401, "Unauthorized");
  const parsed = sendSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return fail(400, firstIssue(parsed.error));
  const v = parsed.data;
  const db = adminDb();

  // Duplicate submit (double click, retry after network blip): return the job already created.
  const { data: prior } = await db.from("email_outbox").select("message_id, email_messages(thread_id, status)").eq("idempotency_key", `${user.id}:${v.idempotencyKey}`).maybeSingle();
  if (prior) return NextResponse.json({ messageId: prior.message_id, ...(prior.email_messages as unknown as { thread_id: string; status: string }), duplicate: true });

  const { data: account } = await db.from("email_accounts").select("id, email, is_active, smtp_status").eq("id", v.accountId).eq("user_id", user.id).maybeSingle();
  if (!account) return fail(403, "You can't send from this account");
  if (!account.is_active) return fail(400, "This sender account is deactivated");
  if (account.smtp_status !== "verified") return fail(400, "This sender's SMTP connection isn't verified. Test it in Email Settings.");

  let threadId = v.threadId;
  let subject = v.subject;
  let threading: { inReplyTo: string | null; references: string[] } = { inReplyTo: null, references: [] };

  if (threadId) {
    const { data: thread } = await db.from("email_threads").select("id, subject, account_id").eq("id", threadId).eq("user_id", user.id).maybeSingle();
    if (!thread) return fail(404, "Conversation not found");
    if (thread.account_id !== account.id) return fail(400, "Reply from the mailbox this conversation belongs to");
    const { data: parent } = await db
      .from("email_messages")
      .select("message_id, references")
      .eq("thread_id", threadId)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (parent) threading = replyHeaders(parent);
    subject = subject.trim() ? subject : replySubject(thread.subject);
  }

  const html = v.isHtml ? sanitizeEmailHtml(v.body) : textToHtml(v.body);
  const text = v.isHtml ? htmlToText(html) : v.body;
  const now = new Date().toISOString();
  let createdThread = false;
  const cleanup = () => (createdThread ? db.from("email_threads").delete().eq("id", threadId!) : null);

  if (!threadId) {
    const { data, error } = await db
      .from("email_threads")
      .insert({ user_id: user.id, account_id: account.id, subject, contact_email: v.to[0], last_message_at: now })
      .select("id")
      .single();
    if (error) return fail(500, error.message);
    threadId = data.id as string;
    createdThread = true;
  } else {
    await db.from("email_threads").update({ last_message_at: now }).eq("id", threadId);
  }

  const { data: msg, error: msgErr } = await db
    .from("email_messages")
    .insert({
      thread_id: threadId,
      account_id: account.id,
      direction: "outgoing",
      message_id: newMessageId(account.email),
      in_reply_to: threading.inReplyTo,
      references: threading.references,
      from_email: account.email,
      to_emails: v.to,
      cc_emails: v.cc,
      bcc_emails: v.bcc,
      subject,
      snippet: text.replace(/\s+/g, " ").slice(0, 200),
      text_body: text,
      html_body: html,
      status: "queued",
      is_read: true,
    })
    .select("id")
    .single();
  if (msgErr) {
    await cleanup();
    return fail(500, msgErr.message);
  }

  const { error: jobErr } = await db.from("email_outbox").insert({ message_id: msg.id, idempotency_key: `${user.id}:${v.idempotencyKey}` });
  if (jobErr) {
    await db.from("email_messages").delete().eq("id", msg.id);
    await cleanup();
    if (jobErr.code === "23505") return fail(409, "This email was already submitted");
    return fail(500, jobErr.message);
  }

  return NextResponse.json({ messageId: msg.id, thread_id: threadId, status: "queued" }, { status: 202 });
}
