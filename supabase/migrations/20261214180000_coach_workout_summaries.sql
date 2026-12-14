-- Coach-led sessions are private until the coach publishes a result summary.
-- Historical and client-led workouts retain their existing access rules.
alter table public.workout_assignments add column coach_led boolean not null default false;

create function private.mark_coach_led_workout() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  new.coach_led := old.coach_led or (
    old.status in ('assigned','in_progress') and new.status in ('in_progress','completed')
    and new.coach_user_id=auth.uid()
    and private.has_active_role(new.organization_id,array['coach']::public.organization_role[])
  );
  if new.coach_led and old.status<>'completed' and new.status='completed'
    and new.execution_duration_minutes is null and old.execution_started_at is not null
    and new.completed_at between old.execution_started_at and old.execution_started_at+interval '8 hours' then
    new.execution_duration_minutes:=greatest(1,round(extract(epoch from (new.completed_at-old.execution_started_at))/60)::integer);
  end if;
  return new;
end $$;
revoke all on function private.mark_coach_led_workout() from public,anon,authenticated;
create trigger mark_coach_led_workout before update on public.workout_assignments
for each row execute function private.mark_coach_led_workout();

create function private.can_read_workout_detail(target_workout_id uuid) returns boolean
language sql stable security definer set search_path='' as $$
  select exists (
    select 1 from public.workout_assignments w where w.id=target_workout_id
      and (not w.coach_led or private.has_active_role(w.organization_id,array['owner']::public.organization_role[])
        or private.has_active_role(w.organization_id,array['coach']::public.organization_role[])
          and private.can_manage_client_domain(w.organization_id,w.client_user_id))
  )
$$;
revoke all on function private.can_read_workout_detail(uuid) from public,anon,authenticated;
grant execute on function private.can_read_workout_detail(uuid) to authenticated;

create policy coach_led_assignment_privacy on public.workout_assignments as restrictive for select to authenticated
using (private.can_read_workout_detail(id));
create policy coach_led_exercise_privacy on public.workout_exercises as restrictive for select to authenticated
using (private.can_read_workout_detail(workout_assignment_id));
create policy coach_led_set_privacy on public.workout_sets as restrictive for select to authenticated
using (exists (
  select 1 from public.workout_exercises e where e.id=workout_exercise_id
    and private.can_read_workout_detail(e.workout_assignment_id)
));
create policy coach_led_report_privacy on public.workout_session_reports as restrictive for select to authenticated
using (private.can_read_workout_detail(workout_assignment_id));

create table public.client_workout_summaries (
  workout_assignment_id uuid primary key,
  organization_id uuid not null,
  client_user_id uuid not null,
  workout_date date not null,
  completed_at timestamptz,
  published_at timestamptz not null default now(),
  focus text not null,
  score numeric check (score between 0 and 100),
  weight_lifted_lb numeric check (weight_lifted_lb >= 0),
  sets_logged integer not null check (sets_logged >= 0),
  duration_minutes integer,
  planned_minutes integer,
  foreign key (workout_assignment_id,organization_id,client_user_id)
    references public.workout_assignments(id,organization_id,client_user_id) on delete cascade
);
create index client_workout_summaries_by_date
  on public.client_workout_summaries(organization_id,client_user_id,workout_date desc,completed_at desc);
alter table public.client_workout_summaries enable row level security;
revoke all on public.client_workout_summaries from public,anon,authenticated;
grant select on public.client_workout_summaries to authenticated;
create policy client_workout_summary_read on public.client_workout_summaries for select to authenticated
using (private.can_read_client_domain(organization_id,client_user_id));

create function public.publish_coach_workout_summary(target_workout_id uuid) returns void
language plpgsql security definer set search_path='' as $$
declare w public.workout_assignments%rowtype; r public.workout_session_reports%rowtype; focus_label text;
  total_lb numeric; logged integer; score_value numeric;
begin
  select * into w from public.workout_assignments where id=target_workout_id for update;
  if w.id is null or not w.coach_led or w.status<>'completed' or w.coach_user_id is distinct from auth.uid()
     or not private.has_active_role(w.organization_id,array['coach']::public.organization_role[])
     or not private.can_manage_workout(w.id) then
    raise exception 'This completed workout is unavailable' using errcode='42501';
  end if;
  perform private.capture_session_report(w.id);
  select * into strict r from public.workout_session_reports where workout_assignment_id=w.id;

  -- Only completed/modified reps with unambiguous actual external loads contribute.
  select count(*) filter (where s->>'completed_at' is not null),
    sum((s->>'actual_reps')::integer * (s->>'actual_load')::numeric
      * case s->>'actual_load_unit' when 'kg' then 2.20462262185 else 1 end
      * case e->'load_prescription'->>'semantics' when 'each_hand' then 2 else 1 end)
    filter (where s->>'completed_at' is not null
      and coalesce(s->>'client_result',s->>'execution_result') in ('complete','modified','exceeded','failed')
      and coalesce(e->'prescription_details'->>'measurement',e->'exercise_library'->>'measurement','reps')='reps'
      and coalesce(e->'exercise_library'->>'measurement','reps')='reps'
      and coalesce(e->'prescription_details'->>'perSide','false')='false'
      and coalesce(e->'prescription_details'->>'block','') not in ('warmup','preparation','cooldown')
      and coalesce(e->'load_prescription'->>'bandResistance','')=''
      and not coalesce(e->'exercise_library'->'equipment_requirements' ? 'bands',false)
      and e->'load_prescription'->>'semantics' in ('total','each_hand','added')
      and not (e->'load_prescription'->>'semantics'='each_hand'
        and coalesce(e->'exercise_library'->>'laterality','') in ('unilateral','alternating'))
      and (s->>'performed_library_exercise_id' is null or s->>'performed_library_exercise_id'=e->>'library_exercise_id')
      and (s->>'actual_load')::numeric>0 and (s->>'actual_reps')::integer>=0
      and s->>'actual_load_unit' in ('lb','kg'))
  into logged,total_lb
  from jsonb_array_elements(r.source_snapshot->'exercises') e
  cross join lateral jsonb_array_elements(e->'workout_sets') s;
  if r.score_snapshot->>'status'='scored' and jsonb_typeof(r.score_snapshot->'value')='number'
    and coalesce((r.score_snapshot->'components'->'completion'->>'recordedSets')::integer,0)>0
    then score_value := (r.score_snapshot->>'value')::numeric; end if;
  select p.generation_context->>'workoutFocus' into focus_label
  from public.generated_prescriptions p where p.id=w.source_prescription_id;

  insert into public.client_workout_summaries(workout_assignment_id,organization_id,client_user_id,workout_date,
    completed_at,focus,score,weight_lifted_lb,sets_logged,duration_minutes,planned_minutes)
  values (w.id,w.organization_id,w.client_user_id,r.workout_date,r.completed_at,
    coalesce(focus_label,'Personal training'),score_value,total_lb,logged,w.execution_duration_minutes,w.estimated_duration_minutes)
  on conflict (workout_assignment_id) do update set
    workout_date=excluded.workout_date,completed_at=excluded.completed_at,focus=excluded.focus,
    score=excluded.score,weight_lifted_lb=excluded.weight_lifted_lb,sets_logged=excluded.sets_logged,
    duration_minutes=excluded.duration_minutes,planned_minutes=excluded.planned_minutes;
end $$;
revoke all on function public.publish_coach_workout_summary(uuid) from public,anon,authenticated;
grant execute on function public.publish_coach_workout_summary(uuid) to authenticated;

create policy coach_led_prescription_privacy on public.generated_prescriptions as restrictive for select to authenticated
using (workout_assignment_id is null or private.can_read_workout_detail(workout_assignment_id));

-- A report shared separately by a trainer also cannot contain private results.
create function private.strip_coach_only_report_details(facts jsonb,force_public boolean) returns jsonb
language sql stable security definer set search_path='' as $$
  select jsonb_set(facts,'{reports}',coalesce((
    select jsonb_agg(r order by idx) from jsonb_array_elements(facts->'reports') with ordinality a(r,idx)
    where not exists(select 1 from public.workout_assignments w where w.id=(r->>'id')::uuid and w.coach_led
      and (force_public or not private.can_read_workout_detail(w.id)))
  ),'[]'))
$$;

create or replace function public.get_six_week_report_context(target_organization_id uuid,target_client_id uuid,end_date date) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare zone text;
begin
  if auth.uid() is null or not private.can_read_client_domain(target_organization_id,target_client_id) then
    raise exception 'Progress access denied' using errcode='42501';
  end if;
  select timezone into strict zone from public.organizations where id=target_organization_id;
  if end_date is null or end_date<date '1900-02-11' or end_date>(now() at time zone zone)::date then
    raise exception 'Choose a six-week period ending today or earlier';
  end if;
  return private.strip_coach_only_report_details(private.six_week_report_facts(target_organization_id,target_client_id,end_date),false);
end $$;

create function private.redact_shared_progress_snapshot() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  new.source_snapshot:=private.strip_coach_only_report_details(new.source_snapshot,true);
  return new;
end $$;
create trigger redact_shared_progress_snapshot before insert on public.client_progress_report_shares
for each row execute function private.redact_shared_progress_snapshot();

-- Retain both the client's existing recorder and the trainer's set lifecycle,
-- while making retries and stale edits explicit for coach-led sessions.
alter table public.workout_sets add column coach_edit_request uuid;
alter function public.record_quality_workout_set(uuid,uuid,text,jsonb) rename to record_workout_set_internal;
create function public.record_quality_workout_set(target_workout_id uuid,target_set_id uuid,result text,performance jsonb)
returns void language plpgsql security definer set search_path='' as $$
declare w public.workout_assignments%rowtype; s public.workout_sets%rowtype; edit_request uuid;
begin
  select * into strict w from public.workout_assignments where id=target_workout_id for update;
  if w.coach_led and (not private.can_manage_workout(w.id)
    or not private.has_active_role(w.organization_id,array['owner','coach']::public.organization_role[])) then
    raise exception 'Workout access denied' using errcode='42501';
  end if;
  if performance ? 'coachEditRequest' and private.can_manage_workout(w.id) then
    edit_request:=(performance->>'coachEditRequest')::uuid;
    select s0.* into strict s from public.workout_sets s0 join public.workout_exercises e on e.id=s0.workout_exercise_id
      where s0.id=target_set_id and e.workout_assignment_id=w.id for update of s0;
    if edit_request is not null and s.coach_edit_request=edit_request then return; end if;
    if s.completed_at is distinct from (performance->>'expectedRecordedAt')::timestamptz then
      raise exception 'This set changed on another screen. Reload to see the saved result.' using errcode='P4201';
    end if;
  end if;
  perform public.record_workout_set_internal(target_workout_id,target_set_id,result,performance);
  update public.workout_sets set coach_edit_request=edit_request,
    completed_at=case when edit_request is null then completed_at
      else greatest(clock_timestamp(),s.completed_at+interval '1 microsecond') end
  where id=target_set_id;
end $$;

alter function public.manage_quality_workout(uuid,text,integer,text) rename to manage_workout_internal;
create function public.manage_quality_workout(target_workout_id uuid,intent text,difficulty integer,feedback text)
returns void language plpgsql security definer set search_path='' as $$
declare w public.workout_assignments%rowtype;
begin
  select * into strict w from public.workout_assignments where id=target_workout_id for update;
  if w.coach_led and (not private.can_manage_workout(w.id)
    or not private.has_active_role(w.organization_id,array['owner','coach']::public.organization_role[])) then
    raise exception 'Workout access denied' using errcode='42501';
  end if;
  perform public.manage_workout_internal(target_workout_id,intent,difficulty,feedback);
end $$;

revoke all on function private.strip_coach_only_report_details(jsonb,boolean),private.redact_shared_progress_snapshot(),
  public.record_workout_set_internal(uuid,uuid,text,jsonb),public.manage_workout_internal(uuid,text,integer,text),
  public.record_quality_workout_set(uuid,uuid,text,jsonb),public.manage_quality_workout(uuid,text,integer,text)
  from public,anon,authenticated;
grant execute on function public.record_quality_workout_set(uuid,uuid,text,jsonb),
  public.manage_quality_workout(uuid,text,integer,text) to authenticated;

alter function public.get_session_report_week(uuid) rename to get_session_report_week_internal;
create function public.get_session_report_week(target_workout_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare facts jsonb;
begin
  if not private.can_read_workout_detail(target_workout_id) then
    raise exception 'Report access denied' using errcode='42501';
  end if;
  facts:=public.get_session_report_week_internal(target_workout_id);
  return jsonb_set(facts,'{completed}',coalesce((
    select jsonb_agg(row order by idx) from jsonb_array_elements(facts->'completed') with ordinality a(row,idx)
    where private.can_read_workout_detail((row->>'id')::uuid)
  ),'[]'::jsonb));
end $$;
revoke all on function public.get_session_report_week_internal(uuid),public.get_session_report_week(uuid)
  from public,anon,authenticated;
grant execute on function public.get_session_report_week(uuid) to authenticated;
