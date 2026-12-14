-- Apply the existing audited program validation to every supported intake goal.
create or replace function public.complete_pound_prescription_before_method(target_prescription_id uuid,expected_snapshot text,proposed_workout jsonb,generation_details jsonb) returns void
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
     and (i.custom_fields->'trainingProgram'->>'version'='1' or i.primary_goal in ('fat_loss','muscle_gain','body_recomposition','mobility','strength','general_fitness','conditioning','athletic_performance')));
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
   if coalesce(source->>'url','')!~'^https://([a-z0-9-]+\.)*(acsm\.org|nsca\.com|orthoinfo\.aaos\.org|pubmed\.ncbi\.nlm\.nih\.gov|pmc\.ncbi\.nlm\.nih\.gov|nice\.org\.uk|health\.gov|cdc\.gov|nia\.nih\.gov|niddk\.nih\.gov)/'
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
 if generation_details->>'engineVersion' ~ '^ravoge-workout-engine-[A-Za-z0-9.-]{1,32}$' then
  update public.generated_prescriptions
    set generation_context=generation_context||jsonb_build_object('workoutEngineVersion',generation_details->>'engineVersion',
      'intakeFormat',case when input->'intakeContext'->>'version'='2' then 'structured' else 'legacy' end)
    where id=target_prescription_id;
 end if;
 if program_mode then
  update public.generated_prescriptions
  set generation_context=generation_context||jsonb_build_object('programSession',generation_details->'programSession')
  where id=target_prescription_id;
 end if;
end $$;

-- Record the one missing fact without replacing the intake or its restrictions.
create function public.confirm_workout_birth_year(target_organization_id uuid, target_client_user_id uuid, confirmed_year integer)
returns void language plpgsql security definer set search_path='' as $$
declare
  intake public.client_intakes%rowtype;
  current_year integer := extract(year from current_date)::integer;
begin
  if auth.uid() is null or not private.has_active_role(target_organization_id,array['coach']::public.organization_role[])
    or not private.can_manage_client_domain(target_organization_id,target_client_user_id)
  then raise exception 'Assigned Coach access required' using errcode='42501'; end if;
  if confirmed_year is null or confirmed_year not between current_year-110 and current_year-18 then
    raise exception 'Confirm a valid adult birth year';
  end if;
  select * into strict intake from public.client_intakes where organization_id=target_organization_id
    and client_user_id=target_client_user_id order by version desc limit 1 for update;
  if intake.birth_year is not null and intake.birth_year is distinct from confirmed_year then
    raise exception 'The client already has a birth year. Open Intake to correct it.';
  end if;
  if intake.birth_year is null then
    update public.client_intakes set birth_year=confirmed_year where id=intake.id;
  end if;
end $$;
revoke all on function public.confirm_workout_birth_year(uuid,uuid,integer) from public,anon,authenticated;
grant execute on function public.confirm_workout_birth_year(uuid,uuid,integer) to authenticated;

-- Stable across repeated submits and dropped responses. Deliberate regeneration
-- uses a new request key. The old RPC remains available to older app versions.
create function public.begin_workout_now_draft(target_organization_id uuid, target_client_user_id uuid, request_id uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare p public.generated_prescriptions%rowtype; new_id uuid;
begin
  if auth.uid() is null or not private.has_active_role(target_organization_id,array['coach']::public.organization_role[])
    or not private.can_manage_client_domain(target_organization_id,target_client_user_id)
  then raise exception 'Assigned Coach access required' using errcode='42501'; end if;
  if request_id is null then raise exception 'Workout request is missing'; end if;
  perform pg_advisory_xact_lock(hashtextextended(target_organization_id::text||auth.uid()::text||target_client_user_id::text||request_id::text,0));
  select * into p from public.generated_prescriptions
    where organization_id=target_organization_id and coach_user_id=auth.uid() and client_user_id=target_client_user_id
      and generation_context->>'workoutNowRequest'=request_id::text and status in ('draft','assigned')
    order by generated_at desc limit 1 for update;
  if found then
    if p.status='assigned' and p.workout_assignment_id is not null then
      return jsonb_build_object('prescriptionId',p.id,'workoutId',p.workout_assignment_id,'reused',true);
    end if;
    if p.generation_context->>'intakeReviewRequired' is distinct from 'true' then
      if p.engine_version<>'prescription-v0.2' then return jsonb_build_object('prescriptionId',p.id,'reused',true); end if;
      if p.generated_at>now()-interval '90 seconds' then return jsonb_build_object('busy',true); end if;
    end if;
    update public.generated_prescriptions set status='discarded' where id=p.id;
  end if;
  new_id:=public.generate_initial_prescription_v0(target_client_user_id);
  update public.generated_prescriptions set generation_context=generation_context||jsonb_build_object('workoutNowRequest',request_id)
    where id=new_id and organization_id=target_organization_id and client_user_id=target_client_user_id and coach_user_id=auth.uid();
  if not found then raise exception 'The active gym changed. Reopen Workout Now.'; end if;
  return jsonb_build_object('prescriptionId',new_id);
end $$;
revoke all on function public.begin_workout_now_draft(uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.begin_workout_now_draft(uuid,uuid,uuid) to authenticated;
