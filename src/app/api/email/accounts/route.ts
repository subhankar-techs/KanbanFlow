import { NextResponse } from "next/server";
import { adminDb } from "@/lib/supabase/admin";
import { ACCOUNT_COLUMNS, currentUser, fail } from "@/lib/mail/api";
import { encrypt } from "@/lib/mail/crypto";
import { testImap, testSmtp } from "@/lib/mail/connections";
import { accountCreateSchema, firstIssue } from "@/lib/mail/validation";

export async function GET() {
  const user = await currentUser();
  if (!user) return fail(401, "Unauthorized");
  const { data, error } = await adminDb().from("email_accounts").select(ACCOUNT_COLUMNS).eq("user_id", user.id).order("created_at");
  if (error) return fail(500, error.message);
  return NextResponse.json({ accounts: data });
}

export async function POST(req: Request) {
  const user = await currentUser();
  if (!user) return fail(401, "Unauthorized");
  const parsed = accountCreateSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return fail(400, firstIssue(parsed.error));
  const v = parsed.data;

  const db = adminDb();
  const { data: existing } = await db.from("email_accounts").select("id").eq("user_id", user.id).eq("email", v.email).maybeSingle();
  if (existing) return fail(409, "This email account is already added");

  const config = { smtpHost: v.smtpHost, smtpPort: v.smtpPort, smtpSecure: v.smtpSecurity === "ssl", imapHost: v.imapHost, imapPort: v.imapPort, username: v.username, password: v.password };
  const [smtp, imap] = await Promise.all([testSmtp(config), testImap(config)]);

  const { data, error } = await db
    .from("email_accounts")
    .insert({
      user_id: user.id,
      email: v.email,
      display_name: v.displayName,
      smtp_host: v.smtpHost,
      smtp_port: v.smtpPort,
      smtp_secure: config.smtpSecure,
      imap_host: v.imapHost,
      imap_port: v.imapPort,
      imap_secure: true,
      username: v.username,
      encrypted_credentials: encrypt(JSON.stringify({ password: v.password })),
      smtp_status: smtp.ok ? "verified" : "failed",
      smtp_error: smtp.error ?? null,
      imap_status: imap.ok ? "verified" : "failed",
      imap_error: imap.error ?? null,
    })
    .select(ACCOUNT_COLUMNS)
    .single();
  if (error?.code === "23505") return fail(409, "This email account is already added");
  if (error) return fail(500, error.message);
  return NextResponse.json({ account: data }, { status: 201 });
}
