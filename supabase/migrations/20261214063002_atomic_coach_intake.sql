alter table public.client_intakes add column coach_submission_id uuid;
create unique index client_intakes_coach_submission
  on public.client_intakes(organization_id, client_user_id, completed_by, coach_submission_id)
  where coach_submission_id is not null;

create function public.save_coach_intake(
  target_organization_id uuid, target_client_user_id uuid, submission_id uuid,
  intake_payload jsonb, baseline_payload jsonb, inbody_payload jsonb, review_restrictions boolean
) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  actor uuid := (select auth.uid());
  saved public.client_intakes%rowtype;
  new_intake_id uuid;
begin
  if actor is null or submission_id is null
    or not private.has_active_role(target_organization_id, array['coach']::public.organization_role[])
    or not private.can_manage_client_domain(target_organization_id, target_client_user_id) then
    raise exception 'Assigned Coach required' using errcode='42501';
  end if;

  -- The injury review and existing intake writer use the same client lock.
  perform pg_advisory_xact_lock(hashtextextended(target_organization_id::text||target_client_user_id::text,0));
  select * into saved from public.client_intakes
  where organization_id=target_organization_id and client_user_id=target_client_user_id
    and completed_by=actor and coach_submission_id=submission_id;
  if saved.id is null then
    new_intake_id := public.save_client_intake_v1(target_client_user_id,intake_payload,baseline_payload,inbody_payload);
    update public.client_intakes i set coach_submission_id=submission_id
    where i.id=new_intake_id
      and i.organization_id=target_organization_id and i.client_user_id=target_client_user_id and i.completed_by=actor
    returning i.* into saved;
    if saved.id is null then raise exception 'Active gym or assigned Coach changed' using errcode='42501'; end if;
    if review_restrictions is true then perform public.confirm_intake_generation_safety(saved.id); end if;
  end if;
  return jsonb_build_object('intakeId',saved.id,'version',saved.version);
end $$;

revoke all on function public.save_coach_intake(uuid,uuid,uuid,jsonb,jsonb,jsonb,boolean) from public,anon,authenticated;
grant execute on function public.save_coach_intake(uuid,uuid,uuid,jsonb,jsonb,jsonb,boolean) to authenticated;
