import nodemailer from "nodemailer";
import { ImapFlow } from "imapflow";
import { decrypt } from "./crypto";

export interface MailConfig {
  smtpHost: string;
  smtpPort: number;
  smtpSecure: boolean;
  imapHost: string;
  imapPort: number;
  username: string;
  password: string;
}

export interface AccountRow {
  id: string;
  user_id: string;
  email: string;
  display_name: string;
  smtp_host: string;
  smtp_port: number;
  smtp_secure: boolean;
  imap_host: string;
  imap_port: number;
  username: string;
  encrypted_credentials: string;
  smtp_status: string;
  imap_status: string;
  is_active: boolean;
}

export function configFromRow(row: AccountRow): MailConfig {
  const { password } = JSON.parse(decrypt(row.encrypted_credentials)) as { password: string };
  return {
    smtpHost: row.smtp_host,
    smtpPort: row.smtp_port,
    smtpSecure: row.smtp_secure,
    imapHost: row.imap_host,
    imapPort: row.imap_port,
    username: row.username,
    password,
  };
}

export function smtpTransport(c: MailConfig) {
  return nodemailer.createTransport({
    host: c.smtpHost,
    port: c.smtpPort,
    secure: c.smtpSecure,
    requireTLS: !c.smtpSecure, // 587: refuse to send credentials without STARTTLS
    auth: { user: c.username, pass: c.password },
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 60_000,
  });
}

export function imapClient(c: MailConfig) {
  return new ImapFlow({
    host: c.imapHost,
    port: c.imapPort,
    secure: true,
    auth: { user: c.username, pass: c.password },
    logger: false, // default logger can print protocol traffic; keep credentials out of logs
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 5 * 60_000,
  });
}

/** Human-readable error without leaking credentials. */
export function describeError(err: unknown): string {
  const e = err as { code?: string; responseCode?: number; response?: string; authenticationFailed?: boolean; message?: string };
  if (e?.code === "EAUTH" || e?.authenticationFailed)
    return "Authentication failed. Check the username and use a Zoho app-specific password if 2FA is on; for IMAP, enable IMAP access in Zoho Mail settings.";
  if (e?.code === "ETIMEDOUT" || e?.code === "ETIMEOUT") return "Connection timed out. Check the host, port and your Zoho data centre.";
  if (e?.code === "ECONNREFUSED") return "Connection refused by the server. Check the port and security setting.";
  if (e?.code === "ENOTFOUND" || e?.code === "EDNS") return "Host not found. Check the hostname for your Zoho data centre.";
  if (e?.responseCode) return `Server replied ${e.responseCode}: ${(e.response ?? "").slice(0, 300)}`;
  return (e?.message ?? String(err)).slice(0, 300);
}

export async function testSmtp(c: MailConfig): Promise<{ ok: boolean; error?: string }> {
  const t = smtpTransport(c);
  try {
    await t.verify();
    return { ok: true };
  } catch (err) {
    return { ok: false, error: describeError(err) };
  } finally {
    t.close();
  }
}

export async function testImap(c: MailConfig): Promise<{ ok: boolean; error?: string }> {
  const client = imapClient(c);
  client.on("error", () => {}); // surfaced through connect() rejection instead
  try {
    await client.connect();
    await client.mailboxOpen("INBOX", { readOnly: true });
    return { ok: true };
  } catch (err) {
    return { ok: false, error: describeError(err) };
  } finally {
    await client.logout().catch(() => client.close());
  }
}
