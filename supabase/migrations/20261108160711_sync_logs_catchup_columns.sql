alter table public.sync_logs
  add column if not exists autopsies_caught_up integer not null default 0,
  add column if not exists snapshots_cancelled integer not null default 0;;
