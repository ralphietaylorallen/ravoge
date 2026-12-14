-- Score the facts archived for this workout. Keep existing report snapshots and score any new completed workout.
create function private.workout_completion_score_v4(facts jsonb) returns jsonb
language sql immutable set search_path='' as $$
  with working_sets as (
    select s.value as result, e.value->'prescription_details' as protocol
    from jsonb_array_elements(facts->'exercises') as e
    cross join lateral jsonb_array_elements(e.value->'workout_sets') as s
    where coalesce(e.value->'prescription_details'->>'block','strength') not in ('warmup','preparation','cooldown')
      and coalesce((s.value->>'coach_added')::boolean,false)=false
  ), evaluated as (
    select result->>'completed_at' is not null as recorded,
      coalesce(result->>'client_result',result->>'execution_result',
        case when result->>'outcome_status'='completed' then 'complete' end) as outcome,
      case protocol->>'measurement'
        when 'time' then (result->>'actual_work_seconds')::numeric >= coalesce((protocol->>'workSeconds')::numeric, 1)
        when 'distance' then (result->>'actual_distance')::numeric >= (protocol->>'distance')::numeric
        else (result->>'actual_reps')::numeric >= (result->>'prescribed_reps')::numeric
      end is true as met_target
    from working_sets
  ), counts as (
    select count(*) as eligible, count(*) filter(where recorded) as recorded,
      count(*) filter(where recorded and outcome in ('complete','exceeded') and met_target) as complete,
      count(*) filter(where recorded and (outcome in ('modified','failed') or
        (outcome in ('complete','exceeded') and not met_target))) as modified,
      count(*) filter(where recorded and outcome in ('missed','not_completed')) as missed
    from evaluated
  ), scored as (
    select *, case when eligible=0 or complete=0 then 0 when complete=eligible then 96
      else least(95,round(72 + 24.0*complete/eligible)::integer) end as score
    from counts
  )
  select jsonb_build_object('version','workout-completion-v4','status',case when score is null then 'pending' else 'scored' end,
    'value',score,'maximum',96,
    'reason',case when eligible=0 then 'No working sets were prescribed.'
      when recorded=0 then 'No working sets were recorded.'
      when complete=0 then 'No working sets met the prescribed target.'
      else 'Based on planned working sets completed as prescribed. Full completion earns 96.' end,
    'components',jsonb_build_object(
      'completion',jsonb_build_object('weight',1,'value',score,'eligibleSets',eligible,
        'recordedSets',recorded,'complete',complete,'modified',modified,'missed',missed,
        'unclassifiedSets',recorded-complete-modified-missed),
      'effort',jsonb_build_object('weight',0,'value',null,'coveredSets',0,'eligibleSets',0),
      'performance',jsonb_build_object('weight',0,'value',null,'previousReportIds','[]'::jsonb,'coverage','Completion only')),
    'sourceInputs','[]'::jsonb)
  from scored;
$$;
revoke all on function private.workout_completion_score_v4(jsonb) from public,anon,authenticated;

create or replace function private.capture_session_report(target_id uuid) returns void
language plpgsql security definer set search_path='' as $$
declare w public.workout_assignments%rowtype; facts jsonb; previous_ids jsonb;
begin
 select * into strict w from public.workout_assignments where id=target_id;
 if w.status<>'completed' then return; end if;
 if exists(select 1 from public.workout_session_reports where workout_assignment_id=w.id) then return; end if;
 select coalesce(jsonb_agg(q.workout_assignment_id),'[]') into previous_ids from (
  select r.workout_assignment_id from public.workout_session_reports r
  where r.organization_id=w.organization_id and r.client_user_id=w.client_user_id
   and r.workout_assignment_id<>w.id and coalesce(r.completed_at,r.workout_date::timestamp at time zone 'UTC')<coalesce(w.completed_at,w.scheduled_date::timestamp at time zone 'UTC')
  order by r.completed_at desc nulls last,r.workout_date desc,r.workout_assignment_id limit 12
 ) q;
 select jsonb_build_object('workout',to_jsonb(w),'timezone',o.timezone,'gymName',o.name,
  'clientName',coalesce(nullif(c.preferred_name,''),c.full_name),'coachName',p.full_name,'previous_report_ids',previous_ids,
  'exercises',coalesce((select jsonb_agg(to_jsonb(e)||jsonb_build_object(
    'exercise_library',(select jsonb_build_object('id',l.id,'name',l.name,'equipment_requirements',l.equipment_requirements,'measurement',l.measurement,'laterality',l.laterality)
      from public.exercise_library l where l.id=e.library_exercise_id and (l.organization_id is null or l.organization_id=w.organization_id)),
    'workout_sets',coalesce((select jsonb_agg(to_jsonb(s) order by s.set_number,s.id) from public.workout_sets s where s.workout_exercise_id=e.id),'[]')) order by e.sort_order,e.id)
    from public.workout_exercises e where e.workout_assignment_id=w.id),'[]')) into facts
 from public.organizations o join public.profiles c on c.id=w.client_user_id left join public.profiles p on p.id=w.coach_user_id where o.id=w.organization_id;
 insert into public.workout_session_reports(workout_assignment_id,organization_id,client_user_id,workout_date,completed_at,source_snapshot,score_snapshot,score_version)
 values(w.id,w.organization_id,w.client_user_id,w.scheduled_date,w.completed_at,facts,private.workout_completion_score_v4(facts),'workout-completion-v4')
 on conflict(workout_assignment_id) do nothing;
end $$;
revoke all on function private.capture_session_report(uuid) from public,anon,authenticated;

create or replace function public.manage_quality_workout(target_workout_id uuid,intent text,difficulty integer,feedback text) returns void
language plpgsql security definer set search_path='' as $$
declare w public.workout_assignments%rowtype;
begin
 if (select auth.uid()) is null then raise exception 'Authentication required'; end if;
 select * into strict w from public.workout_assignments where id=target_workout_id for update;
 if not(w.client_user_id=(select auth.uid()) and private.has_active_role(w.organization_id,array['client']::public.organization_role[]))
   and not(private.has_active_role(w.organization_id,array['owner','coach']::public.organization_role[]) and private.can_manage_workout(w.id)) then raise exception 'Workout access denied'; end if;
 if w.status='completed' and intent='finish' then
   perform private.capture_session_report(w.id);
   return;
 end if;
 if w.status not in ('assigned','in_progress') or intent is null or intent not in ('start','finish') then raise exception 'Workout is closed or action invalid'; end if;
 if intent='finish' then
   if (difficulty is not null and difficulty not between 1 and 5) or char_length(coalesce(feedback,''))>2000 then raise exception 'Record short difficulty and feedback'; end if;

 end if;
 update public.workout_assignments set status=case when intent='finish' then 'completed'::public.workout_status else 'in_progress'::public.workout_status end,
   execution_started_at=coalesce(execution_started_at,now()),completed_at=case when intent='finish' then now() else null end,
   client_difficulty=case when intent='finish' then difficulty else client_difficulty end,client_feedback=case when intent='finish' then nullif(trim(feedback),'') else client_feedback end where id=w.id;
 if intent='finish' then perform private.capture_session_report(w.id); end if;
end $$;


-- Cancel the training assignment, preserving any set history and the separate booking.
create function public.cancel_active_coach_workout(target_workout_id uuid) returns void
language plpgsql security definer set search_path='' as $$
declare w public.workout_assignments%rowtype;
begin
 select * into w from public.workout_assignments where id=target_workout_id for update;
 if (select auth.uid()) is null or w.id is null
   or not private.has_active_role(w.organization_id,array['coach']::public.organization_role[])
   or not private.can_manage_workout(w.id) then
   raise exception 'Workout access denied' using errcode='42501';
 end if;
 if w.status='cancelled' then return; end if;
 if w.status<>'in_progress' then raise exception 'Workout is no longer in progress' using errcode='22023'; end if;
 update public.workout_assignments set status='cancelled' where id=w.id;
end $$;
revoke all on function public.cancel_active_coach_workout(uuid) from public,anon,authenticated;
grant execute on function public.cancel_active_coach_workout(uuid) to authenticated;

-- Match the assigned-coach read scope of the other My Day logs. Writes still belong to the client.
create policy assigned_coach_reads_sleep_scores on public.client_sleep_scores for select to authenticated
using ((select private.has_active_role(organization_id,array['coach']::public.organization_role[]))
   and (select private.can_read_client_domain(organization_id,client_user_id)));

-- Let the owner attest to a set of paired dumbbells once in gym inventory.
alter table public.organization_equipment drop constraint equipment_lb_pairs,
 add constraint equipment_lb_pairs check(not paired_sizes_confirmed or
   (equipment_type in ('plates','dumbbells') and cardinality(weight_sizes_lb) between 1 and 16 and weight_sizes_lb is not null
    and (quantity is null or quantity>=2*cardinality(weight_sizes_lb))));

create or replace function private.confirmed_loads(org uuid,requirements text[],semantics text) returns numeric[]
language plpgsql stable security definer set search_path='' as $$
declare bars numeric[]; plates numeric[]; result numeric[];
begin
 if 'barbell'=any(requirements) then
   select array_agg(distinct n) into bars from public.organization_equipment e cross join lateral unnest(e.weight_sizes_lb) n where e.organization_id=org and e.is_available and e.equipment_type='barbell';
   select array_agg(distinct n order by n) into plates from public.organization_equipment e cross join lateral unnest(e.weight_sizes_lb) n where e.organization_id=org and e.is_available and e.equipment_type='plates' and e.paired_sizes_confirmed;
   if bars is null or cardinality(plates)>16 then return '{}'; end if;
   with recursive sums(pos,total) as (select 0,0::numeric union all select pos+1,total+added from sums
     cross join lateral(values(0::numeric),(2*plates[pos+1])) q(added) where pos<coalesce(cardinality(plates),0))
   select array_agg(distinct total+bar order by total+bar) into result from sums cross join unnest(bars) bar where pos=coalesce(cardinality(plates),0);
 else
   select array_agg(distinct n order by n) into result from public.organization_equipment e cross join lateral unnest(e.weight_sizes_lb) n
   where e.organization_id=org and e.is_available and e.equipment_type=any(requirements)
     and (e.min_weight_lb is null or n>=e.min_weight_lb) and (e.max_weight_lb is null or n<=e.max_weight_lb)
     -- Paired dumbbell work requires two implements of each selected size. A
     -- mixed-size inventory count does not prove matching pairs.
     and (semantics<>'each_hand' or (e.equipment_type='dumbbells' and e.paired_sizes_confirmed) or (e.weight_sizes_lb=array[n] and e.quantity>=2));
 end if;
 return coalesce(result,'{}');
end $$;

