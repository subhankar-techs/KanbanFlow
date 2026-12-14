import { NextResponse } from "next/server";
import { adminDb } from "@/lib/supabase/admin";
import { currentUser, fail } from "@/lib/mail/api";

interface Row {
  id: string;
  subject: string;
  contact_email: string;
  last_message_at: string;
  account_id: string;
  email_accounts: { email: string } | null;
  email_messages: { direction: string; is_read: boolean; status: string; snippet: string | null; from_name: string | null; created_at: string }[];
}

// GET ?folder=inbox|sent|all&q=&accountId=&unread=1
export async function GET(req: Request) {
  const user = await currentUser();
  if (!user) return fail(401, "Unauthorized");
  const url = new URL(req.url);
  const folder = url.searchParams.get("folder") ?? "inbox";
  const accountId = url.searchParams.get("accountId");
  const unreadOnly = url.searchParams.get("unread") === "1";
  // Strip PostgREST filter syntax characters so the term can't alter the query.
  const q = (url.searchParams.get("q") ?? "").replace(/[%,()*\\:."']/g, " ").trim().slice(0, 100);

  const db = adminDb();
  let query = db
    .from("email_threads")
    .select("id, subject, contact_email, last_message_at, account_id, email_accounts(email), email_messages(direction, is_read, status, snippet, from_name, created_at)")
    .eq("user_id", user.id)
    .order("last_message_at", { ascending: false })
    .limit(200); // ponytail: no pagination yet, add cursor paging when mailboxes outgrow 200 threads

  if (accountId && /^[0-9a-f-]{36}$/i.test(accountId)) query = query.eq("account_id", accountId);

  if (q) {
    const { data: hits } = await db
      .from("email_messages")
      .select("thread_id, email_threads!inner(user_id)")
      .eq("email_threads.user_id", user.id)
      .or(`subject.ilike.%${q}%,from_email.ilike.%${q}%,from_name.ilike.%${q}%,text_body.ilike.%${q}%`)
      .limit(500);
    const ids = [...new Set((hits ?? []).map((h) => h.thread_id as string))];
    query = ids.length ? query.or(`contact_email.ilike.%${q}%,id.in.(${ids.join(",")})`) : query.ilike("contact_email", `%${q}%`);
  }

  const { data, error } = await query;
  if (error) return fail(500, error.message);

  const threads = (data as unknown as Row[])
    .map((t) => {
      const msgs = [...t.email_messages].sort((a, b) => a.created_at.localeCompare(b.created_at));
      const last = msgs[msgs.length - 1];
      const lastIncoming = [...msgs].reverse().find((m) => m.direction === "incoming");
      return {
        id: t.id,
        subject: t.subject,
        contact_email: t.contact_email,
        contact_name: lastIncoming?.from_name ?? null,
        account_id: t.account_id,
        account_email: t.email_accounts?.email ?? "",
        last_message_at: t.last_message_at,
        snippet: last?.snippet ?? "",
        last_status: last?.status ?? null,
        message_count: msgs.length,
        unread: msgs.filter((m) => m.direction === "incoming" && !m.is_read).length,
        has_incoming: msgs.some((m) => m.direction === "incoming"),
        has_outgoing: msgs.some((m) => m.direction === "outgoing"),
      };
    })
    .filter((t) => (folder === "inbox" ? t.has_incoming : folder === "sent" ? t.has_outgoing : true))
    .filter((t) => !unreadOnly || t.unread > 0);

  return NextResponse.json({ threads });
}
