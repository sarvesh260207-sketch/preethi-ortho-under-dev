-- Preserve unknown Gmail send outcomes so they are not automatically resent.
alter table private.gmail_delivery_status drop constraint if exists gmail_delivery_status_status_check;
alter table private.gmail_delivery_status add constraint gmail_delivery_status_status_check
  check (status in ('sending','sent','failed','unknown'));

create or replace function public.gmail_claim_delivery(p_appointment_id uuid,p_recipient_type text)
returns text language plpgsql security definer set search_path = ''
as $$
declare existing_status text; claimed boolean := false;
begin
  if coalesce(auth.jwt() ->> 'role', '') <> 'service_role' then raise exception 'Forbidden'; end if;
  if p_recipient_type not in ('clinic','patient') then raise exception 'Invalid recipient type'; end if;
  insert into private.gmail_delivery_status(appointment_id,recipient_type,status,lock_until,last_error,updated_at)
  values (p_appointment_id,p_recipient_type,'sending',now()+interval '5 minutes',null,now())
  on conflict (appointment_id,recipient_type) do update
    set status='sending',lock_until=now()+interval '5 minutes',last_error=null,updated_at=now()
    where private.gmail_delivery_status.status='failed'
       or (private.gmail_delivery_status.status='sending' and
           (private.gmail_delivery_status.lock_until < now() or private.gmail_delivery_status.lock_until is null))
  returning true into claimed;
  if coalesce(claimed,false) then return 'claimed'; end if;
  select s.status into existing_status from private.gmail_delivery_status s
    where s.appointment_id=p_appointment_id and s.recipient_type=p_recipient_type;
  if existing_status='sent' then return 'sent'; end if;
  return 'busy';
end;
$$;

drop function if exists public.gmail_finish_delivery(uuid,text,boolean,text);
create or replace function public.gmail_finish_delivery(
  p_appointment_id uuid,p_recipient_type text,p_outcome text,p_error text default null
) returns void language plpgsql security definer set search_path = ''
as $$
begin
  if coalesce(auth.jwt() ->> 'role', '') <> 'service_role' then raise exception 'Forbidden'; end if;
  if p_recipient_type not in ('clinic','patient') then raise exception 'Invalid recipient type'; end if;
  if p_outcome not in ('sent','failed','unknown') then raise exception 'Invalid delivery outcome'; end if;
  update private.gmail_delivery_status
  set status=p_outcome,
      lock_until=null,
      last_error=case when p_outcome='sent' then null else left(coalesce(p_error,'Email delivery failed'),300) end,
      updated_at=now()
  where appointment_id=p_appointment_id and recipient_type=p_recipient_type;
end;
$$;
revoke all on function public.gmail_finish_delivery(uuid,text,text,text) from public,anon,authenticated;
grant execute on function public.gmail_finish_delivery(uuid,text,text,text) to service_role;
