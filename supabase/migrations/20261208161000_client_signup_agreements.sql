create table private.client_signup_agreement_releases (
  version text primary key,
  active_from timestamptz not null default clock_timestamp(),
  enforce_from timestamptz not null default clock_timestamp()
);

insert into private.client_signup_agreement_releases (version) values ('2026-12-08-v1');

create table private.client_signup_agreement_receipts (
  user_id uuid not null references auth.users(id) on delete cascade,
  version text not null references private.client_signup_agreement_releases(version),
  accepted_at timestamptz not null default clock_timestamp(),
  accepted_waiver boolean not null check (accepted_waiver),
  accepted_privacy boolean not null check (accepted_privacy),
  primary key (user_id, version)
);

alter table private.client_signup_agreement_releases enable row level security;
alter table private.client_signup_agreement_receipts enable row level security;
revoke all on private.client_signup_agreement_releases, private.client_signup_agreement_receipts
  from public, anon, authenticated;

create function private.record_client_signup_agreements(
  target_user_id uuid, agreement_version text, waiver boolean, privacy boolean
) returns void language plpgsql security definer set search_path = '' as $$
declare
  current_version text;
begin
  select version into strict current_version from private.client_signup_agreement_releases
    where active_from <= clock_timestamp() order by active_from desc, version desc limit 1;
  if agreement_version is distinct from current_version or waiver is distinct from true or privacy is distinct from true then
    raise exception 'Read and accept both current client agreements.' using errcode = '22023';
  end if;
  insert into private.client_signup_agreement_receipts (user_id, version, accepted_waiver, accepted_privacy)
    values (target_user_id, current_version, true, true) on conflict (user_id, version) do nothing;
end;
$$;

-- Store the affirmative submission in the account-creation transaction.
-- Changes to mutable Auth metadata after signup cannot change the receipt.
create function private.capture_client_signup_agreements()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  submitted jsonb := new.raw_user_meta_data->'ravoge_client_agreements';
begin
  if submitted is not null then
    perform private.record_client_signup_agreements(
      new.id, submitted->>'version', submitted->'waiver' = 'true'::jsonb,
      submitted->'privacy' = 'true'::jsonb
    );
  end if;
  return new;
end;
$$;

create trigger capture_client_signup_agreements after insert on auth.users
for each row execute function private.capture_client_signup_agreements();

-- A direct Auth signup that omits consent still cannot initialize a new Client
-- identity through the authenticated onboarding or invitation RPC.
create function private.require_client_signup_agreements()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  first_release timestamptz;
  current_version text;
begin
  if new.account_type is distinct from 'client'::public.organization_role
    or old.account_type = 'client' or (select auth.uid()) is distinct from new.id then
    return new;
  end if;
  -- Production can stage receipt storage before the matching signup form is live.
  select min(enforce_from) into first_release from private.client_signup_agreement_releases;
  if not exists (select 1 from auth.users u where u.id = new.id and u.created_at >= first_release) then
    return new;
  end if;
  select version into strict current_version from private.client_signup_agreement_releases
    where active_from <= clock_timestamp() order by active_from desc, version desc limit 1;
  if not exists (select 1 from private.client_signup_agreement_receipts r
    where r.user_id = new.id and r.version = current_version) then
    raise exception 'Read and accept both current client agreements.' using errcode = 'RV001';
  end if;
  return new;
end;
$$;

create trigger require_client_signup_agreements before update of account_type on public.profiles
for each row execute function private.require_client_signup_agreements();

-- Recovery for an authenticated account that has not yet set up a Client identity.
create function public.accept_client_signup_agreements(agreement_version text, waiver boolean, privacy boolean)
returns void language plpgsql security invoker set search_path = '' as $$
begin
  perform private.accept_own_client_signup_agreements(agreement_version, waiver, privacy);
end;
$$;

create function private.accept_own_client_signup_agreements(agreement_version text, waiver boolean, privacy boolean)
returns void language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := (select auth.uid());
begin
  if actor is null then raise exception 'Authentication required.' using errcode = '42501'; end if;
  perform private.record_client_signup_agreements(actor, agreement_version, waiver, privacy);
end;
$$;

revoke all on function private.record_client_signup_agreements(uuid,text,boolean,boolean),
  private.capture_client_signup_agreements(), private.require_client_signup_agreements(),
  private.accept_own_client_signup_agreements(text,boolean,boolean),
  public.accept_client_signup_agreements(text,boolean,boolean) from public, anon, authenticated;
grant execute on function public.accept_client_signup_agreements(text,boolean,boolean),
  private.accept_own_client_signup_agreements(text,boolean,boolean) to authenticated;
