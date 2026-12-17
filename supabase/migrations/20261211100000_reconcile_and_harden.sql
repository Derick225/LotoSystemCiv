-- Réconciliation après application des migrations en attente.

-- RPC d'autopsie : serveur uniquement (REVOKE FROM PUBLIC ne retire pas anon/authenticated)
do $$
declare f regprocedure;
begin
  for f in select oid::regprocedure from pg_proc
            where pronamespace = 'public'::regnamespace and proname = 'apply_forensic_autopsy_atomic'
  loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;

-- Le garde-fou doit voir le rôle réel de l'appelant
alter function public.enforce_snapshot_client_guard() security invoker;
revoke execute on function public.enforce_snapshot_client_guard() from public, anon, authenticated;
revoke execute on function public.enforce_snapshot_pre_draw_immutability() from public, anon, authenticated;
alter function public.is_valid_loto_numbers(integer[]) set search_path = '';

-- prediction_id reçoit aussi des identifiants de snapshots
alter table public.forensic_reports drop constraint if exists forensic_reports_prediction_id_fkey;
update public.forensic_reports set prediction_id = snapshot_id
 where prediction_id is null and snapshot_id is not null;

-- Types attendus par le dépôt (colonnes créées en jsonb, encore vides)
do $$
begin
  if (select data_type from information_schema.columns where table_schema = 'public'
        and table_name = 'prediction_snapshots' and column_name = 'gene_keys') = 'jsonb' then
    if exists (select 1 from public.prediction_snapshots
                where coalesce(gene_keys, ball_ensemble_scores, ball_calibrated_probs) is not null) then
      raise exception 'Colonnes de gènes non vides : conversion manuelle requise';
    end if;
    alter table public.prediction_snapshots
      drop column gene_keys, drop column ball_ensemble_scores, drop column ball_calibrated_probs;
    alter table public.prediction_snapshots
      add column gene_keys text[],
      add column ball_ensemble_scores double precision[],
      add column ball_calibrated_probs double precision[];
  end if;
end $$;

update public.prediction_snapshots set is_frozen = false where is_frozen is null;
alter table public.prediction_snapshots
  alter column is_frozen set default true, alter column is_frozen set not null;

update public.post_mortem_reviews set
  gene_scores_source = coalesce(gene_scores_source, 'server_reconstructed'),
  telemetry_gaps = coalesce(telemetry_gaps, '[]'::jsonb),
  draw_result_version = coalesce(draw_result_version, 1)
 where gene_scores_source is null or telemetry_gaps is null or draw_result_version is null;
alter table public.post_mortem_reviews
  alter column gene_scores_source set default 'server_reconstructed', alter column gene_scores_source set not null,
  alter column telemetry_gaps set default '[]'::jsonb, alter column telemetry_gaps set not null,
  alter column draw_result_version set default 1, alter column draw_result_version set not null;

notify pgrst, 'reload schema';
;
