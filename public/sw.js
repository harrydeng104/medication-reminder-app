const appUrl = new URL('./', self.location.href).href

self.addEventListener('push', (event) => {
  event.waitUntil(
    self.registration.showNotification('用药提醒 / Medication reminder', {
      body: '请打开应用。 / Please open the app.',
      data: { url: appUrl },
    }),
  )
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()

  event.waitUntil(
    (async () => {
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
        await existingWindow.focus()
      } else {
        await self.clients.openWindow(appUrl)
      }
    })(),
  )
})
