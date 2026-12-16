-- QUN AI Bridge 0.1: isolated mailbox between the local QUN AI node and approved agents.
-- The table is not exposed to browser clients; all access goes through the authenticated Edge Function
-- or trusted project tooling. Public/user roles receive no table privileges.

create table if not exists public.qun_ai_bridge_messages (
  id uuid primary key default gen_random_uuid(),
  node_id uuid not null references public.qun_nodes(node_id) on delete cascade,
  thread_id uuid not null default gen_random_uuid(),
  reply_to uuid references public.qun_ai_bridge_messages(id) on delete set null,
  sender text not null check (sender in ('owner', 'chatgpt', 'qun_ai', 'claude', 'system')),
  recipient text not null check (recipient in ('owner', 'chatgpt', 'qun_ai', 'claude', 'all')),
  kind text not null default 'chat' check (kind in ('chat', 'task_proposal', 'result', 'approval_request')),
  body text not null check (char_length(body) between 1 and 20000),
  context_refs jsonb not null default '[]'::jsonb check (
    case
      when jsonb_typeof(context_refs) = 'array'
        then jsonb_array_length(context_refs) <= 5 and pg_column_size(context_refs) <= 16384
      else false
    end
  ),
  status text not null default 'pending' check (status in ('pending', 'claimed', 'answered', 'failed', 'rejected', 'expired')),
  claimed_by uuid references public.qun_nodes(node_id) on delete set null,
  lease_expires_at timestamptz,
  attempt_count integer not null default 0 check (attempt_count between 0 and 5),
  last_error text check (last_error is null or char_length(last_error) <= 2000),
  idempotency_key text unique,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '12 hours'),
  answered_at timestamptz
);

create index if not exists qun_ai_bridge_pending_by_node_idx
  on public.qun_ai_bridge_messages (node_id, recipient, created_at)
  where status in ('pending', 'claimed');

create index if not exists qun_ai_bridge_thread_idx
  on public.qun_ai_bridge_messages (thread_id, created_at);

create index if not exists qun_ai_bridge_reply_to_idx
  on public.qun_ai_bridge_messages (reply_to)
  where reply_to is not null;

alter table public.qun_ai_bridge_messages enable row level security;
revoke all on table public.qun_ai_bridge_messages from anon, authenticated;
grant all on table public.qun_ai_bridge_messages to service_role;

comment on table public.qun_ai_bridge_messages is
  'Private QUN AI Bridge mailbox. Only service-side Edge Functions and trusted project operators may access it; RLS is enabled and client roles have no grants.';
