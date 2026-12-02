import { useEffect, useRef, useState } from 'react'

const STORAGE_KEY = 'medication-reminder.openings'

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
      [index: number]: { transcript: string }
    }
  }
}

type Recognition = {
  lang: string
  continuous: boolean
  interimResults: boolean
  onstart: (() => void) | null
  onspeechstart: (() => void) | null
  onresult: ((event: RecognitionResultEvent) => void) | null
  onerror: ((event: { error: string }) => void) | null
  onend: (() => void) | null
  start: () => void
  stop: () => void
}

type RecognitionConstructor = new () => Recognition

type Medication = {
  phrase: string
  time: string
}



function normalizeAnswer(text: string) {
  return text.normalize('NFKC').replace(/[\s\p{P}]/gu, '').toLowerCase()
}

function classifyAnswer(
  transcript: string,
  medicationPhrase: string,
): 'correct' | 'help' | 'unmatched' {
  const answer = normalizeAnswer(transcript)
  const expected = normalizeAnswer(medicationPhrase)
  const helpExpressions = [
    '不知道', '不记得', '忘了', '想不起来',
    '告诉我', '帮帮我', '需要帮助', '什么药',
  ]

  if (helpExpressions.some((expression) => answer.includes(expression))) {
    return 'help'
  }
  return expected && answer.includes(expected) ? 'correct' : 'unmatched'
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

function App() {
  const [activeTab, setActiveTab] = useState<'elder' | 'caregiver'>('elder')

  const [testCredential, setTestCredential] = useState('')
  const [subscriptionId, setSubscriptionId] = useState('')
  const [pushStatus, setPushStatus] = useState('')
  const [pushBusy, setPushBusy] = useState(false)
  const [scheduleId, setScheduleId] = useState('')
  const [scheduleReady, setScheduleReady] = useState(false)
  const [medicationBusy, setMedicationBusy] = useState(false)

  async function loadSavedSchedule(deviceId: string) {
    setScheduleReady(false)
    setMedicationMessage('')
    setMedicationError('')
    const result = await callPushFunction({
      action: 'load-schedule',
      subscriptionId: deviceId,
    })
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

  async function callPushFunction(body: object) {
    const response = await fetch(PUSH_FUNCTION_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-test-credential': testCredential,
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
      if (typeof result.subscriptionId !== 'string') {
        throw new Error('Invalid registration response.')
      }
      setSubscriptionId(result.subscriptionId)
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
  const incorrectAttempts = useRef(0)
  const shouldEvaluateAnswer = useRef(false)
  const [speechError, setSpeechError] = useState('')
  const recognitionRef = useRef<Recognition | null>(null)
  const [listening, setListening] = useState(false)
  const [transcript, setTranscript] = useState('')
  const [recognitionError, setRecognitionError] = useState('')
  const [listeningStatus, setListeningStatus] = useState('')
  const clearListeningTimers = useRef<() => void>(() => {})
  const finishListeningRef = useRef<((message: string) => void) | null>(null)

  useEffect(() => {
    return () => {
      clearListeningTimers.current()
      finishListeningRef.current = null
      const recognition = recognitionRef.current
      if (recognition) {
        recognition.onstart = null
        recognition.onspeechstart = null
        recognition.onresult = null
        recognition.onerror = null
        recognition.onend = null
        recognition.stop()
      }
    }
  }, [])

  function startListening() {
    if (recognitionRef.current) return

    const speechWindow = window as Window & {
      SpeechRecognition?: RecognitionConstructor
      webkitSpeechRecognition?: RecognitionConstructor
    }
    const SpeechRecognition =
      speechWindow.SpeechRecognition ?? speechWindow.webkitSpeechRecognition

    setRecognitionError('')
    if (!SpeechRecognition) {
      setListeningStatus('')
      setRecognitionError(
        '此浏览器不支持语音识别，请使用“查看答案”。 / Speech recognition is unavailable. Use Show answer.',
      )
      return
    }

    window.speechSynthesis?.cancel()
    const recognition = new SpeechRecognition()
    recognition.lang = 'zh-CN'
    recognition.continuous = true
    recognition.interimResults = false

    let sessionText = ''
    let recognitionFailed = false
    shouldEvaluateAnswer.current = true
    setTranscript('')
    setAnswerFeedback('')
    let endingMessage = '聆听已结束，您可以继续回答。 / Listening ended. You can continue.'
    let noSpeechTimer: number | undefined
    let maximumTimer: number | undefined

    function clearTimers() {
      window.clearTimeout(noSpeechTimer)
      window.clearTimeout(maximumTimer)
    }

    function finish(message: string) {
      endingMessage = message
      clearTimers()
      setListeningStatus('正在结束聆听… / Finishing…')
      recognition.stop()
    }

    clearListeningTimers.current = clearTimers
    finishListeningRef.current = finish

    recognition.onstart = () => {
      setListeningStatus('正在聆听… / Listening…')
      noSpeechTimer = window.setTimeout(() => {
        finish('未检测到语音，请再试一次。 / No speech detected. Please try again.')
      }, 5_000)
      maximumTimer = window.setTimeout(() => {
        finish('已达到一分钟。您可以继续回答。 / One-minute limit reached. You can continue.')
      }, 60_000)
    }
    recognition.onspeechstart = () => {
      window.clearTimeout(noSpeechTimer)
    }
    recognition.onresult = (event) => {
      window.clearTimeout(noSpeechTimer)
      const phrases: string[] = []
      for (let index = 0; index < event.results.length; index++) {
        phrases.push(event.results[index][0].transcript)
      }
      sessionText = phrases.filter(Boolean).join(' ')
      setTranscript(sessionText)
    }
    recognition.onerror = (event) => {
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
    }
    recognition.onend = () => {
      clearTimers()
      recognitionRef.current = null
      finishListeningRef.current = null
      setListening(false)
      setListeningStatus(endingMessage)
      if (shouldEvaluateAnswer.current && !recognitionFailed) {
        shouldEvaluateAnswer.current = false
        evaluateAnswer(sessionText)
      }
    }
    recognitionRef.current = recognition
    setListening(true)
    setListeningStatus('正在开启麦克风… / Starting microphone…')

    try {
      recognition.start()
    } catch {
      shouldEvaluateAnswer.current = false
      clearTimers()
      recognitionRef.current = null
      finishListeningRef.current = null
      setListening(false)
      setListeningStatus('')
      setRecognitionError('无法开始聆听，请再试一次。 / Could not start listening. Please try again.')
    }
  }

  function stopListening() {
    finishListeningRef.current?.('回答已结束。 / Answer finished.')
  }

  function switchTab(nextTab: 'elder' | 'caregiver') {
    if (nextTab !== 'elder') {
      shouldEvaluateAnswer.current = false
      if (recognitionRef.current) stopListening()
      window.speechSynthesis?.cancel()
    }
    setActiveTab(nextTab)
  }

  function handleTabKey(event: React.KeyboardEvent<HTMLDivElement>) {
    const order = ['elder', 'caregiver'] as const
    const index = order.indexOf(activeTab)
    let nextTab: typeof activeTab
    if (event.key === 'ArrowRight') nextTab = order[(index + 1) % order.length]
    else if (event.key === 'ArrowLeft') nextTab = order[(index + order.length - 1) % order.length]
    else if (event.key === 'Home') nextTab = 'elder'
    else if (event.key === 'End') nextTab = 'caregiver'
    else return
    event.preventDefault()
    switchTab(nextTab)
    document.getElementById(`${nextTab}-tab`)?.focus()
  }

  const reminderPrompt = '现在该吃药了。你记得该吃什么药吗？'

  function speak(text: string, english: string) {
    shouldEvaluateAnswer.current = false
    if (recognitionRef.current) stopListening()
    setSpokenText(text)
    setSpokenEnglish(english)
    setSpeechError('')

    if (
      !('speechSynthesis' in window) ||
      !('SpeechSynthesisUtterance' in window)
    ) {
      setSpeechError('无法播放语音，请阅读文字。 / Speech playback is unavailable. Please read the text.')
      return
    }

    window.speechSynthesis.cancel()

    const utterance = new SpeechSynthesisUtterance(text)
    utterance.lang = 'zh-CN'

    utterance.onerror = (event) => {
      if (event.error !== 'canceled' && event.error !== 'interrupted') {
        setSpeechError('语音播放失败，请阅读文字。 / Speech playback failed. Please read the text.')
      }
    }

    window.speechSynthesis.speak(utterance)
  }

  function startReminder() {
    incorrectAttempts.current = 0
    setTranscript('')
    setAnswerFeedback('')
    setRecognitionError('')
    setReminderStarted(true)
    speak(reminderPrompt, 'It is time for your medication. Do you remember which medicine?')
  }

  function showAnswer() {
    incorrectAttempts.current = 0
    speak(`现在该吃的是：${medication.phrase}。`, `The scheduled medicine is: ${medication.phrase}.`)
  }

  function evaluateAnswer(text: string) {
    if (!text.trim()) {
      setAnswerFeedback('没有识别到回答，请再试一次。 / No answer recognized. Please try again.')
      return
    }

    const result = classifyAnswer(text, medication.phrase)
    if (result === 'help') {
      setAnswerFeedback('下面是本次安排的药品。 / Here is the scheduled medicine.')
      showAnswer()
    } else if (result === 'correct') {
      incorrectAttempts.current = 0
      setAnswerFeedback('回答正确。 / Correct answer.')
      speak('对，这是本次安排的药。', 'Yes, that is the scheduled medicine.')
    } else {
      incorrectAttempts.current += 1
      if (incorrectAttempts.current === 1) {
        setAnswerFeedback('未能匹配保存的药品名称，请再试一次。 / Could not match the saved medication phrase. Please try once more.')
        speak('请再想一想，现在该吃什么药？', 'Please think again. Which medicine is scheduled now?')
      } else {
        setAnswerFeedback('下面是本次安排的药品。 / Here is the scheduled medicine.')
        showAnswer()
      }
    }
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
      <h1>Medication Reminder</h1>

      <div className="role-tabs" role="tablist" aria-label="App sections" onKeyDown={handleTabKey}>
        <button
          id="elder-tab"
          type="button"
          role="tab"
          aria-selected={activeTab === 'elder'}
          aria-controls="elder-panel"
          tabIndex={activeTab === 'elder' ? 0 : -1}
          onClick={() => switchTab('elder')}
        >
          ???? / Reminder
        </button>
        <button
          id="caregiver-tab"
          type="button"
          role="tab"
          aria-selected={activeTab === 'caregiver'}
          aria-controls="caregiver-panel"
          tabIndex={activeTab === 'caregiver' ? 0 : -1}
          onClick={() => switchTab('caregiver')}
        >
          Caregiver
        </button>
      </div>

      <div id="elder-panel" role="tabpanel" aria-labelledby="elder-tab" hidden={activeTab !== 'elder'} tabIndex={0}>
      <section aria-labelledby="reminder-heading">
        <h2 id="reminder-heading">用药提醒 / Reminder</h2>

        <button
          type="button"
          onClick={startReminder}
          disabled={!medication.phrase || pushBusy || medicationBusy}
        >
          开始提醒 / Start reminder
        </button>

        {!medication.phrase && <p>请联系照护者完成设置。 / Ask your caregiver to complete setup.</p>}

        {reminderStarted && (
          <>
            <p lang="zh-CN" role="status">
              {spokenText}
            </p>
            <p lang="en">
              {spokenEnglish}
            </p>

            <button type="button" onClick={() => speak(reminderPrompt, 'It is time for your medication. Do you remember which medicine?')}>
              重复提醒 / Repeat prompt
            </button>

            {' '}

            <button type="button" onClick={showAnswer}>
              查看答案 / Show answer
            </button>

            <p>
              <button type="button" onClick={startListening} disabled={listening}>
                开始回答 / Answer aloud
              </button>
              {' '}
              <button type="button" onClick={stopListening} disabled={!listening}>
                说完了 / Done speaking
              </button>
            </p>

            <p role="status">
              {listening && '● '}
              {listeningStatus}
            </p>
            {transcript && (
              <p role="status">
                识别结果 / Recognized: <span lang="zh-CN">{transcript}</span>
              </p>
            )}
            {recognitionError && <p role="alert">{recognitionError}</p>}
            {answerFeedback && <p role="status">{answerFeedback}</p>}
          </>
        )}

        {speechError && <p role="alert">{speechError}</p>}
      </section>

      </div>

      <div id="caregiver-panel" role="tabpanel" aria-labelledby="caregiver-tab" hidden={activeTab !== 'caregiver'} tabIndex={0}>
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
