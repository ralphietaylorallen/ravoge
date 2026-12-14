-- Generation uses the exercise catalog, current intake and completed logs.
-- Appointment and assignment routines keep their existing transaction boundaries.
alter table public.exercise_library add column workout_sections text[] generated always as (
  array_remove(array[
    case when purposes && array['preparation'] then 'warmup' end,
    case when purposes && array['strength','hypertrophy','power'] and movement_pattern not in ('conditioning','mobility','preparation','breathing')
      then 'strength' end,
    case when purposes && array['accessory','hypertrophy'] then 'accessory' end,
    case when primary_muscles && array['trunk','core','abdominals','obliques'] and
      (movement_pattern in ('trunk','core','anti_rotation','anti_extension','carry') or purposes && array['stability'])
      then 'core' end,
    case when purposes && array['conditioning'] or movement_pattern='conditioning' then 'conditioning' end,
    case when purposes && array['mobility'] or movement_pattern='mobility' then 'mobility' end
  ],null)
) stored;

create function private.catalog_workout_matches(e public.exercise_library, section text, focus text) returns boolean
language sql immutable set search_path='' as $$
  select section=any(e.workout_sections) and
    (section in ('core','conditioning') or focus is null or focus='full_body' or
    case focus
      when 'legs' then e.primary_muscles && array['quadriceps','glutes','hamstrings','calves','adductors','hip_rotators','tibialis_anterior']
        or e.movement_pattern in ('squat','hinge','knee_flexion')
      when 'arms' then (e.primary_muscles||e.secondary_muscles) && array['biceps','triceps','forearms','shoulders','deltoids','rear_deltoids']
        or e.movement_pattern in ('horizontal_push','vertical_push','horizontal_pull','vertical_pull')
      when 'back' then (e.primary_muscles||e.secondary_muscles) && array['upper_back','lats','rear_deltoids','erectors','lower_back','trapezius']
        or e.movement_pattern in ('horizontal_pull','vertical_pull')
      else false end)
$$;

-- Keep the readiness contract independent of archived gym programming sources.
create or replace function private.workout_generation_context(org uuid,client_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare i public.client_intakes%rowtype; state_id uuid; review_needed boolean; eligible integer;
begin
  select * into i from public.client_intakes where organization_id=org and client_user_id=client_id order by version desc limit 1;
  if i.id is null then return jsonb_build_object('ready',false,'reasons',jsonb_build_array('Complete and save the Client intake and goals first.'),'compatibleExercises',0); end if;
  select s.id into state_id from public.client_states s where s.intake_id=i.id;
  review_needed := not exists(select 1 from public.intake_generation_safety_reviews s where s.intake_id=i.id
    and (i.custom_fields->'intakeContext' is null
      and not exists(select 1 from public.client_injury_spots where organization_id=org and client_user_id=client_id)
      or s.injury_digest=private.injury_digest(org,client_id)));
  select count(*) into eligible from public.exercise_library e
  where cardinality(e.workout_sections)>0 and private.generation_exercise_compatible(e.id,i.id);
  return jsonb_build_object('ready',not review_needed and state_id is not null and eligible>=7,
    'intakeId',i.id,'stateId',state_id,'primaryGoal',i.primary_goal,'desiredDuration',i.session_duration_minutes,
    'needsSafetyReview',review_needed,'compatibleExercises',eligible,
    'reasons',case when review_needed then jsonb_build_array('Review the current intake and confirm its movement restrictions.')
      when state_id is null then jsonb_build_array('Save the intake again to update the calculated client state.')
      when eligible<7 then jsonb_build_array('Fewer than seven approved movements match the current intake and equipment.') else '[]'::jsonb end);
end $$;

-- Existing slot helpers call this function only to reserve a draft identity.
-- An empty reservation contains no workout and cannot be approved as a draft.
create or replace function public.generate_initial_prescription_v0(target_client_user_id uuid) returns uuid
language plpgsql security definer set search_path='' as $$
declare org uuid; ctx jsonb; new_id uuid;
begin
  select m.organization_id into org from public.organization_memberships m
    where m.user_id=auth.uid() and m.role in ('owner','coach') and m.status='active';
  if org is null or not private.can_manage_client_domain(org,target_client_user_id) then
    raise exception 'Choose an assigned client' using errcode='42501';
  end if;
  ctx:=private.workout_generation_context(org,target_client_user_id);
  if ctx->>'intakeId' is null then raise exception 'Save the client’s intake before generating' using errcode='P4101'; end if;
  if ctx->>'needsSafetyReview'='true' then raise exception 'Review and confirm current intake restrictions' using errcode='P4102'; end if;
  if coalesce(ctx->>'ready','false')<>'true' then raise exception '%',ctx->'reasons'->>0 using errcode='P4103'; end if;
  insert into public.generated_prescriptions(organization_id,coach_user_id,client_user_id,intake_id,state_id,engine_version,
    title,objective,estimated_duration_minutes,volume_intent,rationale,original_recommendation,final_prescription,generation_context)
  values (org,auth.uid(),target_client_user_id,(ctx->>'intakeId')::uuid,(ctx->>'stateId')::uuid,
    'prescription-v0.2','Workout in preparation','Coach-reviewed programming',(ctx->>'desiredDuration')::smallint,
    'moderate','Pending exercise selection','[]','[]','{"catalogReservation":true,"safetyReviewed":true}')
  returning id into new_id;
  return new_id;
end $$;

create function private.catalog_starting_load(draft public.generated_prescriptions, e public.exercise_library, row_data jsonb) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare rule public.exercise_load_rules%rowtype; b public.client_intake_baselines%rowtype; anchors jsonb;
  anchor numeric; logs jsonb; resolved jsonb; available numeric[]; training_workout uuid;
  weighted boolean; normalized numeric;
begin
  select * into rule from public.exercise_load_rules r where r.exercise_id=e.id and r.active
    and (r.organization_id is null or r.organization_id=draft.organization_id)
    order by r.organization_id nulls last,r.version desc limit 1;
  weighted:=coalesce(rule.prescription_type in ('weighted','carry','sled'),
    e.equipment_requirements && array['barbell','dumbbells','kettlebells','sled','medicine_balls','cable_machine','selectorized_machine']);
  if not weighted then
    return jsonb_build_object('load',null,'loadUnit','lb','loadPrescription',
      jsonb_build_object('semantics','none','calibrationRequired',false,'explanation','Use the recorded movement target.'));
  end if;
  if rule.id is not null then
    select * into b from public.client_intake_baselines where intake_id=draft.intake_id;
    select custom_fields->'strengthAnchors' into anchors from public.client_intakes where id=draft.intake_id;
    anchor:=case rule.intake_anchor
      when 'back_squat' then case when b.squat_variation='back_squat' and b.squat_one_rm_method<>'not_tested' then b.squat_one_rm_kg*2.20462262185 end
      when 'bench' then case when lower(b.bench_variation) in ('barbell bench press','bench press') and b.bench_one_rm_method<>'not_tested' then b.bench_one_rm_kg*2.20462262185 end
      when 'deadlift' then case when anchors->'deadlift'->>'variation'='deadlift' then (anchors->'deadlift'->>'oneRmKg')::numeric*2.20462262185 end
      when 'romanian_deadlift' then case when anchors->'deadlift'->>'variation'='romanian_deadlift' then (anchors->'deadlift'->>'oneRmKg')::numeric*2.20462262185 end
      when 'overhead_press' then (anchors->'overhead_press'->>'oneRmKg')::numeric*2.20462262185 end;
    select w.id into training_workout from public.workout_assignments w
    join public.workout_exercises x on x.workout_assignment_id=w.id
    where w.organization_id=draft.organization_id and w.client_user_id=draft.client_user_id and w.status='completed'
      and w.completed_at>=now()-interval '90 days' and x.library_exercise_id=e.id
      and x.load_prescription->>'semantics'=rule.weight_semantics
      and coalesce(x.prescription_details->>'measurement','reps')=row_data->'protocol'->>'measurement'
      and abs(x.reps-(row_data->>'reps')::integer)<=2
    order by w.completed_at desc,w.id desc limit 1;
    select jsonb_agg(jsonb_build_object('recorded',s.completed_at is not null,
      'load',case s.actual_load_unit when 'lb' then s.actual_load when 'kg' then s.actual_load*2.20462262185 end,
      'reps',s.actual_reps,'prescribedReps',s.prescribed_reps,'rpe',s.actual_rpe,'pain',s.pain_reported,
      'result',coalesce(s.client_result,case when s.execution_result in ('complete','exceeded') then 'complete' else 'missed' end)) order by s.set_number)
    into logs from public.workout_sets s join public.workout_exercises x on x.id=s.workout_exercise_id
    where x.workout_assignment_id=training_workout and x.library_exercise_id=e.id and not s.coach_added
      and (s.performed_library_exercise_id is null or s.performed_library_exercise_id=e.id);
    available:=private.confirmed_loads(draft.organization_id,e.equipment_requirements,rule.weight_semantics);
    resolved:=private.calculate_starting_load(to_jsonb(rule),anchor,available,logs,(row_data->>'reps')::integer,
      coalesce((row_data->'protocol'->>'targetRpe')::numeric,6));
    if resolved->>'basis' in ('same exercise history','intake percentage') and resolved->>'coachReviewRequired' is distinct from 'true' then
      normalized:=coalesce((resolved->>'load')::numeric,
        case when coalesce(cardinality(available),0)=0 then trunc((resolved->>'unroundedLb')::numeric*10)/10 end);
      if normalized between rule.minimum_lb and rule.maximum_lb then
        return jsonb_build_object('load',normalized,'loadUnit','lb','loadPrescription',
          resolved||jsonb_build_object('load',normalized,'calibrationRequired',false,'ruleId',rule.id,'ruleVersion',rule.version,
            'historyWorkoutId',training_workout,'explanation',case when resolved->>'load' is not null then resolved->>'explanation' else
            'Based on a matching recorded lift or intake assessment. Confirm the available equipment.' end));
      end if;
    end if;
  end if;
  return jsonb_build_object('load',null,'loadUnit','lb','loadPrescription',
    jsonb_build_object('semantics',rule.weight_semantics,'calibrationRequired',true,'coachReviewRequired',
      coalesce((resolved->>'coachReviewRequired')::boolean,false),'explanation','Coach to set load'));
end $$;

-- Older coach-authored drafts still use their existing load resolver when edited.
alter function private.resolve_starting_load(uuid,jsonb) rename to resolve_existing_draft_load;
create function private.resolve_starting_load(prescription uuid,row_data jsonb) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare draft public.generated_prescriptions%rowtype; exercise public.exercise_library%rowtype;
begin
  select * into strict draft from public.generated_prescriptions where id=prescription;
  if draft.engine_version<>'prescription-v0.4-catalog' then return private.resolve_existing_draft_load(prescription,row_data); end if;
  select * into strict exercise from public.exercise_library where id=(row_data->>'libraryExerciseId')::uuid;
  return private.catalog_starting_load(draft,exercise,row_data);
end $$;

-- The appointment reserves the full slot. With the catalog engine, a plan
-- may leave time for coaching and transitions while preserving the slot and
-- rejecting work that would exceed it. Preserve the original rule on old drafts.
create or replace function private.enforce_scheduled_workout_duration() returns trigger
language plpgsql security definer set search_path='' as $$
declare target_minutes integer; booked_interval interval; seconds numeric;
begin
  target_minutes:=(new.generation_context->>'scheduledDurationMinutes')::integer;
  if new.generation_context->>'preparedBookingId' is not null then
    select b.ends_at-b.starts_at into booked_interval from public.bookings b
    where b.id=(new.generation_context->>'preparedBookingId')::uuid and b.status='scheduled'
      and b.organization_id=new.organization_id and b.coach_user_id=new.coach_user_id and b.client_user_id=new.client_user_id;
    if (target_minutes is not null or booked_interval in (interval '45 minutes',interval '60 minutes'))
      and booked_interval is distinct from make_interval(mins=>target_minutes) then
      raise exception 'Scheduled workout length changed. Generate a fresh draft';
    end if;
  end if;
  if target_minutes is null then return new; end if;

  seconds:=private.quality_duration_seconds(case when new.status='assigned' then new.final_prescription else new.original_recommendation end);
  if new.estimated_duration_minutes is distinct from target_minutes or seconds is null
    or seconds > target_minutes*60
    or seconds < (case when new.engine_version='prescription-v0.4-catalog' then target_minutes*60*0.65
                        else target_minutes*60-59 end) then
    raise exception 'Workout does not fit the scheduled % minutes',target_minutes;
  end if;
  return new;
end $$;

create function public.generate_catalog_workout(target_org uuid,target_client uuid,build jsonb default null,
  request_id uuid default null, target_booking uuid default null, plan_date date default null,
  plan_time time default null, plan_duration smallint default null, replace_draft uuid default null) returns jsonb
language plpgsql security definer set search_path='' as $$
declare reply jsonb; prior public.generated_prescriptions%rowtype; p public.generated_prescriptions%rowtype;
  i public.client_intakes%rowtype; state public.client_states%rowtype; e public.exercise_library%rowtype;
  selection text[]; grouped text[]:=array['warmup','strength','accessory','core','conditioning','mobility'];
  workout_type text; focus text; focus_label text; section text; block text; label text; measure text;
  workout_minutes integer; rotation integer; lane numeric; seconds integer; total_seconds numeric; target_seconds integer;
  result jsonb; row_data jsonb; rows jsonb; used uuid[]; patterns text[]; recent uuid[];
  selected_count integer; main_count integer; slot integer; divisor numeric; n integer; n_sets integer; n_reps integer; n_rest integer; effort integer;
  prep_booking uuid; original_booking uuid; lineup text[];
begin
  if auth.uid() is null or not private.has_active_role(target_org,array['coach','owner']::public.organization_role[])
    or not private.can_manage_client_domain(target_org,target_client) then raise exception 'Choose an assigned client' using errcode='42501'; end if;
  -- Serialize slots, retries and same-client requests before selecting from the catalog.
  perform pg_advisory_xact_lock(hashtextextended(target_org::text||target_client::text||':catalog',0));
  if target_booking is not null then
    reply:=private.begin_booking_workout_draft(target_booking,target_client);
  elsif plan_date is not null then
    reply:=private.begin_planned_workout_draft(target_org,target_client,plan_date,plan_time,plan_duration);
  elsif request_id is not null then
    reply:=public.begin_workout_now_draft(target_org,target_client,request_id);
  else
    reply:=jsonb_build_object('prescriptionId',public.generate_initial_prescription_v0(target_client));
  end if;
  if reply->>'busy'='true' then raise exception 'This workout is still being prepared. Try again.' using errcode='P4103'; end if;
  if reply->>'workoutId' is not null then return reply; end if;
  if reply->>'reused'='true' then
    select * into strict prior from public.generated_prescriptions where id=(reply->>'prescriptionId')::uuid for update;
    if replace_draft is null and (prior.engine_version='prescription-v0.4-catalog'
      or prior.coach_modified or prior.generation_context->'coachDraft' is not null
      or prior.generation_context->>'draftSavedAt' is not null) then return reply; end if;
    if replace_draft is not null and prior.id<>replace_draft then return reply; end if;
    reply:=public.begin_workout_draft_replacement(prior.id);
    if reply->>'busy'='true' then raise exception 'The workout replacement is still being prepared. Try again.' using errcode='P4103'; end if;
  end if;
  select * into strict p from public.generated_prescriptions where id=(reply->>'prescriptionId')::uuid
    and organization_id=target_org and client_user_id=target_client and coach_user_id=auth.uid() for update;
  if p.status<>'draft' or p.generation_context->>'catalogReservation' is distinct from 'true' then
    raise exception 'This workout draft changed. Reopen it and try again.' using errcode='P4103';
  end if;
  select * into strict i from public.client_intakes where organization_id=target_org and client_user_id=target_client order by version desc limit 1;
  select * into strict state from public.client_states where id=p.state_id;
  if i.id<>p.intake_id or exists(select 1 from public.training_readiness_checkins r
    where r.organization_id=target_org and r.client_user_id=target_client and r.created_at>now()-interval '24 hours'
      and nullif(trim(r.pain_note),'') is not null and r.coach_decision='pending') then
    raise exception 'Review the current intake and any pending pain check-in before generating.' using errcode='P4102';
  end if;
  if i.birth_year is null and coalesce(i.custom_fields->'intakeContext'->>'age','') !~ '^[0-9]+$' then
    raise exception 'Confirm the client’s birth year before generating.' using errcode='P4104';
  end if;
  if coalesce(extract(year from current_date)::int-i.birth_year,
    (i.custom_fields->'intakeContext'->>'age')::integer) not between 18 and 110 then
    raise exception 'This intake requires an individualized coach-authored workout.' using errcode='P4103';
  end if;
  workout_type:=coalesce(build->>'type',case when i.primary_goal='conditioning' then 'cardio' else 'strength' end);
  focus:=case when workout_type='strength' then coalesce(build->>'focus','full_body') end;
  focus_label:=case when workout_type='cardio' then 'Cardio' else initcap(replace(focus,'_',' ')) end;
  workout_minutes:=coalesce((p.generation_context->>'scheduledDurationMinutes')::integer,
    (build->>'duration')::integer,case when i.session_duration_minutes>=60 then 60 else 45 end);
  if workout_minutes not in (45,60) or workout_type not in ('strength','cardio') or
    (workout_type='strength' and focus not in ('full_body','legs','arms','back')) or
    (workout_type='cardio' and build->>'focus' is not null) then
    raise exception 'Choose a valid workout type, focus and duration.' using errcode='P4103';
  end if;
  if build is null then
    selection:=case when workout_type='cardio' then array['warmup','core','conditioning','mobility'] else
      array['warmup','strength','accessory','mobility'] end;
  else
    if jsonb_typeof(build->'sections') is distinct from 'array' then raise exception 'Choose 3–5 sections.' using errcode='P4103'; end if;
    select array_agg(value) into selection from jsonb_array_elements_text(build->'sections');
  end if;
  selected_count:=coalesce(cardinality(selection),0);
  if selected_count not between 3 and 5 or array_position(selection,null) is not null or not selection <@ grouped
    or selected_count<>(select count(distinct x) from unnest(selection) x)
    or not (case when workout_type='cardio' then 'conditioning' else 'strength' end)=any(selection) then
    raise exception 'Choose 3–5 distinct sections including the workout’s main section.' using errcode='P4103';
  end if;
  select array(select x from unnest(grouped) x where x=any(selection)) into selection;
  select coalesce(array_agg(distinct x.library_exercise_id),'{}') into recent
  from public.workout_exercises x join (select w.id from public.workout_assignments w
    where w.organization_id=target_org and w.client_user_id=target_client and w.status='completed'
    order by w.completed_at desc nulls last limit 3) w on w.id=x.workout_assignment_id;
  select max(usable_length*case length_unit when 'yards' then 0.9144 else 1 end) into lane from public.organization_facilities
    where organization_id=target_org and is_available and feature_type='turf';
  target_seconds:=workout_minutes*60;
  main_count:=case when workout_minutes=60 then 3 else 2 end;
  for rotation in 0..7 loop
    rows:='[]'; used:='{}'; patterns:='{}';
    -- Choose one exercise per requested section before adding volume. Choose
    -- narrow buckets first so overlapping movements never crowd them out.
    for slot in 1..3 loop
      foreach section in array selection loop
        if slot=3 and section<>(case when workout_type='cardio' then 'conditioning' else 'strength' end) then continue; end if;
        if slot=3 and workout_minutes=45 and selected_count>=4 then continue; end if;
        if slot=2 and selected_count=5 and section='core' then continue; end if;
        select l.* into e from public.exercise_library l
        where l.default_rep_min<=20 and not l.id=any(used)
          and private.catalog_workout_matches(l,section,focus)
          and private.generation_exercise_compatible(l.id,i.id)
          and (l.measurement<>'distance' or not 'turf'=any(l.equipment_requirements) or lane>=1)
          and (not 'turf'=any(l.equipment_requirements) or lane>=1)
          and (section<>'conditioning' or workout_type<>'cardio' or l.measurement='time')
        order by (workout_type='cardio' and section='conditioning' and l.measurement='time') desc,
          case when section='strength' and slot=1 and rotation=0 then (l.id=any(recent))::int
          else (not l.id=any(recent))::int end desc,
          (not l.movement_pattern=any(patterns)) desc,(l.primary_quality=i.primary_goal) desc,
          md5(p.id::text||l.id::text||rotation::text||section) limit 1;
        if e.id is null then
          if slot=1 then raise exception 'No approved % exercise matches this intake, focus and gym equipment.',section using errcode='P4103'; end if;
          continue;
        end if;
        used:=array_append(used,e.id);
        if section in ('strength','accessory') then patterns:=array_append(patterns,e.movement_pattern); end if;
        measure:=e.measurement;
        block:=case section when 'core' then 'accessory' when 'mobility' then 'cooldown' else section end;
        label:=case section when 'core' then 'Core' when 'mobility' then 'Mobility' else '' end;
        effort:=case when section in ('mobility','warmup') then 4
          when state.recovery_capacity<0.45 or state.volume_tolerance<0.45 then 5
          when i.experience_level='beginner' or extract(year from current_date)::int-i.birth_year>=65 then 6
          when section='strength' and i.primary_goal='strength' then 8 else 7 end;
        n_sets:=case when section in ('warmup','mobility') then 1 when effort<=5 then 2
          when section='conditioning' then main_count+1 when section='strength' then main_count+1 else 2 end;
        n_sets:=least(e.default_set_max,n_sets,case when i.experience_level='beginner' then 3 else 4 end);
        n_reps:=case when measure<>'reps' then 1 else
          greatest(e.default_rep_min,least(e.default_rep_max,case when section='strength' and i.primary_goal='strength' then 6 else 10 end)) end;
        n_rest:=case section when 'strength' then case when i.primary_goal='strength' then 120 else 90 end
          when 'accessory' then 75 when 'conditioning' then 40 when 'core' then 45 else 20 end;
        seconds:=case when section='conditioning' then case when workout_type='cardio' then 90 else 45 end
          when section='warmup' then 45 else 30 end;
        rows:=rows||jsonb_build_array(jsonb_build_object('libraryExerciseId',e.id,'sets',n_sets,'reps',n_reps,
          'restSeconds',n_rest,'notes',coalesce(e.coach_cue,''),'reason','Approved catalog movement matched to the session and current intake.',
          'protocol',jsonb_build_object('block',block,'format',case when section='conditioning' and measure<>'reps' then 'interval' else 'straight' end,
            'group',label,'measurement',measure,'workSeconds',case when measure='time' then seconds end,
            'distance',case when measure='distance' then case when 'turf'=any(e.equipment_requirements) then least(15,floor(lane)) when section='conditioning' then 100 else 20 end end,
            'distanceUnit','meters','intervalSeconds',null,'blockDurationSeconds',null,'percentageLoad',null,
            'perSide',e.laterality='unilateral','targetRpe',effort,'substitutionIds','[]'::jsonb),'section',section));
      end loop;
    end loop;
    select jsonb_agg(x order by array_position(grouped,x->>'section'),idx) into rows from jsonb_array_elements(rows) with ordinality a(x,idx);
    if jsonb_array_length(rows)<7 then
      raise exception 'Fewer than seven distinct catalog exercises match this setup. Adjust the focus or sections, or verify gym equipment.' using errcode='P4103';
    end if;
    lineup:=private.workout_exercise_lineup(rows);
    exit when not exists(
      select 1 from public.workout_assignments w
      where w.organization_id=target_org and w.client_user_id=target_client and w.status='completed'
        and (select array_agg(x.library_exercise_id::text order by x.library_exercise_id::text)
          from public.workout_exercises x where x.workout_assignment_id=w.id)=lineup
    );
    if rotation=7 then raise exception 'The eligible catalog would repeat a completed workout. Adjust the focus or sections.' using errcode='P4103'; end if;
  end loop;
  total_seconds:=private.quality_duration_seconds(rows);
  -- Scale the main conditioning intervals, then allow setup and recovery
  -- between working sets. Reject plans that cannot fit the selected slot.
  if total_seconds<target_seconds*0.78 then
    select sum((x->>'sets')::integer) into divisor from jsonb_array_elements(rows) x
      where (x->>'section'='conditioning' and x->'protocol'->>'measurement'='time')
        or x->>'section' in ('strength','accessory');
    n:=greatest(0,ceil((target_seconds*0.82-total_seconds)/greatest(1,divisor)))::integer;
    select jsonb_agg(case when x->>'section'='conditioning' and x->'protocol'->>'measurement'='time' then
      jsonb_set(x,'{protocol,workSeconds}',to_jsonb(least(1100,(x->'protocol'->>'workSeconds')::integer+n)))
      when x->>'section' in ('strength','accessory') then
      jsonb_set(x,'{restSeconds}',to_jsonb(least(210,(x->>'restSeconds')::integer+n))) else x end order by idx)
    into rows from jsonb_array_elements(rows) with ordinality a(x,idx);
  end if;
  total_seconds:=private.quality_duration_seconds(rows);
  if total_seconds>target_seconds then
    select sum((x->>'sets')::integer) into divisor from jsonb_array_elements(rows) x
      where (x->>'section'='conditioning' and x->'protocol'->>'measurement'='time')
        or x->>'section' in ('strength','accessory');
    n:=ceil((total_seconds-target_seconds)/greatest(1,divisor))::integer;
    select jsonb_agg(case when x->>'section'='conditioning' and x->'protocol'->>'measurement'='time' then
      jsonb_set(x,'{protocol,workSeconds}',to_jsonb(greatest(30,(x->'protocol'->>'workSeconds')::integer-n)))
      when x->>'section' in ('strength','accessory') then jsonb_set(x,'{restSeconds}',
        to_jsonb(greatest(case when x->>'section'='strength' then 60 else 30 end,(x->>'restSeconds')::integer-n)))
      else x end order by idx)
    into rows from jsonb_array_elements(rows) with ordinality a(x,idx);
    total_seconds:=private.quality_duration_seconds(rows);
  end if;
  if total_seconds>target_seconds or total_seconds<target_seconds*0.65 then
    raise exception 'The available exercises do not fit this duration. Change the duration or sections.' using errcode='P4103';
  end if;
  rows:=private.validate_quality_exercises(rows,target_org,i.id,true);
  result:='[]';
  for row_data in select value from jsonb_array_elements(rows) loop
    select * into strict e from public.exercise_library where id=(row_data->>'libraryExerciseId')::uuid;
    result:=result||jsonb_build_array(row_data||private.catalog_starting_load(p,e,row_data));
  end loop;
  update public.generated_prescriptions set engine_version='prescription-v0.4-catalog',title=focus_label||' workout',
    objective=focus_label,estimated_duration_minutes=workout_minutes,volume_intent='moderate',
    rationale='Built from the approved catalog, current intake and completed workout history.',
    original_recommendation=result,final_prescription=result,source_training_review_id=null,
    generation_context=(generation_context-'catalogReservation')||jsonb_build_object('workoutBuild',jsonb_build_object(
      'type',workout_type,'focus',focus,'duration',workout_minutes,'sections',selection),'workoutFocus',focus_label,
      'estimatedWorkSeconds',total_seconds,'intakeReviewRequired',false,'loadEngine','deterministic-v1',
      'generationMethod','approved_catalog')
  where id=p.id;
  if prior.id is not null then
    original_booking:=(prior.generation_context->>'preparedBookingId')::uuid;
    if prior.coach_modified or prior.generation_context ?| array['coachDraft','draftSavedAt'] then
      update public.generated_prescriptions set generation_context=
        (generation_context-'plannedDate'-'plannedTime'-'preparedBookingId'-'preparationReady')
        ||jsonb_build_object('previousSlot',jsonb_strip_nulls(jsonb_build_object(
          'date',prior.generation_context->'plannedDate','time',prior.generation_context->'plannedTime','bookingId',original_booking)))
        where id=prior.id;
    else
      update public.generated_prescriptions set status='discarded' where id=prior.id;
    end if;
    update public.generated_prescriptions set generation_context=generation_context||jsonb_strip_nulls(jsonb_build_object(
      'plannedDate',prior.generation_context->'plannedDate','plannedTime',prior.generation_context->'plannedTime',
      'preparedBookingId',original_booking,'preparationReady',case when original_booking is not null then true end,
      'preparationRevision',0)) where id=p.id;
  else
    prep_booking:=(p.generation_context->>'preparedBookingId')::uuid;
    if prep_booking is not null then perform private.finish_booking_workout_draft(p.id); end if;
  end if;
  return jsonb_build_object('prescriptionId',p.id);
end $$;

revoke all on function private.catalog_workout_matches(public.exercise_library,text,text),
  private.catalog_starting_load(public.generated_prescriptions,public.exercise_library,jsonb),
  private.resolve_starting_load(uuid,jsonb),public.generate_catalog_workout(uuid,uuid,jsonb,uuid,uuid,date,time,smallint,uuid)
  from public,anon,authenticated;
grant execute on function public.generate_catalog_workout(uuid,uuid,jsonb,uuid,uuid,date,time,smallint,uuid) to authenticated;

-- The prior pipeline used multiple public wrappers. Block creation and replay
-- through those entry points while preserving private approval dependencies.
revoke execute on function public.generate_initial_prescription_v0(uuid),
  public.begin_workout_now_draft(uuid,uuid,uuid),
  public.begin_workout_draft_replacement(uuid),
  public.begin_booking_workout_draft(uuid,uuid),
  public.begin_planned_workout_draft(uuid,uuid,date,time),
  public.begin_planned_workout_draft(uuid,uuid,date,time,smallint),
  private.begin_booking_workout_draft(uuid,uuid),
  private.begin_planned_workout_draft(uuid,uuid,date,time),
  private.begin_planned_workout_draft(uuid,uuid,date,time,smallint),
  public.complete_pound_prescription(uuid,text,jsonb,jsonb),
  public.complete_quality_prescription(uuid,text,jsonb,jsonb),
  public.complete_assisted_prescription(uuid,text,jsonb,jsonb)
  from public,anon,authenticated;

create function private.catalog_protocol_section(protocol jsonb) returns text
language sql immutable set search_path='' as $$
  select case protocol->>'group' when 'Core' then 'core' when 'Mobility' then 'mobility'
  else protocol->>'block' end
$$;

create function public.get_catalog_draft_swaps(target_draft uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare p public.generated_prescriptions%rowtype; r jsonb; output jsonb:='{}';
begin
  select * into strict p from public.generated_prescriptions where id=target_draft and status='draft'
    and engine_version='prescription-v0.4-catalog' and coach_user_id=auth.uid();
  if not private.can_manage_client_domain(p.organization_id,p.client_user_id) then raise exception 'Draft unavailable' using errcode='42501'; end if;
  for r in select value from jsonb_array_elements(coalesce(p.generation_context->'coachDraft'->'exercises',p.original_recommendation)) loop
    output:=output||jsonb_build_object(r->>'libraryExerciseId',coalesce((
      select jsonb_agg(jsonb_build_object('id',c.id,'name',c.name) order by c.name)
      from public.exercise_library c
      where private.catalog_workout_matches(c,private.catalog_protocol_section(r->'protocol'),p.generation_context->'workoutBuild'->>'focus')
        and private.generation_exercise_compatible(c.id,p.intake_id)
        and c.measurement=r->'protocol'->>'measurement' and c.laterality=(select l.laterality from public.exercise_library l where l.id=(r->>'libraryExerciseId')::uuid)
        and (c.measurement<>'reps' or (r->>'reps')::integer between c.default_rep_min and least(20,c.default_rep_max))
        and c.id<>(r->>'libraryExerciseId')::uuid
    ),'[]'::jsonb));
  end loop;
  return output;
end $$;

create function public.preview_catalog_workout_swap(target_draft uuid,source_exercise uuid,replacement uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare p public.generated_prescriptions%rowtype; e public.exercise_library%rowtype; r jsonb; alternatives jsonb;
begin
  alternatives:=public.get_catalog_draft_swaps(target_draft)->source_exercise::text;
  if not exists(select 1 from jsonb_array_elements(alternatives) a where a->>'id'=replacement::text) then
    raise exception 'Choose an eligible movement from this section' using errcode='22023';
  end if;
  select * into strict p from public.generated_prescriptions where id=target_draft;
  select * into strict e from public.exercise_library where id=replacement;
  select row into strict r from jsonb_array_elements(coalesce(p.generation_context->'coachDraft'->'exercises',p.original_recommendation)) row
    where row->>'libraryExerciseId'=source_exercise::text;
  r:=r||jsonb_build_object('libraryExerciseId',e.id,'name',e.name,'notes',e.coach_cue,'equipment',e.equipment_requirements,
    'reason','Coach-selected catalog substitution.');
  perform private.validate_quality_exercises(jsonb_build_array(r||jsonb_build_object('load',null)),p.organization_id,p.intake_id,false);
  return r||private.catalog_starting_load(p,e,r);
end $$;

create function private.enforce_catalog_workout_section() returns trigger
language plpgsql security definer set search_path='' as $$
declare p public.generated_prescriptions%rowtype; e public.exercise_library%rowtype; section text;
begin
  select g.* into p from public.generated_prescriptions g join public.workout_assignments w on w.source_prescription_id=g.id
    where w.id=new.workout_assignment_id and g.engine_version='prescription-v0.4-catalog';
  if p.id is null or (tg_op='UPDATE' and
    (new.library_exercise_id,new.prescription_details) is not distinct from (old.library_exercise_id,old.prescription_details)) then return new; end if;
  select * into strict e from public.exercise_library where id=new.library_exercise_id;
  section:=private.catalog_protocol_section(new.prescription_details);
  if section is null or not (p.generation_context->'workoutBuild'->'sections' ? section)
    or not private.catalog_workout_matches(e,section,p.generation_context->'workoutBuild'->>'focus')
    or not private.generation_exercise_compatible(e.id,p.intake_id) then
    raise exception 'Choose a compatible exercise that matches the workout’s section and focus';
  end if;
  return new;
end $$;
create trigger enforce_catalog_workout_section before insert or update on public.workout_exercises
for each row execute function private.enforce_catalog_workout_section();

revoke all on function private.catalog_protocol_section(jsonb),private.enforce_catalog_workout_section(),
  public.get_catalog_draft_swaps(uuid),public.preview_catalog_workout_swap(uuid,uuid,uuid)
  from public,anon,authenticated;
grant execute on function public.get_catalog_draft_swaps(uuid),public.preview_catalog_workout_swap(uuid,uuid,uuid) to authenticated;

-- The old saved-preview and rotation calls can no longer serve new workouts.
revoke execute on function public.get_saved_workout_planner_preview(uuid,uuid),
  public.get_saved_workout_planner_preview(uuid,uuid,bigint),
  private.get_saved_workout_planner_preview(uuid,uuid),
  private.get_saved_workout_planner_preview(uuid,uuid,bigint),
  public.advance_saved_workout_planner_rotation(uuid,uuid),
  private.advance_saved_workout_planner_rotation(uuid,uuid)
  from public,anon,authenticated;

-- These implementations are dedicated to generating old outputs. None are
-- needed to view or approve a saved workout, so retire them with the caller.
drop function public.complete_pound_prescription(uuid,text,jsonb,jsonb),
  public.complete_pound_before_distinct_lineups(uuid,text,jsonb,jsonb),
  public.complete_pound_prescription_before_method(uuid,text,jsonb,jsonb),
  public.complete_pound_before_spots(uuid,text,jsonb,jsonb),
  public.complete_pound_prescription_before_raw_references(uuid,text,jsonb,jsonb),
  public.complete_pound_prescription_before_load_engine(uuid,text,jsonb,jsonb),
  public.complete_pound_prescription_before_intelligence(uuid,text,jsonb,jsonb),
  public.complete_quality_prescription(uuid,text,jsonb,jsonb),
  public.complete_assisted_prescription(uuid,text,jsonb,jsonb);

drop function public.get_saved_workout_planner_preview(uuid,uuid),
  public.get_saved_workout_planner_preview(uuid,uuid,bigint),
  public.advance_saved_workout_planner_rotation(uuid,uuid),
  private.get_saved_workout_planner_preview(uuid,uuid),
  private.get_saved_workout_planner_preview(uuid,uuid,bigint),
  private.advance_saved_workout_planner_rotation(uuid,uuid),
  private.require_saved_workout_planner_access(uuid,uuid);
