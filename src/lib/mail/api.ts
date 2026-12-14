import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";

/** Signed-in user from the session cookie, or null. All email routes are scoped to this user. */
export async function currentUser() {
  const supabase = await createClient();
  const { data } = await supabase.auth.getUser();
  return data.user;
}

export const fail = (status: number, error: string) => NextResponse.json({ error }, { status });

// Never select encrypted_credentials into a response.
export const ACCOUNT_COLUMNS =
  "id, email, display_name, provider, smtp_host, smtp_port, smtp_secure, imap_host, imap_port, imap_secure, username, smtp_status, imap_status, smtp_error, imap_error, is_active, created_at, email_sync_state(last_synced_at, last_error)";
