begin;
create function pg_temp.check_start(ok boolean, message text) returns void language plpgsql as $$
begin if ok is distinct from true then raise exception '%',message; end if; end $$;
create function pg_temp.start_row(slug text, load_lb numeric) returns jsonb language sql as $$
  select jsonb_build_object('libraryExerciseId',l.id,'sets',3,'reps',8,'restSeconds',110,
    'load',load_lb,'loadUnit','lb','notes','Controlled working sets','reason','Synthetic coach practice',
    'protocol','{"block":"strength","format":"straight","group":"","measurement":"reps","workSeconds":null,
    "distance":null,"distanceUnit":"meters","intervalSeconds":null,"blockDurationSeconds":null,
    "percentageLoad":null,"perSide":false,"targetRpe":6,"substitutionIds":[]}'::jsonb)
  from public.exercise_library l where l.slug=$1 and l.organization_id is null
$$;
insert into auth.users(id,aud,role,email,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,created_at,updated_at)
select ('fe310000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,'authenticated','authenticated',
  'quick-start-'||n||'@example.test',now(),'{}','{}',now(),now() from generate_series(1,4) n;
insert into public.organizations(id,name,timezone) values('fe320000-0000-4000-8000-000000000001','Quick start QA','UTC');
insert into public.organization_memberships(organization_id,user_id,role)
select 'fe320000-0000-4000-8000-000000000001',('fe310000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,
  (array['owner','coach','client','coach'])[n]::public.organization_role from generate_series(1,4) n;
insert into public.coach_client_assignments(organization_id,coach_user_id,client_user_id)
values ('fe320000-0000-4000-8000-000000000001','fe310000-0000-4000-8000-000000000002','fe310000-0000-4000-8000-000000000003');
create temp table start_ids(name text primary key,id uuid);
grant select,insert on start_ids to authenticated;
set local role authenticated;
select set_config('request.jwt.claim.sub','fe310000-0000-4000-8000-000000000001',true);
select public.add_equipment_checklist(array['dumbbells','barbell','bench','squat_rack','bands','plates']);
select set_config('request.jwt.claim.sub','fe310000-0000-4000-8000-000000000002',true);
do $$
declare intake uuid; draft uuid; previous uuid; started uuid; assigned uuid; set_row uuid; rows jsonb; targets jsonb; input jsonb;
  gym uuid:='fe320000-0000-4000-8000-000000000001'; client uuid:='fe310000-0000-4000-8000-000000000003';
begin
  intake:=public.upsert_client_intake(client,jsonb_build_object('trainingFrequencyGoal',3,'primaryGoal','strength','trainingYears',2,
    'experienceLevel','intermediate','recentConsistency','building','sessionDurationMinutes',45,'sleepQuality',3,'stressLevel',3,
    'recoveryPerception',3,'sorenessFatigue',3,'constraintTags','[]'::jsonb,'customFields','{}'::jsonb));
  perform public.confirm_intake_generation_safety(intake);
  draft:=public.generate_initial_prescription_v0(client);
  input:=public.get_pound_generation_input(draft);
  rows:=jsonb_build_array(pg_temp.start_row('goblet-squat',null),pg_temp.start_row('dumbbell-curl',null),pg_temp.start_row('dead-bug',null));
  perform public.complete_pound_prescription(draft,input->>'snapshot',jsonb_build_object('title','QA prior session',
    'rationale','Reviewed safe movement targets','durationMinutes',30,'exercises',rows),'{"model":"fixture"}');
  targets:=jsonb_build_array(pg_temp.start_row('goblet-squat',35),pg_temp.start_row('dumbbell-curl',6),pg_temp.start_row('dead-bug',null));
  previous:=public.commit_coach_workout(draft,gym,client,'QA prior session',null,current_date,30::smallint,targets,0,true);
  select s.id into strict set_row from public.workout_sets s join public.workout_exercises e on e.id=s.workout_exercise_id
    where e.workout_assignment_id=previous and e.exercise_name='Goblet Squat' and s.set_number=1;
  perform public.record_quality_workout_set(previous,set_row,'complete','{"reps":8,"load":30,"loadUnit":"lb","pain":false}');
  perform public.manage_quality_workout(previous,'finish',null,null);
  draft:=public.generate_initial_prescription_v0(client);
  input:=public.get_pound_generation_input(draft);
  rows:=jsonb_build_array(pg_temp.start_row('goblet-squat',null),pg_temp.start_row('dumbbell-curl',null),
    pg_temp.start_row('dumbbell-bench-press',null));
  perform public.complete_pound_prescription(draft,input->>'snapshot',jsonb_build_object('title','QA one-step session',
    'rationale','Reviewed safe movement and existing training history','durationMinutes',30,'exercises',rows),'{"model":"fixture"}');
  select original_recommendation into targets from public.generated_prescriptions where id=draft;
  perform pg_temp.check_start((targets->0->>'load')::numeric=30 and targets->0->'loadPrescription'->>'basis'='same exercise history',
    'Previously logged load was dropped when gym size was unlisted');
  perform pg_temp.check_start((targets->1->>'load')::numeric=6 and targets->1->'loadPrescription'->>'basis'='previous coach target',
    'Prior explicit coach target was not reused per hand');
  perform pg_temp.check_start(targets->2->>'load' is null,'Unverified load was filled');
  started:=public.commit_coach_workout(draft,gym,client,'QA one-step session',null,current_date,30::smallint,rows,0,true);
  perform pg_temp.check_start((select status='in_progress' and execution_started_at is not null from public.workout_assignments where id=started),
    'Start did not atomically enter the workout');
  perform pg_temp.check_start((select load is null and load_prescription->>'basis'='first set' from public.workout_exercises
    where workout_assignment_id=started and exercise_name='Dumbbell Bench Press'),'Missing load prevented start or was fabricated');
  perform pg_temp.check_start(public.commit_coach_workout(draft,gym,client,'QA retry',null,current_date,30::smallint,rows,0,true)=started,
    'Start retry duplicated the workout');
  perform public.finish_coach_workout_now(started,null,null,null,null);
  perform pg_temp.check_start((select score_snapshot->>'value'='0' from public.workout_session_reports where workout_assignment_id=started),
    'Finishing without recorded sets did not save zero');
  draft:=public.generate_initial_prescription_v0(client);
  input:=public.get_pound_generation_input(draft);
  rows:=jsonb_build_array(pg_temp.start_row('goblet-squat',null),pg_temp.start_row('dead-bug',null),pg_temp.start_row('incline-push-up',null));
  perform public.complete_pound_prescription(draft,input->>'snapshot',jsonb_build_object('title','QA assigned only',
    'rationale','Test client workout log assignment','durationMinutes',30,'exercises',rows),'{"model":"fixture"}');
  assigned:=public.commit_coach_workout(draft,gym,client,'QA assigned only',null,current_date,30::smallint,rows,0,false);
  perform pg_temp.check_start((select status='assigned' and execution_started_at is null from public.workout_assignments where id=assigned),
    'Assign started the session unexpectedly');
  insert into start_ids values('assigned',assigned),('draft',draft);
end $$;

select set_config('request.jwt.claim.sub','fe310000-0000-4000-8000-000000000003',true);
select pg_temp.check_start((select status='assigned' from public.workout_assignments where id=(select id from start_ids where name='assigned')),
  'Assigned workout did not appear in the correct client record');
select set_config('request.jwt.claim.sub','fe310000-0000-4000-8000-000000000004',true);
do $$ begin
  begin
    perform public.commit_coach_workout((select id from start_ids where name='draft'),
      'fe320000-0000-4000-8000-000000000001','fe310000-0000-4000-8000-000000000003','Unauthorized',null,current_date,30::smallint,'[]',0,true);
    raise exception 'Unassigned Coach could start client workout';
  exception when insufficient_privilege then null; end;
end $$;
rollback;
