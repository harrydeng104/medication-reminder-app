-- Run in the Supabase SQL editor before deploying the updated smart-service.
begin;

create table public.box_openings (
  id uuid primary key,
  opened_at timestamptz not null
);

create index box_openings_time on public.box_openings (opened_at desc, id desc);
alter table public.box_openings enable row level security;
revoke all on public.box_openings from public, anon, authenticated;
grant select, insert on public.box_openings to service_role;

commit;
