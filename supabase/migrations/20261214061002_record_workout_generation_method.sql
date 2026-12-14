alter function public.complete_pound_prescription(uuid,text,jsonb,jsonb) rename to complete_pound_prescription_before_method;
revoke all on function public.complete_pound_prescription_before_method(uuid,text,jsonb,jsonb) from public,anon,authenticated;

create function public.complete_pound_prescription(
  target_prescription_id uuid, expected_snapshot text, proposed_workout jsonb, generation_details jsonb
) returns void language plpgsql security definer set search_path='' as $$
declare method text := generation_details->>'method';
begin
  perform public.complete_pound_prescription_before_method(target_prescription_id,expected_snapshot,proposed_workout,generation_details);
  if method in ('deterministic_program_v1','deterministic_reference_fallback') then
    update public.generated_prescriptions
    set generation_context=jsonb_set(generation_context,'{generationMethod}',to_jsonb(method))
    where id=target_prescription_id and coach_user_id=(select auth.uid());
  end if;
end $$;
revoke all on function public.complete_pound_prescription(uuid,text,jsonb,jsonb) from public,anon,authenticated;
grant execute on function public.complete_pound_prescription(uuid,text,jsonb,jsonb) to authenticated;
