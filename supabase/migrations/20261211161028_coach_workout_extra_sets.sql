-- Extra sets are session results alongside the original prescription.
alter table public.workout_sets add column coach_added boolean not null default false;

create function public.add_coach_workout_set(
  target_workout_id uuid, target_exercise_id uuid, expected_last_set_number integer
) returns uuid language plpgsql security definer set search_path='' as $$
declare
  workout public.workout_assignments%rowtype;
  previous public.workout_sets%rowtype;
  added_id uuid;
begin
  -- Serialize with start, recording and finish for this workout.
  select * into workout from public.workout_assignments where id=target_workout_id for update;
  if (select auth.uid()) is null or workout.id is null
    or not private.has_active_role(workout.organization_id,array['coach']::public.organization_role[])
    or not private.can_manage_workout(workout.id) then
    raise exception 'An active assigned Coach is required' using errcode='42501';
  end if;
  if workout.status is distinct from 'in_progress' then
    raise exception 'Start the workout before adding sets' using errcode='22023';
  end if;
  if expected_last_set_number is null or expected_last_set_number not between 1 and 99
    or not exists(select 1 from public.workout_exercises e where e.id=target_exercise_id and e.workout_assignment_id=workout.id) then
    raise exception 'Invalid workout exercise or set number' using errcode='22023';
  end if;

  -- Retries and simultaneous taps for the same row return one extra set.
  select id into added_id from public.workout_sets
   where workout_exercise_id=target_exercise_id and set_number=expected_last_set_number+1 and coach_added;
  if added_id is not null then return added_id; end if;

  select * into previous from public.workout_sets
   where workout_exercise_id=target_exercise_id order by set_number desc limit 1;
  if previous.set_number is distinct from expected_last_set_number then
    raise exception 'Workout sets changed. Reopen the exercise' using errcode='22023';
  end if;

  insert into public.workout_sets(workout_exercise_id,set_number,prescribed_reps,prescribed_load,prescribed_load_unit,coach_added)
    values(target_exercise_id,expected_last_set_number+1,previous.prescribed_reps,previous.prescribed_load,previous.prescribed_load_unit,true)
    returning id into added_id;
  return added_id;
end $$;
revoke all on function public.add_coach_workout_set(uuid,uuid,integer) from public,anon,authenticated;
grant execute on function public.add_coach_workout_set(uuid,uuid,integer) to authenticated;

-- Keep prior client effort readings when a trainer logs or corrects a set.
create or replace function public.record_quality_workout_set(target_workout_id uuid,target_set_id uuid,result text,performance jsonb) returns void
language plpgsql security definer set search_path='' as $$
declare w public.workout_assignments%rowtype; e public.workout_exercises%rowtype; s public.workout_sets%rowtype;
 reps integer; weight numeric; seconds integer; distance numeric; rpe numeric; sub uuid; note text; pain boolean; is_coach boolean;
begin
 if (select auth.uid()) is null then raise exception 'Authentication required'; end if;
 select * into strict w from public.workout_assignments where id=target_workout_id for update;
 is_coach:=private.has_active_role(w.organization_id,array['owner','coach']::public.organization_role[]) and private.can_manage_workout(w.id);
 if not is_coach and not(w.client_user_id=(select auth.uid()) and private.has_active_role(w.organization_id,array['client']::public.organization_role[])) then raise exception 'Workout access denied'; end if;
 if w.status not in ('assigned','in_progress') then raise exception 'Workout is closed'; end if;
 select * into strict s from public.workout_sets where id=target_set_id for update;
 select * into strict e from public.workout_exercises where id=s.workout_exercise_id and workout_assignment_id=w.id;
 if result is null or result not in ('complete','modified','missed') or jsonb_typeof(performance) is distinct from 'object' then raise exception 'Choose a valid result'; end if;
 reps:=(performance->>'reps')::integer; weight:=(performance->>'load')::numeric; seconds:=(performance->>'seconds')::integer;
 distance:=(performance->>'distance')::numeric; rpe:=case when is_coach then s.actual_rpe else (performance->>'rpe')::numeric end;
 note:=trim(coalesce(performance->>'notes','')); pain:=coalesce((performance->>'pain')::boolean,false); sub:=(performance->>'substitutionId')::uuid;
 if (reps is not null and reps not between 0 and 1000) or (seconds is not null and seconds not between 0 and 7200)
   or (weight is not null and (weight not between 0 and 100000 or weight::text in ('NaN','Infinity','-Infinity')))
   or (distance is not null and (distance not between 0 and 10000 or distance::text in ('NaN','Infinity','-Infinity')))
   or (rpe is not null and (rpe not between 1 and 10 or rpe::text in ('NaN','Infinity','-Infinity')))
   or char_length(note)>1000 or (weight is not null and coalesce(performance->>'loadUnit','') not in ('kg','lb')) then raise exception 'Invalid performance values'; end if;
 if result<>'missed' and (case coalesce(e.prescription_details->>'measurement','reps') when 'time' then seconds is null when 'distance' then distance is null else reps is null end) then raise exception 'Record the actual target measurement'; end if;
 if sub is not null then
   if not coalesce(e.prescription_details->'substitutionIds','[]') @> jsonb_build_array(sub::text)
     or not exists(select 1 from public.client_intakes i where i.organization_id=w.organization_id and i.client_user_id=w.client_user_id
       and i.version=(select max(v.version) from public.client_intakes v where v.organization_id=w.organization_id and v.client_user_id=w.client_user_id)
       and private.generation_exercise_compatible(sub,i.id)) then raise exception 'Only currently compatible Coach-approved substitutions are allowed'; end if;
 end if;
 update public.workout_sets set actual_reps=reps,actual_load=weight,actual_load_unit=performance->>'loadUnit',actual_work_seconds=seconds,
   actual_distance=distance,actual_rpe=rpe,performed_library_exercise_id=sub,pain_reported=pain,client_result=result,
   execution_result=case when result='complete' then 'complete' when result='modified' then 'failed' else 'not_completed' end,
   outcome_status=case when result='complete' then 'completed'::public.set_outcome_status else 'incomplete'::public.set_outcome_status end,
   failure_reason=case when result='complete' then null when pain then 'pain_discomfort'::public.set_failure_reason else 'other'::public.set_failure_reason end,
   failure_notes=nullif(note,''),completed_at=now(),difficulty=null,recorded_by=(select auth.uid()) where id=s.id;
 update public.workout_exercises set completed_at=case when not exists(select 1 from public.workout_sets q where q.workout_exercise_id=e.id and not q.coach_added and q.completed_at is null) then now() else null end where id=e.id;
 update public.workout_assignments set status='in_progress',execution_started_at=coalesce(execution_started_at,now()) where id=w.id;
end $$;

create or replace function public.manage_quality_workout(target_workout_id uuid,intent text,difficulty integer,feedback text) returns void
language plpgsql security definer set search_path='' as $$
declare w public.workout_assignments%rowtype;
begin
 if (select auth.uid()) is null then raise exception 'Authentication required'; end if;
 select * into strict w from public.workout_assignments where id=target_workout_id for update;
 if not(w.client_user_id=(select auth.uid()) and private.has_active_role(w.organization_id,array['client']::public.organization_role[]))
   and not(private.has_active_role(w.organization_id,array['owner','coach']::public.organization_role[]) and private.can_manage_workout(w.id)) then raise exception 'Workout access denied'; end if;
 if w.status not in ('assigned','in_progress') or intent is null or intent not in ('start','finish') then raise exception 'Workout is closed or action invalid'; end if;
 if intent='finish' then
   if difficulty is null or difficulty not between 1 and 5 or char_length(coalesce(feedback,''))>2000 then raise exception 'Record short difficulty and feedback'; end if;
   if not exists(select 1 from public.workout_exercises where workout_assignment_id=w.id) or exists(select 1 from public.workout_sets s join public.workout_exercises e on e.id=s.workout_exercise_id where e.workout_assignment_id=w.id and not s.coach_added and s.completed_at is null) then raise exception 'Record every set as complete, modified or missed first'; end if;
 end if;
 update public.workout_assignments set status=case when intent='finish' then 'completed'::public.workout_status else 'in_progress'::public.workout_status end,
   execution_started_at=coalesce(execution_started_at,now()),completed_at=case when intent='finish' then now() else null end,
   client_difficulty=case when intent='finish' then difficulty else client_difficulty end,client_feedback=case when intent='finish' then nullif(trim(feedback),'') else client_feedback end where id=w.id;
end $$;

-- Score only the prescribed working sets. Reports still include extra sets.
create or replace function public.finish_coach_workout_now(target_workout_id uuid, difficulty integer, feedback text,
  duration_minutes integer, coach_notes text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  workout public.workout_assignments%rowtype;
  finished_at timestamptz := clock_timestamp();
  gym_timezone text;
  eligible_count integer;
  recorded_count integer;
  complete_count integer;
  modified_count integer;
  missed_count integer;
  score integer;
begin
  select * into workout from public.workout_assignments where id = target_workout_id for update;
  if (select auth.uid()) is null or workout.id is null
    or not private.has_active_role(workout.organization_id, array['coach']::public.organization_role[])
    or not private.can_manage_workout(workout.id) then
    raise exception 'An active assigned Coach is required' using errcode = '42501';
  end if;
  if workout.status = 'completed' then return; end if;
  if workout.status not in ('assigned', 'in_progress')
    or (difficulty is not null and difficulty not between 1 and 5)
    or (duration_minutes is not null and duration_minutes not between 1 and 480)
    or char_length(coalesce(feedback, '')) > 2000 or char_length(coalesce(coach_notes, '')) > 4000 then
    raise exception 'Invalid workout completion' using errcode = '22023';
  end if;
  if not exists (select 1 from public.workout_exercises where workout_assignment_id = workout.id) then
    raise exception 'The workout has no exercises' using errcode = '22023';
  end if;

  select timezone into strict gym_timezone from public.organizations where id = workout.organization_id;
  select count(*),
    count(*) filter (where s.completed_at is not null),
    count(*) filter (where s.completed_at is not null and
      (coalesce(e.prescription_details->>'measurement', 'reps') <> 'reps'
        or s.actual_reps >= s.prescribed_reps)
      and (coalesce(s.client_result, s.execution_result) in ('complete', 'exceeded')
        or (s.client_result is null and s.execution_result is null and s.outcome_status = 'completed'))),
    count(*) filter (where s.completed_at is not null and
      (coalesce(s.client_result, s.execution_result) in ('modified', 'failed')
        or (coalesce(s.client_result, s.execution_result) in ('complete', 'exceeded')
          and coalesce(e.prescription_details->>'measurement', 'reps') = 'reps'
          and (s.actual_reps >= s.prescribed_reps) is not true))),
    count(*) filter (where coalesce(s.client_result, s.execution_result) in ('missed', 'not_completed'))
  into eligible_count, recorded_count, complete_count, modified_count, missed_count
  from public.workout_exercises e join public.workout_sets s on s.workout_exercise_id = e.id
  where e.workout_assignment_id = workout.id and not s.coach_added
    and coalesce(e.prescription_details->>'block', 'strength') not in ('warmup', 'preparation', 'cooldown');

  if eligible_count > 0 then
    score := case when complete_count = eligible_count then 96
      else least(95, round(72 + 24.0 * complete_count / eligible_count)::integer) end;
  end if;

  update public.workout_assignments set
    status = 'completed',
    execution_started_at = coalesce(execution_started_at, finished_at),
    completed_at = finished_at,
    execution_duration_minutes = coalesce(duration_minutes, execution_duration_minutes),
    execution_coach_notes = coalesce(nullif(trim(coach_notes), ''), execution_coach_notes),
    client_difficulty = coalesce(difficulty, client_difficulty),
    client_feedback = nullif(trim(feedback), '')
  where id = workout.id;

  -- Retry capture inside this transaction if the existing trigger deferred it.
  perform private.capture_session_report(workout.id);
  update public.workout_session_reports set
    workout_date = (finished_at at time zone gym_timezone)::date,
    score_version = 'coach-workout-completion-v2',
    score_snapshot = score_snapshot || jsonb_build_object(
      'version', 'coach-workout-completion-v2', 'status', case when score is null then 'pending' else 'scored' end,
      'value', score, 'maximum', 96,
      'reason', case when score is null then 'No working sets were prescribed.'
        else 'Based on planned working sets completed as prescribed. Scores range from 72 to 96.' end,
      'components', jsonb_build_object(
        'completion', jsonb_build_object('weight', 1, 'value', score, 'eligibleSets', eligible_count,
          'recordedSets', recorded_count, 'complete', complete_count, 'modified', modified_count,
          'missed', missed_count, 'unclassifiedSets', 0),
        'effort', jsonb_build_object('weight', 0, 'value', null, 'coveredSets', 0, 'eligibleSets', 0),
        'performance', jsonb_build_object('weight', 0, 'value', null,
          'previousReportIds', '[]'::jsonb, 'coverage', 'Completion only')),
      'sourceInputs', '[]'::jsonb)
  where workout_assignment_id = workout.id;
end;
$$;
