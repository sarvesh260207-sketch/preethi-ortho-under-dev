-- Secure Gmail OAuth token storage and idempotent appointment email delivery.
create schema if not exists private;
revoke all on schema private from public, anon, authenticated;
create table if not exists private.gmail_oauth_tokens (
  singleton boolean primary key default true check (singleton),
  ciphertext text not null, iv text not null, auth_tag text not null,
  updated_at timestamptz not null default now()
);
alter table private.gmail_oauth_tokens enable row level security;
revoke all on private.gmail_oauth_tokens from public, anon, authenticated, service_role;
create table if not exists private.gmail_delivery_status (
  appointment_id uuid not null references public.appointments(id) on delete cascade,
  recipient_type text not null check (recipient_type in ('clinic','patient')),
  status text not null check (status in ('sending','sent','failed')),
  lock_until timestamptz, last_error text, updated_at timestamptz not null default now(),
  primary key (appointment_id, recipient_type)
);
alter table private.gmail_delivery_status enable row level security;
revoke all on private.gmail_delivery_status from public, anon, authenticated, service_role;

create or replace function public.gmail_store_refresh_token(p_ciphertext text,p_iv text,p_auth_tag text)
returns void language plpgsql security definer set search_path = ''
as $$
begin
  if coalesce(current_setting('request.jwt.claim.role', true), '') <> 'service_role' then raise exception 'Forbidden'; end if;
  if coalesce(p_ciphertext, '') = '' or coalesce(p_iv, '') = '' or coalesce(p_auth_tag, '') = '' then raise exception 'Invalid token payload'; end if;
  insert into private.gmail_oauth_tokens(singleton,ciphertext,iv,auth_tag,updated_at)
  values (true,p_ciphertext,p_iv,p_auth_tag,now())
  on conflict (singleton) do update set ciphertext=excluded.ciphertext,iv=excluded.iv,auth_tag=excluded.auth_tag,updated_at=now();
end;
$$;

create or replace function public.gmail_get_refresh_token()
returns table(ciphertext text,iv text,auth_tag text)
language plpgsql security definer set search_path = ''
as $$
begin
  if coalesce(current_setting('request.jwt.claim.role', true), '') <> 'service_role' then raise exception 'Forbidden'; end if;
  return query select t.ciphertext,t.iv,t.auth_tag from private.gmail_oauth_tokens t where t.singleton=true;
end;
$$;

create or replace function public.gmail_claim_delivery(p_appointment_id uuid,p_recipient_type text)
returns text language plpgsql security definer set search_path = ''
as $$
declare existing_status text; claimed boolean := false;
begin
  if coalesce(current_setting('request.jwt.claim.role', true), '') <> 'service_role' then raise exception 'Forbidden'; end if;
  if p_recipient_type not in ('clinic','patient') then raise exception 'Invalid recipient type'; end if;
  insert into private.gmail_delivery_status(appointment_id,recipient_type,status,lock_until,last_error,updated_at)
  values (p_appointment_id,p_recipient_type,'sending',now()+interval '5 minutes',null,now())
  on conflict (appointment_id,recipient_type) do update
    set status='sending',lock_until=now()+interval '5 minutes',last_error=null,updated_at=now()
    where private.gmail_delivery_status.status <> 'sent'
      and (private.gmail_delivery_status.status <> 'sending' or private.gmail_delivery_status.lock_until < now() or private.gmail_delivery_status.lock_until is null)
  returning true into claimed;
  if coalesce(claimed,false) then return 'claimed'; end if;
  select s.status into existing_status from private.gmail_delivery_status s
    where s.appointment_id=p_appointment_id and s.recipient_type=p_recipient_type;
  if existing_status='sent' then return 'sent'; end if;
  return 'busy';
end;
$$;

create or replace function public.gmail_finish_delivery(p_appointment_id uuid,p_recipient_type text,p_success boolean,p_error text default null)
returns void language plpgsql security definer set search_path = ''
as $$
begin
  if coalesce(current_setting('request.jwt.claim.role', true), '') <> 'service_role' then raise exception 'Forbidden'; end if;
  if p_recipient_type not in ('clinic','patient') then raise exception 'Invalid recipient type'; end if;
  update private.gmail_delivery_status
  set status=case when p_success then 'sent' else 'failed' end,
      lock_until=null,
      last_error=case when p_success then null else left(coalesce(p_error,'Email delivery failed'),300) end,
      updated_at=now()
  where appointment_id=p_appointment_id and recipient_type=p_recipient_type;
end;
$$;

revoke all on function public.gmail_store_refresh_token(text,text,text) from public,anon,authenticated;
revoke all on function public.gmail_get_refresh_token() from public,anon,authenticated;
revoke all on function public.gmail_claim_delivery(uuid,text) from public,anon,authenticated;
revoke all on function public.gmail_finish_delivery(uuid,text,boolean,text) from public,anon,authenticated;
grant execute on function public.gmail_store_refresh_token(text,text,text) to service_role;
grant execute on function public.gmail_get_refresh_token() to service_role;
grant execute on function public.gmail_claim_delivery(uuid,text) to service_role;
grant execute on function public.gmail_finish_delivery(uuid,text,boolean,text) to service_role;
