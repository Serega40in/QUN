-- QUN rewards + capacity reporting (testnet)
-- Применяется в Supabase: SQL Editor → вставить → Run, или `supabase db push`.
-- Безопасно к повторному запуску (IF NOT EXISTS / ON CONFLICT DO NOTHING).

-- 1. Ёмкость узла: что он реально отдаёт сети. Пишется на heartbeat.
alter table public.qun_nodes add column if not exists cpu_cores          integer default 0;
alter table public.qun_nodes add column if not exists cpu_percent_shared integer default 0;
alter table public.qun_nodes add column if not exists ram_bytes          bigint  default 0;
alter table public.qun_nodes add column if not exists storage_bytes      bigint  default 0;
alter table public.qun_nodes add column if not exists compute_completed  bigint  default 0;

-- 2. Балансы наград QUN по узлам (в целых единицах, 1 QUN = 10^8).
create table if not exists public.qun_node_rewards (
  node_id      text primary key references public.qun_nodes(node_id) on delete cascade,
  balance_units bigint not null default 0,
  updated_at   timestamptz not null default now()
);

-- 3. Единое состояние эмиссии (одна строка, id = 1). Хэш-цепочка эпох для аудита.
create table if not exists public.qun_reward_state (
  id             integer primary key default 1,
  last_epoch     bigint      not null default -1,
  last_settled_at timestamptz,
  total_minted   bigint      not null default 0,
  carry_dust     bigint      not null default 0,
  prev_hash      text        not null default '',
  constraint qun_reward_state_singleton check (id = 1)
);
insert into public.qun_reward_state (id) values (1) on conflict (id) do nothing;

-- 4. Доступ: таблицы наград читает/пишет только сервисная роль (edge-функция).
--    Публичное чтение идёт через действие `network` функции qun-node-registry,
--    поэтому прямой анонимный доступ к строкам не открываем.
alter table public.qun_node_rewards enable row level security;
alter table public.qun_reward_state enable row level security;
