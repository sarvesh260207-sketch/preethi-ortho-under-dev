create table if not exists public.clinic_service_booking_settings (
  service text primary key,
  opens_at time not null,
  closes_at time not null,
  updated_at timestamptz not null default now(),
  constraint clinic_service_hours_valid check (opens_at < closes_at)
);

alter table public.clinic_service_booking_settings enable row level security;

grant select on public.clinic_service_booking_settings to anon, authenticated;
grant insert, update, delete on public.clinic_service_booking_settings to authenticated;

drop policy if exists "Public can read clinic service booking settings" on public.clinic_service_booking_settings;
create policy "Public can read clinic service booking settings"
on public.clinic_service_booking_settings
for select to anon, authenticated
using (true);

drop policy if exists "Clinic owner can manage service booking settings" on public.clinic_service_booking_settings;
create policy "Clinic owner can manage service booking settings"
on public.clinic_service_booking_settings
for all to authenticated
using (lower(coalesce(auth.jwt()->>'email','')) = 'preethiod2026@gmail.com')
with check (lower(coalesce(auth.jwt()->>'email','')) = 'preethiod2026@gmail.com');
