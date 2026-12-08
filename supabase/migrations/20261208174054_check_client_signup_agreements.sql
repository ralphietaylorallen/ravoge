create function private.has_current_client_signup_agreements()
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from private.client_signup_agreement_receipts receipt
    where receipt.user_id = (select auth.uid())
      and receipt.version = (
        select release.version from private.client_signup_agreement_releases release
        where release.active_from <= now()
        order by release.active_from desc, release.version desc limit 1
      )
  );
$$;

create function public.has_current_client_signup_agreements()
returns boolean language sql stable security invoker set search_path = '' as $$
  select private.has_current_client_signup_agreements();
$$;

revoke all on function private.has_current_client_signup_agreements(),
  public.has_current_client_signup_agreements() from public, anon, authenticated;
grant execute on function private.has_current_client_signup_agreements(),
  public.has_current_client_signup_agreements() to authenticated;
