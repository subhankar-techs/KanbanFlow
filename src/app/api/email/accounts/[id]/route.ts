import { NextResponse } from "next/server";
import { z } from "zod";
import { adminDb } from "@/lib/supabase/admin";
import { ACCOUNT_COLUMNS, currentUser, fail } from "@/lib/mail/api";
import { decrypt, encrypt } from "@/lib/mail/crypto";
import { testImap, testSmtp } from "@/lib/mail/connections";
import { accountUpdateSchema, firstIssue } from "@/lib/mail/validation";

type Ctx = { params: Promise<{ id: string }> };

async function ownedAccount(userId: string, id: string) {
  if (!z.string().uuid().safeParse(id).success) return null;
  const { data } = await adminDb().from("email_accounts").select("id, encrypted_credentials").eq("id", id).eq("user_id", userId).maybeSingle();
  return data;
}

// Body is either { isActive: boolean } (toggle) or a full settings update (re-tests both connections).
export async function PATCH(req: Request, { params }: Ctx) {
  const user = await currentUser();
  if (!user) return fail(401, "Unauthorized");
  const { id } = await params;
  const account = await ownedAccount(user.id, id);
  if (!account) return fail(404, "Account not found");
  const body = await req.json().catch(() => null);
  const db = adminDb();

  if (body && typeof body.isActive === "boolean" && Object.keys(body).length === 1) {
    const { data, error } = await db.from("email_accounts").update({ is_active: body.isActive }).eq("id", id).select(ACCOUNT_COLUMNS).single();
    if (error) return fail(500, error.message);
    return NextResponse.json({ account: data });
  }

  const parsed = accountUpdateSchema.safeParse(body);
  if (!parsed.success) return fail(400, firstIssue(parsed.error));
  const v = parsed.data;
  const password = v.password || (JSON.parse(decrypt(account.encrypted_credentials)) as { password: string }).password;
  const config = { smtpHost: v.smtpHost, smtpPort: v.smtpPort, smtpSecure: v.smtpSecurity === "ssl", imapHost: v.imapHost, imapPort: v.imapPort, username: v.username, password };
  const [smtp, imap] = await Promise.all([testSmtp(config), testImap(config)]);

  const { data, error } = await db
    .from("email_accounts")
    .update({
      display_name: v.displayName,
      smtp_host: v.smtpHost,
      smtp_port: v.smtpPort,
      smtp_secure: config.smtpSecure,
      imap_host: v.imapHost,
      imap_port: v.imapPort,
      username: v.username,
      encrypted_credentials: v.password ? encrypt(JSON.stringify({ password })) : account.encrypted_credentials,
      smtp_status: smtp.ok ? "verified" : "failed",
      smtp_error: smtp.error ?? null,
      imap_status: imap.ok ? "verified" : "failed",
      imap_error: imap.error ?? null,
    })
    .eq("id", id)
    .select(ACCOUNT_COLUMNS)
    .single();
  if (error) return fail(500, error.message);
  return NextResponse.json({ account: data });
}

export async function DELETE(_req: Request, { params }: Ctx) {
  const user = await currentUser();
  if (!user) return fail(401, "Unauthorized");
  const { id } = await params;
  if (!(await ownedAccount(user.id, id))) return fail(404, "Account not found");
  const { error } = await adminDb().from("email_accounts").delete().eq("id", id).eq("user_id", user.id);
  if (error) return fail(500, error.message);
  return NextResponse.json({ ok: true });
}
