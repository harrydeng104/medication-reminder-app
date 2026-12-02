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
const testCredential = secret('PUSH_TEST_CREDENTIAL')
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
  if (request.headers.get('x-test-credential') !== testCredential) {
    return reply({ error: 'Unauthorized' }, 401)
  }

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
        .select('id').single()
      if (error) throw error
      return reply({ subscriptionId: data.id })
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
        .eq('subscription_id', body.subscriptionId).eq('enabled', true).limit(2)
      if (error) throw error
      if (data.length > 1) {
        return reply({ error: 'Multiple schedules exist for this device; this screen currently supports one.' }, 409)
      }
      return reply({ schedule: data[0] ?? null })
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
      if (error) throw error
      return reply({ scheduleId: data.id })
    }

    return reply({ error: 'Unknown action' }, 400)
  } catch (error) {
    const details = error as { code?: string; message?: string }
    console.error('Push operation failed', { code: details?.code, message: details?.message })
    return reply({ error: 'Backend operation failed' }, 500)
  }
})
