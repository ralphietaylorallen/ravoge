-- Let the assigned trainer add an exercise to a generated draft when the
-- current gym catalog supplies its provenance. Preserve the original audit.
create or replace function public.approve_pound_prescription(
  target_prescription_id uuid, workout_title text, workout_instructions text,
  workout_scheduled_date date, workout_duration_minutes smallint, exercises jsonb
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  draft public.generated_prescriptions%rowtype;
  exercise jsonb;
  source jsonb;
  input jsonb;
  added_sources jsonb := '[]'::jsonb;
  gym integer := 0;
  total integer := 0;
  result uuid;
begin
  select * into draft from public.generated_prescriptions where id = target_prescription_id;
  if draft.id is null or (select auth.uid()) is null or draft.coach_user_id <> (select auth.uid())
     or not private.has_active_role(draft.organization_id, array['coach','owner']::public.organization_role[])
     or not private.can_manage_client_domain(draft.organization_id, draft.client_user_id) then
    raise exception 'Active assigned trainer and draft required';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(draft.organization_id::text || draft.client_user_id::text, 0));
  select * into strict draft from public.generated_prescriptions where id = target_prescription_id;

  if draft.generation_context->>'intakeReviewRequired' = 'true' then
    raise exception 'Intake changed; create a fresh reviewed draft before assignment';
  end if;
  if draft.generation_context->'provenanceAudit' is not null then
    input := public.get_pound_generation_input(target_prescription_id);
    for exercise in select value from jsonb_array_elements(exercises) loop
      select row into source
      from jsonb_array_elements(draft.generation_context->'provenanceAudit'->'rows') row
      where row->>'exerciseId' = exercise->>'libraryExerciseId' limit 1;

      if source is null then
        select jsonb_build_object('exerciseId', exercise->>'libraryExerciseId',
          'referenceId', ref->>'id', 'segmentKey', segment->>'key') into source
        from jsonb_array_elements(input->'knowledgeCatalog') ref
        cross join lateral jsonb_array_elements(ref->'segments') segment
        where (segment->'exerciseIds') ? (exercise->>'libraryExerciseId')
        order by ref->>'id', segment->>'key' limit 1;
        if source is null then
          raise exception 'Coach-added exercise is missing a compatible gym reference';
        end if;
        added_sources := added_sources || jsonb_build_array(source);
      end if;

      if exercise->'protocol'->>'block' not in ('warmup','cooldown') then
        total := total + (exercise->>'sets')::integer;
        if source->>'referenceId' is not null and exists (
          select 1 from jsonb_array_elements(input->'knowledgeCatalog') ref
          cross join lateral jsonb_array_elements(ref->'segments') segment
          where ref->>'id' = source->>'referenceId' and segment->>'key' = source->>'segmentKey'
            and (segment->'exerciseIds') ? (exercise->>'libraryExerciseId')
        ) then
          gym := gym + (exercise->>'sets')::integer;
        end if;
      end if;
    end loop;
    if total = 0 or gym * 10 < total * 9 then
      raise exception 'Edited workout exceeds the 10 percent substitution limit';
    end if;
  end if;

  result := public.approve_pound_before_spots(target_prescription_id, workout_title, workout_instructions,
    workout_scheduled_date, workout_duration_minutes, exercises);
  if total > 0 then
    update public.generated_prescriptions set generation_context = generation_context || jsonb_build_object(
      'assignedProvenanceRatio', jsonb_build_object('gymBouts', gym, 'totalBouts', total,
        'gymPercentage', round(gym::numeric / total * 100, 1)),
      'coachAddedGymSources', added_sources
    ) where id = draft.id;
  end if;
  return result;
end $$;
