-- SMTP + IMAP email module. Run once in the Supabase SQL editor.
-- All tables have RLS enabled with NO policies: only the service role (API routes
-- and the mail worker) can touch them, and every route scopes rows by user_id itself.
-- Credentials are AES-256-GCM encrypted by the app before they reach this table.

create table if not exists public.email_accounts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  email text not null,
  display_name text not null default '',
  provider text not null default 'zoho',
  smtp_host text not null,
  smtp_port int not null check (smtp_port in (465, 587)),
  smtp_secure boolean not null,              -- true = implicit TLS (465), false = STARTTLS (587)
  imap_host text not null,
  imap_port int not null check (imap_port = 993),
  imap_secure boolean not null default true,
  username text not null,
  encrypted_credentials text not null,
  smtp_status text not null default 'unverified' check (smtp_status in ('unverified', 'verified', 'failed')),
  imap_status text not null default 'unverified' check (imap_status in ('unverified', 'verified', 'failed')),
  smtp_error text,
  imap_error text,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (user_id, email)
);

create table if not exists public.email_threads (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  account_id uuid not null references public.email_accounts(id) on delete cascade,
  subject text not null default '',
  contact_email text not null,
  last_message_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);
create index if not exists email_threads_user_last_idx on public.email_threads (user_id, last_message_at desc);
create index if not exists email_threads_match_idx on public.email_threads (account_id, contact_email);

create table if not exists public.email_messages (
  id uuid primary key default gen_random_uuid(),
  thread_id uuid not null references public.email_threads(id) on delete cascade,
  account_id uuid not null references public.email_accounts(id) on delete cascade,
  direction text not null check (direction in ('incoming', 'outgoing')),
  message_id text not null,
  in_reply_to text,
  "references" text[] not null default '{}',
  from_email text not null,
  from_name text,
  to_emails text[] not null default '{}',
  cc_emails text[] not null default '{}',
  bcc_emails text[] not null default '{}',
  subject text not null default '',
  snippet text,
  text_body text,
  html_body text,
  headers jsonb,
  status text not null check (status in ('queued', 'sending', 'sent', 'failed', 'uncertain', 'received')),
  error text,
  is_read boolean not null default false,
  imap_uid bigint,
  sent_at timestamptz,
  received_at timestamptz,
  created_at timestamptz not null default now(),
  -- duplicate prevention: one copy of a Message-ID per mailbox
  unique (account_id, message_id)
);
create index if not exists email_messages_thread_idx on public.email_messages (thread_id, created_at);
create index if not exists email_messages_msgid_idx on public.email_messages (message_id);

create table if not exists public.email_outbox (
  id uuid primary key default gen_random_uuid(),
  message_id uuid not null unique references public.email_messages(id) on delete cascade,
  status text not null default 'queued' check (status in ('queued', 'sending', 'sent', 'failed', 'uncertain')),
  attempts int not null default 0,
  idempotency_key text not null unique,
  last_error text,
  next_attempt_at timestamptz not null default now(),
  locked_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists email_outbox_due_idx on public.email_outbox (next_attempt_at) where status = 'queued';

create table if not exists public.email_sync_state (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references public.email_accounts(id) on delete cascade,
  folder text not null default 'INBOX',
  uid_validity text,
  last_uid bigint not null default 0,
  last_synced_at timestamptz,
  last_error text,
  locked_by text,
  locked_until timestamptz,
  unique (account_id, folder)
);

alter table public.email_accounts enable row level security;
alter table public.email_threads enable row level security;
alter table public.email_messages enable row level security;
alter table public.email_outbox enable row level security;
alter table public.email_sync_state enable row level security;

-- Atomic outbox claim: concurrent workers never get the same job.
create or replace function public.claim_email_outbox_job()
returns setof public.email_outbox
language sql
security definer
set search_path = public
as $$
  update public.email_outbox o
     set status = 'sending', attempts = o.attempts + 1, locked_at = now()
   where o.id = (
     select id from public.email_outbox
      where status = 'queued' and next_attempt_at <= now()
      order by next_attempt_at
      for update skip locked
      limit 1
   )
  returning o.*;
$$;

-- Per-mailbox sync lease. Returns true when this worker owns the mailbox for lease_seconds.
create or replace function public.claim_email_sync_lock(p_account_id uuid, p_folder text, p_worker text, p_lease_seconds int)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.email_sync_state (account_id, folder) values (p_account_id, p_folder)
  on conflict (account_id, folder) do nothing;

  update public.email_sync_state
     set locked_by = p_worker, locked_until = now() + make_interval(secs => p_lease_seconds)
   where account_id = p_account_id and folder = p_folder
     and (locked_until is null or locked_until < now() or locked_by = p_worker);
  return found;
end;
$$;

revoke execute on function public.claim_email_outbox_job() from public, anon, authenticated;
revoke execute on function public.claim_email_sync_lock(uuid, text, text, int) from public, anon, authenticated;
