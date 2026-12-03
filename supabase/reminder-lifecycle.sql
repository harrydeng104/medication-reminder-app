-- Run once before deploying the updated smart-service function.
-- Existing occurrences remain history; only new occurrences receive snapshots.
begin;

alter table public.reminder_occurrences
  add column started_at timestamptz,
  add column completed_at timestamptz,
  add column medication_phrase text,
  add column expires_at timestamptz;

-- Snapshot the configured phrase and the next daily Eastern occurrence.
create function public.create_reminder_occurrence(p_schedule_id uuid, p_scheduled_for timestamptz)
returns table(id uuid, acknowledgement_token uuid)
language sql set search_path = public as $$
  insert into public.reminder_occurrences as r
    (schedule_id, scheduled_for, status, medication_phrase, expires_at)
  select s.id, p_scheduled_for, 'sending', s.medication_phrase,
    case
      -- Match the scheduler: skip a nonexistent spring time, and use the first
      -- occurrence of a repeated autumn time.
      when candidate.value at time zone 'America/New_York' <> target.value
        then (target.value + interval '1 day') at time zone 'America/New_York'
      when (candidate.value - interval '1 hour') at time zone 'America/New_York' = target.value
        then candidate.value - interval '1 hour'
      else candidate.value
    end
  from public.medication_schedules s
  cross join lateral (select (p_scheduled_for at time zone 'America/New_York')::date + 1
    + s.reminder_time as value) target
  cross join lateral (select target.value at time zone 'America/New_York' as value) candidate
  where s.id = p_schedule_id and s.enabled
  on conflict (schedule_id, scheduled_for) do nothing
  returning r.id, r.acknowledgement_token;
$$;

-- Device authorization happens in the Edge Function. All changes lock the row.
create function public.reminder_state(
  p_subscription_id uuid, p_action text, p_occurrence_id uuid default null
) returns jsonb language plpgsql set search_path = public as $$
declare
  reminder public.reminder_occurrences%rowtype;
begin
  if p_action not in ('load', 'start', 'complete') then
    raise exception 'Invalid reminder action';
  end if;

  -- Select the latest occurrence before checking completion, so an older
  -- unfinished occurrence cannot reappear after a newer one is completed.
  select r.* into reminder
  from public.reminder_occurrences r
  join public.medication_schedules s on s.id = r.schedule_id
  where s.subscription_id = p_subscription_id and s.enabled
    and r.scheduled_for <= now()
  order by r.scheduled_for desc, r.id desc limit 1 for update of r;

  if not found or (p_action <> 'load' and reminder.id is distinct from p_occurrence_id) then
    return jsonb_build_object('reminder', null, 'inactive', true);
  end if;
  if reminder.completed_at is not null then
    return jsonb_build_object('reminder', null, 'inactive', p_action = 'start');
  end if;
  if reminder.expires_at is null or reminder.expires_at <= now() then
    return jsonb_build_object('reminder', null, 'inactive', true);
  end if;

  if p_action = 'start' then
    update public.reminder_occurrences
    set started_at = coalesce(started_at, now())
    where id = reminder.id returning * into reminder;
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
    'started_at', reminder.started_at
  ));
end;
$$;

-- Recheck the deadline while claiming. A concurrent first Start can postpone
-- a pending follow-up; a completed or superseded occurrence cannot be claimed.
create function public.claim_reminder_followup(p_occurrence_id uuid)
returns table(id uuid) language sql set search_path = public as $$
  update public.reminder_occurrences as r set followup_status = 'sending'
  from public.medication_schedules s
  where r.id = p_occurrence_id and s.id = r.schedule_id and s.enabled
    and r.status = 'accepted' and r.followup_status = 'pending'
    and r.completed_at is null and r.expires_at > now()
    and coalesce(r.started_at, r.scheduled_for) + interval '10 minutes' <= now()
    and coalesce(r.started_at, r.scheduled_for) + interval '15 minutes' >= now()
    and not exists (
      select 1 from public.reminder_occurrences newer
      join public.medication_schedules ns on ns.id = newer.schedule_id
      where ns.subscription_id = s.subscription_id and ns.enabled
        and newer.scheduled_for > r.scheduled_for and newer.scheduled_for <= now()
    )
  returning r.id;
$$;

revoke all on function public.create_reminder_occurrence(uuid, timestamptz) from public, anon, authenticated;
revoke all on function public.reminder_state(uuid, text, uuid) from public, anon, authenticated;
revoke all on function public.claim_reminder_followup(uuid) from public, anon, authenticated;
grant execute on function public.create_reminder_occurrence(uuid, timestamptz) to service_role;
grant execute on function public.reminder_state(uuid, text, uuid) to service_role;
grant execute on function public.claim_reminder_followup(uuid) to service_role;

commit;
