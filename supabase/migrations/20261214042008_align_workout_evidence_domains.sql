-- Match database source validation with EVIDENCE_DOMAINS in lib/exercise-evidence.ts.
-- Keep provenance, applicability and all other draft checks in place.
do $migration$
declare definition text;
begin
  definition := pg_get_functiondef('public.complete_pound_before_distinct_lineups(uuid,text,jsonb,jsonb)'::regprocedure);
  if strpos(definition, $old$nice\.org\.uk|health\.gov)/$old$) = 0 then
    raise exception 'Workout evidence source check has changed';
  end if;
  execute replace(definition, $old$nice\.org\.uk|health\.gov)/$old$,
    $updated$nice\.org\.uk|health\.gov|cdc\.gov|nia\.nih\.gov|niddk\.nih\.gov)/$updated$);
end;
$migration$;
