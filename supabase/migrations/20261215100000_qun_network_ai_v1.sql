-- QUN Network AI v1 (Этап A)
-- 1) Ёмкость узлов сохраняется из heartbeat (для панели мощности сети).
-- 2) Задания ai_inference выдаются ТОЛЬКО доверенным узлам (ai_trusted = true, ставит администратор),
--    которые сами объявили нужную модель в heartbeat.
-- 3) Счётчик лимитов для публичного QUN AI.
-- 4) Журнал ежедневных проверок качества QUN AI (eval).
-- Миграция идемпотентна. Не начисляет награды.

-- ── 1. Ёмкость и AI-возможности узлов ────────────────────────────
alter table public.qun_nodes
  add column if not exists cpu_cores integer,
  add column if not exists cpu_percent_shared integer,
  add column if not exists ram_bytes bigint,
  add column if not exists storage_bytes bigint,
  add column if not exists compute_completed bigint,
  add column if not exists ai_models text[] not null default '{}',
  add column if not exists ai_trusted boolean not null default false,
  add column if not exists capacity_reported_at timestamptz;

alter table public.qun_nodes
  drop constraint if exists qun_nodes_capacity_sane_check,
  add constraint qun_nodes_capacity_sane_check check (
    (cpu_cores is null or cpu_cores between 0 and 4096)
    and (cpu_percent_shared is null or cpu_percent_shared between 0 and 100)
    and (ram_bytes is null or ram_bytes >= 0)
    and (storage_bytes is null or storage_bytes >= 0)
    and (compute_completed is null or compute_completed >= 0)
    and cardinality(ai_models) <= 16
  );

comment on column public.qun_nodes.ai_trusted is
  'Узел допущен к обработке запросов пользователей QUN AI. Ставит только администратор (service_role). Промпты пользователей уходят только на такие узлы.';

create index if not exists qun_nodes_ai_ready_idx
  on public.qun_nodes (last_seen_at)
  where ai_trusted and revoked_at is null;

-- ── 2. Очередь: полезная нагрузка и выдача ai_inference ─────────
alter table public.qun_compute_jobs
  add column if not exists payload jsonb not null default '{}'::jsonb;

-- ai_inference ставит в очередь только сервер (qun-ai-chat под service_role),
-- клиенты напрямую такие задания создавать не могут.
drop policy if exists qun_compute_jobs_insert_own on public.qun_compute_jobs;
create policy qun_compute_jobs_insert_own
on public.qun_compute_jobs
for insert
to authenticated
with check (
  owner_id = (select auth.uid())
  and job_type <> 'ai_inference'
  and status = 'queued'
  and assigned_node_id is null
  and attempt_count = 0
  and max_attempts = 3
  and lease_expires_at is null
  and last_heartbeat_at is null
  and result = '{}'::jsonb
  and started_at is null
  and finished_at is null
);

create index if not exists qun_compute_jobs_queued_type_idx
  on public.qun_compute_jobs (job_type, priority desc, created_at)
  where status = 'queued';

-- Та же сигнатура, что и раньше: задеплоенная функция qun-compute-node продолжает работать.
create or replace function public.qun_claim_compute_job(p_node_id uuid)
returns setof public.qun_compute_jobs
language plpgsql
security definer
set search_path to ''
as $function$
begin
  update public.qun_compute_jobs j
     set status = case when j.attempt_count >= j.max_attempts then 'failed' else 'queued' end,
         assigned_node_id = null,
         lease_expires_at = null,
         finished_at = case when j.attempt_count >= j.max_attempts then now() else null end,
         error_message = case
           when j.attempt_count >= j.max_attempts then 'Worker lease expired; retry limit reached'
           else 'Worker lease expired; returned to queue for retry'
         end,
         updated_at = now()
   where j.status = 'running'
     and j.lease_expires_at is not null
     and j.lease_expires_at <= now();

  return query
  with candidate as (
    select j.job_id
      from public.qun_compute_jobs j
      join public.qun_nodes n on n.node_id = p_node_id
     where j.status = 'queued'
       and n.revoked_at is null
       and (
         j.job_type = 'health_check'
         or (
           n.platform = 'linux-gpu'
           and n.owner_id is not null
           and j.owner_id = n.owner_id
           and j.job_type in ('image_generation', 'video_generation', 'audio_generation', 'comfyui_workflow')
         )
         or (
           j.job_type = 'ai_inference'
           and n.ai_trusted
           and n.last_seen_at > now() - interval '90 seconds'
           and (j.payload->>'model') = any(n.ai_models)
         )
       )
     order by j.priority desc, j.created_at asc
     for update of j skip locked
     limit 1
  )
  update public.qun_compute_jobs j
     set status = 'running',
         assigned_node_id = p_node_id,
         attempt_count = j.attempt_count + 1,
         started_at = now(),
         finished_at = null,
         lease_expires_at = now() + interval '3 minutes',
         last_heartbeat_at = now(),
         error_message = null,
         updated_at = now()
    from candidate c
   where j.job_id = c.job_id
  returning j.*;
end;
$function$;

revoke all on function public.qun_claim_compute_job(uuid) from public;
revoke all on function public.qun_claim_compute_job(uuid) from anon, authenticated;
grant execute on function public.qun_claim_compute_job(uuid) to service_role;

-- ── 3. Лимиты публичного QUN AI ─────────────────────────────────
-- Ключ — хеш (не IP в открытом виде). Окно фиксированное.
create table if not exists public.qun_ai_rate_limits (
  bucket_key text not null,
  window_start timestamptz not null,
  hits integer not null default 0,
  primary key (bucket_key, window_start)
);
alter table public.qun_ai_rate_limits enable row level security;

create or replace function public.qun_ai_rate_hit(p_key text, p_limit integer, p_window_seconds integer)
returns boolean
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_window timestamptz;
  v_hits integer;
begin
  if p_key is null or length(p_key) < 8 or length(p_key) > 128 then
    raise exception 'Invalid rate-limit key';
  end if;
  if p_limit < 1 or p_window_seconds < 1 or p_window_seconds > 86400 then
    raise exception 'Invalid rate-limit parameters';
  end if;
  v_window := to_timestamp(floor(extract(epoch from now()) / p_window_seconds) * p_window_seconds);
  insert into public.qun_ai_rate_limits as r (bucket_key, window_start, hits)
  values (p_key, v_window, 1)
  on conflict (bucket_key, window_start) do update set hits = r.hits + 1
  returning hits into v_hits;
  -- Уборка старых окон (дёшево, по индексу PK).
  delete from public.qun_ai_rate_limits where window_start < now() - interval '2 days';
  return v_hits <= p_limit;
end;
$function$;

revoke all on function public.qun_ai_rate_hit(text, integer, integer) from public;
revoke all on function public.qun_ai_rate_hit(text, integer, integer) from anon, authenticated;
grant execute on function public.qun_ai_rate_hit(text, integer, integer) to service_role;

-- ── 4. Ежедневные проверки качества QUN AI ──────────────────────
create table if not exists public.qun_ai_eval_runs (
  run_id uuid primary key default gen_random_uuid(),
  ran_at timestamptz not null default now(),
  git_sha text,
  total integer not null check (total >= 0),
  passed integer not null check (passed >= 0),
  score numeric(5,4) not null check (score between 0 and 1),
  providers jsonb not null default '{}'::jsonb,
  failures jsonb not null default '[]'::jsonb
);
alter table public.qun_ai_eval_runs enable row level security;
-- Публично читаем только агрегаты (без текстов ответов) через функцию ниже.
create or replace function public.qun_ai_eval_history(p_limit integer default 30)
returns table(ran_at timestamptz, total integer, passed integer, score numeric, providers jsonb)
language sql
security definer
set search_path to ''
stable
as $function$
  select r.ran_at, r.total, r.passed, r.score, r.providers
    from public.qun_ai_eval_runs r
   order by r.ran_at desc
   limit least(greatest(coalesce(p_limit, 30), 1), 365);
$function$;
revoke all on function public.qun_ai_eval_history(integer) from public;
grant execute on function public.qun_ai_eval_history(integer) to anon, authenticated, service_role;
