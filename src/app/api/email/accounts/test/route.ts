import { NextResponse } from "next/server";
import { z } from "zod";
import { adminDb } from "@/lib/supabase/admin";
import { currentUser, fail } from "@/lib/mail/api";
import { configFromRow, testImap, testSmtp, type AccountRow } from "@/lib/mail/connections";
import { connectionTestSchema, firstIssue } from "@/lib/mail/validation";
import { checkRateLimit } from "@/lib/rate-limit";

const savedSchema = z.object({ accountId: z.string().uuid(), target: z.enum(["smtp", "imap"]) });

/**
 * Tests one connection (SMTP or IMAP) with a short-lived connection.
 * Either form values (before saving) or { accountId, target } to re-test a saved account and store the result.
 */
export async function POST(req: Request) {
  const user = await currentUser();
  if (!user) return fail(401, "Unauthorized");
  const body = await req.json().catch(() => null);

  const saved = savedSchema.safeParse(body);
  if (saved.success) {
    const db = adminDb();
    const { data: row } = await db.from("email_accounts").select("*").eq("id", saved.data.accountId).eq("user_id", user.id).maybeSingle<AccountRow>();
    if (!row) return fail(404, "Account not found");
    const t = saved.data.target;
    const result = await (t === "smtp" ? testSmtp : testImap)(configFromRow(row));
    await db
      .from("email_accounts")
      .update({ [`${t}_status`]: result.ok ? "verified" : "failed", [`${t}_error`]: result.error ?? null })
      .eq("id", row.id);
    return NextResponse.json(result);
  }

  const limit = checkRateLimit(user.id, "mailTest");
  if (!limit.allowed) return fail(429, `Too many connection tests. Try again in ${limit.retryAfterSec} seconds.`);

  const parsed = connectionTestSchema.safeParse(body);
  if (!parsed.success) return fail(400, firstIssue(parsed.error));
  const v = parsed.data;
  const config = { smtpHost: v.smtpHost, smtpPort: v.smtpPort, smtpSecure: v.smtpSecurity === "ssl", imapHost: v.imapHost, imapPort: v.imapPort, username: v.username, password: v.password };
  return NextResponse.json(await (v.target === "smtp" ? testSmtp : testImap)(config));
}
