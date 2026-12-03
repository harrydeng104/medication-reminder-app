import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'

export type ActiveReminder = {
  id: string
  medication_phrase: string
  scheduled_for: string
  expires_at: string
  started_at: string | null
}

const FUNCTION_URL = 'https://voxxmruxqcufldsijgwh.supabase.co/functions/v1/smart-service'

export function useActiveReminder(subscriptionId: string, onInvalidated: () => void) {
  const [reminder, setReminder] = useState<ActiveReminder | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [loadedDevice, setLoadedDevice] = useState<string | null>(null)
  const current = useRef<ActiveReminder | null>(null)
  const version = useRef(0)
  const mutationPending = useRef(false)
  const invalidationHandler = useRef(onInvalidated)
  useLayoutEffect(() => { invalidationHandler.current = onInvalidated }, [onInvalidated])
  const invalidate = useCallback(() => invalidationHandler.current(), [])

  const request = useCallback(async (action: string, occurrenceId?: string) => {
    const device = JSON.parse(localStorage.getItem('medication-reminder.device') ?? 'null')
    if (!device || device.subscriptionId !== subscriptionId || typeof device.readToken !== 'string') {
      throw new Error('Device setup is missing. Repeat caregiver setup.')
    }
    const response = await fetch(FUNCTION_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, subscriptionId, readToken: device.readToken, occurrenceId }),
      signal: AbortSignal.timeout(15_000),
      keepalive: action !== 'load-active-reminder',
    })
    const result = await response.json()
    if (!response.ok) throw new Error(result.error ?? 'Reminder request failed.')
    const value = result.reminder
    if (value !== null && (
      !value || typeof value.id !== 'string' || typeof value.medication_phrase !== 'string' ||
      !Number.isFinite(Date.parse(value.scheduled_for)) || !Number.isFinite(Date.parse(value.expires_at)) ||
      (value.started_at !== null && !Number.isFinite(Date.parse(value.started_at)))
    )) throw new Error('Invalid reminder response.')
    return value as ActiveReminder | null
  }, [subscriptionId])

  const refresh = useCallback(async () => {
    if (!subscriptionId || mutationPending.current) return
    const loadVersion = ++version.current
    try {
      const next = await request('load-active-reminder')
      if (loadVersion !== version.current) return
      if (current.current?.id !== next?.id) invalidate()
      current.current = next
      setReminder(next)
      setError('')
    } catch (failure) {
      if (loadVersion !== version.current) return
      setError(failure instanceof Error ? failure.message : 'Reminder could not be loaded.')
      // Never offer a stale reminder when current server state is unavailable.
      if (current.current) invalidate()
      current.current = null
      setReminder(null)
    } finally {
      if (loadVersion === version.current) setLoadedDevice(subscriptionId)
    }
  }, [request, subscriptionId, invalidate])

  useEffect(() => {
    const loadVersion = version
    let active = true
    current.current = null
    mutationPending.current = false
    // Device registration changes must invalidate requests from the old device.
    loadVersion.current++
    function check() {
      if (document.visibilityState === 'visible') void refresh()
    }
    queueMicrotask(() => {
      if (!active) return
      setReminder(null)
      setBusy(false)
      setError('')
      if (!subscriptionId) setLoadedDevice('')
      check()
    })
    const timer = window.setInterval(check, 30_000)
    document.addEventListener('visibilitychange', check)
    window.addEventListener('online', check)
    return () => {
      active = false
      loadVersion.current++
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', check)
      window.removeEventListener('online', check)
    }
  }, [refresh, subscriptionId])

  useEffect(() => {
    if (!reminder) return
    const timer = window.setTimeout(() => {
      if (current.current?.id !== reminder.id) return
      invalidate()
      current.current = null
      setReminder(null)
      void refresh()
    }, Math.max(0, Date.parse(reminder.expires_at) - Date.now()))
    return () => window.clearTimeout(timer)
  }, [reminder, refresh, invalidate])

  async function change(action: 'start-reminder' | 'complete-reminder', id: string) {
    const active = current.current
    if (!active || active.id !== id || Date.parse(active.expires_at) <= Date.now()) {
      throw new Error('This reminder is no longer active.')
    }
    const changeVersion = ++version.current
    mutationPending.current = true
    setBusy(true)
    setError('')
    try {
      const next = await request(action, id)
      if (changeVersion !== version.current) return
      if (next && Date.parse(next.expires_at) <= Date.now()) {
        throw new Error('This reminder is no longer active.')
      }
      current.current = next
      setReminder(next)
    } catch (failure) {
      if (changeVersion === version.current) {
        setError(failure instanceof Error ? failure.message : 'Reminder could not be updated.')
        invalidate()
        current.current = null
        setReminder(null)
      }
      throw failure
    } finally {
      if (changeVersion === version.current) {
        mutationPending.current = false
        setBusy(false)
      }
    }
  }

  return { reminder, busy, error, loading: loadedDevice !== subscriptionId, refresh, change }
}
