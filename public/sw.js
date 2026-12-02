const appUrl = new URL('./', self.location.href).href
const acknowledgementUrl =
  'https://voxxmruxqcufldsijgwh.supabase.co/functions/v1/smart-service'
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

self.addEventListener('push', (event) => {
  let acknowledgement = null
  try {
    const payload = event.data?.json()
    if (
      typeof payload?.occurrenceId === 'string' && uuidPattern.test(payload.occurrenceId) &&
      typeof payload?.token === 'string' && uuidPattern.test(payload.token)
    ) {
      acknowledgement = { occurrenceId: payload.occurrenceId, token: payload.token }
    }
  } catch {
    // Payload-free test pushes still display the generic notification.
  }
  event.waitUntil(
    self.registration.showNotification('用药提醒 / Medication reminder', {
      body: '请打开应用。 / Please open the app.',
      ...(acknowledgement ? { tag: `reminder-${acknowledgement.occurrenceId}` } : {}),
      data: { acknowledgement },
    }),
  )
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()

  const acknowledgement = event.notification.data?.acknowledgement
  const acknowledge = acknowledgement
    ? fetch(acknowledgementUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'acknowledge', ...acknowledgement }),
        signal: AbortSignal.timeout(10_000),
      }).then((response) => {
        if (!response.ok) throw new Error('Acknowledgement rejected')
      }).catch(() => {
        // Never log the token; app opening must work even if acknowledgement fails.
        console.error('Reminder acknowledgement failed; a follow-up may still be sent.')
      })
    : Promise.resolve()

  event.waitUntil(
    Promise.all([acknowledge, (async () => {
      const windows = await self.clients.matchAll({
        type: 'window',
        includeUncontrolled: true,
      })

      const existingWindow = windows.find((client) => {
        const url = new URL(client.url)
        const application = new URL(appUrl)

        return (
          url.origin === application.origin &&
          url.pathname.startsWith(application.pathname)
        )
      })

      if (existingWindow) {
        existingWindow.postMessage({ type: 'open-reminder' })
        await existingWindow.focus()
      } else {
        const reminderUrl = new URL(appUrl)
        reminderUrl.searchParams.set('reminder', '1')
        await self.clients.openWindow(reminderUrl.href)
      }
    })()]),
  )
})
