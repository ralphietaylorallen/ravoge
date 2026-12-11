create or replace function public.save_client_intake_v1(target_client_user_id uuid,intake_payload jsonb,baseline_payload jsonb,inbody_payload jsonb) returns uuid
language plpgsql security definer set search_path='' as $$
declare result uuid; org uuid; ctx jsonb; open_days integer; k text;
begin
 ctx:=intake_payload->'customFields'->'intakeContext';
 if ctx is not null then
  if ctx->>'version'<>'2' or intake_payload->>'primaryGoal' not in ('fat_loss','muscle_gain','body_recomposition','mobility') or coalesce(intake_payload->>'secondaryGoal','')<>''
   or jsonb_typeof(ctx->'age') is distinct from 'number' or (ctx->>'age')::numeric not between 18 and 110
   or jsonb_typeof(ctx->'recentWorkoutDays') is distinct from 'number' or (ctx->>'recentWorkoutDays')::numeric not between 0 and 7 then raise exception 'One goal and complete structured context required'; end if;
  foreach k in array array['currentWeightLb','sleepHours'] loop
   if ctx->k is not null and ctx->k<>'null'::jsonb and (jsonb_typeof(ctx->k)<>'number' or (ctx->>k)::numeric<0) then raise exception 'Invalid optional measurements'; end if;
  end loop;
  intake_payload:=jsonb_set(intake_payload,'{customFields,bodyCompositionGoals}',coalesce(intake_payload->'customFields'->'bodyCompositionGoals','{}')-
    case intake_payload->>'primaryGoal' when 'fat_loss' then array['skeletalMuscleMassKg'] when 'muscle_gain' then array['weightKg','bodyFatPercentage']
      when 'body_recomposition' then array['weightKg'] else array['weightKg','bodyFatPercentage','skeletalMuscleMassKg'] end);
 end if;
 result:=public.save_client_intake_before_spots(target_client_user_id,intake_payload,baseline_payload,inbody_payload);
 select organization_id into strict org from public.client_intakes where id=result;
 if ctx is not null then
  if ctx->>'noInjuryReport'='true' and exists(select 1 from public.client_injury_spots where organization_id=org and client_user_id=target_client_user_id and removed_at is null) then raise exception 'Saved injury history must be reviewed, not erased by no pain'; end if;
  select count(*) filter(where not is_closed) into open_days from public.organization_hours where organization_id=org;
  if exists(select 1 from public.organization_hours where organization_id=org) and (intake_payload->>'trainingFrequencyGoal')::integer>open_days then raise exception 'Training days exceed current gym availability'; end if;
 end if;
 update public.generated_prescriptions set generation_context=generation_context||jsonb_build_object('intakeReviewRequired',true)
 where organization_id=org and client_user_id=target_client_user_id and status='draft';
 return result;
end $$;
revoke all on function public.save_client_intake_v1(uuid,jsonb,jsonb,jsonb) from public,anon,authenticated;
grant execute on function public.save_client_intake_v1(uuid,jsonb,jsonb,jsonb) to authenticated;
