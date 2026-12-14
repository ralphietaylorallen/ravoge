-- Reviewed source workouts are scoped to their gym. Raw historical imports
-- and their generated reference signatures are deliberately not consulted.
create table private.approved_workout_buckets (
  organization_id uuid not null references public.organizations(id) on delete cascade,
  workout_code text not null check (workout_code ~ '^[A-Z]{3}-[0-9]{3}$'),
  workout_bucket text not null check (workout_bucket in ('warmup','strength','accessory','core','conditioning','mobility')),
  title text not null check (char_length(trim(title)) between 1 and 250),
  source_file text not null,
  source_page integer not null check (source_page > 0),
  source_sha256 text not null check (source_sha256 ~ '^[0-9a-f]{64}$'),
  minutes_max smallint not null check (minutes_max between 1 and 180),
  equipment_requirements text[] not null,
  minimum_turf_meters numeric check (minimum_turf_meters > 0),
  program jsonb not null check (jsonb_typeof(program) = 'object'),
  catalog_candidates jsonb not null check (jsonb_typeof(catalog_candidates) = 'object'),
  is_enabled boolean not null default false,
  primary key (organization_id,workout_code)
);
alter table private.approved_workout_buckets enable row level security;
revoke all on private.approved_workout_buckets from public,anon,authenticated;

-- Rank only linked, approved movements. The complete PDF program stays in
-- the source row while the catalog engine adapts the live session.
create function private.approved_workout_bucket_sources(
  org uuid, intake uuid, sections text[], focus text, workout_type text, duration integer, lane numeric, seed uuid
) returns jsonb language sql stable security definer set search_path='' as $$
  with resources as materialized (
    select private.available_training_resources(org) as items
  ), eligible as (
    select candidate.key as bucket, t.workout_code, t.workout_bucket,
      jsonb_object_agg(e.slug,t.workout_code) as sources
    from private.approved_workout_buckets t
    cross join resources r
    cross join lateral jsonb_each(t.catalog_candidates) candidate
    cross join lateral jsonb_array_elements_text(
      case when jsonb_typeof(candidate.value)='array' then candidate.value else '[]'::jsonb end
    ) mapped(slug)
    join public.exercise_library e on e.slug=mapped.slug and e.is_active and (e.organization_id is null or e.organization_id=org)
    where t.organization_id=org and t.is_enabled and candidate.key=any(sections)
      and (candidate.key=t.workout_bucket or candidate.key='warmup')
      and t.minutes_max<=duration and t.equipment_requirements <@ r.items
      and (t.minimum_turf_meters is null or t.minimum_turf_meters<=coalesce(lane,0))
      and private.catalog_workout_matches(e,candidate.key,focus)
      and private.generation_exercise_compatible(e.id,intake)
      and (candidate.key<>'conditioning' or workout_type<>'cardio' or e.measurement='time')
    group by candidate.key,t.workout_code,t.workout_bucket
  ), chosen as (
    select distinct on (bucket) bucket,sources from eligible
    order by bucket,(bucket=workout_bucket) desc,md5(seed::text||workout_code),workout_code
  )
  select coalesce(jsonb_object_agg(bucket,sources),'{}'::jsonb) from chosen
$$;
revoke all on function private.approved_workout_bucket_sources(uuid,uuid,text[],text,text,integer,numeric,uuid)
  from public,anon,authenticated;

create or replace function public.generate_catalog_workout(target_org uuid,target_client uuid,build jsonb default null,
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
  pdf_sources jsonb; source_code text; source_attempt integer;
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
  pdf_sources:=private.approved_workout_bucket_sources(target_org,i.id,selection,focus,workout_type,workout_minutes,lane,p.id);
  for source_attempt in 1..case when pdf_sources='{}'::jsonb then 1 else 2 end loop
    begin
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
              ((pdf_sources->section) ? l.slug) desc nulls last,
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
            source_code:=pdf_sources->section->>e.slug;
            rows:=rows||jsonb_build_array(jsonb_build_object('libraryExerciseId',e.id,'sets',n_sets,'reps',n_reps,
              'restSeconds',n_rest,'notes',coalesce(e.coach_cue,''),'reason',case when source_code is null
                then 'Approved catalog movement matched to the session and current intake.'
                else 'Movement from approved workout '||source_code||', adapted to the current intake and session.' end,
              'approvedWorkoutCode',source_code,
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
      exit;
    exception when sqlstate 'P4103' or raise_exception then
      -- A source preference may constrain volume or variation in a small gym.
      -- Retrying with normal catalog ranking preserves the existing entry point.
      if pdf_sources='{}'::jsonb or source_attempt=2 then raise; end if;
      pdf_sources:='{}'::jsonb;
    end;
  end loop;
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
      'generationMethod','approved_catalog',
      'approvedWorkoutSources',coalesce((select jsonb_agg(distinct x->>'approvedWorkoutCode')
        from jsonb_array_elements(result) x where x->>'approvedWorkoutCode' is not null),'[]'::jsonb))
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
