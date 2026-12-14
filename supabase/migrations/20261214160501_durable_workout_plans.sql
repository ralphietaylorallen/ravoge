create table public.workout_plan_batches (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  coach_user_id uuid not null references auth.users(id) on delete cascade,
  client_user_id uuid not null references auth.users(id) on delete cascade,
  session_dates date[] not null check (cardinality(session_dates) between 1 and 12),
  session_time time not null,
  duration_minutes smallint not null check (duration_minutes in (45,60)),
  paused boolean not null default false,
  updated_at timestamptz not null default now(),
  unique (organization_id, coach_user_id, client_user_id, session_dates, session_time, duration_minutes)
);
create table public.workout_plan_dates (
  batch_id uuid not null references public.workout_plan_batches(id) on delete cascade,
  session_date date not null,
  status text not null default 'pending' check (status in ('pending','running','saved','failed')),
  lease_id uuid,
  lease_until timestamptz,
  prescription_id uuid references public.generated_prescriptions(id) on delete set null,
  workout_id uuid references public.workout_assignments(id) on delete set null,
  failure_code text check (failure_code in ('birth_year','intake_review','intake_missing','rate_limit','generation','request_unavailable')),
  primary key (batch_id, session_date)
);
alter table public.workout_plan_batches enable row level security;
alter table public.workout_plan_dates enable row level security;
revoke all on public.workout_plan_batches, public.workout_plan_dates from public, anon, authenticated;
grant select on public.workout_plan_batches, public.workout_plan_dates to authenticated;
create policy coach_read_workout_plan_batches on public.workout_plan_batches for select to authenticated using (
  coach_user_id=(select auth.uid()) and private.has_active_role(organization_id,array['coach']::public.organization_role[])
    and private.can_manage_client_domain(organization_id,client_user_id)
);
create policy coach_read_workout_plan_dates on public.workout_plan_dates for select to authenticated using (
  exists(select 1 from public.workout_plan_batches b where b.id=batch_id)
);

create function public.start_workout_plan_batch(target_organization_id uuid, target_client_user_id uuid,
  workout_dates date[], workout_time time, workout_minutes smallint)
returns uuid language plpgsql security definer set search_path='' as $$
declare sorted_dates date[]; today date; batch uuid;
begin
  if auth.uid() is null or not private.has_active_role(target_organization_id,array['coach']::public.organization_role[])
    or not private.can_manage_client_domain(target_organization_id,target_client_user_id)
  then raise exception 'Assigned Coach access required' using errcode='42501'; end if;
  select (now() at time zone timezone)::date into strict today from public.organizations where id=target_organization_id and status='active';
  select array_agg(distinct d order by d) into sorted_dates from unnest(workout_dates) d;
  if sorted_dates is null or cardinality(workout_dates) not between 1 and 12
    or array_position(workout_dates,null) is not null or sorted_dates[1]<today
    or sorted_dates[cardinality(sorted_dates)]-today>180
    or workout_time is null or workout_time>=time '24:00' or extract(second from workout_time)<>0
    or workout_minutes is null or workout_minutes not in (45,60)
  then raise exception 'Choose up to 12 valid upcoming workout dates and a session length'; end if;
  insert into public.workout_plan_batches(organization_id,coach_user_id,client_user_id,session_dates,session_time,duration_minutes)
    values(target_organization_id,auth.uid(),target_client_user_id,sorted_dates,workout_time,workout_minutes)
  on conflict(organization_id,coach_user_id,client_user_id,session_dates,session_time,duration_minutes)
    do update set updated_at=now()
  returning id into batch;
  insert into public.workout_plan_dates(batch_id,session_date) select batch,d from unnest(sorted_dates) d on conflict do nothing;
  return batch;
end $$;

create function private.lock_coach_workout_plan(target_batch_id uuid) returns public.workout_plan_batches
language plpgsql security definer set search_path='' as $$
declare batch public.workout_plan_batches%rowtype;
begin
  select * into batch from public.workout_plan_batches b where b.id=target_batch_id and b.coach_user_id=auth.uid()
    and private.has_active_role(b.organization_id,array['coach']::public.organization_role[])
    and private.can_manage_client_domain(b.organization_id,b.client_user_id) for update;
  if not found then raise exception 'Workout plan unavailable' using errcode='42501'; end if;
  return batch;
end $$;

create function public.set_workout_plan_paused(target_batch_id uuid, pause boolean)
returns void language plpgsql security definer set search_path='' as $$
begin
  perform private.lock_coach_workout_plan(target_batch_id);
  update public.workout_plan_batches set paused=pause,updated_at=now() where id=target_batch_id;
  if not pause then
    update public.workout_plan_dates set status='pending',failure_code=null where batch_id=target_batch_id and status='failed';
  end if;
end $$;

create function public.claim_workout_plan_date(target_batch_id uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare batch public.workout_plan_batches%rowtype; next_date date; lease uuid := gen_random_uuid();
begin
  batch:=private.lock_coach_workout_plan(target_batch_id);
  if batch.paused or exists(select 1 from public.workout_plan_dates
    where batch_id=target_batch_id and status='running' and lease_until>now()) then return null; end if;
  select session_date into next_date from public.workout_plan_dates
    where batch_id=target_batch_id and status in ('pending','running') order by session_date limit 1;
  if next_date is null then return null; end if;
  update public.workout_plan_dates set status='running',lease_id=lease,lease_until=now()+interval '105 seconds',failure_code=null
    where batch_id=target_batch_id and session_date=next_date;
  return jsonb_build_object('clientId',batch.client_user_id,'organizationId',batch.organization_id,'date',next_date,
    'time',to_char(batch.session_time,'HH24:MI'),'durationMinutes',batch.duration_minutes,'leaseId',lease);
end $$;

create function public.finish_workout_plan_date(target_batch_id uuid, target_lease_id uuid, draft_id uuid, assigned_id uuid, failure text)
returns void language plpgsql security definer set search_path='' as $$
declare batch public.workout_plan_batches%rowtype; planned_date date;
begin
  batch:=private.lock_coach_workout_plan(target_batch_id);
  select session_date into planned_date from public.workout_plan_dates
    where batch_id=target_batch_id and lease_id=target_lease_id and status='running';
  if not found then return; end if;
  if (draft_id is not null and not exists(select 1 from public.generated_prescriptions p
    where p.id=draft_id and p.organization_id=batch.organization_id and p.coach_user_id=batch.coach_user_id
      and p.client_user_id=batch.client_user_id and p.status in ('draft','assigned') and p.engine_version<>'prescription-v0.2'
      and (p.generation_context->>'plannedDate'=planned_date::text
        and (p.generation_context->>'plannedTime')::time=batch.session_time
        or exists(select 1 from public.bookings b where b.id::text=p.generation_context->>'preparedBookingId'
          and (b.starts_at at time zone b.timezone)::date=planned_date
          and (b.starts_at at time zone b.timezone)::time=batch.session_time))))
    or (assigned_id is not null and not exists(select 1 from public.workout_assignments w where w.id=assigned_id
      and w.organization_id=batch.organization_id and w.coach_user_id=batch.coach_user_id and w.client_user_id=batch.client_user_id
      and w.scheduled_date=planned_date and w.scheduled_time=batch.session_time and w.status in ('assigned','in_progress','completed')))
  then raise exception 'Workout does not match the planned slot'; end if;
  if draft_id is null and assigned_id is null then
    update public.workout_plan_batches set paused=true,updated_at=now() where id=target_batch_id;
  end if;
  update public.workout_plan_dates set lease_id=null,lease_until=null,prescription_id=draft_id,workout_id=assigned_id,
    status=case when draft_id is not null or assigned_id is not null then 'saved' else 'failed' end,
    failure_code=case when draft_id is null and assigned_id is null then coalesce(failure,'generation') end
  where batch_id=target_batch_id and session_date=planned_date;
end $$;

revoke all on function private.lock_coach_workout_plan(uuid),
  public.start_workout_plan_batch(uuid,uuid,date[],time,smallint), public.set_workout_plan_paused(uuid,boolean),
  public.claim_workout_plan_date(uuid), public.finish_workout_plan_date(uuid,uuid,uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.start_workout_plan_batch(uuid,uuid,date[],time,smallint), public.set_workout_plan_paused(uuid,boolean),
  public.claim_workout_plan_date(uuid), public.finish_workout_plan_date(uuid,uuid,uuid,uuid,text) to authenticated;
