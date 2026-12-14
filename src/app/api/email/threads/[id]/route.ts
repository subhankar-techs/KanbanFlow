import { NextResponse } from "next/server";
import { adminDb } from "@/lib/supabase/admin";
import { currentUser, fail } from "@/lib/mail/api";

type Ctx = { params: Promise<{ id: string }> };

// Returns the thread with its messages (chronological) and marks incoming messages read.
export async function GET(_req: Request, { params }: Ctx) {
  const user = await currentUser();
  if (!user) return fail(401, "Unauthorized");
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return fail(404, "Conversation not found");

  const db = adminDb();
  const { data: thread } = await db
    .from("email_threads")
    .select("id, subject, contact_email, account_id, last_message_at, email_accounts(email, display_name)")
    .eq("id", id)
    .eq("user_id", user.id)
    .maybeSingle();
  if (!thread) return fail(404, "Conversation not found");

  const { data: messages, error } = await db
    .from("email_messages")
    .select("id, direction, message_id, from_email, from_name, to_emails, cc_emails, bcc_emails, subject, text_body, html_body, status, error, is_read, sent_at, received_at, created_at")
    .eq("thread_id", id)
    .order("created_at");
  if (error) return fail(500, error.message);

  const unreadIds = (messages ?? []).filter((m) => m.direction === "incoming" && !m.is_read).map((m) => m.id);
  if (unreadIds.length) await db.from("email_messages").update({ is_read: true }).in("id", unreadIds);

  // Order by actual send/receive time, not insert time (initial sync can insert old mail late).
  const time = (m: { sent_at: string | null; received_at: string | null; created_at: string }) => m.received_at ?? m.sent_at ?? m.created_at;
  const sorted = [...(messages ?? [])].sort((a, b) => time(a).localeCompare(time(b)));
  return NextResponse.json({ thread, messages: sorted });
}
