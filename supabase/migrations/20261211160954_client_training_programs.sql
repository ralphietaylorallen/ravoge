-- Keep unperformed tests unknown so a valid intake can be saved before testing.
-- The paired-time/output constraints still apply when either test is recorded.
alter table public.client_intake_baselines
  alter column pullup_strict_reps drop not null,
  drop constraint client_intake_baselines_check2,
  add constraint intake_unmeasured_pullup_mode check (
    pullup_strict_reps is not null or (pullup_mode = 'bodyweight' and pullup_adjustment_kg is null)
  );

-- Program drafts can use compatible catalog exercises with active load rules
-- and verified evidence. Existing drafts retain their reference threshold.
create or replace function public.complete_pound_prescription(target_prescription_id uuid,expected_snapshot text,proposed_workout jsonb,generation_details jsonb) returns void
language plpgsql security definer set search_path='' as $$
declare input jsonb; p public.generated_prescriptions%rowtype; row jsonb; claim jsonb; ref jsonb; source jsonb; audit jsonb; evidence jsonb;
 total_bouts integer:=0; gym_bouts integer:=0; n integer:=0; sources jsonb; snapshot jsonb; program_mode boolean;
begin
 input:=public.get_pound_generation_input(target_prescription_id);
 select * into strict p from public.generated_prescriptions where id=target_prescription_id;
 perform pg_advisory_xact_lock(hashtextextended(p.organization_id::text||p.client_user_id::text,0));
 select * into strict p from public.generated_prescriptions where id=target_prescription_id for update;
 program_mode := jsonb_typeof(generation_details->'programSession') is not distinct from 'object'
   and exists (select 1 from public.client_intakes i where i.id=p.intake_id
     and (i.custom_fields->'trainingProgram'->>'version'='1' or i.primary_goal in ('fat_loss','muscle_gain','body_recomposition','mobility')));
 if program_mode and (jsonb_array_length(proposed_workout->'exercises') is distinct from 10 or
    (select count(distinct e->>'libraryExerciseId') from jsonb_array_elements(proposed_workout->'exercises') e) <> 10)
 then raise exception 'Program draft requires ten distinct approved movements'; end if;
 if input->'intakeContext'->>'version'='2' then
  if proposed_workout is null or generation_details->>'model' is null or generation_details->>'method'='deterministic_reference_fallback' then raise exception 'Verified OpenAI draft required'; end if;
  audit:=generation_details->'provenanceAudit'; evidence:=generation_details->'evidence'; sources:=evidence->'sources';
  if audit->>'version' is distinct from '1' or jsonb_typeof(audit->'rows') is distinct from 'array'
    or jsonb_array_length(audit->'rows')<>jsonb_array_length(proposed_workout->'exercises')
    or evidence->>'version' is distinct from 'retrieved-v1' or jsonb_typeof(sources) is distinct from 'array' or jsonb_array_length(sources) not between 1 and 8 then raise exception 'Verified provenance and evidence required'; end if;
  for source in select value from jsonb_array_elements(sources) loop
   if coalesce(source->>'url','')!~'^https://([a-z0-9-]+\.)*(acsm\.org|nsca\.com|orthoinfo\.aaos\.org|pubmed\.ncbi\.nlm\.nih\.gov|pmc\.ncbi\.nlm\.nih\.gov|nice\.org\.uk|health\.gov)/'
     or char_length(coalesce(source->>'title','')) not between 1 and 1000 or (source->>'retrievedAt')::timestamptz>now()+interval '5 minutes'
     or jsonb_typeof(source->'recommendations') is distinct from 'array' or jsonb_typeof(source->'limitations') is distinct from 'array'
     or char_length(coalesce(source->>'applicability',''))<10 then raise exception 'Invalid evidence source'; end if;
  end loop;
  for row in select value from jsonb_array_elements(proposed_workout->'exercises') loop
   claim:=audit->'rows'->n; n:=n+1; ref:=null;
   if claim->>'exerciseId' is distinct from row->>'libraryExerciseId' or char_length(coalesce(claim->>'adaptation','')) not between 5 and 500
    or jsonb_typeof(claim->'evidenceIds') is distinct from 'array' or exists(select 1 from jsonb_array_elements_text(claim->'evidenceIds') id where not exists(select 1 from jsonb_array_elements(sources) s where s->>'id'=id)) then raise exception 'Invalid source audit'; end if;
   if claim->>'referenceId' is not null then
    select r into ref from jsonb_array_elements(input->'knowledgeCatalog') r where r->>'id'=claim->>'referenceId';
    if ref is null or not exists(select 1 from jsonb_array_elements(ref->'segments') s where s->>'key'=claim->>'segmentKey' and (s->'exerciseIds')?(row->>'libraryExerciseId')) then raise exception 'Exercise outside credited source segment'; end if;
   elsif claim->>'segmentKey' is not null or char_length(trim(coalesce(claim->>'substitutionReason','')))<10 or jsonb_array_length(claim->'evidenceIds')=0
    or not exists(select 1 from public.exercise_load_rules r where r.exercise_id=(row->>'libraryExerciseId')::uuid and r.active and (r.organization_id is null or r.organization_id=p.organization_id)) then raise exception 'Substitution requires evidence, load rules and specific reason'; end if;
   if row->'protocol'->>'block' not in ('warmup','cooldown') then
    total_bouts:=total_bouts+(row->>'sets')::integer;
    if ref is not null then gym_bouts:=gym_bouts+(row->>'sets')::integer; end if;
   end if;
  end loop;
  if total_bouts=0 or (not program_mode and gym_bouts*10<total_bouts*9) then raise exception 'Gym library gap: at least 90 percent of main work must derive from compatible gym references'; end if;
  audit:=audit||jsonb_build_object('gymBouts',gym_bouts,'totalBouts',total_bouts,'gymPercentage',round(gym_bouts::numeric/total_bouts*100,1));
 end if;
 perform public.complete_pound_before_spots(target_prescription_id,expected_snapshot,proposed_workout-'provenanceAudit',generation_details);
 if input->'intakeContext'->>'version'='2' then
  select generation_context->'trainingSnapshot' into snapshot from public.generated_prescriptions where id=target_prescription_id;
  snapshot:=snapshot||jsonb_build_object('intakeContext',input->'intakeContext','injurySpots',input->'injurySpots','intakeAssessment',input->'intakeAssessment','injuryDigest',input->'injuryDigest');
  update public.generated_prescriptions set generation_context=generation_context||jsonb_build_object('trainingSnapshot',snapshot,'provenanceAudit',audit,'evidence',evidence,'coachReview',generation_details->'coachReview','intakeReviewRequired',false,'liveWebResearch',not(evidence->>'cacheHit')::boolean) where id=target_prescription_id;
 end if;
 if program_mode then
  update public.generated_prescriptions
  set generation_context=generation_context||jsonb_build_object('programSession',generation_details->'programSession')
  where id=target_prescription_id;
 end if;
end $$;

create or replace function public.approve_pound_prescription(
  target_prescription_id uuid, workout_title text, workout_instructions text,
  workout_scheduled_date date, workout_duration_minutes smallint, exercises jsonb
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  draft public.generated_prescriptions%rowtype;
  exercise jsonb;
  source jsonb;
  input jsonb;
  added_sources jsonb := '[]'::jsonb;
  gym integer := 0;
  total integer := 0;
  result uuid;
  program_mode boolean;
begin
  select * into draft from public.generated_prescriptions where id = target_prescription_id;
  if draft.id is null or (select auth.uid()) is null or draft.coach_user_id <> (select auth.uid())
     or not private.has_active_role(draft.organization_id, array['coach','owner']::public.organization_role[])
     or not private.can_manage_client_domain(draft.organization_id, draft.client_user_id) then
    raise exception 'Active assigned trainer and draft required';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(draft.organization_id::text || draft.client_user_id::text, 0));
  select * into strict draft from public.generated_prescriptions where id = target_prescription_id;

  if draft.generation_context->>'intakeReviewRequired' = 'true' then
    raise exception 'Intake changed; create a fresh reviewed draft before assignment';
  end if;
  program_mode := jsonb_typeof(draft.generation_context->'programSession') is not distinct from 'object';
  if draft.generation_context->'provenanceAudit' is not null then
    input := public.get_pound_generation_input(target_prescription_id);
    for exercise in select value from jsonb_array_elements(exercises) loop
      select row into source
      from jsonb_array_elements(draft.generation_context->'provenanceAudit'->'rows') row
      where row->>'exerciseId' = exercise->>'libraryExerciseId' limit 1;

      if source is null then
        select jsonb_build_object('exerciseId', exercise->>'libraryExerciseId',
          'referenceId', ref->>'id', 'segmentKey', segment->>'key') into source
        from jsonb_array_elements(input->'knowledgeCatalog') ref
        cross join lateral jsonb_array_elements(ref->'segments') segment
        where (segment->'exerciseIds') ? (exercise->>'libraryExerciseId')
        order by ref->>'id', segment->>'key' limit 1;
        if source is null then
          if not program_mode then
            raise exception 'Coach-added exercise is missing a compatible gym reference';
          end if;
          if not exists (select 1 from jsonb_array_elements(input->'candidates') candidate
            where candidate->>'id' = exercise->>'libraryExerciseId' and candidate->>'loadRuleSupported' = 'true') then
            raise exception 'Coach-added exercise must fit the current intake and have an active load rule';
          end if;
          source := jsonb_build_object('exerciseId', exercise->>'libraryExerciseId', 'referenceId', null, 'segmentKey', null);
        end if;
        added_sources := added_sources || jsonb_build_array(source);
      end if;

      if exercise->'protocol'->>'block' not in ('warmup','cooldown') then
        total := total + (exercise->>'sets')::integer;
        if source->>'referenceId' is not null and exists (
          select 1 from jsonb_array_elements(input->'knowledgeCatalog') ref
          cross join lateral jsonb_array_elements(ref->'segments') segment
          where ref->>'id' = source->>'referenceId' and segment->>'key' = source->>'segmentKey'
            and (segment->'exerciseIds') ? (exercise->>'libraryExerciseId')
        ) then
          gym := gym + (exercise->>'sets')::integer;
        end if;
      end if;
    end loop;
    if not program_mode and (total = 0 or gym * 10 < total * 9) then
      raise exception 'Edited workout exceeds the 10 percent substitution limit';
    end if;
  end if;

  result := public.approve_pound_before_spots(target_prescription_id, workout_title, workout_instructions,
    workout_scheduled_date, workout_duration_minutes, exercises);
  if total > 0 or jsonb_array_length(added_sources) > 0 then
    update public.generated_prescriptions set generation_context = generation_context || jsonb_build_object(
      'assignedProvenanceRatio', jsonb_build_object('gymBouts', gym, 'totalBouts', total,
        'gymPercentage', round(gym::numeric / nullif(total, 0) * 100, 1)),
      'coachAddedGymSources', added_sources
    ) where id = draft.id;
  end if;
  return result;
end $$;
