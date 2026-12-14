export type ConnStatus = "unverified" | "verified" | "failed";
export type MessageStatus = "queued" | "sending" | "sent" | "failed" | "uncertain" | "received";

export interface EmailAccount {
  id: string;
  email: string;
  display_name: string;
  smtp_host: string;
  smtp_port: number;
  smtp_secure: boolean;
  imap_host: string;
  imap_port: number;
  username: string;
  smtp_status: ConnStatus;
  imap_status: ConnStatus;
  smtp_error: string | null;
  imap_error: string | null;
  is_active: boolean;
  created_at: string;
  email_sync_state: { last_synced_at: string | null; last_error: string | null }[];
}

export interface ThreadSummary {
  id: string;
  subject: string;
  contact_email: string;
  contact_name: string | null;
  account_id: string;
  account_email: string;
  last_message_at: string;
  snippet: string;
  last_status: MessageStatus | null;
  message_count: number;
  unread: number;
}

export interface EmailMessage {
  id: string;
  direction: "incoming" | "outgoing";
  from_email: string;
  from_name: string | null;
  to_emails: string[];
  cc_emails: string[];
  bcc_emails: string[];
  subject: string;
  text_body: string | null;
  html_body: string | null;
  status: MessageStatus;
  error: string | null;
  sent_at: string | null;
  received_at: string | null;
  created_at: string;
}

export const canSend = (a: EmailAccount) => a.is_active && a.smtp_status === "verified";

export async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { ...init, headers: { "Content-Type": "application/json", ...init?.headers } });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? `Request failed (${res.status})`);
  return data as T;
}
