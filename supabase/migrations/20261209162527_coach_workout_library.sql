create table public.coach_workout_imports (
  id uuid primary key,
  organization_id uuid not null references public.organizations(id) on delete cascade,
  coach_user_id uuid not null references public.profiles(id) on delete cascade,
  filename text not null check (char_length(filename) between 1 and 240),
  row_count integer not null default 0,
  matched_count integer not null default 0,
  created_at timestamptz not null default now(),
  activated_at timestamptz,
  shared_at timestamptz
);

create table public.coach_workout_import_rows (
  id uuid primary key default gen_random_uuid(),
  import_id uuid not null references public.coach_workout_imports(id) on delete cascade,
  ordinal integer not null check (ordinal >= 0),
  content jsonb not null,
  signature jsonb not null,
  unique (import_id, ordinal)
);

create index coach_workout_imports_owner_list_idx
  on public.coach_workout_imports (organization_id, activated_at desc, id) where activated_at is not null;
create index coach_workout_imports_coach_list_idx
  on public.coach_workout_imports (organization_id, coach_user_id, activated_at desc, id) where activated_at is not null;

alter table public.coach_workout_imports enable row level security;
alter table public.coach_workout_import_rows enable row level security;
revoke all on public.coach_workout_imports, public.coach_workout_import_rows from public, anon, authenticated;
grant select on public.coach_workout_imports, public.coach_workout_import_rows to authenticated;

create function private.has_workout_library_role(gym_id uuid, library_role public.organization_role)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from private.selected_membership() selected
    join private.member_roles m on m.id = selected.id and m.role = selected.role
    where m.organization_id = gym_id and selected.role = library_role and m.user_id = (select auth.uid())
  )
$$;
revoke all on function private.has_workout_library_role(uuid,public.organization_role) from public, anon, authenticated;
grant execute on function private.has_workout_library_role(uuid,public.organization_role) to authenticated;

create policy coach_workout_imports_read on public.coach_workout_imports for select to authenticated
  using (activated_at is not null and (
    private.has_workout_library_role(organization_id, 'owner')
    or (coach_user_id = (select auth.uid()) and private.has_workout_library_role(organization_id, 'coach'))
  ));
create policy coach_workout_import_rows_read on public.coach_workout_import_rows for select to authenticated
  using (exists (select 1 from public.coach_workout_imports i where i.id = import_id));

create function private.coach_workout_import_signature(block jsonb)
returns jsonb language sql stable security definer set search_path = '' as $$
  with normalized as (
    select private.reference_words(block->>'text') as exercise_words,
      private.gym_reference_signature(jsonb_build_object('cells', jsonb_build_array(
        jsonb_build_object('display', block->>'text'),
        jsonb_build_object('header', 'goal', 'display', block->>'goal'),
        jsonb_build_object('header', 'duration', 'display', block->>'duration')
      ))) as signature
  ), volume as (
    select v[1]::integer as sets, v[2]::integer as reps
    from regexp_matches(block->>'text', '\m([1-8])[[:space:]]*[xX×][[:space:]]*([1-9][0-9]?)\M', 'g') v
  ), rests as (
    select v[1]::integer as seconds
    from regexp_matches(block->>'text', '\mrest[[:space:]:]+([1-9][0-9]{0,2})[[:space:]]*(?:s|sec|seconds)\M', 'gi') v
  )
  select n.signature || jsonb_build_object(
    'exerciseIds', coalesce((
      select jsonb_agg(e.id order by position(private.reference_words(e.name) in n.exercise_words), e.id)
      from jsonb_array_elements_text(n.signature->'exerciseIds') x(id)
      join public.exercise_library e on e.id = x.id::uuid
    ), '[]'),
    'practiceSets', coalesce((select jsonb_agg(distinct v.sets) from volume v), '[]'),
    'practiceReps', coalesce((select jsonb_agg(distinct v.reps) from volume v where v.reps between 1 and 40), '[]'),
    'practiceRestSeconds', coalesce((select jsonb_agg(distinct r.seconds) from rests r where r.seconds between 5 and 300), '[]')
  ) from normalized n
$$;
revoke all on function private.coach_workout_import_signature(jsonb) from public, anon, authenticated;

create function private.append_coach_workout_import(
  gym_id uuid, upload_id uuid, upload_filename text, first_ordinal integer, blocks jsonb, finish boolean
) returns integer language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := (select auth.uid());
  upload public.coach_workout_imports%rowtype;
  block_count integer;
  recognized integer;
begin
  if actor is null or private.has_workout_library_role(gym_id, 'coach') is not true
  then raise exception 'Active Coach access required' using errcode = '42501'; end if;

  if upload_id is null or first_ordinal is null or first_ordinal < 0 or finish is null
    or coalesce(char_length(trim(upload_filename)), 0) not between 1 and 240
    or jsonb_typeof(blocks) is distinct from 'array'
    or octet_length(blocks::text) > 300000
  then raise exception 'Invalid workout import batch' using errcode = '22023'; end if;

  block_count := jsonb_array_length(blocks);
  if block_count > 24 or (block_count = 0 and not finish)
    or exists (select 1 from jsonb_array_elements(blocks) b where
      jsonb_typeof(b) <> 'object' or jsonb_typeof(b->'text') is distinct from 'string'
      or coalesce(char_length(trim(b->>'text')), 0) not between 1 and 6000
      or coalesce(char_length(b->>'goal'), 0) > 80
      or coalesce(char_length(b->>'duration'), 0) > 12
      or exists (select 1 from jsonb_object_keys(b) k where k not in ('text', 'goal', 'duration')))
  then raise exception 'Invalid workout import content' using errcode = '22023'; end if;

  if first_ordinal = 0 then
    insert into public.coach_workout_imports (id, organization_id, coach_user_id, filename)
    values (upload_id, gym_id, actor, trim(upload_filename)) on conflict (id) do nothing;
  end if;

  select * into upload from public.coach_workout_imports i
  where i.id = upload_id and i.organization_id = gym_id and i.coach_user_id = actor and i.filename = trim(upload_filename)
  for update;
  if not found then raise exception 'Workout import is unavailable' using errcode = '42501'; end if;

  -- An identical retry can arrive after a committed batch or the final receipt.
  if first_ordinal < upload.row_count or upload.activated_at is not null then
    if first_ordinal + block_count <= upload.row_count
      and (not finish or (upload.activated_at is not null and first_ordinal + block_count = upload.row_count))
      and not exists (
        select 1 from jsonb_array_elements(blocks) with ordinality b(value, n)
        left join public.coach_workout_import_rows r on r.import_id = upload_id and r.ordinal = first_ordinal + b.n - 1
        where r.content is distinct from b.value
      ) then return upload.row_count; end if;
    raise exception 'Workout import batch does not match the saved upload' using errcode = '22023';
  end if;

  if first_ordinal <> upload.row_count or (finish and first_ordinal + block_count = 0)
  then raise exception 'Workout import batches must be in order and contain workouts' using errcode = '22023'; end if;

  with inserted as (
    insert into public.coach_workout_import_rows (import_id, ordinal, content, signature)
    select upload_id, first_ordinal + b.n - 1, b.value,
      private.coach_workout_import_signature(b.value)
    from jsonb_array_elements(blocks) with ordinality b(value, n)
    returning signature
  )
  select count(*) filter (where jsonb_array_length(signature->'exerciseIds') > 0) into recognized from inserted;

  update public.coach_workout_imports
  set row_count = upload.row_count + block_count,
      matched_count = upload.matched_count + recognized,
      activated_at = case when finish then now() end
  where id = upload_id;
  return upload.row_count + block_count;
end $$;

create function public.append_coach_workout_import(
  gym_id uuid, upload_id uuid, upload_filename text, first_ordinal integer, blocks jsonb, finish boolean
) returns integer language sql security invoker set search_path = '' as $$
  select private.append_coach_workout_import(gym_id, upload_id, upload_filename, first_ordinal, blocks, finish)
$$;

create function private.set_coach_workout_import_sharing(gym_id uuid, upload_id uuid, share boolean)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  if private.has_workout_library_role(gym_id, 'owner') is not true
  then raise exception 'Active Owner access required' using errcode = '42501'; end if;
  if share is null then raise exception 'Sharing choice required' using errcode = '22023'; end if;

  update public.coach_workout_imports i
  set shared_at = case when share then coalesce(i.shared_at, now()) end
  where i.id = upload_id and i.organization_id = gym_id and i.activated_at is not null;
  return found;
end $$;

create function public.set_coach_workout_import_sharing(gym_id uuid, upload_id uuid, share boolean)
returns boolean language sql security invoker set search_path = '' as $$
  select private.set_coach_workout_import_sharing(gym_id, upload_id, share)
$$;

revoke all on function private.append_coach_workout_import(uuid,uuid,text,integer,jsonb,boolean),
  public.append_coach_workout_import(uuid,uuid,text,integer,jsonb,boolean),
  private.set_coach_workout_import_sharing(uuid,uuid,boolean),
  public.set_coach_workout_import_sharing(uuid,uuid,boolean) from public, anon, authenticated;
grant execute on function private.append_coach_workout_import(uuid,uuid,text,integer,jsonb,boolean),
  public.append_coach_workout_import(uuid,uuid,text,integer,jsonb,boolean),
  private.set_coach_workout_import_sharing(uuid,uuid,boolean),
  public.set_coach_workout_import_sharing(uuid,uuid,boolean) to authenticated;

-- Generation sees only recognized exercises and allowlisted style terms.
-- The owner may inspect the original import through the separate RLS policy.
create function private.available_coach_workout_references(gym_id uuid)
returns table(id uuid, signature jsonb, activated_at timestamptz, source_scope text)
language sql stable security definer set search_path = '' as $$
  with access as (
    select private.has_workout_library_role(gym_id, 'coach') as is_coach,
      private.has_workout_library_role(gym_id, 'owner') as is_owner,
      (select auth.uid()) as actor
  )
  select r.id, r.signature, i.activated_at,
    case when a.is_coach and i.coach_user_id = a.actor then 'coach' else 'gym' end
  from public.coach_workout_imports i
  join public.coach_workout_import_rows r on r.import_id = i.id
  cross join access a
  where i.organization_id = gym_id and i.activated_at is not null
    and (a.is_coach and i.coach_user_id = a.actor or (a.is_coach or a.is_owner) and i.shared_at is not null)
    and jsonb_array_length(r.signature->'exerciseIds') > 0
$$;
revoke all on function private.available_coach_workout_references(uuid) from public, anon, authenticated;

alter function private.workout_knowledge_catalog(uuid,uuid) rename to gym_workout_knowledge_catalog;
revoke all on function private.gym_workout_knowledge_catalog(uuid,uuid) from public, anon, authenticated;
create function private.workout_knowledge_catalog(org uuid, intake uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  with compatible as materialized (
    select e.id::text as id
    from public.exercise_library e
    where e.is_active and (e.organization_id is null or e.organization_id = org)
      and private.generation_exercise_compatible(e.id, intake)
  ), matches as (
    select r.*, e.exercise_ids,
      row_number() over (
        partition by r.source_scope, e.exercise_ids, r.signature->>'goal', r.signature->'formats',
          r.signature->'practiceSets', r.signature->'practiceReps'
        order by r.id
      ) as duplicate_position
    from private.available_coach_workout_references(org) r
    cross join lateral (
      select jsonb_agg(c.id order by x.n) as exercise_ids
      from jsonb_array_elements_text(r.signature->'exerciseIds') with ordinality x(id, n)
      join compatible c on c.id = x.id
    ) e
    where e.exercise_ids is not null
  ), ranked as (
    select m.*,
      row_number() over (partition by m.source_scope order by
        coalesce(m.signature->>'goal' = i.primary_goal, false) desc,
        jsonb_array_length(m.exercise_ids) desc, m.id) as position
    from matches m join public.client_intakes i on i.id = intake and i.organization_id = org
    where m.duplicate_position = 1
  )
  select private.gym_workout_knowledge_catalog(org, intake) ||
    coalesce(jsonb_agg(jsonb_build_object(
      'id', r.id, 'itemId', r.id, 'revision', 1, 'sourceScope', r.source_scope, 'sourceKind', 'raw_reference',
      'title', case when r.source_scope = 'coach' then 'Coach workout library' else 'Shared coach workout' end,
      'goal', coalesce(r.signature->>'goal', ''), 'duration', coalesce((r.signature->>'duration')::integer, 0),
      'exercises', '[]'::jsonb, 'rawStyle', r.signature || jsonb_build_object('exerciseIds', r.exercise_ids),
      'segments', jsonb_build_array(jsonb_build_object('key', 'workout_1', 'exerciseIds', r.exercise_ids))
    ) order by r.id), '[]')
  from ranked r where r.position <= 120
$$;

revoke all on function private.workout_knowledge_catalog(uuid,uuid) from public, anon, authenticated;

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
    select t.title, t.reference_signature->>'goal' as primary_goal, t.id, t.created_at, t.source_scope,
      jsonb_agg(jsonb_build_object('name', e.name, 'sets', e.default_set_min,
        'reps', case when e.measurement = 'time' then 1 else e.default_rep_min end,
        'durationSeconds', case when e.measurement = 'time' then 30 else null end,
        'restSeconds', null) order by e.ordinality) as exercises
    from sources t cross join lateral (
      select a.*, matched.ordinality
      from jsonb_array_elements_text(coalesce(t.reference_signature->'exerciseIds','[]')) with ordinality matched(id, ordinality)
      join allowed a on a.id::text = matched.id and a.measurement in ('reps', 'time')
      order by matched.ordinality limit 5
    ) e group by t.id, t.title, t.reference_signature, t.created_at, t.source_scope
  ), gym_examples as (
    select * from (
      select id, primary_goal, created_at, exercises from raw_plans where source_scope = 'gym'
      union all
      select id, primary_goal, reviewed_at, exercises from reviewed_plans
    ) gym
    order by coalesce(primary_goal = latest.primary_goal, false) desc, created_at desc, id
    limit 30
  ), blended_plans as (
    select g.primary_goal, c.id, greatest(c.created_at, g.created_at) as created_at,
      c.exercises || g.additions as exercises
    from raw_plans c
    cross join lateral (
      select g.*, a.additions
      from gym_examples g
      cross join lateral (
        select coalesce(jsonb_agg(movement.value order by movement.n), '[]') as additions
        from (
          select e.value, e.n
          from jsonb_array_elements(g.exercises) with ordinality e(value, n)
          where not exists (
            select 1 from jsonb_array_elements(c.exercises) own
            where lower(own->>'name') = lower(e.value->>'name')
          ) order by e.n limit greatest(5 - jsonb_array_length(c.exercises), 0)
        ) movement
      ) a
      where jsonb_array_length(a.additions) > 0
      order by coalesce(g.primary_goal = latest.primary_goal, false) desc,
        jsonb_array_length(a.additions) desc, g.created_at desc, g.id
      limit 1
    ) g
    where c.source_scope = 'coach' and jsonb_array_length(c.exercises) < 5
  ), previews as (
    select title, primary_goal, id, reviewed_at as saved_at, exercises, 'reviewed' as source_kind, 0 as priority from reviewed_plans
    union all
    select title, primary_goal, id, created_at, exercises, 'raw', case when source_scope = 'coach' then 1 else 2 end from raw_plans
    union all
    select 'Coach and gym workout', primary_goal, id, created_at, exercises, 'raw', 0 from blended_plans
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
