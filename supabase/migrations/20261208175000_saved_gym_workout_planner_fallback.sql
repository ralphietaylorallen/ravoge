-- A saved-source preview is a coach-editable starting point. It creates no
-- prescription, safety confirmation, workout assignment or client notification.
create function private.get_saved_workout_planner_preview(target_gym_id uuid, target_client_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  latest public.client_intakes%rowtype;
  resources text[];
  preview jsonb;
begin
  if not private.has_active_role(target_gym_id, array['coach']::public.organization_role[])
    or not private.has_active_coach_client_assignment(target_gym_id, (select auth.uid()), target_client_id)
  then raise exception 'Assigned Coach access required' using errcode = '42501'; end if;

  select * into latest from public.client_intakes i
    where i.organization_id = target_gym_id and i.client_user_id = target_client_id
    order by i.version desc limit 1;
  resources := private.available_training_resources(target_gym_id);

  with allowed as materialized (
    select e.* from public.exercise_library e
    where e.is_active and (e.organization_id is null or e.organization_id = target_gym_id)
      and e.equipment_requirements <@ resources
      and case when latest.id is null then e.difficulty = 'beginner'
        else private.generation_exercise_compatible(e.id, latest.id) end
  ), sources as materialized (
    select t.* from public.training_library_items t
    where t.organization_id = target_gym_id and t.reference_enabled
      and not t.generation_excluded and t.reference_deleted_at is null
  ), reviewed_plans as (
    select r.title, r.primary_goal, r.reviewed_at, r.id, jsonb_agg(jsonb_build_object(
      'name', e.name, 'sets', x.value->'sets', 'reps', x.value->'reps',
      'durationSeconds', x.value->'protocol'->'workSeconds', 'restSeconds', x.value->'restSeconds'
    ) order by x.ordinality) as exercises
    from sources t join lateral (
      select v.* from public.training_library_reviews v
      where v.training_item_id = t.id and v.organization_id = target_gym_id
      order by v.revision desc limit 1
    ) r on t.status = 'published' and r.status = 'published'
    cross join lateral jsonb_array_elements(r.exercises) with ordinality x(value, ordinality)
    left join allowed e on e.id::text = x.value->>'libraryExerciseId'
    group by r.id, r.title, r.primary_goal, r.reviewed_at
    having count(*) between 1 and 30 and bool_and(e.id is not null
      and coalesce(x.value->'protocol'->>'format', 'straight') = 'straight'
      and coalesce(x.value->'protocol'->>'measurement', 'reps') in ('reps', 'time')
      and coalesce(x.value->'protocol'->>'perSide', 'false') = 'false')
  ), raw_plans as (
    select t.title, t.reference_signature->>'goal' as primary_goal, t.id, t.created_at,
      jsonb_agg(jsonb_build_object('name', e.name, 'sets', e.default_set_min,
        'reps', case when e.measurement = 'time' then 1 else e.default_rep_min end,
        'durationSeconds', case when e.measurement = 'time' then 30 else null end,
        'restSeconds', null) order by e.ordinality) as exercises
    from sources t cross join lateral (
      select a.*, matched.ordinality
      from jsonb_array_elements_text(coalesce(t.reference_signature->'exerciseIds','[]')) with ordinality matched(id, ordinality)
      join allowed a on a.id::text = matched.id and a.measurement in ('reps', 'time')
      order by matched.ordinality limit 5
    ) e group by t.id, t.title, t.reference_signature, t.created_at
  ), previews as (
    select title, primary_goal, id, reviewed_at as saved_at, exercises, 'reviewed' as source_kind, 0 as priority from reviewed_plans
    union all
    select title, primary_goal, id, created_at, exercises, 'raw', 1 from raw_plans
  )
  select jsonb_build_object('title', title, 'sourceKind', source_kind, 'exercises', exercises) into preview
    from previews order by priority, (primary_goal = latest.primary_goal) desc nulls last,
      jsonb_array_length(exercises) desc, saved_at desc, id limit 1;
  return preview;
end $$;

create function public.get_saved_workout_planner_preview(target_gym_id uuid, target_client_id uuid)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select private.get_saved_workout_planner_preview(target_gym_id, target_client_id);
$$;

revoke all on function private.get_saved_workout_planner_preview(uuid,uuid),
  public.get_saved_workout_planner_preview(uuid,uuid) from public, anon, authenticated;
grant execute on function private.get_saved_workout_planner_preview(uuid,uuid),
  public.get_saved_workout_planner_preview(uuid,uuid) to authenticated;
