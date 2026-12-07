alter table public.organization_memberships
  add column beta_client_number integer,
  add column beta_client_expires_at timestamptz,
  add constraint beta_client_configuration check (
    (beta_client_number is null and beta_client_expires_at is null)
    or (role = 'coach' and beta_client_number is not null and beta_client_number > 0
      and beta_client_expires_at is not null and client_access_status is not null)
  ),
  add constraint beta_client_number_per_gym unique (organization_id, beta_client_number);

revoke insert (beta_client_number, beta_client_expires_at),
  update (beta_client_number, beta_client_expires_at)
  on public.organization_memberships from public, anon, authenticated;

create or replace view public.organization_member_roles with (security_invoker = true) as
select m.id, m.organization_id, m.user_id, access.role, access.status,
  case when access.role = m.role then m.invitation_id else null end as invitation_id,
  m.created_at, m.updated_at,
  (m.is_primary_owner and access.role = 'owner') as is_primary_owner,
  m.client_access_status,
  case when access.role = 'client' then m.beta_client_number end as beta_client_number
from public.organization_memberships m
cross join lateral (
  select m.role, m.status
  union all
  select 'client'::public.organization_role,
    case when m.beta_client_expires_at <= now() or (m.beta_client_number is not null and m.status <> 'active')
      then 'inactive'::public.membership_status else m.client_access_status end
  where m.role = 'coach' and m.client_access_status is not null
) access;

create function public.get_my_authorized_views()
returns table(id uuid, user_id uuid, organization_id uuid, organization_name text,
  role public.organization_role, status public.membership_status, beta_client_number integer)
language sql stable security invoker set search_path = '' as $$
  select access.*, membership.beta_client_number
  from public.get_my_authorized_memberships() access
  join public.organization_memberships membership on membership.id = access.id
    and membership.user_id = (select auth.uid());
$$;
revoke all on function public.get_my_authorized_views() from public, anon;
grant execute on function public.get_my_authorized_views() to authenticated;

create or replace function private.create_my_client_access(target_organization_id uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare target public.organization_memberships%rowtype;
begin
  if auth.uid() is null then raise exception 'Sign in required' using errcode='42501'; end if;
  select m.* into target from public.organization_memberships m
  join public.organizations o on o.id=m.organization_id and o.status='active'
  join public.profiles p on p.id=m.user_id and p.account_status='active'
  where m.user_id=auth.uid() and m.organization_id=target_organization_id
    and m.role='coach' and m.status='active' for update of m;
  if not found then raise exception 'Active Coach access to this gym required' using errcode='42501'; end if;
  if target.beta_client_number is not null and (target.beta_client_expires_at <= now()
      or target.client_access_status <> 'active') then
    raise exception 'Test Client access has ended' using errcode='42501';
  end if;
  update public.organization_memberships set client_access_status='active'
    where id=target.id and client_access_status is distinct from 'active'::public.membership_status;
  return target.id;
end;
$$;
