-- Bound scheduled draft generation to the coach's selected slot.
create or replace function private.begin_booking_workout_draft(target_booking_id uuid, target_client_user_id uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare b public.bookings%rowtype; p public.generated_prescriptions%rowtype; new_id uuid; existing_workout uuid; existing_count integer; target_minutes integer;
begin
 perform pg_advisory_xact_lock(hashtextextended(target_booking_id::text,0));
 select * into b from public.bookings where id=target_booking_id for update;
 if (select auth.uid()) is null or b.id is null or b.coach_user_id<>(select auth.uid()) or b.client_user_id<>target_client_user_id
   or b.status<>'scheduled' or b.session_type='Intake'
   or not private.has_active_role(b.organization_id,array['coach']::public.organization_role[])
   or not private.can_manage_client_domain(b.organization_id,b.client_user_id) then raise exception 'Scheduled session and assigned Coach required'; end if;
 -- Use elapsed time so the slot stays correct across clock changes.
 target_minutes:=extract(epoch from (b.ends_at-b.starts_at))/60;
 if b.ends_at-b.starts_at not in (interval '45 minutes',interval '60 minutes') then target_minutes:=null; end if;
 select * into p from public.generated_prescriptions where generation_context->>'preparedBookingId'=b.id::text and status in ('draft','assigned') for update;
 if p.id is not null then
   if p.coach_user_id<>b.coach_user_id or p.client_user_id<>b.client_user_id or p.organization_id<>b.organization_id then raise exception 'Session preparation ownership changed'; end if;
   if p.status='assigned' then return jsonb_build_object('prescriptionId',p.id,'workoutId',p.workout_assignment_id,'reused',true); end if;
   if p.generation_context->>'intakeReviewRequired' is distinct from 'true' then
     if p.engine_version='prescription-v0.2' and p.generated_at>now()-interval '5 minutes' then
       return jsonb_build_object('busy',true);
     end if;
     if (coalesce((p.generation_context->>'preparationReady')::boolean,false) or p.engine_version<>'prescription-v0.2')
       and (p.generation_context->>'scheduledDurationMinutes')::integer is not distinct from target_minutes then
       return jsonb_build_object('prescriptionId',p.id,'reused',true);
     end if;
   end if;
   update public.generated_prescriptions set status='discarded' where id=p.id;
 end if;
 select count(*),(array_agg(id order by created_at))[1] into existing_count,existing_workout from public.workout_assignments
 where organization_id=b.organization_id and coach_user_id=b.coach_user_id and client_user_id=b.client_user_id
   and scheduled_date=(b.starts_at at time zone b.timezone)::date and scheduled_time=(b.starts_at at time zone b.timezone)::time
   and status in ('assigned','in_progress');
 if existing_count>1 then raise exception 'Multiple workouts match this appointment. Review the Client workout plan'; end if;
 if existing_workout is not null then return jsonb_build_object('workoutId',existing_workout,'reused',true); end if;
 new_id:=public.generate_initial_prescription_v0(b.client_user_id);
 update public.generated_prescriptions set generation_context=generation_context||jsonb_build_object('preparedBookingId',b.id,'preparationReady',false,'preparationRevision',0,
 'scheduledDurationMinutes',target_minutes)
 where id=new_id;
 return jsonb_build_object('prescriptionId',new_id,'bookingId',b.id,'reused',false);
end $$;

create function private.begin_planned_workout_draft(
  target_organization_id uuid,target_client_user_id uuid,target_date date,target_time time,target_duration_minutes smallint
)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  org uuid; zone text; p public.generated_prescriptions%rowtype;
  appointment uuid; existing_workout uuid; existing_count integer; new_id uuid;
begin
  select o.id,o.timezone into org,zone from public.organizations o
    where o.id=target_organization_id and o.status='active' and private.has_active_role(o.id,array['coach']::public.organization_role[])
      and private.can_manage_client_domain(o.id,target_client_user_id);
  if auth.uid() is null or org is null then raise exception 'Assigned Coach access required' using errcode='42501'; end if;
  if target_date is null or target_date<(now() at time zone zone)::date or target_time is null
    or extract(second from target_time)<>0 or target_time>=time '24:00'
  then raise exception 'Choose a current or future date and time'; end if;
  if target_duration_minutes is not null and target_duration_minutes not in (45,60) then
    raise exception 'Choose a 45- or 60-minute session';
  end if;
  select b.id into appointment from public.bookings b where b.organization_id=org and b.coach_user_id=auth.uid()
    and b.client_user_id=target_client_user_id and b.status='scheduled' and b.session_type<>'Intake'
    and (b.starts_at at time zone zone)::date=target_date and (b.starts_at at time zone zone)::time=target_time;
  if appointment is not null then return private.begin_booking_workout_draft(appointment,target_client_user_id); end if;
  perform pg_advisory_xact_lock(hashtextextended(org::text||auth.uid()::text||target_client_user_id::text||target_date::text||target_time::text,0));
  select count(*),(array_agg(w.id order by w.created_at))[1] into existing_count,existing_workout from public.workout_assignments w
    where w.organization_id=org and w.coach_user_id=auth.uid() and w.client_user_id=target_client_user_id
      and w.scheduled_date=target_date and w.scheduled_time=target_time and w.status in ('assigned','in_progress','completed');
  if existing_count>1 then raise exception 'Multiple workouts match this time. Open the client plan'; end if;
  if existing_workout is not null then return jsonb_build_object('workoutId',existing_workout,'reused',true); end if;
  select * into p from public.generated_prescriptions where organization_id=org and coach_user_id=auth.uid()
    and client_user_id=target_client_user_id and status='draft' and generation_context->>'plannedDate'=target_date::text
    and generation_context->>'plannedTime'=target_time::text order by generated_at desc limit 1 for update;
  if p.id is not null then
    if p.generation_context->>'intakeReviewRequired' is distinct from 'true' then
      if p.engine_version='prescription-v0.2' and p.generated_at>now()-interval '5 minutes' then
        return jsonb_build_object('busy',true);
      end if;
      if p.engine_version<>'prescription-v0.2' and (target_duration_minutes is null
        or (p.generation_context->>'scheduledDurationMinutes')::integer=target_duration_minutes) then
        return jsonb_build_object('prescriptionId',p.id,'reused',true);
      end if;
    end if;
    update public.generated_prescriptions set status='discarded' where id=p.id;
  end if;
  new_id := public.generate_initial_prescription_v0(target_client_user_id);
  if not exists(select 1 from public.generated_prescriptions where id=new_id and organization_id=org
    and coach_user_id=auth.uid() and client_user_id=target_client_user_id)
  then raise exception 'The active gym changed. Reopen Plan'; end if;
  update public.generated_prescriptions set generation_context=generation_context||jsonb_build_object(
    'plannedDate',target_date,'plannedTime',target_time,'preparationRevision',0,'scheduledDurationMinutes',target_duration_minutes) where id=new_id;
  return jsonb_build_object('prescriptionId',new_id,'reused',false);
end $$;

create or replace function private.begin_planned_workout_draft(
  target_organization_id uuid,target_client_user_id uuid,target_date date,target_time time
) returns jsonb language sql security definer set search_path='' as $$
  select private.begin_planned_workout_draft(target_organization_id,target_client_user_id,target_date,target_time,null::smallint);
$$;

create function public.begin_planned_workout_draft(
  target_organization_id uuid,target_client_user_id uuid,target_date date,target_time time,target_duration_minutes smallint
) returns jsonb language sql security invoker set search_path='' as $$
  select private.begin_planned_workout_draft(target_organization_id,target_client_user_id,target_date,target_time,target_duration_minutes);
$$;
revoke all on function private.begin_planned_workout_draft(uuid,uuid,date,time,smallint),
  public.begin_planned_workout_draft(uuid,uuid,date,time,smallint) from public,anon,authenticated;
grant execute on function private.begin_planned_workout_draft(uuid,uuid,date,time,smallint),
  public.begin_planned_workout_draft(uuid,uuid,date,time,smallint) to authenticated;

alter function public.get_quality_generation_input(uuid) rename to get_quality_input_before_scheduled_duration;
revoke all on function public.get_quality_input_before_scheduled_duration(uuid) from public,anon,authenticated;

create function public.get_quality_generation_input(target_prescription_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare payload jsonb; target_minutes integer;
begin
  payload:=public.get_quality_input_before_scheduled_duration(target_prescription_id);
  select (generation_context->>'scheduledDurationMinutes')::integer into target_minutes
    from public.generated_prescriptions where id=target_prescription_id;
  if target_minutes is null then return payload; end if;
  payload:=(payload-'snapshot')||jsonb_build_object('duration',target_minutes,'scheduledDurationMinutes',target_minutes);
  return payload||jsonb_build_object('snapshot',md5(payload::text));
end $$;
revoke all on function public.get_quality_generation_input(uuid) from public,anon,authenticated;
grant execute on function public.get_quality_generation_input(uuid) to authenticated;

-- Check the normalized rows at generation and assignment, including calls that
-- reach those transitions through other reviewed-workout RPCs.
create function private.enforce_scheduled_workout_duration() returns trigger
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
    or seconds < target_minutes*60-59 or seconds > target_minutes*60 then
    raise exception 'Workout does not fit the scheduled % minutes',target_minutes;
  end if;
  return new;
end $$;
revoke all on function private.enforce_scheduled_workout_duration() from public,anon,authenticated;

create trigger enforce_scheduled_workout_duration before update of engine_version,status on public.generated_prescriptions
for each row when (
  (new.status='draft' and old.engine_version='prescription-v0.2' and new.engine_version<>'prescription-v0.2')
  or (new.status='assigned' and old.status is distinct from new.status)
)
execute function private.enforce_scheduled_workout_duration();
