-- Start a fresh draft after the client's intake or body map changes.
-- Superseded drafts keep their saved edits and release the booked-session slot.
-- The existing locks, authorization, and reuse of assigned workouts still apply.
create or replace function private.begin_booking_workout_draft(target_booking_id uuid, target_client_user_id uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare b public.bookings%rowtype; p public.generated_prescriptions%rowtype; new_id uuid; existing_workout uuid; existing_count integer;
begin
 perform pg_advisory_xact_lock(hashtextextended(target_booking_id::text,0));
 select * into b from public.bookings where id=target_booking_id for update;
 if (select auth.uid()) is null or b.id is null or b.coach_user_id<>(select auth.uid()) or b.client_user_id<>target_client_user_id
   or b.status<>'scheduled' or b.session_type='Intake'
   or not private.has_active_role(b.organization_id,array['coach']::public.organization_role[])
   or not private.can_manage_client_domain(b.organization_id,b.client_user_id) then raise exception 'Scheduled session and assigned Coach required'; end if;
 select * into p from public.generated_prescriptions where generation_context->>'preparedBookingId'=b.id::text and status in ('draft','assigned') for update;
 if p.id is not null then
   if p.coach_user_id<>b.coach_user_id or p.client_user_id<>b.client_user_id or p.organization_id<>b.organization_id then raise exception 'Session preparation ownership changed'; end if;
   if p.status='assigned' then return jsonb_build_object('prescriptionId',p.id,'workoutId',p.workout_assignment_id,'reused',true); end if;
   if p.generation_context->>'intakeReviewRequired' is distinct from 'true' then
     if coalesce((p.generation_context->>'preparationReady')::boolean,false) or p.engine_version<>'prescription-v0.2' then return jsonb_build_object('prescriptionId',p.id,'reused',true); end if;
     if p.generated_at>now()-interval '5 minutes' then return jsonb_build_object('busy',true); end if;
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
 update public.generated_prescriptions set generation_context=generation_context||jsonb_build_object('preparedBookingId',b.id,'preparationReady',false,'preparationRevision',0)
 where id=new_id;
 return jsonb_build_object('prescriptionId',new_id,'reused',false);
end $$;

create or replace function private.begin_planned_workout_draft(target_organization_id uuid,target_client_user_id uuid,target_date date,target_time time)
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
      if p.engine_version<>'prescription-v0.2' then return jsonb_build_object('prescriptionId',p.id,'reused',true); end if;
      if p.generated_at>now()-interval '5 minutes' then return jsonb_build_object('busy',true); end if;
    end if;
    update public.generated_prescriptions set status='discarded' where id=p.id;
  end if;
  new_id := public.generate_initial_prescription_v0(target_client_user_id);
  if not exists(select 1 from public.generated_prescriptions where id=new_id and organization_id=org
    and coach_user_id=auth.uid() and client_user_id=target_client_user_id)
  then raise exception 'The active gym changed. Reopen Plan'; end if;
  update public.generated_prescriptions set generation_context=generation_context||jsonb_build_object(
    'plannedDate',target_date,'plannedTime',target_time,'preparationRevision',0) where id=new_id;
  return jsonb_build_object('prescriptionId',new_id,'reused',false);
end $$;
