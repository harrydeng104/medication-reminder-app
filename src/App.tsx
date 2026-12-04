import { useEffect, useEffectEvent, useRef, useState } from 'react'

import { normalizeAnswer, useSpeechInteraction } from './useSpeechInteraction'
import { useActiveReminder } from './useActiveReminder'

const DEVICE_STORAGE_KEY = 'medication-reminder.device'

const PUSH_FUNCTION_URL =
  'https://voxxmruxqcufldsijgwh.supabase.co/functions/v1/smart-service'

const VAPID_PUBLIC_KEY =
  'BNiRn9Gpt3fXmj7rull-M81233IIyabRkcZVJ3B5MJ_ftiw85A81ycWDOTmYEcJ3XrVffyIfLUV9eq7m9EsDGS4'

function applicationServerKey(value: string) {
  const padded = value.padEnd(Math.ceil(value.length / 4) * 4, '=')
  const decoded = atob(padded.replace(/-/g, '+').replace(/_/g, '/'))
  return Uint8Array.from(decoded, (character) => character.charCodeAt(0))
}

type Medication = { id: string; phrase: string; time: string }
type Opening = { id: string; opened_at: string }

function BilingualText({ text }: { text: string }) {
  const [chinese, ...english] = text.split(' / ')
  return <>
    <span className="primary-label" lang="zh-CN">{chinese}</span>
    {english.length > 0 && <span className="secondary-label" lang="en">{english.join(' / ')}</span>}
  </>
}

function App() {
  const [activeTab, setActiveTab] = useState<'elder' | 'caregiver'>('elder')
  const [settingsMenuOpen, setSettingsMenuOpen] = useState(false)
  const settingsButton = useRef<HTMLButtonElement>(null)
  const settingsMenu = useRef<HTMLDivElement>(null)
  const caregiverDialog = useRef<HTMLDialogElement>(null)

  useEffect(() => {
    if (!settingsMenuOpen) return
    function closeOnOutsideClick(event: PointerEvent) {
      if (event.target instanceof Node && !settingsMenu.current?.contains(event.target)) {
        setSettingsMenuOpen(false)
      }
    }
    function closeOnEscape(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        setSettingsMenuOpen(false)
        settingsButton.current?.focus()
      }
    }
    document.addEventListener('pointerdown', closeOnOutsideClick)
    document.addEventListener('keydown', closeOnEscape)
    return () => {
      document.removeEventListener('pointerdown', closeOnOutsideClick)
      document.removeEventListener('keydown', closeOnEscape)
    }
  }, [settingsMenuOpen])

  const [subscriptionId, setSubscriptionId] = useState('')
  const [deviceRestoring, setDeviceRestoring] = useState(true)
  const [pushStatus, setPushStatus] = useState('')
  const [pushBusy, setPushBusy] = useState(false)
  const [draftId, setDraftId] = useState('')
  const [scheduleReady, setScheduleReady] = useState(false)
  const [medicationBusy, setMedicationBusy] = useState(false)
  const scheduleLoadVersion = useRef(0)

  async function loadSavedSchedule(deviceId: string, readToken?: string) {
    const version = ++scheduleLoadVersion.current
    setScheduleReady(false)
    setMedicationMessage('')
    setMedicationError('')
    const result = await callPushFunction({
      action: readToken ? 'load-device-schedule' : 'load-schedule',
      subscriptionId: deviceId,
      ...(readToken ? { readToken } : {}),
    })
    if (version !== scheduleLoadVersion.current) return
    const saved = result.schedules
    if (!Array.isArray(saved) || !saved.every((saved) => (
      saved && typeof saved.id === 'string' &&
      typeof saved.medication_phrase === 'string' &&
      typeof saved.reminder_time === 'string' &&
      /^([01]\d|2[0-3]):[0-5]\d(:00)?$/.test(saved.reminder_time) &&
      saved.time_zone === 'America/New_York'
    ))) {
      throw new Error('Invalid schedule response.')
    }
    setMedications(saved.map((item) => ({ id: item.id, phrase: item.medication_phrase, time: item.reminder_time.slice(0, 5) })))
    resetMedicationForm()
    setScheduleReady(true)
  }

  async function callPushFunction(body: object) {
    const response = await fetch(PUSH_FUNCTION_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    })
    const result = await response.json()
    if (!response.ok) {
      throw new Error(result.error ?? `Request failed (${response.status})`)
    }
    return result
  }

  const restoreSchedule = useEffectEvent((deviceId: string, readToken: string) =>
    loadSavedSchedule(deviceId, readToken))

  useEffect(() => {
    let cancelled = false
    const loadVersion = scheduleLoadVersion
    const restoreVersion = loadVersion.current + 1
    async function restoreDevice() {
      try {
        const saved = localStorage.getItem(DEVICE_STORAGE_KEY)
        if (!saved) return
        const device = JSON.parse(saved)
        const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
        if (!device || typeof device.subscriptionId !== 'string' ||
          !uuid.test(device.subscriptionId) || typeof device.readToken !== 'string' ||
          !uuid.test(device.readToken)) {
          throw new Error('Saved device registration is invalid. Repeat caregiver setup.')
        }
        setSubscriptionId(device.subscriptionId)
        await restoreSchedule(device.subscriptionId, device.readToken)
      } catch (error) {
        if (!cancelled && loadVersion.current <= restoreVersion) {
          setMedicationError(error instanceof Error ? error.message : 'Schedule could not be restored.')
        }
      } finally {
        if (!cancelled) setDeviceRestoring(false)
      }
    }
    void restoreDevice()
    return () => {
      cancelled = true
      loadVersion.current++
    }
  }, [])

  async function enableNotifications() {
    setPushBusy(true)
    setPushStatus('')
    try {
      if (
        !('Notification' in window) ||
        !('serviceWorker' in navigator) ||
        !('PushManager' in window)
      ) {
        throw new Error(
          'Push notifications are unavailable. On iPhone/iPad, open the app from the Home Screen.',
        )
      }
      const permission = await Notification.requestPermission()
      if (permission !== 'granted') {
        throw new Error('Notification permission was not granted.')
      }
      const registration = await navigator.serviceWorker.getRegistration(
        import.meta.env.BASE_URL,
      )
      if (!registration?.active) {
        throw new Error('Notification service is not ready. Refresh and try again.')
      }
      const subscription =
        (await registration.pushManager.getSubscription()) ??
        (await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: applicationServerKey(VAPID_PUBLIC_KEY),
        }))
      const result = await callPushFunction({
        action: 'register',
        subscription: subscription.toJSON(),
      })
      if (typeof result.subscriptionId !== 'string' || typeof result.readToken !== 'string') {
        throw new Error('Invalid registration response.')
      }
      setSubscriptionId(result.subscriptionId)
      localStorage.setItem(DEVICE_STORAGE_KEY, JSON.stringify({
        subscriptionId: result.subscriptionId,
        readToken: result.readToken,
      }))
      setPushStatus('Notifications enabled.')
      await loadSavedSchedule(result.subscriptionId)
    } catch (error) {
      setPushStatus(
        error instanceof Error ? error.message : 'Registration failed. Please try again.',
      )
    } finally {
      setPushBusy(false)
    }
  }

  async function sendTestNotification() {
    setPushBusy(true)
    setPushStatus('')
    try {
      await callPushFunction({ action: 'send', subscriptionId })
      setPushStatus('Push service accepted the request. Check your notifications.')
    } catch (error) {
      setPushStatus(
        error instanceof Error ? error.message : 'Sending failed. Please try again.',
      )
    } finally {
      setPushBusy(false)
    }
  }

  const [medications, setMedications] = useState<Medication[]>([])
  const [phrase, setPhrase] = useState('')
  const [time, setTime] = useState('')
  const [medicationMessage, setMedicationMessage] = useState('')
  const [medicationError, setMedicationError] = useState('')
  function resetMedicationForm() {
    setDraftId(crypto.randomUUID())
    setPhrase('')
    setTime('')
  }
  const [openings, setOpenings] = useState<Opening[]>([])
  const [historyLoadedAt, setHistoryLoadedAt] = useState('')
  const [historyBusy, setHistoryBusy] = useState(false)
  const [historyError, setHistoryError] = useState('')
  const [openingSaving, setOpeningSaving] = useState(false)
  const [openingError, setOpeningError] = useState('')
  const [openingSaved, setOpeningSaved] = useState(false)
  const [pendingOpening, setPendingOpening] = useState<Opening | null>(null)
  const historyVersion = useRef(0)

  async function refreshHistory() {
    const version = ++historyVersion.current
    setHistoryBusy(true)
    setHistoryError('')
    try {
      const result = await callPushFunction({ action: 'load-openings' })
      if (version !== historyVersion.current) return
      if (!Array.isArray(result.openings) || !result.openings.every((item: Opening) =>
        item && typeof item.id === 'string' && typeof item.opened_at === 'string' &&
        Number.isFinite(Date.parse(item.opened_at)))) throw new Error('Invalid history response.')
      setOpenings(result.openings)
      setHistoryLoadedAt(new Date().toISOString())
    } catch (error) {
      if (version === historyVersion.current) {
        setHistoryError(error instanceof Error ? error.message : 'History could not be loaded.')
      }
    } finally {
      if (version === historyVersion.current) setHistoryBusy(false)
    }
  }

  const autoLoadHistory = useEffectEvent(() => { void refreshHistory() })
  useEffect(() => {
    const version = historyVersion
    const timer = window.setTimeout(() => autoLoadHistory(), 0)
    return () => {
      window.clearTimeout(timer)
      version.current++
    }
  }, [])
  const voiceOccurrence = useRef<string | null>(null)
  const startRequest = useRef<Promise<void> | null>(null)
  const voice = useSpeechInteraction(finishInteraction)
  const activeReminder = useActiveReminder(subscriptionId, () => {
    voice.cancel('Active reminder changed')
    voiceOccurrence.current = null
  })
  const { text: spokenText, english: spokenEnglish, feedback: answerFeedback,
    error: recognitionError, status: listeningStatus, transcript,
    attempts: speechAttempts, events: speechEvents } = voice
  const listening = voice.phase === 'listening'
  const voiceBusy = voice.phase !== 'idle'
  const noReminder = !deviceRestoring && !activeReminder.loading &&
    !activeReminder.reminder && !activeReminder.error && !voice.active

  function switchTab(nextTab: 'elder' | 'caregiver') {
    if (nextTab !== 'elder') {
      voice.cancel('Caregiver settings opened')
      voiceOccurrence.current = null
    }
    setActiveTab(nextTab)
    window.requestAnimationFrame(() => {
      document.getElementById(nextTab === 'caregiver' ? 'back-to-reminder' : 'screen-heading')?.focus()
    })
  }

  function startReminder() {
    const reminder = activeReminder.reminder
    if (!reminder || activeReminder.busy || voiceBusy ||
      Date.parse(reminder.expires_at) <= Date.now()) return
    if (!voice.start(reminder.medication_phrase)) return
    voiceOccurrence.current = reminder.id
    startRequest.current = activeReminder.change('start-reminder', reminder.id)
    void startRequest.current.catch(() => {})
  }

  const openNotificationReminder = useEffectEvent(() => {
    voice.trace('Notification tap received')
    caregiverDialog.current?.close()
    setSettingsMenuOpen(false)
    switchTab('elder')
    void activeReminder.refresh()
  })

  useEffect(() => {
    const url = new URL(window.location.href)
    if (url.searchParams.get('reminder') === '1') {
      url.searchParams.delete('reminder')
      window.history.replaceState(window.history.state, '', url)
    }
    if (!('serviceWorker' in navigator)) return
    function onNotificationMessage(event: MessageEvent) {
      if (event.data?.type === 'open-reminder') openNotificationReminder()
    }
    navigator.serviceWorker.addEventListener('message', onNotificationMessage)
    return () => navigator.serviceWorker.removeEventListener('message', onNotificationMessage)
  }, [])

  function finishInteraction() {
    const id = voiceOccurrence.current
    const started = startRequest.current
    if (!id) return
    void (async () => {
      await started
      await activeReminder.change('complete-reminder', id)
    })().catch(() => {})
  }

  function showAnswer() {
    const reminder = activeReminder.reminder
    if (!reminder || activeReminder.busy || voice.completed ||
      Date.parse(reminder.expires_at) <= Date.now()) return
    if (!voice.active) {
      voiceOccurrence.current = reminder.id
      startRequest.current = activeReminder.change('start-reminder', reminder.id)
      void startRequest.current.catch(() => {})
    }
    voice.showAnswer(reminder.medication_phrase)
  }

  async function saveMedication(event: React.SubmitEvent<HTMLFormElement>) {
    event.preventDefault()

    const nextMedication = { phrase: phrase.trim(), time }

    if (!scheduleReady || !subscriptionId || !draftId) {
      setMedicationError('Enable notifications to register this device and load its schedule first.')
      return
    }
    if (!nextMedication.phrase || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) {
      setMedicationError('Enter a medication phrase and valid reminder time.')
      setMedicationMessage('')
      return
    }
    if (medications.some((item) => item.time === time)) {
      setMedicationError('A reminder already uses that time. Put medicines due together in one phrase.')
      return
    }

    setMedicationBusy(true)
    setMedicationMessage('')
    setMedicationError('')
    try {
      const result = await callPushFunction({
        action: 'save-schedule',
        scheduleId: draftId,
        medicationPhrase: nextMedication.phrase,
        reminderTime: nextMedication.time,
        subscriptionId,
      })
      if (result.scheduleId !== draftId) {
        throw new Error('Invalid schedule save response.')
      }
      setMedications((items) => [...items,
        { id: draftId, ...nextMedication }].sort((a, b) => a.time.localeCompare(b.time)))
      resetMedicationForm()
      setMedicationError('')
      setMedicationMessage('Reminder saved to Supabase.')
      void activeReminder.refresh()
    } catch (error) {
      setMedicationError(error instanceof Error ? error.message : 'Schedule could not be saved. Please try again.')
      setMedicationMessage('')
    } finally {
      setMedicationBusy(false)
    }
  }

  async function removeMedication(id: string) {
    if (medicationBusy || pushBusy) return
    setMedicationBusy(true)
    setMedicationError('')
    setMedicationMessage('')
    try {
      const result = await callPushFunction({ action: 'remove-schedule', scheduleId: id, subscriptionId })
      if (result.scheduleId !== id) throw new Error('Invalid removal response.')
      setMedications((items) => items.filter((item) => item.id !== id))
      setMedicationMessage('Reminder removed. Past records are retained.')
      void activeReminder.refresh()
    } catch (error) {
      setMedicationError(error instanceof Error ? error.message : 'Reminder could not be removed.')
    } finally { setMedicationBusy(false) }
  }

  async function simulateOpening() {
    if (openingSaving) return
    const opening = pendingOpening ?? { id: crypto.randomUUID(), opened_at: new Date().toISOString() }
    setPendingOpening(opening)
    setOpeningSaving(true)
    setOpeningError('')
    setOpeningSaved(false)
    try {
      const result = await callPushFunction({
        action: 'save-opening', eventId: opening.id, openedAt: opening.opened_at,
      })
      if (result.saved !== true || result.eventId !== opening.id) throw new Error('Invalid save response.')
      setPendingOpening(null)
      setOpeningSaved(true)
      await refreshHistory()
    } catch (error) {
      setOpeningError(error instanceof Error ? error.message : 'The opening could not be saved.')
    } finally {
      setOpeningSaving(false)
    }
  }

  return (
    <main className={activeTab === 'elder' ? `elder-screen${noReminder ? ' no-reminder' : ''}` : ''}>
      <header className="screen-header">
      <h1 id="screen-heading" tabIndex={-1} className={activeTab === 'elder' ? 'sr-only' : ''}>
        <BilingualText text={activeTab === 'elder' ? '用药提醒 / Reminder' : '照护者设置 / Caregiver settings'} />
      </h1>
      {activeTab === 'elder' && <div className="settings-menu" ref={settingsMenu}>
        <button ref={settingsButton} className="settings-toggle" type="button"
          aria-label="更多选项 / More options" aria-expanded={settingsMenuOpen}
          aria-controls="settings-options" onClick={() => setSettingsMenuOpen(!settingsMenuOpen)}>
          <span aria-hidden="true">⋯</span>
        </button>
        {settingsMenuOpen && <div id="settings-options" className="settings-options">
          <button type="button" onClick={() => {
            setSettingsMenuOpen(false)
            caregiverDialog.current?.showModal()
          }}><BilingualText text="打开照护者设置 / Open caregiver settings" /></button>
        </div>}
      </div>}
      </header>

      <dialog ref={caregiverDialog} aria-labelledby="caregiver-confirm-title"
        onClose={() => settingsButton.current?.focus()}>
        <h2 id="caregiver-confirm-title"><BilingualText text="进入照护者设置？ / Open caregiver settings?" /></h2>
        <p><BilingualText text="此处用于设置和排查问题。 / This section is for setup and troubleshooting." /></p>
        <form method="dialog" className="confirmation-actions">
          <button autoFocus type="submit"><BilingualText text="留在提醒页面 / Stay on reminder" /></button>
          <button type="button" onClick={() => {
            caregiverDialog.current?.close()
            switchTab('caregiver')
          }}><BilingualText text="进入设置 / Open settings" /></button>
        </form>
      </dialog>

      <div id="elder-panel" hidden={activeTab !== 'elder'}>
      <section className="elder-layout" aria-label="Reminder interaction">

        {!voice.active && !voice.completed && activeReminder.reminder && <button
          className="elder-action"
          type="button"
          onClick={() => startReminder()}
          disabled={activeReminder.busy || voiceBusy || pushBusy || medicationBusy}
        >
          <BilingualText text={activeReminder.reminder.started_at
            ? '继续 / Resume' : '开始 / Start'} />
        </button>}
        {!voice.active && (deviceRestoring || activeReminder.loading) &&
          <p className="elder-message" role="status"><BilingualText text="载入中… / Loading…" /></p>}
        {!voice.active && !voice.completed && !deviceRestoring && !activeReminder.loading && !activeReminder.reminder && !activeReminder.error &&
          <p className="elder-message"><BilingualText text="暂无提醒 / No reminder" /></p>}

        {spokenText && (
          <div className={voice.completed ? 'elder-message' : 'elder-prompt'}>
            <p role="status">
              <BilingualText text={`${spokenText} / ${spokenEnglish}`} />
            </p>

            {listening && <span className="microphone-indicator" aria-hidden="true">
              <svg viewBox="0 0 24 24" width="36" height="36" fill="none" stroke="currentColor" strokeWidth="2">
                <rect x="9" y="2" width="6" height="12" rx="3" />
                <path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3M8 22h8" />
              </svg>
            </span>}
          </div>
        )}

        {activeReminder.reminder && !voice.completed && voice.active &&
          <button className="elder-action" type="button" onClick={showAnswer} disabled={activeReminder.busy}>
            <BilingualText text="查看答案 / Show answer" />
          </button>}
        <p className="sr-only" role="status"><BilingualText text={listeningStatus} /></p>
        <div className="elder-feedback">
          {activeReminder.reminder && !voice.completed && !voice.active && activeReminder.reminder.started_at &&
            <button type="button" onClick={showAnswer} disabled={activeReminder.busy}>
              <BilingualText text="查看答案 / Show answer" />
            </button>}
          {activeReminder.error && <p role="alert"><BilingualText
            text="暂时无法载入提醒，请稍后重试。 / Unable to load the reminder. Please try again." /></p>}
          {answerFeedback && <p role="status"><BilingualText text={answerFeedback} /></p>}
          {recognitionError && <p role="alert"><BilingualText text={recognitionError} /></p>}
        </div>
      </section>
      </div>

      <div id="caregiver-panel" hidden={activeTab !== 'caregiver'}>
      <p>Public demonstration: use fictional medication information only. Caregiver authorization is not implemented.</p>
      <button id="back-to-reminder" className="return-button" type="button" onClick={() => switchTab('elder')}>
        <BilingualText text="返回提醒 / Back to reminder" />
      </button>
      <details>
        <summary>Speech diagnostics</summary>
        {activeReminder.error && <p role="alert">Reminder state: {activeReminder.error}</p>}
        <p>Last recognized response: <span lang="zh-CN">{transcript || 'None'}</span></p>
        <h3>Last two attempts</h3>
        {speechAttempts.map((attempt) => <div key={attempt.id}>
          <h4>Attempt {attempt.id} — {attempt.startedAt}</h4>
          <dl>
            <dt>Started by</dt><dd>{attempt.trigger}</dd>
            <dt>Saved phrase</dt><dd lang="zh-CN">{attempt.expectedPhrase || '(empty)'}</dd>
            <dt>Last provisional text</dt><dd lang="zh-CN">{attempt.interimText || '(none)'}</dd>
            <dt>Final text evaluated</dt><dd lang="zh-CN">{attempt.finalText || '(none)'}</dd>
            <dt>Browser supplied final text</dt><dd>{attempt.hasFinal ? 'Yes' : 'No'}</dd>
            <dt>Outcome</dt><dd>{attempt.outcome}</dd>
            <dt>Normalized saved phrase</dt><dd>{normalizeAnswer(attempt.expectedPhrase) || '(empty)'}</dd>
            <dt>Normalized final text</dt><dd>{normalizeAnswer(attempt.finalText) || '(none)'}</dd>
          </dl>
        </div>)}
        <p>Last 40 stage events (saved on this device; times are Eastern):</p>
        <button type="button" onClick={voice.clearEvents}>Clear event log</button>
        <ol>{speechEvents.map((event, index) => <li key={index}>{event}</li>)}</ol>
      </details>
      <section aria-labelledby="push-heading">
        <h2 id="push-heading">Notification setup and testing</h2>
        <button
          type="button"
          onClick={enableNotifications}
          disabled={pushBusy || medicationBusy}
        >
          Enable notifications
        </button>
        {' '}
        <button
          type="button"
          onClick={sendTestNotification}
          disabled={pushBusy || medicationBusy || !subscriptionId}
        >
          Send test notification
        </button>
        <p role="status">{pushBusy ? 'Working…' : pushStatus}</p>
      </section>

      <section aria-labelledby="medication-heading">
        <h2 id="medication-heading">Medication setup</h2>
        <p>Enable notifications above to load this device's saved schedule. Times use Eastern Time.</p>
        {scheduleReady && medications.length === 0 && <p>No saved reminders.</p>}
        <ul>
          {medications.map((item) => <li key={item.id}>
            <span lang="zh-CN">{item.phrase}</span> — {item.time} daily (Eastern Time){' '}
            <button type="button" disabled={medicationBusy || pushBusy}
              onClick={() => void removeMedication(item.id)}>Remove</button>
          </li>)}
        </ul>
        <h3>Add reminder</h3>
        <p>Use different times for separate reminders. For medicines due together, enter one combined phrase.</p>

        <form onSubmit={saveMedication}>
          <p>
            <label>
              Medication phrase
              <br />
              <input
                value={phrase}
                onChange={(event) => {
                  setPhrase(event.target.value)
                  setMedicationMessage('')
                }}
                placeholder="药"
                disabled={!scheduleReady || medicationBusy || pushBusy}
                required
              />
            </label>
          </p>

          <p>
            <label>
              Daily reminder time (Eastern Time)
              <br />
              <input
                type="time"
                disabled={!scheduleReady || medicationBusy || pushBusy}
                value={time}
                onChange={(event) => {
                  setTime(event.target.value)
                  setMedicationMessage('')
                }}
                required
              />
            </label>
          </p>

          <button type="submit" disabled={!scheduleReady || medicationBusy || pushBusy}>
            {medicationBusy ? 'Working…' : 'Add reminder'}
          </button>
        </form>

        {medicationError && <p role="alert">{medicationError}</p>}
        {medicationMessage && <p role="status">{medicationMessage}</p>}

      </section>

      <section aria-labelledby="history-heading">
      <h2 id="history-heading">Box-opening history</h2>
      <p>One shared box. Demonstration openings only; no physical sensor is connected.</p>
      <button
        type="button"
        onClick={simulateOpening}
        disabled={openingSaving}
      >
        {openingSaving ? 'Saving…' : pendingOpening ? 'Retry opening save' : 'Simulate box opening'}
      </button>
      {' '}
      <button type="button" onClick={() => void refreshHistory()}
        disabled={historyBusy || openingSaving}>Refresh history</button>
      {openingError && <p role="alert">{openingError} Retry saves the same event, not a new opening.</p>}
      {openingSaved && <p role="status">Opening saved to Supabase.</p>}
      {historyBusy && <p role="status">Loading history…</p>}
      {historyError && <p role="alert">{historyError} Displayed history may be outdated.</p>}
      {historyLoadedAt && <p>Last loaded: {new Date(historyLoadedAt).toLocaleString('en-US', { timeZone: 'America/New_York' })} ET. Showing up to 100 newest openings.</p>}

      {historyLoadedAt && openings.length === 0 ? (
        <p>No opening events to display.</p>
      ) : openings.length > 0 && (
        <ul>
          {openings.map((opening) => (
            <li key={opening.id}>
              <time dateTime={opening.opened_at}>
                {new Date(opening.opened_at).toLocaleString('en-US', { timeZone: 'America/New_York' })} ET
              </time>
            </li>
          ))}
        </ul>
      )}
      </section>
      </div>
    </main>
  )
}

export default App
