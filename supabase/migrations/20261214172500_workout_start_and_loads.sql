-- Use a verified client value when the gym lists the equipment but has never
-- recorded its exact sizes. Known inventory and an injury/failed-set review
-- remain authoritative. Coach-edited targets are never marked as performed.
alter function private.resolve_starting_load(uuid,jsonb) rename to resolve_starting_load_before_client_targets;
revoke all on function private.resolve_starting_load_before_client_targets(uuid,jsonb) from public,anon,authenticated;

create function private.resolve_starting_load(prescription uuid,row_data jsonb) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare result jsonb; data jsonb; draft public.generated_prescriptions%rowtype; exercise public.exercise_library%rowtype;
  rule public.exercise_load_rules%rowtype; target numeric; known numeric[]; basis text; explanation text;
begin
  result:=private.resolve_starting_load_before_client_targets(prescription,row_data);
  data:=result->'loadPrescription';
  if result->>'load' is not null or data->>'calibrationRequired' is distinct from 'true'
    or data->>'coachReviewRequired'='true' then return result; end if;
  select * into strict draft from public.generated_prescriptions where id=prescription;
  select * into strict exercise from public.exercise_library where id=(row_data->>'libraryExerciseId')::uuid;
  select * into rule from public.exercise_load_rules r
    where r.exercise_id=exercise.id and r.active and (r.organization_id=draft.organization_id or r.organization_id is null)
    order by r.organization_id nulls last,r.version desc limit 1;
  if rule.prescription_type is null or rule.prescription_type not in ('weighted','carry','sled') then return result; end if;

  known:=private.confirmed_loads(draft.organization_id,exercise.equipment_requirements,rule.weight_semantics);
  if data->>'basis' in ('same exercise history','approved variation history') and data->>'unroundedLb' is not null then
    if cardinality(known)>0 then return result; end if;
    target:=(data->>'unroundedLb')::numeric;
    basis:=data->>'basis';
    explanation:='Previously logged load. Use the same equipment and adjust during the first set.';
  elsif data->>'historyWorkoutId' is null and data->>'unroundedLb' is null then
    select ex.load into target from public.workout_assignments w
      join public.workout_exercises ex on ex.workout_assignment_id=w.id
      join public.organizations o on o.id=w.organization_id
    where w.organization_id=draft.organization_id and w.client_user_id=draft.client_user_id
      and w.created_at>now()-interval '90 days' and w.scheduled_date<=(now() at time zone o.timezone)::date
      and w.status in ('assigned','in_progress','completed')
      and ex.library_exercise_id=exercise.id and ex.load_unit='lb' and ex.load>0
      and abs(ex.reps-(row_data->>'reps')::integer)<=2
      and coalesce(ex.prescription_details->>'format','straight')=coalesce(row_data->'protocol'->>'format','straight')
      and ex.load_prescription->>'basis'='Coach override' and ex.load_prescription->>'semantics'=rule.weight_semantics
      and not exists(select 1 from public.workout_sets s where s.workout_exercise_id=ex.id
        and (s.pain_reported or s.client_result in ('missed','modified') or s.execution_result in ('failed','not_completed')))
    order by w.created_at desc,ex.id limit 1;
    if cardinality(known)>0 then select max(n) into target from unnest(known) n where n<=target; end if;
    basis:='previous coach target';
    explanation:='Previously chosen by a coach for this client and exercise. Adjust during the first set if needed.';
  end if;
  if target is null or target<=0 or target<rule.minimum_lb or target>rule.maximum_lb then return result; end if;
  if cardinality(known)=0 and exists(select 1 from public.organization_equipment q
    where q.organization_id=draft.organization_id and q.is_available
      and (q.equipment_type=any(exercise.equipment_requirements)
        or q.equipment_type='plates' and 'barbell'=any(exercise.equipment_requirements))
      and cardinality(q.weight_sizes_lb)>0) then return result; end if;
  begin
    perform private.assert_pound_load(draft.organization_id,exercise.equipment_requirements,target);
  exception when raise_exception then
    return result;
  end;
  return result||jsonb_build_object('load',target,'loadPrescription',data||jsonb_build_object(
    'load',target,'basis',basis,'explanation',explanation,'calibrationRequired',false,
    'rounding',case when cardinality(known)>0 then 'confirmed_down' else 'previously_used' end));
end $$;
revoke all on function private.resolve_starting_load(uuid,jsonb) from public,anon,authenticated;

create function public.preview_workout_starting_loads(target_prescription_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare draft public.generated_prescriptions%rowtype; rows jsonb;
begin
  select * into draft from public.generated_prescriptions where id=target_prescription_id and status='draft'
    and coach_user_id=auth.uid();
  if not found or not private.has_active_role(draft.organization_id,array['coach','owner']::public.organization_role[])
    or not private.can_manage_client_domain(draft.organization_id,draft.client_user_id)
  then raise exception 'Workout draft unavailable' using errcode='42501'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('exerciseId',x->>'libraryExerciseId')||proposal),'[]') into rows
  from jsonb_array_elements(draft.original_recommendation) x
  cross join lateral (select private.resolve_starting_load(draft.id,x) as proposal) loads
  where x->>'load' is null and x->'loadPrescription'->>'calibrationRequired'='true'
    and private.generation_exercise_compatible((x->>'libraryExerciseId')::uuid,draft.intake_id)
    and loads.proposal->>'load' is not null;
  return rows;
end $$;
revoke all on function public.preview_workout_starting_loads(uuid) from public,anon,authenticated;
grant execute on function public.preview_workout_starting_loads(uuid) to authenticated;

-- Keep the existing approval validators and make missing loads optional only for explicit coach commits.
create or replace function public.approve_pound_before_spots(target_prescription_id uuid,workout_title text,workout_instructions text,workout_scheduled_date date,workout_duration_minutes smallint,exercises jsonb)
returns uuid language plpgsql security definer set search_path='' as $$
declare result uuid; x jsonb; org uuid; r public.exercise_load_rules%rowtype; initial jsonb; audited jsonb:='[]'; allow_pending boolean; refreshed jsonb;
begin
 -- Underlying atomic approval authenticates/authorizes before any result can persist.
 result:=public.approve_pound_prescription_before_load_engine(target_prescription_id,workout_title,workout_instructions,workout_scheduled_date,workout_duration_minutes,exercises);
 select organization_id,coalesce(generation_context->>'allowPendingLoads'='true',false) into strict org,allow_pending
 from public.generated_prescriptions where id=target_prescription_id;
 for x in select value from jsonb_array_elements(exercises) loop
   select * into r from public.exercise_load_rules where exercise_id=(x->>'libraryExerciseId')::uuid and active and (organization_id=org or organization_id is null) order by organization_id nulls last,version desc limit 1;
   if not allow_pending and r.prescription_type in ('weighted','carry','sled') and (x->>'load') is null then raise exception 'Calibration required — choose the first technique load before approval.'; end if;
   if not allow_pending and r.prescription_type='band' and coalesce(trim(x->>'bandResistance'),'')='' then raise exception 'Record the band resistance before approval'; end if;
   if (x->>'load')::numeric<r.minimum_lb or (x->>'load')::numeric>r.maximum_lb then raise exception 'Coach load outside reviewed rule safeguards'; end if;
   select v->'loadPrescription' into initial from public.generated_prescriptions p cross join lateral jsonb_array_elements(p.original_recommendation) v where p.id=target_prescription_id and v->>'libraryExerciseId'=x->>'libraryExerciseId' limit 1;
   initial:=coalesce(initial,jsonb_build_object('ruleId',r.id,'ruleVersion',r.version,'semantics',r.weight_semantics));
   if initial->>'load' is null and x->>'load' is not null and allow_pending then
     refreshed:=private.resolve_starting_load(target_prescription_id,x);
     if (refreshed->>'load')::numeric=(x->>'load')::numeric then initial:=refreshed->'loadPrescription'; end if;
   end if;
   if x->>'load' is null and allow_pending and r.prescription_type in ('weighted','carry','sled') then
     initial:=initial||jsonb_build_object('basis','first set','load',null,'calibrationRequired',true,
       'explanation','Choose and record the load on the first set.');
   elsif (initial->>'load')::numeric is distinct from (x->>'load')::numeric then
     initial:=initial||jsonb_build_object('basis','Coach override','load',x->'load','calibrationRequired',false,
       'explanation','Coach-confirmed load for this assigned workout.');
   end if;
   audited:=audited||jsonb_build_array(x||jsonb_build_object('loadPrescription',initial));
   update public.workout_exercises set load_prescription=initial||case when r.prescription_type='band' then jsonb_build_object('bandResistance',x->>'bandResistance') else '{}' end
   where workout_assignment_id=result and library_exercise_id=(x->>'libraryExerciseId')::uuid;
 end loop;
 update public.generated_prescriptions set final_prescription=audited where id=target_prescription_id;
 return result;
end $$;

create or replace function private.guard_generated_calibration() returns trigger language plpgsql security definer set search_path='' as $$
declare org uuid; engine text; allow_pending boolean; rule public.exercise_load_rules%rowtype; requirements text[];
begin
 select w.organization_id,g.generation_context->>'loadEngine',coalesce(g.generation_context->>'allowPendingLoads'='true',false) into org,engine,allow_pending from public.workout_assignments w
 join public.generated_prescriptions g on g.id=w.source_prescription_id where w.id=new.workout_assignment_id;
 if engine='deterministic-v1' then
   select * into rule from public.exercise_load_rules where exercise_id=new.library_exercise_id and active
     and (organization_id=org or organization_id is null) order by organization_id nulls last,version desc limit 1;
   select equipment_requirements into requirements from public.exercise_library where id=new.library_exercise_id;
   if not allow_pending and (rule.prescription_type in ('weighted','carry','sled') or rule.id is null and requirements && array['barbell','dumbbells','kettlebells','sled','medicine_balls','cable_machine','selectorized_machine']) and new.load is null then raise exception 'Calibration required — choose the first technique load before approval.'; end if;
   if new.load<rule.minimum_lb or new.load>rule.maximum_lb then raise exception 'Coach load outside reviewed rule safeguards'; end if;
   perform private.assert_pound_load(org,requirements,new.load);
 end if;
 return new;
end $$;

-- Assign and optionally start in one transaction. Repeated taps reopen the
-- same assignment. Scheduled/booked drafts keep their existing slot checks.
create function public.commit_coach_workout(target_prescription_id uuid,target_organization_id uuid,target_client_user_id uuid,
  workout_title text,workout_instructions text,workout_scheduled_date date,workout_duration_minutes smallint,
  exercises jsonb,expected_revision integer,start_now boolean)
returns uuid language plpgsql security definer set search_path='' as $$
declare draft public.generated_prescriptions%rowtype; workout public.workout_assignments%rowtype;
  workout_id uuid; scheduled_time time; normalized jsonb; zone text;
begin
  if auth.uid() is null or not private.has_active_role(target_organization_id,array['coach']::public.organization_role[])
    or not private.can_manage_client_domain(target_organization_id,target_client_user_id)
  then raise exception 'Assigned Coach required' using errcode='42501'; end if;
  select * into draft from public.generated_prescriptions where id=target_prescription_id and organization_id=target_organization_id
    and client_user_id=target_client_user_id and coach_user_id=auth.uid();
  if not found then raise exception 'Workout draft unavailable' using errcode='42501'; end if;
  -- Match the existing booking, plan-slot, and unbooked approval lock order.
  if draft.generation_context->>'plannedDate' is not null and draft.generation_context->>'plannedTime' is not null then
    perform pg_advisory_xact_lock(hashtextextended(target_organization_id::text||auth.uid()::text||target_client_user_id::text||
      (draft.generation_context->>'plannedDate')::date::text||(draft.generation_context->>'plannedTime')::time::text,0));
  elsif draft.generation_context->>'preparedBookingId' is not null then
    perform pg_advisory_xact_lock(hashtextextended(draft.generation_context->>'preparedBookingId',0));
  elsif coalesce((draft.generation_context->>'preparationRevision')::integer,0)=0 then
    perform pg_advisory_xact_lock(hashtextextended(target_organization_id::text||target_client_user_id::text,0));
  end if;
  select * into strict draft from public.generated_prescriptions where id=target_prescription_id for update;

  if draft.status='assigned' and draft.workout_assignment_id is not null then
    select * into strict workout from public.workout_assignments where id=draft.workout_assignment_id
      and organization_id=target_organization_id and client_user_id=target_client_user_id and coach_user_id=auth.uid();
    workout_id:=workout.id;
    workout_scheduled_date:=workout.scheduled_date;
  elsif draft.status='draft' and draft.engine_version<>'prescription-v0.2' then
    update public.generated_prescriptions set generation_context=generation_context||jsonb_build_object('allowPendingLoads',true) where id=draft.id;
    select coalesce(jsonb_agg(case when row->>'load' is null and candidate->>'load' is not null
      then row||jsonb_build_object('load',candidate->'load') else row end order by ordinality),'[]'::jsonb)
      into normalized from jsonb_array_elements(exercises) with ordinality items(row,ordinality)
      left join lateral (select private.resolve_starting_load(draft.id,row) as candidate
        where row->>'load' is null and private.generation_exercise_compatible((row->>'libraryExerciseId')::uuid,draft.intake_id)) rates on true;
    if draft.generation_context->>'plannedDate' is not null and draft.generation_context->>'plannedTime' is not null then
      scheduled_time:=(draft.generation_context->>'plannedTime')::time;
      workout_id:=public.approve_scheduled_prescription(draft.id,expected_revision,workout_title,workout_instructions,
        workout_scheduled_date,scheduled_time,workout_duration_minutes,normalized);
    elsif draft.generation_context->>'preparedBookingId' is not null or coalesce((draft.generation_context->>'preparationRevision')::integer,0)>0 then
      workout_id:=public.approve_prepared_prescription(draft.id,expected_revision,workout_title,workout_instructions,
        workout_scheduled_date,workout_duration_minutes,normalized);
    else
      workout_id:=public.approve_pound_prescription(draft.id,workout_title,workout_instructions,
        workout_scheduled_date,workout_duration_minutes,normalized);
    end if;
  else
    raise exception 'Workout draft unavailable';
  end if;

  if start_now and (workout.status is null or workout.status in ('assigned','in_progress')) then
    select timezone into strict zone from public.organizations where id=target_organization_id;
    if workout_scheduled_date>(now() at time zone zone)::date then raise exception 'Start this workout on its scheduled day'; end if;
    perform public.manage_quality_workout(workout_id,'start',null,null);
  end if;
  return workout_id;
end $$;
revoke all on function public.commit_coach_workout(uuid,uuid,uuid,text,text,date,smallint,jsonb,integer,boolean) from public,anon,authenticated;
grant execute on function public.commit_coach_workout(uuid,uuid,uuid,text,text,date,smallint,jsonb,integer,boolean) to authenticated;
