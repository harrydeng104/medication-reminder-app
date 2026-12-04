import { createClient } from 'npm:@supabase/supabase-js@2'
import webpush from 'npm:web-push@3'

function secret(name: string) {
  const value = Deno.env.get(name)
  if (!value) throw new Error(`Missing configuration: ${name}`)
  return value
}

const database = createClient(
  secret('SUPABASE_URL'),
  secret('SUPABASE_SERVICE_ROLE_KEY'),
)
// Retained only for the server-side scheduled job, never used by the website.
const schedulerCredential = secret('PUSH_TEST_CREDENTIAL')
webpush.setVapidDetails(
  secret('VAPID_SUBJECT'),
  secret('VAPID_PUBLIC_KEY'),
  secret('VAPID_PRIVATE_KEY'),
)

const headers = {
  'Access-Control-Allow-Origin': 'https://harrydeng104.github.io',
  'Access-Control-Allow-Headers': 'content-type, x-test-credential',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Content-Type': 'application/json',
}
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function reply(body: object, status = 200) {
  return new Response(JSON.stringify(body), { status, headers })
}

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers })
  }
  if (request.method !== 'POST') return reply({ error: 'Method not allowed' }, 405)
  let body
  try {
    body = await request.json()
  } catch {
    return reply({ error: 'Invalid JSON' }, 400)
  }
  if (!body || typeof body !== 'object') {
    return reply({ error: 'Invalid request' }, 400)
  }

  try {
    // This token authorizes acknowledging one occurrence only, not reading data
    // or sending notifications. It travels in the encrypted push payload.
    if (body.action === 'acknowledge') {
      if (
        typeof body.occurrenceId !== 'string' || !uuidPattern.test(body.occurrenceId) ||
        typeof body.token !== 'string' || !uuidPattern.test(body.token)
      ) return reply({ error: 'Invalid acknowledgement' }, 400)

      const { data: occurrence, error: lookupError } = await database
        .from('reminder_occurrences')
        .select('id')
        .eq('id', body.occurrenceId)
        .eq('acknowledgement_token', body.token)
        .maybeSingle()
      if (lookupError) throw lookupError
      if (!occurrence) return reply({ error: 'Invalid acknowledgement' }, 404)

      const { error: acknowledgeError } = await database
        .from('reminder_occurrences')
        .update({ acknowledged_at: new Date().toISOString() })
        .eq('id', occurrence.id)
        .is('acknowledged_at', null)
      if (acknowledgeError) throw acknowledgeError

      return reply({ acknowledged: true })
    }

    if (['load-device-schedule', 'load-active-reminder', 'start-reminder', 'complete-reminder'].includes(body.action)) {
      if (
        typeof body.subscriptionId !== 'string' || !uuidPattern.test(body.subscriptionId) ||
        typeof body.readToken !== 'string' || !uuidPattern.test(body.readToken)
      ) return reply({ error: 'Invalid device credentials' }, 400)

      const { data: device, error: deviceError } = await database
        .from('push_subscriptions').select('id')
        .eq('id', body.subscriptionId).eq('read_token', body.readToken).maybeSingle()
      if (deviceError) throw deviceError
      if (!device) return reply({ error: 'Unauthorized' }, 401)

      if (body.action !== 'load-device-schedule') {
        const action = body.action === 'load-active-reminder' ? 'load'
          : body.action === 'start-reminder' ? 'start' : 'complete'
        if (action !== 'load' && (
          typeof body.occurrenceId !== 'string' || !uuidPattern.test(body.occurrenceId)
        )) return reply({ error: 'Invalid occurrence ID' }, 400)

        const { data, error } = await database.rpc('reminder_state', {
          p_subscription_id: device.id,
          p_action: action,
          p_occurrence_id: action === 'load' ? null : body.occurrenceId,
        })
        if (error) throw error
        if (action !== 'load' && data.inactive) {
          return reply({ error: 'This reminder is no longer active.' }, 409)
        }
        return reply(data)
      }

      const { data, error } = await database.from('medication_schedules')
        .select('id, medication_phrase, reminder_time, time_zone')
        .eq('subscription_id', device.id).eq('enabled', true).order('reminder_time')
      if (error) throw error
      return reply({ schedules: data })
    }

    // Interactive routes are intentionally public for the fictional-data demo.
    if (body.action === 'load-openings') {
      const { data, error } = await database.from('box_openings')
        .select('id, opened_at').order('opened_at', { ascending: false })
        .order('id', { ascending: false }).limit(100)
      if (error) throw error
      return reply({ openings: data })
    }

    if (body.action === 'save-opening') {
      if (
        typeof body.eventId !== 'string' || !uuidPattern.test(body.eventId) ||
        typeof body.openedAt !== 'string' ||
        !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(body.openedAt) ||
        !Number.isFinite(Date.parse(body.openedAt))
      ) return reply({ error: 'Invalid opening event' }, 400)

      // A retry keeps the original ID and timestamp; it cannot add a second row.
      const { error } = await database.from('box_openings').upsert({
        id: body.eventId, opened_at: body.openedAt,
      }, { onConflict: 'id', ignoreDuplicates: true })
      if (error) throw error
      return reply({ saved: true, eventId: body.eventId })
    }

    if (body.action === 'register') {
      const subscription = body.subscription
      if (
        typeof subscription?.endpoint !== 'string' ||
        typeof subscription?.keys?.p256dh !== 'string' ||
        typeof subscription?.keys?.auth !== 'string'
      ) return reply({ error: 'Invalid subscription' }, 400)

      let endpoint: URL
      try {
        endpoint = new URL(subscription.endpoint)
      } catch {
        return reply({ error: 'Invalid endpoint' }, 400)
      }
      const allowedDomains = [
        'push.apple.com', 'fcm.googleapis.com',
        'updates.push.services.mozilla.com', 'notify.windows.com',
      ]
      const allowedHost = allowedDomains.some((domain) =>
        endpoint.hostname === domain || endpoint.hostname.endsWith(`.${domain}`),
      )
      if (
        endpoint.protocol !== 'https:' || endpoint.port ||
        endpoint.username || endpoint.password || !allowedHost
      ) return reply({ error: 'Unsupported push endpoint' }, 400)

      const { data, error } = await database.from('push_subscriptions')
        .upsert({ endpoint: subscription.endpoint, subscription }, { onConflict: 'endpoint' })
        .select('id, read_token').single()
      if (error) throw error
      return reply({ subscriptionId: data.id, readToken: data.read_token })
    }

    if (body.action === 'send') {
      if (typeof body.subscriptionId !== 'string' || !uuidPattern.test(body.subscriptionId)) {
        return reply({ error: 'Invalid subscription ID' }, 400)
      }
      const { data, error } = await database.from('push_subscriptions')
        .select('subscription').eq('id', body.subscriptionId).maybeSingle()
      if (error) throw error
      if (!data) return reply({ error: 'Subscription not found' }, 404)
      await webpush.sendNotification(data.subscription, undefined, { TTL: 60, timeout: 10_000 })
      return reply({ acceptedByPushService: true })
    }

    if (body.action === 'load-schedule') {
      if (typeof body.subscriptionId !== 'string' || !uuidPattern.test(body.subscriptionId)) {
        return reply({ error: 'Invalid subscription ID' }, 400)
      }
      const { data, error } = await database.from('medication_schedules')
        .select('id, medication_phrase, reminder_time, time_zone')
        .eq('subscription_id', body.subscriptionId).eq('enabled', true).order('reminder_time')
      if (error) throw error
      return reply({ schedules: data })
    }

    if (body.action === 'save-schedule') {
      const { scheduleId, medicationPhrase, reminderTime, subscriptionId } = body
      if (
        typeof scheduleId !== 'string' || !uuidPattern.test(scheduleId) ||
        typeof subscriptionId !== 'string' || !uuidPattern.test(subscriptionId) ||
        typeof medicationPhrase !== 'string' || !medicationPhrase.trim() ||
        typeof reminderTime !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(reminderTime)
      ) return reply({ error: 'Invalid schedule' }, 400)

      const { data, error } = await database.from('medication_schedules').upsert({
        id: scheduleId,
        medication_phrase: medicationPhrase.trim(),
        reminder_time: reminderTime,
        time_zone: 'America/New_York',
        subscription_id: subscriptionId,
        enabled: true,
      }, { onConflict: 'id' }).select('id').single()
      if (error?.code === '23505') {
        return reply({ error: 'A reminder already uses that time. Put medicines due together in one phrase.' }, 409)
      }
      if (error) throw error
      return reply({ scheduleId: data.id })
    }

    if (body.action === 'remove-schedule') {
      if (
        typeof body.scheduleId !== 'string' || !uuidPattern.test(body.scheduleId) ||
        typeof body.subscriptionId !== 'string' || !uuidPattern.test(body.subscriptionId)
      ) return reply({ error: 'Invalid schedule' }, 400)
      const { data, error } = await database.from('medication_schedules')
        .update({ enabled: false }).eq('id', body.scheduleId)
        .eq('subscription_id', body.subscriptionId).select('id').maybeSingle()
      if (error) throw error
      if (!data) return reply({ error: 'Schedule not found' }, 404)
      return reply({ scheduleId: data.id })
    }

    if (body.action === 'send-due-reminders') {
      if (request.headers.get('x-test-credential') !== schedulerCredential) {
        return reply({ error: 'Unauthorized' }, 401)
      }
      const { data: schedules, error } = await database
        .from('medication_schedules')
        .select('id, reminder_time, subscription_id')
        .eq('enabled', true)

      if (error) throw error

      const eastern = new Intl.DateTimeFormat('en-US', {
        timeZone: 'America/New_York',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      })

      function localTime(date: Date) {
        const parts = eastern.formatToParts(date)
        const value = (type: string) =>
          parts.find((part) => part.type === type)?.value
        return {
          date: `${value('year')}-${value('month')}-${value('day')}`,
          time: `${value('hour')}:${value('minute')}`,
        }
      }

      const currentMinute = Math.floor(Date.now() / 60_000) * 60_000
      let accepted = 0
      let failed = 0

      for (const schedule of schedules) {
        for (let minutesAgo = 4; minutesAgo >= 0; minutesAgo--) {
          const due = new Date(currentMinute - minutesAgo * 60_000)
          const local = localTime(due)
          if (local.time !== schedule.reminder_time.slice(0, 5)) continue

          // Send only at the first occurrence of an autumn repeated local time.
          const earlier = localTime(new Date(due.getTime() - 3_600_000))
          if (earlier.date === local.date && earlier.time === local.time) continue

          const { data: occurrence, error: claimError } = await database
            .rpc('create_reminder_occurrence', {
              p_schedule_id: schedule.id,
              p_scheduled_for: due.toISOString(),
            })
            .maybeSingle()

          if (claimError) throw claimError
          if (!occurrence) continue

          try {
            const { data: destination, error: destinationError } = await database
              .from('push_subscriptions')
              .select('subscription')
              .eq('id', schedule.subscription_id)
              .single()
            if (destinationError) throw destinationError

            await webpush.sendNotification(destination.subscription, JSON.stringify({
              occurrenceId: occurrence.id,
              token: occurrence.acknowledgement_token,
            }), {
              TTL: 60,
              timeout: 10_000,
            })
          } catch {
            const { error: updateError } = await database
              .from('reminder_occurrences')
              .update({ status: 'failed' })
              .eq('id', occurrence.id)
            if (updateError) throw updateError
            failed++
            continue
          }

          const { error: updateError } = await database
            .from('reminder_occurrences')
            .update({ status: 'accepted', accepted_at: new Date().toISOString() })
            .eq('id', occurrence.id)
          if (updateError) throw updateError
          accepted++
        }
      }

      // Follow-ups use the same occurrence/token as the initial reminder.
      // Only recent due follow-ups are sent, avoiding stale notifications.
      const now = Date.now()
      const { data: followups, error: followupError } = await database
        .from('reminder_occurrences')
        .select('id, schedule_id, acknowledgement_token')
        .eq('status', 'accepted')
        .eq('followup_status', 'pending')
        .is('completed_at', null)
        .gt('expires_at', new Date(now).toISOString())
        .lte('scheduled_for', new Date(now - 10 * 60_000).toISOString())
      if (followupError) throw followupError

      let followupAccepted = 0
      let followupFailed = 0
      for (const followup of followups) {
        const schedule = schedules.find((entry) => entry.id === followup.schedule_id)
        if (!schedule) {
          const { error: skipError } = await database.from('reminder_occurrences')
            .update({ followup_status: 'skipped' })
            .eq('id', followup.id).eq('followup_status', 'pending')
          if (skipError) throw skipError
          continue
        }

        // The database rechecks first-start/completion state while claiming.
        const { data: claimed, error: claimError } = await database
          .rpc('claim_reminder_followup', { p_occurrence_id: followup.id })
          .maybeSingle()
        if (claimError) throw claimError
        if (!claimed) continue

        try {
          const { data: destination, error: destinationError } = await database
            .from('push_subscriptions').select('subscription')
            .eq('id', schedule.subscription_id).single()
          if (destinationError) throw destinationError
          await webpush.sendNotification(destination.subscription, JSON.stringify({
            occurrenceId: followup.id,
            token: followup.acknowledgement_token,
          }), { TTL: 60, timeout: 10_000 })
        } catch {
          const { error: updateError } = await database.from('reminder_occurrences')
            .update({ followup_status: 'failed' }).eq('id', followup.id)
          if (updateError) throw updateError
          followupFailed++
          continue
        }
        const { error: updateError } = await database.from('reminder_occurrences')
          .update({ followup_status: 'accepted', followup_accepted_at: new Date().toISOString() })
          .eq('id', followup.id)
        if (updateError) throw updateError
        followupAccepted++
      }

      return reply({ accepted, failed, followupAccepted, followupFailed })
    }

    return reply({ error: 'Unknown action' }, 400)
  } catch (error) {
    const details = error as { code?: string; message?: string }
    console.error('Push operation failed', { code: details?.code, message: details?.message })
    return reply({ error: 'Backend operation failed' }, 500)
  }
})
