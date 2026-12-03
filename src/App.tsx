import { useEffect, useEffectEvent, useRef, useState } from 'react'

import { pinyin } from 'pinyin-pro'
import { useActiveReminder } from './useActiveReminder'

const STORAGE_KEY = 'medication-reminder.openings'
const DEVICE_STORAGE_KEY = 'medication-reminder.device'
const SPEECH_EVENTS_KEY = 'medication-reminder.speech-events'

const PUSH_FUNCTION_URL =
  'https://voxxmruxqcufldsijgwh.supabase.co/functions/v1/smart-service'

const VAPID_PUBLIC_KEY =
  'BNiRn9Gpt3fXmj7rull-M81233IIyabRkcZVJ3B5MJ_ftiw85A81ycWDOTmYEcJ3XrVffyIfLUV9eq7m9EsDGS4'

function applicationServerKey(value: string) {
  const padded = value.padEnd(Math.ceil(value.length / 4) * 4, '=')
  const decoded = atob(padded.replace(/-/g, '+').replace(/_/g, '/'))
  return Uint8Array.from(decoded, (character) => character.charCodeAt(0))
}

type RecognitionResultEvent = {
  results: {
    length: number
    [index: number]: {
      isFinal: boolean
      [index: number]: { transcript: string }
    }
  }
}

type Recognition = {
  lang: string
  continuous: boolean
  interimResults: boolean
  onstart: (() => void) | null
  onaudiostart: (() => void) | null
  onaudioend: (() => void) | null
  onspeechstart: (() => void) | null
  onresult: ((event: RecognitionResultEvent) => void) | null
  onerror: ((event: { error: string }) => void) | null
  onend: (() => void) | null
  start: () => void
  stop: () => void
  abort: () => void
}

type RecognitionConstructor = new () => Recognition

type Medication = {
  phrase: string
  time: string
}

type SpeechAttempt = {
  id: number
  startedAt: string
  trigger: string
  expectedPhrase: string
  interimText: string
  finalText: string
  hasFinal: boolean
  outcome: string
}



function normalizeAnswer(text: string) {
  return text.normalize('NFKC').replace(/[\s\p{P}]/gu, '').toLowerCase()
}

function matchesMedication(transcript: string, medicationPhrase: string): boolean {
  const answer = normalizeAnswer(transcript)
  const expected = normalizeAnswer(medicationPhrase)

  if (!expected) return false
  if (answer.includes(expected)) return true

  const options = { toneType: 'num', type: 'array' } as const
  const answerSounds = pinyin(answer, options)
  const expectedSounds = pinyin(expected, options)

  return answerSounds.some((_, start) =>
    expectedSounds.every((sound, offset) => answerSounds[start + offset] === sound),
  )
}

function classifyAnswer(
  transcript: string,
  medicationPhrase: string,
): 'correct' | 'help' | 'unmatched' {
  const answer = normalizeAnswer(transcript)
  const helpExpressions = [
    '不知道', '不记得', '忘了', '想不起来',
    '告诉我', '帮帮我', '需要帮助', '什么药',
  ]

  if (helpExpressions.some((expression) => answer.includes(expression))) {
    return 'help'
  }
  return matchesMedication(transcript, medicationPhrase) ? 'correct' : 'unmatched'
}

function loadHistory(): { timestamps: string[]; error: string } {
  try {
    const saved = localStorage.getItem(STORAGE_KEY)

    if (saved === null) {
      return { timestamps: [], error: '' }
    }

    const parsed: unknown = JSON.parse(saved)

    if (
      !Array.isArray(parsed) ||
      !parsed.every(
        (value) =>
          typeof value === 'string' &&
          Number.isFinite(Date.parse(value)),
      )
    ) {
      throw new Error('Invalid history')
    }

    return { timestamps: parsed, error: '' }
  } catch {
    return {
      timestamps: [],
      error: 'History could not be loaded. Reload before adding openings.',
    }
  }
}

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

  const [testCredential, setTestCredential] = useState('')
  const [subscriptionId, setSubscriptionId] = useState('')
  const [pushStatus, setPushStatus] = useState('')
  const [pushBusy, setPushBusy] = useState(false)
  const [scheduleId, setScheduleId] = useState('')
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
    }, readToken ? '' : testCredential)
    if (version !== scheduleLoadVersion.current) return
    const saved = result.schedule
    if (saved !== null && (
      !saved || typeof saved.id !== 'string' ||
      typeof saved.medication_phrase !== 'string' ||
      typeof saved.reminder_time !== 'string' ||
      !/^([01]\d|2[0-3]):[0-5]\d(:00)?$/.test(saved.reminder_time) ||
      saved.time_zone !== 'America/New_York'
    )) {
      throw new Error('Invalid schedule response.')
    }
    const loaded = saved
      ? { phrase: saved.medication_phrase, time: saved.reminder_time.slice(0, 5) }
      : { phrase: '', time: '' }
    setScheduleId(saved?.id ?? crypto.randomUUID())
    setMedication(loaded)
    setPhrase(loaded.phrase)
    setTime(loaded.time)
    setMedicationMessage(saved ? 'Schedule loaded from Supabase.' : 'No saved schedule for this device yet.')
    setScheduleReady(true)
  }

  async function callPushFunction(body: object, credential = testCredential) {
    const response = await fetch(PUSH_FUNCTION_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(credential ? { 'x-test-credential': credential } : {}),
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

  const [medication, setMedication] = useState<Medication>({ phrase: '', time: '' })
  const [phrase, setPhrase] = useState('')
  const [time, setTime] = useState('')
  const [medicationMessage, setMedicationMessage] = useState('')
  const [medicationError, setMedicationError] = useState('')
  const [initialHistory] = useState(loadHistory)
  const [timestamps, setTimestamps] = useState(initialHistory.timestamps)
  const [error, setError] = useState(initialHistory.error)
  const [reminderStarted, setReminderStarted] = useState(false)
  const [spokenText, setSpokenText] = useState('')
  const [spokenEnglish, setSpokenEnglish] = useState('')
  const [answerFeedback, setAnswerFeedback] = useState('')
  const unsuccessfulAttempts = useRef(0)
  const shouldEvaluateAnswer = useRef(false)
  const [speechError, setSpeechError] = useState('')
  const recognitionRef = useRef<Recognition | null>(null)
  const [listening, setListening] = useState(false)
  const [transcript, setTranscript] = useState('')
  const [recognitionError, setRecognitionError] = useState('')
  const [listeningStatus, setListeningStatus] = useState('')
  const clearListeningTimers = useRef<() => void>(() => {})
  const speechVersion = useRef(0)
  const listeningDelay = useRef<number | undefined>(undefined)
  const speechRef = useRef<SpeechSynthesisUtterance | null>(null)
  const voiceOccurrence = useRef<string | null>(null)
  const voicePhrase = useRef('')
  const startRequest = useRef<Promise<void> | null>(null)
  const activeReminder = useActiveReminder(subscriptionId, () => {
    cancelSpeech()
    cancelListening()
    voiceOccurrence.current = null
    setReminderStarted(false)
  })
  const [speechEvents, setSpeechEvents] = useState<string[]>(() => {
    try {
      const saved: unknown = JSON.parse(localStorage.getItem(SPEECH_EVENTS_KEY) ?? '[]')
      return Array.isArray(saved)
        ? saved.filter((event): event is string => typeof event === 'string' && event.length < 500).slice(-40)
        : []
    } catch {
      return []
    }
  })
  const speechEventHistory = useRef(speechEvents)
  const recognitionStage = useRef('idle')
  const [speechAttempts, setSpeechAttempts] = useState<SpeechAttempt[]>([])
  const attemptNumber = useRef(0)

  function traceSpeech(event: string) {
    const time = new Date().toLocaleString('en-US', { timeZone: 'America/New_York' })
    const context = `visibility=${document.visibilityState}; focused=${document.hasFocus()}; recognition=${recognitionStage.current}`
    const events = [...speechEventHistory.current.slice(-39), `${time} ET ${event} [${context}]`]
    speechEventHistory.current = events
    setSpeechEvents(events)
    try {
      localStorage.setItem(SPEECH_EVENTS_KEY, JSON.stringify(events))
    } catch {
      // Diagnostics must not interrupt the reminder if storage is unavailable.
    }
  }

  function beginAttempt(trigger: string) {
    const attempt: SpeechAttempt = {
      id: ++attemptNumber.current,
      startedAt: new Date().toLocaleTimeString(),
      trigger,
      expectedPhrase: voicePhrase.current || medication.phrase,
      interimText: '',
      finalText: '',
      hasFinal: false,
      outcome: 'Waiting for question speech to finish',
    }
    setSpeechAttempts((attempts) => [...attempts.slice(-1), attempt])
  }

  function updateAttempt(patch: Partial<SpeechAttempt>, id = attemptNumber.current) {
    setSpeechAttempts((attempts) => attempts.map((attempt) =>
      attempt.id === id ? { ...attempt, ...patch } : attempt))
  }

  function cancelSpeech() {
    speechVersion.current++
    window.clearTimeout(listeningDelay.current)
    if (speechRef.current) {
      speechRef.current.onstart = null
      speechRef.current.onend = null
      speechRef.current.onerror = null
      speechRef.current = null
    }
    window.speechSynthesis?.cancel()
  }

  const pauseForBackground = useEffectEvent(() => {
    traceSpeech('App hidden: cancelled speech and listening')
    cancelSpeech()
    cancelListening()
    voiceOccurrence.current = null
    setReminderStarted(false)
  })

  const tracePageEvent = useEffectEvent((event: string) => traceSpeech(event))

  useEffect(() => {
    let active = true
    queueMicrotask(() => {
      if (active) tracePageEvent('Page session initialized; previous stage log retained')
    })
    function visibilityChanged() {
      tracePageEvent('visibilitychange')
      if (document.visibilityState !== 'visible') pauseForBackground()
    }
    function pageHidden() {
      tracePageEvent('pagehide')
      pauseForBackground()
    }
    function pageShown() {
      tracePageEvent('pageshow')
      visibilityChanged()
    }
    function focusChanged(event: Event) {
      tracePageEvent(`Window ${event.type}`)
    }
    document.addEventListener('visibilitychange', visibilityChanged)
    window.addEventListener('pagehide', pageHidden)
    window.addEventListener('pageshow', pageShown)
    window.addEventListener('blur', focusChanged)
    window.addEventListener('focus', focusChanged)
    return () => {
      active = false
      document.removeEventListener('visibilitychange', visibilityChanged)
      window.removeEventListener('pagehide', pageHidden)
      window.removeEventListener('pageshow', pageShown)
      window.removeEventListener('blur', focusChanged)
      window.removeEventListener('focus', focusChanged)
    }
  }, [])

  useEffect(() => {
    const version = speechVersion
    const delayedListening = listeningDelay
    const speech = speechRef
    return () => {
      version.current++
      window.clearTimeout(delayedListening.current)
      if (speech.current) {
        speech.current.onstart = null
        speech.current.onend = null
        speech.current.onerror = null
        speech.current = null
      }
      window.speechSynthesis?.cancel()
      clearListeningTimers.current()
      const recognition = recognitionRef.current
      if (recognition) {
        recognition.onstart = null
        recognition.onaudiostart = null
        recognition.onaudioend = null
        recognition.onspeechstart = null
        recognition.onresult = null
        recognition.onerror = null
        recognition.onend = null
        try { recognition.abort() } catch { /* Already stopped. */ }
      }
    }
  }, [])

  function startListening() {
    if (document.visibilityState !== 'visible') return
    if (recognitionRef.current) return
    const expectedPhrase = voicePhrase.current
    cancelSpeech()
    recognitionStage.current = 'start-requested (permission may be pending)'
    traceSpeech('Microphone start requested')
    const attemptId = attemptNumber.current
    updateAttempt({ outcome: 'Microphone start requested' }, attemptId)

    const speechWindow = window as Window & {
      SpeechRecognition?: RecognitionConstructor
      webkitSpeechRecognition?: RecognitionConstructor
    }
    const SpeechRecognition =
      speechWindow.SpeechRecognition ?? speechWindow.webkitSpeechRecognition

    setRecognitionError('')
    if (!SpeechRecognition) {
      recognitionStage.current = 'unavailable'
      updateAttempt({ outcome: 'Speech recognition unavailable' }, attemptId)
      setListeningStatus('')
      setRecognitionError(
        '此浏览器不支持语音识别，请使用“查看答案”。 / Speech recognition is unavailable. Use Show answer.',
      )
      return
    }

    const recognition = new SpeechRecognition()
    recognition.lang = 'zh-CN'
    recognition.continuous = true
    recognition.interimResults = true

    let sessionText = ''
    let recognitionFailed = false
    shouldEvaluateAnswer.current = true
    setTranscript('')
    setAnswerFeedback('')
    let endingMessage = '聆听已结束，您可以继续回答。 / Listening ended. You can continue.'
    let noSpeechTimer: number | undefined
    let silenceTimer: number | undefined
    let maximumTimer: number | undefined
    let finishTimer: number | undefined
    let stopping = false

    function clearTimers() {
      window.clearTimeout(noSpeechTimer)
      window.clearTimeout(silenceTimer)
      window.clearTimeout(maximumTimer)
      window.clearTimeout(finishTimer)
    }

    function complete(forceAbort = false) {
      if (recognitionRef.current !== recognition) return
      clearTimers()
      recognitionRef.current = null
      recognition.onstart = null
      recognition.onaudiostart = null
      recognition.onaudioend = null
      recognition.onspeechstart = null
      recognition.onresult = null
      recognition.onerror = null
      recognition.onend = null
      if (forceAbort) {
        try { recognition.abort() } catch { /* Already stopped. */ }
      }
      setListening(false)
      recognitionStage.current = forceAbort ? 'aborted' : 'ended'
      traceSpeech(forceAbort ? 'Recognition released by abort' : 'Recognition ended')
      setListeningStatus(endingMessage)
      const evaluate = shouldEvaluateAnswer.current && !recognitionFailed &&
        document.visibilityState === 'visible'
      shouldEvaluateAnswer.current = false
      if (recognitionFailed) {
        voiceOccurrence.current = null
        setReminderStarted(false)
      }
      if (evaluate) {
        updateAttempt({
          finalText: sessionText,
          outcome: sessionText.trim() ? classifyAnswer(sessionText, expectedPhrase) : 'No final text to evaluate',
        }, attemptId)
      }
      if (evaluate) evaluateAnswer(sessionText)
    }

    function finish(message: string) {
      if (recognitionRef.current !== recognition || stopping) return
      stopping = true
      recognitionStage.current = 'stopping'
      traceSpeech('App requested recognition.stop()')
      endingMessage = message
      clearTimers()
      setListeningStatus('正在结束聆听… / Finishing…')
      // Some browsers omit onend after stop; do not leave controls stuck.
      finishTimer = window.setTimeout(() => complete(true), 1_500)
      try {
        recognition.stop()
      } catch {
        complete(true)
      }
    }

    function heardSpeech() {
      window.clearTimeout(noSpeechTimer)
      window.clearTimeout(silenceTimer)
      silenceTimer = window.setTimeout(() => {
        finish('回答已结束。 / Answer finished.')
      }, 5_000)
    }

    clearListeningTimers.current = clearTimers

    recognition.onstart = () => {
      if (recognitionRef.current !== recognition || stopping) return
      recognitionStage.current = 'started'
      setListeningStatus('正在聆听… / Listening…')
      traceSpeech('Recognition started')
      updateAttempt({ outcome: 'Listening' }, attemptId)
      noSpeechTimer = window.setTimeout(() => {
        finish('未检测到语音，请再试一次。 / No speech detected. Please try again.')
      }, 10_000)
      maximumTimer = window.setTimeout(() => {
        finish('已达到一分钟。您可以继续回答。 / One-minute limit reached. You can continue.')
      }, 60_000)
    }
    recognition.onaudiostart = () => {
      if (recognitionRef.current === recognition) traceSpeech('Microphone audio capture started')
    }
    recognition.onaudioend = () => {
      if (recognitionRef.current === recognition) traceSpeech('Microphone audio capture ended')
    }
    recognition.onspeechstart = () => {
      if (recognitionRef.current === recognition && !stopping) heardSpeech()
    }
    recognition.onresult = (event) => {
      if (recognitionRef.current !== recognition) return
      traceSpeech('Recognition result received')
      const phrases: string[] = []
      const finalPhrases: string[] = []
      const interimPhrases: string[] = []
      for (let index = 0; index < event.results.length; index++) {
        phrases.push(event.results[index][0].transcript)
        if (event.results[index].isFinal) finalPhrases.push(event.results[index][0].transcript)
        else interimPhrases.push(event.results[index][0].transcript)
      }
      sessionText = finalPhrases.filter(Boolean).join(' ')
      const heard = phrases.filter(Boolean).join(' ')
      setTranscript(heard)
      const interimText = interimPhrases.filter(Boolean).join(' ')
      updateAttempt({
        ...(interimText ? { interimText } : {}),
        finalText: sessionText,
        hasFinal: finalPhrases.length > 0,
        outcome: stopping ? 'Finishing recognition' : 'Recognition text received',
      }, attemptId)
      if (!stopping && heard.trim()) {
        heardSpeech()
        if (sessionText.trim() && classifyAnswer(sessionText, expectedPhrase) !== 'unmatched') {
          finish('回答已结束。 / Answer finished.')
        }
      }
    }
    recognition.onerror = (event) => {
      if (recognitionRef.current !== recognition) return
      recognitionStage.current = `error:${event.error}`
      traceSpeech(`Recognition error: ${event.error}`)
      updateAttempt({ outcome: `Recognition error: ${event.error}` }, attemptId)
      if (
        (event.error === 'no-speech' || event.error === 'aborted') &&
        document.visibilityState === 'visible'
      ) {
        // Preserve a final answer if the browser reports an error during our stop.
        if (!stopping) sessionText = ''
        complete(true)
        return
      }
      recognitionFailed = true
      clearTimers()
      endingMessage = ''
      setListeningStatus('')
      if (event.error === 'not-allowed') {
        setRecognitionError(
          '麦克风或语音权限被拒绝，请使用“查看答案”。 / Microphone or speech access denied. Use Show answer.',
        )
      } else if (event.error === 'no-speech') {
        setRecognitionError('未检测到语音，请再试一次。 / No speech detected. Please try again.')
      } else {
        setRecognitionError(
          `语音识别失败，请再试一次。 / Speech recognition failed (${event.error}). Please try again.`,
        )
      }
      complete(true)
    }
    recognition.onend = () => complete()
    recognitionRef.current = recognition
    setListening(true)
    setListeningStatus('正在开启麦克风… / Starting microphone…')

    try {
      recognition.start()
    } catch {
      recognitionStage.current = 'start-threw'
      traceSpeech('Recognition start threw an error')
      updateAttempt({ outcome: 'Recognition start threw an error' }, attemptId)
      shouldEvaluateAnswer.current = false
      clearTimers()
      recognitionRef.current = null
      setListening(false)
      setListeningStatus('')
      voiceOccurrence.current = null
      setReminderStarted(false)
      setRecognitionError('无法开始聆听，请再试一次。 / Could not start listening. Please try again.')
    }
  }

  function cancelListening() {
    shouldEvaluateAnswer.current = false
    clearListeningTimers.current()
    const recognition = recognitionRef.current
    recognitionRef.current = null
    if (recognition) {
      traceSpeech('App requested recognition.abort()')
      recognitionStage.current = 'cancelled by app'
      recognition.onstart = null
      recognition.onaudiostart = null
      recognition.onaudioend = null
      recognition.onspeechstart = null
      recognition.onresult = null
      recognition.onerror = null
      recognition.onend = null
      try { recognition.abort() } catch { /* Already stopped. */ }
    }
    setListening(false)
    setListeningStatus('')
  }

  function switchTab(nextTab: 'elder' | 'caregiver') {
    if (nextTab !== 'elder') {
      shouldEvaluateAnswer.current = false
      cancelSpeech()
      cancelListening()
      voiceOccurrence.current = null
      setReminderStarted(false)
    }
    setActiveTab(nextTab)
    window.requestAnimationFrame(() => {
      document.getElementById(nextTab === 'caregiver' ? 'back-to-reminder' : 'screen-heading')?.focus()
    })
  }

  const reminderPrompt = '现在该吃药了。你记得该吃什么药吗？'

  function speak(text: string, english: string, afterSpeech?: () => void) {
    if (document.visibilityState !== 'visible') return
    cancelSpeech()
    const version = speechVersion.current
    const attemptId = attemptNumber.current
    cancelListening()
    traceSpeech(afterSpeech ? 'Question speech requested' : 'Answer or confirmation speech requested')
    setSpokenText(text)
    setSpokenEnglish(english)
    setSpeechError('')

    if (
      !('speechSynthesis' in window) ||
      !('SpeechSynthesisUtterance' in window)
    ) {
      if (afterSpeech) updateAttempt({ outcome: 'Speech playback unavailable' }, attemptId)
      if (afterSpeech) {
        voiceOccurrence.current = null
        setReminderStarted(false)
      }
      setSpeechError('无法播放语音，请阅读文字。 / Speech playback is unavailable. Please read the text.')
      return
    }

    const utterance = new SpeechSynthesisUtterance(text)
    speechRef.current = utterance
    utterance.lang = 'zh-CN'
    utterance.rate = 0.85
    utterance.volume = 1
    utterance.onstart = () => {
      if (speechRef.current === utterance) traceSpeech('Speech started')
    }
    utterance.onend = () => {
      if (speechRef.current !== utterance || version !== speechVersion.current) return
      speechRef.current = null
      traceSpeech('Speech ended')
      if (document.visibilityState === 'visible') afterSpeech?.()
    }

    utterance.onerror = (event) => {
      if (speechRef.current !== utterance || version !== speechVersion.current) return
      speechRef.current = null
      traceSpeech(`Speech error: ${event.error}`)
      if (afterSpeech) updateAttempt({ outcome: `Speech error: ${event.error}` }, attemptId)
      if (event.error !== 'canceled' && event.error !== 'interrupted') {
        if (afterSpeech) {
          voiceOccurrence.current = null
          setReminderStarted(false)
        }
        setSpeechError('语音播放失败，请阅读文字。 / Speech playback failed. Please read the text.')
      }
    }

    window.speechSynthesis.speak(utterance)
  }

  function listenAfterPrompt() {
    const version = speechVersion.current
    traceSpeech('Microphone scheduled after half-second pause')
    updateAttempt({ outcome: 'Question finished; microphone startup pending' })
    window.clearTimeout(listeningDelay.current)
    listeningDelay.current = window.setTimeout(() => {
      if (version === speechVersion.current && document.visibilityState === 'visible') startListening()
    }, 500)
  }

  function startReminder() {
    const reminder = activeReminder.reminder
    if (!reminder || activeReminder.busy || voiceOccurrence.current ||
      Date.parse(reminder.expires_at) <= Date.now()) return
    voiceOccurrence.current = reminder.id
    voicePhrase.current = reminder.medication_phrase
    // Speak synchronously from the tap; waiting for fetch would lose iOS activation.
    startRequest.current = activeReminder.change('start-reminder', reminder.id)
    void startRequest.current.catch(() => {})
    beginAttempt('manual')
    unsuccessfulAttempts.current = 0
    setTranscript('')
    setAnswerFeedback('')
    setRecognitionError('')
    setReminderStarted(true)
    speak(reminderPrompt, 'It is time for your medication. Do you remember which medicine?', listenAfterPrompt)
  }

  const openNotificationReminder = useEffectEvent(() => {
    traceSpeech('Notification tap received')
    caregiverDialog.current?.close()
    setSettingsMenuOpen(false)
    switchTab('elder')
    // Refreshing the same occurrence preserves an interaction already underway.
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
    })().catch(() => {}) // The hook displays failures and invalidates the local interaction.
  }

  function showAnswer() {
    const reminder = activeReminder.reminder
    if (!reminder || activeReminder.busy || Date.parse(reminder.expires_at) <= Date.now()) return
    if (!voiceOccurrence.current) {
      voiceOccurrence.current = reminder.id
      voicePhrase.current = reminder.medication_phrase
      startRequest.current = activeReminder.change('start-reminder', reminder.id)
      void startRequest.current.catch(() => {})
      setReminderStarted(true)
    }
    unsuccessfulAttempts.current = 0
    speak(`本次安排的药品是：${voicePhrase.current}。`, `The scheduled medicine is: ${voicePhrase.current}.`)
    finishInteraction()
  }

  function evaluateAnswer(text: string) {
    if (!text.trim()) {
      retryOrShowAnswer(true)
      return
    }

    const result = classifyAnswer(text, voicePhrase.current)
    if (result === 'help') {
      setAnswerFeedback('下面是本次安排的药品。 / Here is the scheduled medicine.')
      showAnswer()
    } else if (result === 'correct') {
      unsuccessfulAttempts.current = 0
      setAnswerFeedback('回答正确。 / Correct answer.')
      speak('对，这是本次安排的药。', 'Yes, that is the scheduled medicine.')
      finishInteraction()
    } else {
      retryOrShowAnswer(false)
    }
  }

  function retryOrShowAnswer(noAnswer: boolean) {
    unsuccessfulAttempts.current += 1
    if (unsuccessfulAttempts.current >= 2) {
      setAnswerFeedback('下面是本次安排的药品。 / Here is the scheduled medicine.')
      showAnswer()
      return
    }

    beginAttempt('manual / automatic retry')
    setRecognitionError('')
    setAnswerFeedback(noAnswer
      ? '没有听清，请再说一次。 / I did not catch that. Please try once more.'
      : '未能匹配保存的药品名称，请再试一次。 / Could not match the saved medication phrase. Please try once more.')
    speak(
      noAnswer ? '没有听清，请再说一次。现在该吃什么药？' : '请再想一想，现在该吃什么药？',
      noAnswer
        ? 'I did not catch that. Please say again: which medicine is scheduled?'
        : 'Please think again. Which medicine is scheduled now?',
      listenAfterPrompt,
    )
  }

  async function saveMedication(event: React.SubmitEvent<HTMLFormElement>) {
    event.preventDefault()

    const nextMedication = { phrase: phrase.trim(), time }

    if (!scheduleReady || !subscriptionId || !scheduleId || !testCredential) {
      setMedicationError('Enter the test credential and enable notifications to load the schedule first.')
      return
    }
    if (!nextMedication.phrase || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) {
      setMedicationError('Enter a medication phrase and valid reminder time.')
      setMedicationMessage('')
      return
    }

    setMedicationBusy(true)
    setMedicationMessage('')
    setMedicationError('')
    try {
      const result = await callPushFunction({
        action: 'save-schedule',
        scheduleId,
        medicationPhrase: nextMedication.phrase,
        reminderTime: nextMedication.time,
        subscriptionId,
      })
      if (result.scheduleId !== scheduleId) {
        throw new Error('Invalid schedule save response.')
      }
      setMedication(nextMedication)
      setMedicationError('')
      setMedicationMessage('Schedule saved to Supabase.')
    } catch (error) {
      setMedicationError(error instanceof Error ? error.message : 'Schedule could not be saved. Please try again.')
      setMedicationMessage('')
    } finally {
      setMedicationBusy(false)
    }
  }

  function simulateOpening() {
    const nextTimestamps = [
      new Date().toISOString(),
      ...timestamps,
    ]

    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(nextTimestamps))
      setTimestamps(nextTimestamps)
      setError('')
    } catch {
      setError('The opening could not be saved. Please try again.')
    }
  }

  return (
    <main>
      <header className="screen-header">
      <h1 id="screen-heading" tabIndex={-1}>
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
      <section aria-label="Reminder interaction">

        {!reminderStarted && activeReminder.reminder && <button
          type="button"
          onClick={() => startReminder()}
          disabled={activeReminder.busy || pushBusy || medicationBusy}
        >
          <BilingualText text={activeReminder.reminder.started_at
            ? '继续提醒 / Resume reminder' : '开始提醒 / Start reminder'} />
        </button>}
        {!reminderStarted && !activeReminder.reminder && !activeReminder.error &&
          <p><BilingualText text="暂无用药提醒 / No active reminder" /></p>}
        {activeReminder.error && <p role="alert"><BilingualText
          text="暂时无法载入提醒，请稍后重试。 / Unable to load the reminder. Please try again." /></p>}

        {reminderStarted && (
          <>
            <p role="status">
              <BilingualText text={`${spokenText} / ${spokenEnglish}`} />
            </p>

            <p role="status">
              {listening && '● '}
              <BilingualText text={listeningStatus} />
            </p>
            {answerFeedback && <p role="status"><BilingualText text={answerFeedback} /></p>}
          </>
        )}

        {activeReminder.reminder && (reminderStarted || activeReminder.reminder.started_at) &&
          <button type="button" onClick={showAnswer} disabled={activeReminder.busy}>
            <BilingualText text="查看答案 / Show answer" />
          </button>}
        {recognitionError && <p role="alert"><BilingualText text={recognitionError} /></p>}
        {speechError && <p role="alert"><BilingualText text={speechError} /></p>}
      </section>
      </div>

      <div id="caregiver-panel" hidden={activeTab !== 'caregiver'}>
      <button id="back-to-reminder" className="return-button" type="button" onClick={() => switchTab('elder')}>
        <BilingualText text="返回提醒 / Back to reminder" />
      </button>
      {!medication.phrase && <p>Medication setup is not loaded. Enter the test credential and enable notifications below.</p>}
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
        <button type="button" onClick={() => {
          speechEventHistory.current = []
          setSpeechEvents([])
          try { localStorage.removeItem(SPEECH_EVENTS_KEY) } catch { /* Storage unavailable. */ }
        }}>Clear event log</button>
        <ol>{speechEvents.map((event, index) => <li key={index}>{event}</li>)}</ol>
      </details>
      <section aria-labelledby="push-heading">
        <h2 id="push-heading">Notification setup and testing</h2>
        <p>
          <label>
            Test credential
            <br />
            <input
              type="password"
              value={testCredential}
              autoComplete="off"
              onChange={(event) => {
                scheduleLoadVersion.current++
                setTestCredential(event.target.value)
                setSubscriptionId('')
                setScheduleReady(false)
                setScheduleId('')
                setMedication({ phrase: '', time: '' })
                setPhrase('')
                setTime('')
                setMedicationMessage('')
                setMedicationError('')
                setPushStatus('')
              }}
              disabled={pushBusy || medicationBusy || listening}
            />
          </label>
        </p>
        <button
          type="button"
          onClick={enableNotifications}
          disabled={pushBusy || medicationBusy || listening || !testCredential}
        >
          Enable notifications
        </button>
        {' '}
        <button
          type="button"
          onClick={sendTestNotification}
          disabled={pushBusy || medicationBusy || !subscriptionId || !testCredential}
        >
          Send test notification
        </button>
        <p role="status">{pushBusy ? 'Working…' : pushStatus}</p>
      </section>

      <section aria-labelledby="medication-heading">
        <h2 id="medication-heading">Medication setup</h2>
        <p>Enable notifications above to load this device's saved schedule. Times use Eastern Time.</p>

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
                disabled={!scheduleReady || medicationBusy || pushBusy || listening}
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
                disabled={!scheduleReady || medicationBusy || pushBusy || listening}
                value={time}
                onChange={(event) => {
                  setTime(event.target.value)
                  setMedicationMessage('')
                }}
                required
              />
            </label>
          </p>

          <button type="submit" disabled={!scheduleReady || medicationBusy || pushBusy || listening}>
            {medicationBusy ? 'Saving…' : 'Save schedule'}
          </button>
        </form>

        {medicationError && <p role="alert">{medicationError}</p>}
        {medicationMessage && <p role="status">{medicationMessage}</p>}

        {medication.phrase && (
          <p>
            Saved: {medication.phrase} — {medication.time} daily (Eastern Time)
          </p>
        )}
      </section>

      <button
        type="button"
        onClick={simulateOpening}
        disabled={Boolean(initialHistory.error)}
      >
        Simulate box opening
      </button>

      {error && <p role="alert">{error}</p>}

      <h2>Box-opening history</h2>

      {timestamps.length === 0 ? (
        <p>No opening events to display.</p>
      ) : (
        <ul>
          {timestamps.map((timestamp, index) => (
            <li key={index}>
              <time dateTime={timestamp}>
                {new Date(timestamp).toLocaleString()}
              </time>
            </li>
          ))}
        </ul>
      )}
      </div>
    </main>
  )
}

export default App
