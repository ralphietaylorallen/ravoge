-- Keep the current appointment draft usable until its replacement passes validation.
create function public.begin_workout_draft_replacement(target_prescription_id uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  prior public.generated_prescriptions%rowtype;
  booking public.bookings%rowtype;
  replacement_id uuid;
begin
  select * into prior from public.generated_prescriptions where id=target_prescription_id for update;
  if auth.uid() is null or prior.id is null or prior.coach_user_id<>auth.uid()
    or not private.has_active_role(prior.organization_id,array['coach']::public.organization_role[])
    or not private.can_manage_client_domain(prior.organization_id,prior.client_user_id) then
    raise exception 'Assigned Coach access required' using errcode='42501';
  end if;
  if prior.status<>'draft' or prior.engine_version='prescription-v0.2'
    or prior.generation_context->>'intakeReviewRequired'='true'
    or (prior.generation_context->>'preparedBookingId' is null and prior.generation_context->>'plannedDate' is null) then
    raise exception 'The original draft or its appointment changed';
  end if;
  if prior.generation_context->>'preparedBookingId' is not null then
    select * into booking from public.bookings b
      where b.id=(prior.generation_context->>'preparedBookingId')::uuid and b.status='scheduled'
        and b.organization_id=prior.organization_id and b.coach_user_id=prior.coach_user_id
        and b.client_user_id=prior.client_user_id and b.session_type<>'Intake';
    if booking.id is null then raise exception 'The original draft or its appointment changed'; end if;
  end if;
  if exists(select 1 from public.generated_prescriptions p where p.status='draft'
    and p.generation_context->>'replacesWorkoutDraft'=prior.id::text and p.generated_at>now()-interval '5 minutes') then
    return jsonb_build_object('busy',true);
  end if;
  update public.generated_prescriptions set status='discarded'
    where status='draft' and generation_context->>'replacesWorkoutDraft'=prior.id::text;

  replacement_id:=public.generate_initial_prescription_v0(prior.client_user_id);
  update public.generated_prescriptions set generation_context=generation_context||jsonb_build_object(
    'replacesWorkoutDraft',prior.id,'replacementRevision',coalesce(prior.generation_context->>'preparationRevision','0'),
    'replacementBookingStart',booking.starts_at,'replacementBookingEnd',booking.ends_at,
    'replacementBookingTimezone',booking.timezone,
    'scheduledDurationMinutes',prior.generation_context->'scheduledDurationMinutes')
    where id=replacement_id and organization_id=prior.organization_id and coach_user_id=prior.coach_user_id
      and client_user_id=prior.client_user_id;
  if not found then raise exception 'The active gym changed. Reopen Plan'; end if;
  return jsonb_build_object('prescriptionId',replacement_id);
end $$;
revoke all on function public.begin_workout_draft_replacement(uuid) from public,anon,authenticated;
grant execute on function public.begin_workout_draft_replacement(uuid) to authenticated;

create function private.workout_exercise_lineup(rows jsonb) returns text[]
language sql immutable set search_path='' as $$
  select array_agg(x->>'libraryExerciseId' order by x->>'libraryExerciseId')
  from jsonb_array_elements(case when jsonb_typeof(rows)='array' then rows else '[]'::jsonb end) x
  where x->>'libraryExerciseId' is not null
$$;
revoke all on function private.workout_exercise_lineup(jsonb) from public,anon,authenticated;

alter function public.complete_pound_prescription(uuid,text,jsonb,jsonb) rename to complete_pound_before_distinct_lineups;
revoke all on function public.complete_pound_before_distinct_lineups(uuid,text,jsonb,jsonb) from public,anon,authenticated;

create function public.complete_pound_prescription(target_prescription_id uuid,expected_snapshot text,proposed_workout jsonb,generation_details jsonb)
returns void language plpgsql security definer set search_path='' as $$
declare
  candidate public.generated_prescriptions%rowtype;
  prior public.generated_prescriptions%rowtype;
  booking public.bookings%rowtype;
  booking_id uuid;
  lineup text[];
begin
  select * into candidate from public.generated_prescriptions where id=target_prescription_id;
  if auth.uid() is null or candidate.id is null or candidate.coach_user_id<>auth.uid()
    or not private.has_active_role(candidate.organization_id,array['coach','owner']::public.organization_role[])
    or not private.can_manage_client_domain(candidate.organization_id,candidate.client_user_id) then
    raise exception 'Assigned trainer access required' using errcode='42501';
  end if;

  if candidate.generation_context->>'replacesWorkoutDraft' is not null then
    select * into prior from public.generated_prescriptions where id=(candidate.generation_context->>'replacesWorkoutDraft')::uuid;
    booking_id:=(prior.generation_context->>'preparedBookingId')::uuid;
    if booking_id is not null then
      perform pg_advisory_xact_lock(hashtextextended(booking_id::text,0));
      select * into booking from public.bookings where id=booking_id for update;
      if booking.id is null or booking.status<>'scheduled' or booking.organization_id<>candidate.organization_id
        or booking.client_user_id<>candidate.client_user_id or booking.coach_user_id<>candidate.coach_user_id
        or booking.starts_at is distinct from (candidate.generation_context->>'replacementBookingStart')::timestamptz
        or booking.ends_at is distinct from (candidate.generation_context->>'replacementBookingEnd')::timestamptz
        or booking.timezone is distinct from candidate.generation_context->>'replacementBookingTimezone' then
        raise exception 'The original draft or its appointment changed';
      end if;
    end if;
    select * into prior from public.generated_prescriptions where id=prior.id for update;
    if prior.id is null or prior.status<>'draft' or prior.organization_id<>candidate.organization_id
      or prior.client_user_id<>candidate.client_user_id or prior.coach_user_id<>candidate.coach_user_id
      or prior.generation_context->>'intakeReviewRequired'='true'
      or coalesce(prior.generation_context->>'preparationRevision','0') is distinct from candidate.generation_context->>'replacementRevision' then
      raise exception 'The original draft or its appointment changed';
    end if;
  end if;

  -- Serialize validation against the generated history, including discarded drafts.
  perform pg_advisory_xact_lock(hashtextextended(candidate.organization_id::text||candidate.client_user_id::text,0));
  lineup:=private.workout_exercise_lineup(proposed_workout->'exercises');
  if lineup is not null and exists (
    select 1 from public.generated_prescriptions p where p.id<>candidate.id and p.organization_id=candidate.organization_id
      and p.client_user_id=candidate.client_user_id and p.engine_version<>'prescription-v0.2'
      and private.workout_exercise_lineup(p.original_recommendation)=lineup
  ) then raise exception 'Workout exercise lineup already generated for this client'; end if;

  perform public.complete_pound_before_distinct_lineups(target_prescription_id,expected_snapshot,proposed_workout,generation_details);

  if prior.id is not null then
    update public.generated_prescriptions set status='discarded' where id=prior.id;
    update public.generated_prescriptions set generation_context=
      (generation_context-'replacementRevision'-'replacementBookingStart'-'replacementBookingEnd'-'replacementBookingTimezone')
      ||jsonb_strip_nulls(jsonb_build_object(
        'plannedDate',prior.generation_context->'plannedDate','plannedTime',prior.generation_context->'plannedTime',
        'preparedBookingId',booking_id,'preparationReady',case when booking_id is not null then true end,'preparationRevision',0))
      where id=candidate.id;
  end if;
end $$;
revoke all on function public.complete_pound_prescription(uuid,text,jsonb,jsonb) from public,anon,authenticated;
grant execute on function public.complete_pound_prescription(uuid,text,jsonb,jsonb) to authenticated;
