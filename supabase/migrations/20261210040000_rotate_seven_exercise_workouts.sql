-- Keep one movement per available source scope and rotate the remaining positions.
create or replace function private.get_saved_workout_planner_preview(target_gym_id uuid, target_client_id uuid, target_rotation bigint)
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
    select t.id, t.title, t.status, t.reference_signature, t.created_at, 'gym' as source_scope
    from public.training_library_items t
    where t.organization_id = target_gym_id and t.reference_enabled
      and not t.generation_excluded and t.reference_deleted_at is null
    union all
    select r.id, case when r.source_scope = 'coach' then 'Coach workout library' else 'Shared coach workout' end,
      'draft'::public.training_library_status, r.signature, r.activated_at, r.source_scope
    from private.available_coach_workout_references(target_gym_id) r
  ), reviewed_plans as (
    select r.title, r.primary_goal, r.reviewed_at, r.id, jsonb_agg(jsonb_build_object(
      'name', e.name, 'sets', greatest(1, least(3, (x.value->>'sets')::integer)), 'reps', x.value->'reps',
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
    select t.title, t.reference_signature->>'goal' as primary_goal, t.id, t.created_at, t.source_scope,
      jsonb_agg(jsonb_build_object('name', e.name, 'sets', greatest(1, least(3, e.default_set_min)),
        'reps', case when e.measurement = 'time' then 1 else e.default_rep_min end,
        'durationSeconds', case when e.measurement = 'time' then 30 else null end,
        'restSeconds', null) order by e.ordinality) as exercises
    from sources t cross join lateral (
      select a.*, matched.ordinality
      from jsonb_array_elements_text(coalesce(t.reference_signature->'exerciseIds','[]')) with ordinality matched(id, ordinality)
      join allowed a on a.id::text = matched.id and a.measurement in ('reps', 'time')
      order by matched.ordinality limit 30
    ) e group by t.id, t.title, t.reference_signature, t.created_at, t.source_scope
  ), source_rows as (
    select r.title, r.id, r.primary_goal, r.reviewed_at as saved_at, r.exercises, 1 as priority
    from reviewed_plans r
    union all
    select r.title, r.id, r.primary_goal, r.created_at, r.exercises,
      case when r.source_scope = 'coach' then 0 else 2 end
    from raw_plans r
  ), source_movements as (
    select distinct on (lower(trim(movement->>'name')))
      lower(trim(movement->>'name')) as name_key, movement, priority,
      coalesce(primary_goal = latest.primary_goal, false) as goal_match, saved_at, s.id, n
    from source_rows s
    cross join lateral jsonb_array_elements(s.exercises) with ordinality x(movement, n)
    order by lower(trim(movement->>'name')), priority, goal_match desc, saved_at desc, s.id, n
  ), supplemental as (
    select distinct on (lower(trim(e.name)))
      lower(trim(e.name)) as name_key, jsonb_build_object('name', e.name, 'sets', 1,
      'reps', case when e.measurement = 'time' then 1 else greatest(1, least(e.default_rep_min, 12)) end,
      'durationSeconds', case when e.measurement = 'time' then 30 else null end,
      'restSeconds', 45) as movement, 3 as priority, false as goal_match,
      null::timestamptz as saved_at, e.id, 1::bigint as n
    from allowed e
    where e.measurement in ('reps','time')
      and not exists (select 1 from source_movements s where s.name_key = lower(trim(e.name)))
    order by lower(trim(e.name)), e.organization_id nulls last, e.id
  ), source_rank as (
    select *, row_number() over (
      partition by case priority when 0 then 'coach' when 3 then 'catalog' else 'gym' end
      order by priority, goal_match desc, saved_at desc nulls last, id, n
    ) as scope_position
    from (select * from source_movements union all select * from supplemental) moves
  ), pool as (
    select *, row_number() over (
      order by (scope_position = 1 and priority < 3) desc, priority, goal_match desc, saved_at desc nulls last, id, n
    ) - 1 as position, count(*) over () as pool_size,
      count(*) filter (where scope_position = 1 and priority < 3) over () as anchors
    from source_rank
  ), picked as (
    select p.*, case when p.position < p.anchors then p.position else
      p.anchors + (p.position - p.anchors - greatest(coalesce(target_rotation, 0), 0) % (p.pool_size - p.anchors)
        + p.pool_size - p.anchors) % (p.pool_size - p.anchors) end as slot
    from pool p
    where p.pool_size >= 7 and exists (select 1 from source_movements)
  )
  select jsonb_build_object('title', 'Saved workout mix', 'sourceKind', 'raw',
    'exercises', jsonb_agg(movement order by slot), 'variationCount', max(pool_size - anchors))
  into preview
  from picked where slot < 7
  having count(*) = 7;
  return preview;
end $$;
