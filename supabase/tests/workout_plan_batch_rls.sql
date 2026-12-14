begin;
create temporary table flow_test_ids (name text primary key,id uuid not null);
grant select,insert on flow_test_ids to authenticated;

insert into auth.users(id,aud,role,email,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,created_at,updated_at)
select ('ed310000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,'authenticated','authenticated',
  'flow-multiday-'||n||'@example.test',now(),'{}','{}',now(),now() from generate_series(1,3) n;
insert into public.organizations(id,name,timezone) values('ed320000-0000-4000-8000-000000000001','Workout Flow QA','America/Denver');
insert into public.organization_memberships(organization_id,user_id,role)
values ('ed320000-0000-4000-8000-000000000001','ed310000-0000-4000-8000-000000000001','coach'),
  ('ed320000-0000-4000-8000-000000000001','ed310000-0000-4000-8000-000000000002','client'),
  ('ed320000-0000-4000-8000-000000000001','ed310000-0000-4000-8000-000000000003','coach');
insert into public.coach_client_assignments(organization_id,coach_user_id,client_user_id)
values ('ed320000-0000-4000-8000-000000000001','ed310000-0000-4000-8000-000000000001','ed310000-0000-4000-8000-000000000002');

set local role authenticated;
select set_config('request.jwt.claim.sub','ed310000-0000-4000-8000-000000000001',true);
do $$
declare batch uuid; claim jsonb; intake uuid; again uuid;
  org uuid:='ed320000-0000-4000-8000-000000000001';
  client uuid:='ed310000-0000-4000-8000-000000000002';
  dates date[]:=array[current_date+1,current_date+3,current_date+8];
begin
  intake:=public.upsert_client_intake(client,jsonb_build_object('trainingFrequencyGoal',3,'primaryGoal','general_fitness',
    'trainingYears',0,'experienceLevel','beginner','recentConsistency','building','sessionDurationMinutes',60,
    'sleepQuality',3,'stressLevel',3,'recoveryPerception',3,'sorenessFatigue',3,'constraintTags','[]'::jsonb,'customFields','{}'::jsonb));
  perform public.confirm_intake_generation_safety(intake);
  perform public.confirm_workout_birth_year(org,client,extract(year from current_date)::integer-36);
  if not exists(select 1 from public.client_intakes where id=intake and birth_year=extract(year from current_date)::integer-36
    and custom_fields->'intakeContext' is null) then raise exception 'Birth year confirmation replaced or upgraded the intake'; end if;
  batch:=public.start_workout_plan_batch(org,client,dates,time '09:00',60::smallint);
  again:=public.start_workout_plan_batch(org,client,array[dates[3],dates[1],dates[2]],time '09:00',60::smallint);
  if batch<>again then raise exception 'Repeated dates created a second plan'; end if;
  insert into flow_test_ids values('batch',batch);
  claim:=public.claim_workout_plan_date(batch);
  if claim->>'date' is distinct from dates[1]::text then raise exception 'First date was not claimed'; end if;
  if public.claim_workout_plan_date(batch) is not null then raise exception 'A concurrent claim took a second date'; end if;
  perform public.set_workout_plan_paused(batch,true);
  perform public.finish_workout_plan_date(batch,(claim->>'leaseId')::uuid,null,null,'generation');
  if public.claim_workout_plan_date(batch) is not null then raise exception 'Paused batch proceeded'; end if;
  perform public.set_workout_plan_paused(batch,false);
  if (public.claim_workout_plan_date(batch)->>'date') is distinct from dates[1]::text then
    raise exception 'Interrupted batch did not resume its unsaved date'; end if;
end $$;

select set_config('request.jwt.claim.sub','ed310000-0000-4000-8000-000000000003',true);
do $$
begin
  if exists(select 1 from public.workout_plan_batches) or exists(select 1 from public.workout_plan_dates) then
    raise exception 'Workout plan data leaked to a different coach';
  end if;
  begin
    perform public.claim_workout_plan_date((select id from flow_test_ids where name='batch'));
    raise exception 'A different coach claimed the plan';
  exception when insufficient_privilege then null;
  end;
end $$;
rollback;
