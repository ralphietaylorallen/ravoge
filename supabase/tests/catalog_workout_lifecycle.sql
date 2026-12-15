begin;
-- Derive fixture dates in the same time zone as the gym's workout schedule.
set local time zone 'America/Denver';
create function pg_temp.assert_true(v boolean,message text) returns void language plpgsql as $$ begin if v is distinct from true then raise exception '%',message; end if; end $$;
create temporary table quality_ids(kind text primary key,id uuid not null);
grant select,insert on quality_ids to authenticated;
insert into auth.users(id,aud,role,email,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,created_at,updated_at)
select ('bb100000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,'authenticated','authenticated','quality-rls-'||n||'@example.test',now(),'{}','{}',now(),now() from generate_series(1,8) n;
insert into public.organizations(id,name) values('bb200000-0000-4000-8000-000000000001','Quality Isolated A'),('bb200000-0000-4000-8000-000000000002','Quality Isolated B');
insert into public.organization_memberships(organization_id,user_id,role)
select 'bb200000-0000-4000-8000-000000000001',('bb100000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,
 case n when 1 then 'owner'::public.organization_role when 2 then 'coach'::public.organization_role else 'client'::public.organization_role end from generate_series(1,5) n;
insert into public.organization_memberships(organization_id,user_id,role) values
 ('bb200000-0000-4000-8000-000000000002','bb100000-0000-4000-8000-000000000006','owner'),
 ('bb200000-0000-4000-8000-000000000002','bb100000-0000-4000-8000-000000000007','coach'),
 ('bb200000-0000-4000-8000-000000000002','bb100000-0000-4000-8000-000000000008','client');
insert into public.coach_client_assignments(organization_id,coach_user_id,client_user_id)
select 'bb200000-0000-4000-8000-000000000001','bb100000-0000-4000-8000-000000000002',('bb100000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid from generate_series(3,5) n;
set local role authenticated;
select set_config('request.jwt.claim.sub','bb100000-0000-4000-8000-000000000001',true);
select public.add_equipment_checklist(array['barbell','plates','squat_rack','bench','dumbbells','bands','sled','medicine_balls']);
insert into quality_ids values('rower',public.save_gym_resource(null,'equipment','rower','QA Rower',null,null,'yards',true,null));
select public.save_gym_resource((select id from quality_ids where kind='rower'),'equipment','rower','QA Rower',null,null,'yards',true,'Quantity unknown');
select public.save_gym_resource(null,'equipment','ski_erg','QA SkiErg',null,null,'yards',true,null);
insert into quality_ids values('turf',public.save_gym_resource(null,'facility','turf','QA Turf',null,25,'yards',true,null));
-- The published station workout includes a medicine-ball throw.
select public.save_gym_resource(null,'facility','open_training_area','QA Throwing Area',null,15,'meters',true,null);
select pg_temp.assert_true((select count(*)=1 and bool_and(quantity is null) from public.organization_equipment where equipment_type='rower'),'Inventory update duplicated a historical ID or invented quantity');
select pg_temp.assert_true((select usable_length=25 and length_unit='yards' from public.organization_facilities where id=(select id from quality_ids where kind='turf')),'Turf length was lost');


reset role;
insert into public.bookings(id,organization_id,coach_user_id,client_user_id,starts_at,ends_at,timezone,booked_by)
values ('bc400000-0000-4000-8000-000000000001','bb200000-0000-4000-8000-000000000001',
  'bb100000-0000-4000-8000-000000000002','bb100000-0000-4000-8000-000000000003',
  ((current_date+14)+time '10:00') at time zone 'America/Denver',
  ((current_date+14)+time '11:00') at time zone 'America/Denver','America/Denver','bb100000-0000-4000-8000-000000000002');
set local role authenticated;
select set_config('request.jwt.claim.sub','bb100000-0000-4000-8000-000000000002',true);
do $$ declare client uuid; intake uuid; goblet uuid; set_id uuid; n integer; actual integer; recorded timestamptz; replay uuid; g constant uuid:='bb200000-0000-4000-8000-000000000001'; p uuid; j jsonb; row_data jsonb; w uuid; batch uuid; task jsonb;
begin
 client:='bb100000-0000-4000-8000-000000000003';
 intake:=public.upsert_client_intake(client,jsonb_build_object('birthYear',1991,'trainingFrequencyGoal',3,'primaryGoal','strength','trainingYears',4,
   'experienceLevel','intermediate','recentConsistency','building','sessionDurationMinutes',45,
   'sleepQuality',3,'stressLevel',3,'recoveryPerception',3,'sorenessFatigue',3,'constraintTags','[]'::jsonb,'customFields','{"intakeContext":{"age":35}}'::jsonb));
 perform public.confirm_intake_generation_safety(intake);
 j:=public.generate_catalog_workout(g,client,'{"type":"strength","focus":"legs","duration":45,"sections":["warmup","strength","accessory","mobility"]}',
   'cc100000-0000-4000-8000-000000000001');
 p:=(j->>'prescriptionId')::uuid;
 if (select engine_version from public.generated_prescriptions where id=p)<>'prescription-v0.4-catalog' then raise exception 'Wrong engine'; end if;
 if (public.generate_catalog_workout(g,client,'{"type":"strength","focus":"legs","duration":45,"sections":["warmup","strength","accessory","mobility"]}',
   'cc100000-0000-4000-8000-000000000001')->>'prescriptionId')<>p::text then raise exception 'Request key did not reuse draft'; end if;
 select id into strict goblet from public.exercise_library where slug='goblet-squat' and organization_id is null;
 select jsonb_agg(case when x->>'section'='strength' and idx=(select min(idx2)
      from jsonb_array_elements(original_recommendation) with ordinality t(x2,idx2) where x2->>'section'='strength')
    then x||jsonb_build_object('libraryExerciseId',goblet,'sets',3,'reps',8,'load',40,'loadUnit','lb','protocol',
      x->'protocol'||jsonb_build_object('perSide',false))
    else x||jsonb_build_object('bandResistance','Coach selected') end order by idx) into row_data
 from public.generated_prescriptions cross join lateral jsonb_array_elements(original_recommendation) with ordinality t(x,idx)
 where id=p and (x->>'libraryExerciseId'<>goblet::text or idx=(select min(idx2)
      from jsonb_array_elements(original_recommendation) with ordinality t(x2,idx2) where x2->>'section'='strength'));
 w:=public.commit_coach_workout(p,g,client,'Catalog QA',null,current_date,45::smallint,row_data,0,true);
 insert into quality_ids values('workout',w);
 for n in 1..3 loop
   select s.id into strict set_id from public.workout_sets s join public.workout_exercises e on e.id=s.workout_exercise_id
     where e.workout_assignment_id=w and e.library_exercise_id=goblet and s.set_number=n;
   replay:=gen_random_uuid();
   perform public.record_quality_workout_set(w,set_id,'complete',
     jsonb_build_object('reps',8,'load',40,'loadUnit','lb','coachEditRequest',replay,'expectedRecordedAt',null));
   perform public.record_quality_workout_set(w,set_id,'complete',
     jsonb_build_object('reps',8,'load',40,'loadUnit','lb','coachEditRequest',replay,'expectedRecordedAt',null));
   if n<>3 then continue; end if;
   select completed_at into strict recorded from public.workout_sets where id=set_id;
   perform public.record_quality_workout_set(w,set_id,'modified',
     jsonb_build_object('reps',6,'load',40,'loadUnit','lb','coachEditRequest',gen_random_uuid(),'expectedRecordedAt',recorded));
   begin
     perform public.record_quality_workout_set(w,set_id,'modified',
       jsonb_build_object('reps',4,'load',40,'loadUnit','lb','coachEditRequest',gen_random_uuid(),'expectedRecordedAt',recorded));
     raise exception 'Stale set edit was accepted';
   exception when sqlstate 'P4201' then null;
   end;
   select actual_reps into strict actual from public.workout_sets where id=set_id;
   if actual<>6 then raise exception 'Six-rep edit was lost'; end if;
 end loop;
 perform public.finish_coach_workout_now(w,null,null,42,null);
 perform public.finish_coach_workout_now(w,null,null,42,null);
 if exists(select 1 from public.client_workout_summaries where workout_assignment_id=w) then raise exception 'Summary published before send'; end if;
 perform public.publish_coach_workout_summary(w);
 perform public.publish_coach_workout_summary(w);
 begin
   perform public.generate_catalog_workout(g,'bb100000-0000-4000-8000-000000000004');
   raise exception 'Generation accepted a missing intake';
 exception when sqlstate 'P4101' then null;
 end;
 j:=public.generate_catalog_workout(g,client,target_booking=>'bc400000-0000-4000-8000-000000000001');
 if not exists(select 1 from public.generated_prescriptions where id=(j->>'prescriptionId')::uuid
   and engine_version='prescription-v0.4-catalog' and estimated_duration_minutes=60
   and generation_context->>'preparationReady'='true') then raise exception 'Booked draft was not ready'; end if;
 batch:=public.start_workout_plan_batch(g,client,array[current_date+15],time '09:00',45::smallint);
 task:=public.claim_workout_plan_date(batch);
 j:=public.generate_catalog_workout(g,client,plan_date=>(task->>'date')::date,
   plan_time=>(task->>'time')::time,plan_duration=>(task->>'durationMinutes')::smallint);
 perform public.finish_workout_plan_date(batch,(task->>'leaseId')::uuid,(j->>'prescriptionId')::uuid,null,null);
 if not exists(select 1 from public.workout_plan_dates where batch_id=batch and status='saved') then
   raise exception 'Batch input was not safely persisted through the catalog generator';
 end if;
 for n in 1..8 loop
   perform public.generate_catalog_workout(g,client,jsonb_build_object('type','cardio','focus',null,
     'duration',case when n%2=0 then 45 else 60 end,'sections',jsonb_build_array('warmup','core','conditioning','mobility')),
     gen_random_uuid());
 end loop;
end $$;
select set_config('request.jwt.claim.sub','bb100000-0000-4000-8000-000000000003',true);
select pg_temp.assert_true((select count(*)=1 and min(weight_lifted_lb)=880 and min(sets_logged)=3 and min(duration_minutes)=42 and min(score) between 0 and 100 from public.client_workout_summaries),'Published summary was missing or duplicated');
select pg_temp.assert_true((select count(*)=0 from public.workout_session_reports),'Coach report leaked to client');
select pg_temp.assert_true((select count(*)=0 from public.workout_assignments),'Coach assignment leaked to client');
select pg_temp.assert_true(not exists(select 1 from jsonb_array_elements(
  public.get_six_week_report_context('bb200000-0000-4000-8000-000000000001','bb100000-0000-4000-8000-000000000003',current_date)->'reports'
  ) r where r->>'id'=(select id::text from quality_ids where kind='workout')),'Coach history leaked through the six-week RPC');
-- Exercise the cleanup ownership predicate inside the isolated QA transaction.
reset role;
do $$
declare source public.generated_prescriptions%rowtype; archived jsonb; count_deleted integer; report_before jsonb;
  machine constant uuid:='cd100000-0000-4000-8000-000000000001';
  authored constant uuid:='cd100000-0000-4000-8000-000000000002';
begin
 select p.* into strict source from public.generated_prescriptions p
 where p.workout_assignment_id=(select id from quality_ids where kind='workout');
 select source_snapshot into strict report_before from public.workout_session_reports where workout_assignment_id=source.workout_assignment_id;
 archived:=jsonb_build_object('coachDraft',jsonb_build_object('exercises',source.final_prescription,'title','Legacy coach plan'),
   'draftSavedAt',now());
 insert into public.generated_prescriptions(id,organization_id,coach_user_id,client_user_id,intake_id,state_id,
   engine_version,title,objective,estimated_duration_minutes,volume_intent,rationale,original_recommendation,final_prescription,generation_context)
 select candidate.id,source.organization_id,source.coach_user_id,source.client_user_id,source.intake_id,source.state_id,
   'prescription-v0.4-openai','Legacy test draft',source.objective,45,source.volume_intent,source.rationale,
   source.original_recommendation,source.final_prescription,candidate.context
 from (values (machine,'{}'::jsonb),(authored,archived)) as candidate(id,context);

 delete from public.generated_prescriptions p
 where p.id in (machine,authored) and p.status in ('draft','discarded') and p.engine_version<>'prescription-v0.4-catalog'
   and p.workout_assignment_id is null and p.approved_at is null and not p.coach_modified
   and not(p.generation_context ?| array['coachDraft','draftSavedAt','preparedBookingId','plannedDate','plannedTime','previousSlot'])
   and not exists(select 1 from public.workout_assignments w where w.source_prescription_id=p.id)
   and not exists(select 1 from public.workout_plan_dates d where d.prescription_id=p.id);
 get diagnostics count_deleted=row_count;
 if count_deleted<>1 or not exists(select 1 from public.generated_prescriptions where id=authored and generation_context=archived)
   or not exists(select 1 from public.workout_session_reports where workout_assignment_id=source.workout_assignment_id and source_snapshot=report_before) then
     raise exception 'Cleanup did not preserve the authored draft and finalized snapshot';
 end if;
end $$;
-- An approved source may influence the catalog ranking only for its gym.
-- Even a mapped exercise cannot unlock a source whose gear or turf is absent.
insert into private.approved_workout_buckets (
 organization_id,workout_code,workout_bucket,title,source_file,source_page,source_sha256,
 minutes_max,equipment_requirements,minimum_turf_meters,program,catalog_candidates,is_enabled
) values
 ('bb200000-0000-4000-8000-000000000001','TST-001','core','QA approved core','fixture.pdf',1,repeat('a',64),
  18,'{}',null,'{}','{"core":["dead-bug"]}',true),
 ('bb200000-0000-4000-8000-000000000001','TST-002','conditioning','QA long turf','fixture.pdf',1,repeat('a',64),
  20,'{turf}',22.86,'{}','{"conditioning":["turf-shuttle"]}',true),
 ('bb200000-0000-4000-8000-000000000001','TST-003','core','QA missing cable','fixture.pdf',1,repeat('a',64),
  18,'{cable_machine}',null,'{}','{"core":["front-plank"]}',true),
 ('bb200000-0000-4000-8000-000000000002','TST-004','core','QA another gym','fixture.pdf',1,repeat('a',64),
  18,'{}',null,'{}','{"core":["front-plank"]}',true),
 ('bb200000-0000-4000-8000-000000000001','TST-005','core','QA pending source','fixture.pdf',1,repeat('a',64),
  18,'{}',null,'{}','{"core":["front-plank"]}',false);
update public.organization_facilities set usable_length=7.62,length_unit='meters'
where organization_id='bb200000-0000-4000-8000-000000000001' and feature_type='turf';
select pg_temp.assert_true(
 private.approved_workout_bucket_sources('bb200000-0000-4000-8000-000000000001',
  (select id from public.client_intakes where client_user_id='bb100000-0000-4000-8000-000000000003' order by version desc limit 1),
  array['core','conditioning'],null,'cardio',45,7.62,gen_random_uuid())='{"core":{"dead-bug":"TST-001"}}'::jsonb,
 'An unapproved, unavailable, cross-gym or long-lane source influenced catalog selection');
set local role authenticated;
select set_config('request.jwt.claim.sub','bb100000-0000-4000-8000-000000000002',true);
do $$ declare draft uuid;
begin
 begin
  perform count(*) from private.approved_workout_buckets;
  raise exception 'Raw PDF programming was visible to the client API role';
 exception when insufficient_privilege then null;
 end;
 draft:=(public.generate_catalog_workout(
  'bb200000-0000-4000-8000-000000000001','bb100000-0000-4000-8000-000000000003',
  '{"type":"strength","focus":"full_body","duration":45,"sections":["warmup","strength","accessory","core","mobility"]}',
  gen_random_uuid())->>'prescriptionId')::uuid;
 if not exists(select 1 from public.generated_prescriptions p where p.id=draft and p.generation_context->'approvedWorkoutSources' ? 'TST-001') then
  raise exception 'A compatible approved PDF exercise was missing its source';
 end if;
end $$;
rollback;
