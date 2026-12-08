-- Only an explicit Generate request advances the client rotation.
-- Opening, refreshing, reviewing, or saving the editor does not advance it.
create table private.saved_workout_planner_rotations (
  organization_id uuid not null references public.organizations(id) on delete cascade,
  client_user_id uuid not null references public.profiles(id) on delete cascade,
  position bigint not null check (position > 0),
  primary key (organization_id, client_user_id)
);

alter table private.saved_workout_planner_rotations enable row level security;
revoke all on private.saved_workout_planner_rotations from public, anon, authenticated;

create function private.require_saved_workout_planner_access(target_gym_id uuid, target_client_id uuid)
returns void language plpgsql stable security definer set search_path = '' as $$
begin
  if private.has_active_role(target_gym_id, array['coach']::public.organization_role[]) is not true
    or private.has_active_coach_client_assignment(target_gym_id, (select auth.uid()), target_client_id) is not true
  then raise exception 'Assigned Coach access required' using errcode = '42501'; end if;
end $$;
revoke all on function private.require_saved_workout_planner_access(uuid,uuid) from public, anon, authenticated;

create function private.advance_saved_workout_planner_rotation(target_gym_id uuid, target_client_id uuid)
returns bigint language plpgsql security definer set search_path = '' as $$
declare next_position bigint;
begin
  perform private.require_saved_workout_planner_access(target_gym_id, target_client_id);

  insert into private.saved_workout_planner_rotations as rotation (organization_id, client_user_id, position)
    values (target_gym_id, target_client_id, 1)
    on conflict (organization_id, client_user_id)
    do update set position = rotation.position + 1
    returning position into next_position;
  return next_position;
end $$;

create function public.advance_saved_workout_planner_rotation(target_gym_id uuid, target_client_id uuid)
returns bigint language sql security invoker set search_path = '' as $$
  select private.advance_saved_workout_planner_rotation(target_gym_id, target_client_id);
$$;

revoke all on function private.advance_saved_workout_planner_rotation(uuid,uuid),
  public.advance_saved_workout_planner_rotation(uuid,uuid) from public, anon, authenticated;
grant execute on function private.advance_saved_workout_planner_rotation(uuid,uuid),
  public.advance_saved_workout_planner_rotation(uuid,uuid) to authenticated;

create function private.get_saved_workout_planner_preview(target_gym_id uuid, target_client_id uuid, target_rotation bigint)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  latest public.client_intakes%rowtype;
  resources text[];
  preview jsonb;
begin
  perform private.require_saved_workout_planner_access(target_gym_id, target_client_id);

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
  ), movement_lists as (
    select previews.*, (
      select array_agg(distinct lower(trim(movement ->> 'name')) order by lower(trim(movement ->> 'name')))
      from jsonb_array_elements(exercises) movement
    ) as movements
    from previews
  ), distinct_plans as (
    select distinct on (movements) *,
      coalesce(primary_goal = latest.primary_goal, false) as matches_goal
    from movement_lists
    order by movements, priority, (primary_goal = latest.primary_goal) desc nulls last,
      jsonb_array_length(exercises) desc, saved_at desc, id
  ), complete_previews as (
    select * from distinct_plans
    where cardinality(movements) >= least(3, (select max(cardinality(movements)) from distinct_plans))
  ), ranked as (
    select *, row_number() over (
      order by priority, matches_goal desc, cardinality(movements) desc, saved_at desc, id
    ) - 1 as position, count(*) over () as variation_count
    from complete_previews
  )
  select jsonb_build_object(
    'title', title, 'sourceKind', source_kind, 'exercises', exercises, 'variationCount', variation_count
  ) into preview from ranked
    where position = greatest(coalesce(target_rotation, 0), 0) % variation_count;
  return preview;
end $$;

create or replace function private.get_saved_workout_planner_preview(target_gym_id uuid, target_client_id uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select private.get_saved_workout_planner_preview(target_gym_id, target_client_id, 0);
$$;

create function public.get_saved_workout_planner_preview(target_gym_id uuid, target_client_id uuid, target_rotation bigint)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select private.get_saved_workout_planner_preview(target_gym_id, target_client_id, target_rotation);
$$;

revoke all on function private.get_saved_workout_planner_preview(uuid,uuid,bigint),
  public.get_saved_workout_planner_preview(uuid,uuid,bigint) from public, anon, authenticated;
grant execute on function private.get_saved_workout_planner_preview(uuid,uuid,bigint),
  public.get_saved_workout_planner_preview(uuid,uuid,bigint) to authenticated;
