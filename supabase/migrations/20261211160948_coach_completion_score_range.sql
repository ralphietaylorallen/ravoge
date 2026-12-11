-- Coach-led sessions may close with unrecorded sets. Capture their actual results
-- and a separate completion score in the same transaction as the workout.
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
  where e.workout_assignment_id = workout.id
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
    client_difficulty = difficulty,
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

revoke all on function public.finish_coach_workout_now(uuid, integer, text, integer, text) from public, anon, authenticated;
grant execute on function public.finish_coach_workout_now(uuid, integer, text, integer, text) to authenticated;
