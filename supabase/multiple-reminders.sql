-- Run after reminder-lifecycle.sql, before deploying the updated smart-service.
-- Existing rows are retained. Duplicate enabled times must be resolved manually
-- if the unique index reports a conflict; this script does not remove data.
begin;

create unique index medication_schedules_device_time
  on public.medication_schedules (subscription_id, reminder_time) where enabled;

-- Find the next enabled daily time across this device's schedules. Skip spring
-- DST gaps and choose the first occurrence of repeated autumn wall times.
create function public.next_device_reminder(p_subscription_id uuid, p_after timestamptz)
returns timestamptz language sql stable set search_path = public as $$
  select min(first_time.value)
  from public.medication_schedules s
  cross join generate_series(0, 2) day_offset
  cross join lateral (select (p_after at time zone 'America/New_York')::date
    + day_offset + s.reminder_time as value) wall_time
  cross join lateral (select wall_time.value at time zone 'America/New_York' as value) utc_time
  cross join lateral (select case
    when (utc_time.value - interval '1 hour') at time zone 'America/New_York' = wall_time.value
      then utc_time.value - interval '1 hour'
    else utc_time.value end as value) first_time
  where s.subscription_id = p_subscription_id and s.enabled
    and first_time.value at time zone 'America/New_York' = wall_time.value
    and first_time.value > p_after;
$$;

create or replace function public.create_reminder_occurrence(p_schedule_id uuid, p_scheduled_for timestamptz)
returns table(id uuid, acknowledgement_token uuid)
language sql set search_path = public as $$
  insert into public.reminder_occurrences as r
    (schedule_id, scheduled_for, status, medication_phrase, expires_at)
  select s.id, p_scheduled_for, 'sending', s.medication_phrase,
    public.next_device_reminder(s.subscription_id, p_scheduled_for)
  from public.medication_schedules s where s.id = p_schedule_id and s.enabled
  on conflict (schedule_id, scheduled_for) do nothing
  returning r.id, r.acknowledgement_token;
$$;

create or replace function public.reminder_state(
  p_subscription_id uuid, p_action text, p_occurrence_id uuid default null
) returns jsonb language plpgsql set search_path = public as $$
declare
  reminder public.reminder_occurrences%rowtype;
begin
  if p_action not in ('load', 'start', 'complete') then
    raise exception 'Invalid reminder action';
  end if;
  -- Removed schedules still participate in ordering so removing a newer one
  -- cannot resurrect an older unfinished occurrence.
  select r.* into reminder
  from public.reminder_occurrences r
  join public.medication_schedules s on s.id = r.schedule_id
  where s.subscription_id = p_subscription_id and r.scheduled_for <= now()
  order by r.scheduled_for desc, r.id desc limit 1 for update of r;

  if not found or (p_action <> 'load' and reminder.id is distinct from p_occurrence_id) then
    return jsonb_build_object('reminder', null, 'inactive', true);
  end if;
  if reminder.completed_at is not null then
    return jsonb_build_object('reminder', null, 'inactive', p_action = 'start');
  end if;
  if not exists (select 1 from public.medication_schedules where id = reminder.schedule_id and enabled) then
    return jsonb_build_object('reminder', null, 'inactive', true);
  end if;
  if reminder.expires_at is null then
    return jsonb_build_object('reminder', null, 'inactive', true);
  end if;
  -- Newly added/edited schedules can shorten an existing occurrence's cutoff.
  reminder.expires_at := least(reminder.expires_at,
    public.next_device_reminder(p_subscription_id, reminder.scheduled_for));
  if reminder.expires_at is null or reminder.expires_at <= now() then
    return jsonb_build_object('reminder', null, 'inactive', true);
  end if;
  if p_action = 'start' then
    update public.reminder_occurrences set started_at = coalesce(started_at, now())
    where id = reminder.id returning started_at into reminder.started_at;
  elsif p_action = 'complete' then
    if reminder.started_at is null then
      return jsonb_build_object('reminder', null, 'inactive', true);
    end if;
    update public.reminder_occurrences set completed_at = now(),
      followup_status = case when followup_status = 'pending' then 'skipped' else followup_status end
    where id = reminder.id;
    return jsonb_build_object('reminder', null);
  end if;
  return jsonb_build_object('reminder', jsonb_build_object(
    'id', reminder.id, 'medication_phrase', reminder.medication_phrase,
    'scheduled_for', reminder.scheduled_for, 'expires_at', reminder.expires_at,
    'started_at', reminder.started_at));
end;
$$;

create or replace function public.claim_reminder_followup(p_occurrence_id uuid)
returns table(id uuid) language sql set search_path = public as $$
  update public.reminder_occurrences as r set followup_status = 'sending'
  from public.medication_schedules s
  where r.id = p_occurrence_id and s.id = r.schedule_id and s.enabled
    and r.status = 'accepted' and r.followup_status = 'pending'
    and r.completed_at is null and r.expires_at > now()
    and public.next_device_reminder(s.subscription_id, r.scheduled_for) > now()
    and coalesce(r.started_at, r.scheduled_for) + interval '10 minutes' <= now()
    and coalesce(r.started_at, r.scheduled_for) + interval '15 minutes' >= now()
    and not exists (
      select 1 from public.reminder_occurrences newer
      join public.medication_schedules ns on ns.id = newer.schedule_id
      where ns.subscription_id = s.subscription_id
        and newer.scheduled_for > r.scheduled_for and newer.scheduled_for <= now())
  returning r.id;
$$;

revoke all on function public.next_device_reminder(uuid, timestamptz) from public, anon, authenticated;
grant execute on function public.next_device_reminder(uuid, timestamptz) to service_role;
-- CREATE OR REPLACE preserves the existing service-only grants on other functions.
commit;
