-- Aligne la base sur les Edge Functions déployées et ferme deux failles d'accès.

-- 1. Colonnes attendues par le code
alter table public.post_mortem_reviews
  add column if not exists is_global_learning_applied boolean not null default false,
  add column if not exists gene_scores_source text,
  add column if not exists telemetry_gaps jsonb,
  add column if not exists gene_autopsy_metrics jsonb,
  add column if not exists pre_draw_hash_verified boolean,
  add column if not exists draw_result_version integer;

alter table public.prediction_snapshots
  add column if not exists gene_keys jsonb,
  add column if not exists ball_gene_matrix jsonb,
  add column if not exists ball_ensemble_scores jsonb,
  add column if not exists ball_calibrated_probs jsonb,
  add column if not exists pre_draw_hash text,
  add column if not exists is_frozen boolean default false,
  add column if not exists model_version text;

-- forensic_reports.prediction_id référence predictions : un id de snapshot y viole la FK
alter table public.forensic_reports
  add column if not exists snapshot_id uuid references public.prediction_snapshots(id) on delete cascade;
create unique index if not exists idx_forensic_reports_snapshot_result_version
  on public.forensic_reports (snapshot_id, draw_result_id, model_version)
  where snapshot_id is not null;

-- 2. Cache d'analyses (compute-nexus-analytics), accès serveur uniquement
create table if not exists public.analytics_cache (
  draw_name text not null,
  task text not null,
  last_draw_id uuid not null references public.draw_results(id) on delete cascade,
  result jsonb not null,
  created_at timestamptz not null default now(),
  primary key (draw_name, task, last_draw_id)
);
create index if not exists idx_analytics_cache_last_draw_id on public.analytics_cache (last_draw_id);
alter table public.analytics_cache enable row level security;
revoke all on public.analytics_cache from anon, authenticated;
grant select, insert, update, delete on public.analytics_cache to service_role;

-- 3. Alias lu par forensic-autopsy (le registre reste la seule source)
create or replace view public.global_learning_draw_log with (security_invoker = true) as
  select id, draw_name, draw_result_id, model_version, snapshot_id, applied_at
  from public.global_draw_learning_ledger;
revoke all on public.global_learning_draw_log from anon, authenticated;
grant select on public.global_learning_draw_log to service_role;

-- 4. Le garde-fou en SECURITY DEFINER voyait current_user = 'postgres' et laissait tout passer
alter function public.enforce_snapshot_client_guard() security invoker;
revoke execute on function public.enforce_snapshot_client_guard() from public, anon, authenticated;

-- 5. handle_new_user écrivait auth.users.app_metadata (colonne inexistante)
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.user_preferences (user_id, settings)
  values (new.id, '{"theme": "dark", "sound": true}'::jsonb);
  insert into public.subscriptions (user_id, status, plan, start_date, expires_at)
  values (new.id, 'trial', 'premium', now(), now() + interval '30 days');
  return new;
end;
$$;
revoke execute on function public.handle_new_user() from public, anon, authenticated;
alter function public.is_valid_loto_numbers(integer[]) set search_path = '';

-- 6. RPC d'autopsie : signature alignée sur le code, réservée au serveur
drop function if exists public.apply_forensic_autopsy_atomic(uuid,uuid,text,uuid,text,date,integer,integer,numeric,numeric,numeric,numeric,numeric,numeric,numeric,numeric,numeric,numeric,boolean,numeric,numeric,numeric,integer,numeric,jsonb,jsonb,jsonb,text,text,jsonb,integer[],jsonb,jsonb,numeric,numeric,numeric,integer[],boolean,integer);

create function public.apply_forensic_autopsy_atomic(
  p_snapshot_id uuid, p_draw_result_id uuid, p_model_version text, p_user_id uuid, p_draw_name text, p_draw_date date,
  p_exact_hits integer, p_near_miss_count integer, p_brier_score numeric, p_log_loss numeric, p_calibration_ece numeric,
  p_brier_skill_uniform numeric, p_brier_skill_historical numeric, p_uniform_brier numeric, p_uniform_log_loss numeric,
  p_historical_brier numeric, p_historical_log_loss numeric, p_sliding_window_yield numeric, p_prudence_mode boolean,
  p_delta_slope numeric, p_delta_intercept numeric, p_entropy_dampener numeric, p_sample_size integer, p_uncertainty_se numeric,
  p_weight_deltas jsonb, p_counterfactual_analysis jsonb, p_learning_audit jsonb, p_ai_forensic_critique text, p_ai_model_used text,
  p_final_report jsonb, p_actual_numbers integer[], p_near_misses_details jsonb, p_updated_weights jsonb, p_sigmoid_slope numeric,
  p_sigmoid_intercept numeric, p_boosting_multiplier numeric, p_predicted_numbers integer[],
  p_apply_global_learning boolean default false, p_expected_weight_version integer default null,
  p_gene_scores_source text default null, p_telemetry_gaps jsonb default null, p_gene_autopsy_metrics jsonb default null,
  p_pre_draw_hash_verified boolean default null, p_draw_result_version integer default null
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_existing_report jsonb;
  v_autopsy_key text := p_snapshot_id::text || ':' || p_draw_result_id::text || ':' || p_model_version;
  v_weight_version integer;
  v_ledger_id uuid;
  v_mutate boolean := false;
begin
  select autopsy_report into v_existing_report
    from public.prediction_snapshots where id = p_snapshot_id for update;
  if not found then
    raise exception 'Snapshot % introuvable', p_snapshot_id;
  end if;

  if exists (select 1 from public.post_mortem_reviews
             where snapshot_id = p_snapshot_id and draw_result_id = p_draw_result_id
               and model_version = p_model_version) then
    return jsonb_build_object('applied', false, 'idempotent_hit', true, 'global_learning_applied', false,
      'autopsy_key', v_autopsy_key, 'report', coalesce(v_existing_report, p_final_report));
  end if;

  if p_apply_global_learning then
    select weight_version into v_weight_version
      from public.model_weights_config where draw_name = p_draw_name for update;
    if found and p_expected_weight_version is not null and v_weight_version <> p_expected_weight_version then
      raise exception 'Conflit de version model_weights_config pour % (attendu %, actuel %)',
        p_draw_name, p_expected_weight_version, v_weight_version;
    end if;
    insert into public.global_draw_learning_ledger (draw_name, draw_result_id, model_version, snapshot_id)
    values (p_draw_name, p_draw_result_id, p_model_version, p_snapshot_id)
    on conflict (draw_name, draw_result_id, model_version) do nothing
    returning id into v_ledger_id;
    v_mutate := v_ledger_id is not null;
  end if;

  insert into public.post_mortem_reviews (
    snapshot_id, draw_result_id, model_version, draw_name, draw_date, exact_hits, near_miss_count,
    brier_score, log_loss, calibration_ece, brier_skill_vs_uniform, brier_skill_vs_historical,
    sliding_window_yield, prudence_mode_triggered, calibration_delta_slope, calibration_delta_intercept,
    entropy_dampener_value, sample_size, uncertainty_se, weight_deltas, counterfactual_analysis,
    learning_audit, ai_forensic_critique, is_global_learning_applied, gene_scores_source,
    telemetry_gaps, gene_autopsy_metrics, pre_draw_hash_verified, draw_result_version
  ) values (
    p_snapshot_id, p_draw_result_id, p_model_version, p_draw_name, p_draw_date,
    greatest(0, least(5, p_exact_hits)), p_near_miss_count, p_brier_score, p_log_loss, p_calibration_ece,
    p_brier_skill_uniform, p_brier_skill_historical, p_sliding_window_yield, p_prudence_mode,
    p_delta_slope, p_delta_intercept, p_entropy_dampener, p_sample_size, p_uncertainty_se,
    p_weight_deltas, p_counterfactual_analysis, p_learning_audit, p_ai_forensic_critique, v_mutate,
    p_gene_scores_source, p_telemetry_gaps, p_gene_autopsy_metrics, p_pre_draw_hash_verified,
    p_draw_result_version
  ) on conflict do nothing;

  insert into public.model_performance_metrics (
    snapshot_id, draw_result_id, draw_name, date, exact_matches, partial_matches_2_5, partial_matches_3_5,
    partial_matches_4_5, brier_score, log_loss, calibration_error, uniform_brier_baseline,
    uniform_log_loss_baseline, historical_brier_baseline, historical_log_loss_baseline, near_miss_count,
    sliding_window_yield, model_version, sample_size, uncertainty_se, learning_audit
  ) values (
    p_snapshot_id, p_draw_result_id, p_draw_name, p_draw_date, greatest(0, least(5, p_exact_hits)),
    p_exact_hits >= 2, p_exact_hits >= 3, p_exact_hits >= 4, p_brier_score, p_log_loss, p_calibration_ece,
    p_uniform_brier, p_uniform_log_loss, p_historical_brier, p_historical_log_loss, p_near_miss_count,
    p_sliding_window_yield, p_model_version, p_sample_size, p_uncertainty_se, p_learning_audit
  ) on conflict do nothing;

  insert into public.forensic_reports (
    user_id, prediction_id, snapshot_id, draw_name, draw_date, draw_result_id, model_version,
    report_data, ai_model_used
  ) values (
    p_user_id, (select id from public.predictions where id = p_snapshot_id), p_snapshot_id, p_draw_name,
    p_draw_date, p_draw_result_id, p_model_version, p_final_report, p_ai_model_used
  ) on conflict do nothing;

  if v_mutate then
    insert into public.model_weights_config as c (
      draw_name, weights, sigmoid_slope, sigmoid_intercept, boosting_multiplier, prudence_mode_active,
      model_version, last_autopsy_key, last_draw_result_id, last_draw_date, weight_version, sample_size,
      last_audit, updated_at
    ) values (
      p_draw_name, p_updated_weights, p_sigmoid_slope, p_sigmoid_intercept, p_boosting_multiplier,
      p_prudence_mode, p_model_version, v_autopsy_key, p_draw_result_id, p_draw_date, 1, p_sample_size,
      p_learning_audit, now()
    )
    on conflict (draw_name) do update set
      weights = excluded.weights, sigmoid_slope = excluded.sigmoid_slope,
      sigmoid_intercept = excluded.sigmoid_intercept, boosting_multiplier = excluded.boosting_multiplier,
      prudence_mode_active = excluded.prudence_mode_active, model_version = excluded.model_version,
      last_autopsy_key = excluded.last_autopsy_key, last_draw_result_id = excluded.last_draw_result_id,
      last_draw_date = excluded.last_draw_date, weight_version = coalesce(c.weight_version, 1) + 1,
      sample_size = excluded.sample_size, last_audit = excluded.last_audit, updated_at = now();
  end if;

  update public.prediction_snapshots
     set status = 'COMPLETED', actual_numbers = p_actual_numbers, near_misses = p_near_misses_details,
         autopsy_report = p_final_report, updated_at = now()
   where id = p_snapshot_id;

  if p_user_id is not null then
    update public.predictions
       set draw_result_id = p_draw_result_id,
           feedback = jsonb_build_object('matches', greatest(0, least(5, p_exact_hits)),
             'nearMisses', p_near_miss_count, 'autopsyId', p_snapshot_id,
             'modelVersion', p_model_version, 'drawDate', p_draw_date)
     where id in (
       select id from public.predictions
        where user_id = p_user_id and draw_name = p_draw_name
          and (draw_result_id = p_draw_result_id or (
                draw_result_id is null
                and (prediction->'suggestedNumbers') = to_jsonb(p_predicted_numbers)
                and (to_timestamp("timestamp" / 1000.0) at time zone 'UTC')::date
                    between p_draw_date - 14 and p_draw_date))
        order by "timestamp" desc limit 1);
  end if;

  return jsonb_build_object('applied', true, 'idempotent_hit', false, 'global_learning_applied', v_mutate,
    'global_weights_mutated', v_mutate, 'autopsy_key', v_autopsy_key, 'report', p_final_report);
end;
$$;

revoke execute on function public.apply_forensic_autopsy_atomic(uuid,uuid,text,uuid,text,date,integer,integer,numeric,numeric,numeric,numeric,numeric,numeric,numeric,numeric,numeric,numeric,boolean,numeric,numeric,numeric,integer,numeric,jsonb,jsonb,jsonb,text,text,jsonb,integer[],jsonb,jsonb,numeric,numeric,numeric,integer[],boolean,integer,text,jsonb,jsonb,boolean,integer) from public, anon, authenticated;
grant execute on function public.apply_forensic_autopsy_atomic(uuid,uuid,text,uuid,text,date,integer,integer,numeric,numeric,numeric,numeric,numeric,numeric,numeric,numeric,numeric,numeric,boolean,numeric,numeric,numeric,integer,numeric,jsonb,jsonb,jsonb,text,text,jsonb,integer[],jsonb,jsonb,numeric,numeric,numeric,integer[],boolean,integer,text,jsonb,jsonb,boolean,integer) to service_role;

notify pgrst, 'reload schema';
;
