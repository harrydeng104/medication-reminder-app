import { useEffect, useLayoutEffect, useState, useSyncExternalStore } from 'react'
import { pinyin } from 'pinyin-pro'

type Phase = 'idle' | 'speaking' | 'waiting-microphone' | 'requesting-microphone' |
  'listening' | 'stopping-microphone' | 'settling' | 'blocked'
type ResultEvent = { results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }
type Recognition = {
  lang: string; continuous: boolean; interimResults: boolean
  onstart: (() => void) | null; onaudiostart: (() => void) | null
  onaudioend: (() => void) | null; onspeechstart: (() => void) | null
  onresult: ((event: ResultEvent) => void) | null
  onerror: ((event: { error: string }) => void) | null; onend: (() => void) | null
  start(): void; stop(): void; abort(): void
}
type Attempt = {
  id: number; startedAt: string; trigger: string; expectedPhrase: string
  interimText: string; finalText: string; hasFinal: boolean; outcome: string
}
type Capture = {
  engine: Recognition; session: number; started: boolean; cancelled: boolean
  stopRequested: 'stop' | 'abort' | null; finishedAnswer: boolean; text: string; error: string
  initialTimer?: number; silenceTimer?: number; maximumTimer?: number; endTimer?: number
}
type Speech = { utterance: SpeechSynthesisUtterance; session: number; question: boolean; cancelled: boolean }
type VoiceView = {
  phase: Phase; active: boolean; completed: boolean; text: string; english: string
  feedback: string; error: string; status: string; transcript: string
  events: string[]; attempts: Attempt[]
}
const EVENTS_KEY = 'medication-reminder.speech-events'
const PROMPT = '现在该吃药了。你记得该吃什么药吗？'

export function normalizeAnswer(text: string) {
  return text.normalize('NFKC').replace(/[\s\p{P}]/gu, '').toLowerCase()
}

export function classifyAnswer(text: string, phrase: string): 'correct' | 'help' | 'unmatched' {
  const answer = normalizeAnswer(text)
  const expected = normalizeAnswer(phrase)
  const help = ['不知道', '不记得', '忘了', '想不起来', '告诉我', '帮帮我', '需要帮助', '什么药']
  if (help.some((word) => answer.includes(word))) return 'help'
  if (!expected) return 'unmatched'
  if (answer.includes(expected)) return 'correct'
  const options = { toneType: 'num', type: 'array' } as const
  const sounds = pinyin(answer, options)
  const target = pinyin(expected, options)
  return sounds.some((_, start) => target.every((sound, offset) => sounds[start + offset] === sound))
    ? 'correct' : 'unmatched'
}

function savedEvents(): string[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(EVENTS_KEY) ?? '[]')
    return Array.isArray(saved)
      ? saved.filter((value): value is string => typeof value === 'string' && value.length < 500).slice(-40)
      : []
  } catch { return [] }
}

// Owns both browser APIs. There is one pending transition, never a FIFO queue.
// Native end events release resources; cancellation only discards intended work.
export class VoiceController {
  onComplete: () => void = () => {}
  setCompletionHandler = (handler: () => void) => { this.onComplete = handler }
  private view: VoiceView = {
    phase: 'idle', active: false, completed: false, text: '', english: '', feedback: '',
    error: '', status: '', transcript: '', events: savedEvents(), attempts: [],
  }
  private listeners = new Set<() => void>()
  private session = 0
  private phrase = ''
  private failures = 0
  private attempt = 0
  private attached = false
  private capture: Capture | null = null
  private speech: Speech | null = null
  private pending: { session: number; run: () => void } | null = null
  private transitionTimer: number | undefined
  private speechEndTimer: number | undefined

  getSnapshot = () => this.view
  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }
  private update(patch: Partial<VoiceView>) {
    this.view = { ...this.view, ...patch }
    this.listeners.forEach((listener) => listener())
  }
  private live(session = this.session) {
    return this.attached && session === this.session && this.view.active && document.visibilityState === 'visible'
  }
  private phase(phase: Phase, status = '') {
    this.update({ phase, status })
    this.trace(`Phase: ${phase}`)
  }
  trace = (event: string) => {
    const time = new Date().toLocaleString('en-US', { timeZone: 'America/New_York' })
    const context = `visibility=${document.visibilityState}; focused=${document.hasFocus()}; phase=${this.view.phase}`
    const events = [...this.view.events.slice(-39), `${time} ET ${event} [${context}]`]
    this.update({ events })
    try { localStorage.setItem(EVENTS_KEY, JSON.stringify(events)) } catch { /* Diagnostics are optional. */ }
  }
  clearEvents = () => {
    this.update({ events: [] })
    try { localStorage.removeItem(EVENTS_KEY) } catch { /* Storage unavailable. */ }
  }
  private beginAttempt(trigger: string) {
    const attempt: Attempt = {
      id: ++this.attempt, startedAt: new Date().toLocaleTimeString(), trigger,
      expectedPhrase: this.phrase, interimText: '', finalText: '', hasFinal: false,
      outcome: 'Waiting for question speech to finish',
    }
    this.update({ attempts: [...this.view.attempts.slice(-1), attempt] })
  }
  private attemptOutcome(patch: Partial<Attempt>) {
    this.update({ attempts: this.view.attempts.map((attempt) =>
      attempt.id === this.attempt ? { ...attempt, ...patch } : attempt) })
  }

  start = (phrase: string): boolean => {
    if (!this.attached || document.visibilityState !== 'visible' || this.view.phase !== 'idle' || this.view.active) return false
    this.session++
    this.phrase = phrase
    this.failures = 0
    this.update({ active: true, completed: false, text: '', english: '', feedback: '', error: '', transcript: '' })
    this.beginAttempt('manual')
    // This call stays synchronous with the user's tap for iOS speech activation.
    this.speak(PROMPT, 'It is time for your medication. Do you remember which medicine?', true)
    return true
  }

  showAnswer = (phrase = this.phrase): boolean => {
    if (!this.attached || document.visibilityState !== 'visible' || this.view.completed) return false
    if (!this.view.active) { this.session++; this.phrase = phrase }
    this.update({ active: true, error: '' })
    this.respond(`本次安排的药品是：${this.phrase}。`, `The scheduled medicine is: ${this.phrase}.`)
    return true
  }

  private respond(text: string, english: string) {
    const blocked = this.view.phase === 'blocked'
    // The answer is provided visibly even when native shutdown delays its audio.
    this.update({ text, english, completed: true, feedback: '' })
    this.onComplete()
    if (blocked) { this.update({ active: false }); return }
    this.pending = { session: this.session, run: () => this.speak(text, english, false) }
    window.clearTimeout(this.transitionTimer)
    this.stopSpeech()
    if (this.capture) {
      this.capture.cancelled = true
      this.stopCapture(this.capture, 'abort')
    } else if (!this.speech) {
      this.flush()
    }
  }

  cancel = (reason = 'Interaction cancelled') => {
    this.session++
    this.pending = null
    window.clearTimeout(this.transitionTimer)
    this.update({ active: false, completed: false, text: '', english: '', feedback: '', status: '' })
    this.trace(reason)
    this.stopSpeech()
    if (this.capture) {
      this.capture.cancelled = true
      this.stopCapture(this.capture, 'abort')
    } else if (!this.speech && this.view.phase !== 'settling') {
      this.phase('idle')
    }
    // If settling was interrupted, keep the short release pause before enabling Start.
    if (!this.capture && !this.speech && this.view.phase === 'settling') this.settle()
  }

  private flush() {
    if (this.capture || this.speech) return
    const next = this.pending
    this.pending = null
    this.phase('idle')
    if (next && this.live(next.session)) next.run()
  }
  private settle() {
    window.clearTimeout(this.transitionTimer)
    this.phase('settling', '正在结束语音操作… / Finishing voice operation…')
    this.transitionTimer = window.setTimeout(() => this.flush(), 500)
  }
  private blocked() {
    this.pending = null
    this.update({ active: false, error: '语音服务尚未结束，请完全关闭并重新打开应用。 / Voice service has not finished. Fully close and reopen the app.' })
    this.phase('blocked')
  }

  private speak(text: string, english: string, question: boolean) {
    if (!this.live()) return
    if (this.capture || this.speech) {
      this.trace('Prevented speech before resource release')
      this.blocked()
      return
    }
    this.update({ text, english })
    if (!('speechSynthesis' in window) || !('SpeechSynthesisUtterance' in window)) {
      this.update({ active: false, error: '无法播放语音，请阅读文字。 / Speech playback is unavailable. Please read the text.' })
      this.phase('idle')
      return
    }
    const utterance = new SpeechSynthesisUtterance(text)
    const job: Speech = { utterance, session: this.session, question, cancelled: false }
    this.speech = job
    utterance.lang = 'zh-CN'
    utterance.rate = 0.85
    utterance.volume = 1
    this.phase('speaking')
    this.trace(question ? 'Question speech requested' : 'Response speech requested')
    utterance.onstart = () => {
      if (this.speech !== job) return
      if (job.cancelled) return
      window.clearTimeout(this.speechEndTimer)
      this.trace('Speech started')
      this.speechEndTimer = window.setTimeout(() => {
        if (this.speech !== job) return
        this.update({ active: false, error: '语音播放未结束，请再试一次。 / Speech playback did not finish. Please try again.' })
        this.stopSpeech()
      }, 60_000)
    }
    utterance.onend = () => this.speechEnded(job)
    utterance.onerror = (event) => {
      if (this.speech !== job) return
      this.trace(`Speech error: ${event.error}`)
      if (!job.cancelled) {
        if (job.question) this.attemptOutcome({ outcome: `Speech error: ${event.error}` })
        this.update({ active: false, error: '语音播放失败，请再试一次。 / Speech playback failed. Please try again.' })
      }
      this.speechEnded(job)
    }
    // A missing start must not leave a silent interaction queued indefinitely.
    this.speechEndTimer = window.setTimeout(() => {
      if (this.speech !== job) return
      this.update({ active: false, error: '语音未能开始，请再试一次。 / Speech did not start. Please try again.' })
      this.stopSpeech()
    }, 5_000)
    try { window.speechSynthesis.speak(utterance) } catch {
      job.cancelled = true
      this.update({ active: false, error: '语音播放失败，请再试一次。 / Speech playback failed. Please try again.' })
      this.speechEnded(job)
    }
  }
  private stopSpeech() {
    const job = this.speech
    if (!job || job.cancelled) return
    job.cancelled = true
    this.trace('App requested speech cancellation; waiting for end')
    window.clearTimeout(this.speechEndTimer)
    this.speechEndTimer = window.setTimeout(() => { if (this.speech === job) this.blocked() }, 5_000)
    try { window.speechSynthesis.cancel() } catch { this.blocked() }
  }
  private speechEnded(job: Speech) {
    if (this.speech !== job) return
    window.clearTimeout(this.speechEndTimer)
    job.utterance.onstart = null
    job.utterance.onend = null
    job.utterance.onerror = null
    this.speech = null
    this.trace('Speech ended')
    if (!job.cancelled && job.question && this.live(job.session)) {
      this.pending = { session: job.session, run: () => this.listen() }
      this.phase('waiting-microphone', '准备聆听… / Getting ready to listen…')
      this.transitionTimer = window.setTimeout(() => this.flush(), 500)
    } else {
      if (!job.question && !job.cancelled && job.session === this.session) this.update({ active: false })
      this.flush()
    }
  }

  private listen() {
    if (!this.live() || this.capture || this.speech) return
    const speechWindow = window as Window & { SpeechRecognition?: new () => Recognition; webkitSpeechRecognition?: new () => Recognition }
    const RecognitionClass = speechWindow.SpeechRecognition ?? speechWindow.webkitSpeechRecognition
    if (!RecognitionClass) {
      this.update({ active: false, error: '此浏览器不支持语音识别，请使用“查看答案”。 / Speech recognition is unavailable. Use Show answer.' })
      return
    }
    let engine: Recognition
    try { engine = new RecognitionClass() } catch {
      this.update({ active: false, error: '无法开始聆听，请再试一次。 / Could not start listening. Please try again.' })
      return
    }
    const capture: Capture = { engine, session: this.session, started: false, cancelled: false, stopRequested: null, finishedAnswer: false, text: '', error: '' }
    this.capture = capture
    engine.lang = 'zh-CN'
    engine.continuous = true
    engine.interimResults = true
    this.update({ transcript: '' })
    this.phase('requesting-microphone', '正在开启麦克风… / Starting microphone…')
    this.attemptOutcome({ outcome: 'Microphone start requested; permission may be pending' })
    engine.onstart = () => {
      if (this.capture !== capture) return
      capture.started = true
      this.trace('Recognition started')
      if (capture.cancelled || !this.live(capture.session)) {
        this.stopCapture(capture, 'abort')
        return
      }
      this.phase('listening', '正在聆听… / Listening…')
      this.attemptOutcome({ outcome: 'Listening' })
      capture.initialTimer = window.setTimeout(() => this.stopCapture(capture, 'stop'), 10_000)
      capture.maximumTimer = window.setTimeout(() => this.stopCapture(capture, 'stop'), 60_000)
    }
    engine.onaudiostart = () => {
      if (this.capture !== capture) return
      capture.started = true
      this.trace('Microphone audio capture started')
      if (capture.cancelled || !this.live(capture.session)) this.stopCapture(capture, 'abort')
    }
    engine.onaudioend = () => { if (this.capture === capture) this.trace('Microphone audio capture ended') }
    engine.onspeechstart = () => { if (this.capture === capture && !capture.stopRequested) this.heardSpeech(capture) }
    engine.onresult = (event) => {
      if (this.capture !== capture || capture.cancelled) return
      const final: string[] = [], interim: string[] = []
      for (let index = 0; index < event.results.length; index++) {
        const result = event.results[index]
        if (result.isFinal) final.push(result[0].transcript)
        else interim.push(result[0].transcript)
      }
      capture.text = final.filter(Boolean).join(' ')
      const provisional = interim.filter(Boolean).join(' ')
      this.update({ transcript: [...final, ...interim].filter(Boolean).join(' ') })
      this.attemptOutcome({ finalText: capture.text, hasFinal: final.length > 0, ...(provisional ? { interimText: provisional } : {}) })
      this.trace('Recognition result received')
      if (!capture.stopRequested && (capture.text.trim() || provisional.trim())) {
        this.heardSpeech(capture)
        if (capture.text.trim() && classifyAnswer(capture.text, this.phrase) !== 'unmatched') this.stopCapture(capture, 'stop')
      }
    }
    engine.onerror = (event) => {
      if (this.capture !== capture) return
      capture.error = event.error
      this.trace(`Recognition error: ${event.error}; waiting for end`)
      this.attemptOutcome({ outcome: `Recognition error: ${event.error}` })
      this.clearCaptureTimers(capture)
      capture.endTimer = window.setTimeout(() => this.blocked(), 5_000)
    }
    engine.onend = () => this.captureEnded(capture)
    try { engine.start() } catch {
      capture.error = 'start-failed'
      this.captureEnded(capture)
    }
  }
  private heardSpeech(capture: Capture) {
    window.clearTimeout(capture.initialTimer)
    window.clearTimeout(capture.silenceTimer)
    capture.silenceTimer = window.setTimeout(() => this.stopCapture(capture, 'stop'), 5_000)
  }
  private clearCaptureTimers(capture: Capture) {
    for (const timer of [capture.initialTimer, capture.silenceTimer, capture.maximumTimer, capture.endTimer]) window.clearTimeout(timer)
  }
  private stopCapture(capture: Capture, mode: 'stop' | 'abort') {
    if (this.capture !== capture || capture.stopRequested === 'abort' || capture.stopRequested === mode) return
    this.clearCaptureTimers(capture)
    if (!capture.started) {
      // Never abort the browser's unresolved permission request or create a
      // replacement recognizer. A later start event will abort this one safely.
      this.trace('Capture cancellation deferred while permission/start is pending')
      this.phase('requesting-microphone', '正在等待麦克风结束启动… / Waiting for microphone startup to finish…')
      capture.endTimer = window.setTimeout(() => { if (this.capture === capture) this.blocked() }, 15_000)
      return
    }
    capture.stopRequested = mode
    if (mode === 'stop') capture.finishedAnswer = true
    this.phase('stopping-microphone', '正在结束聆听… / Finishing listening…')
    this.trace(`App requested recognition.${mode}(); waiting for end`)
    capture.endTimer = window.setTimeout(() => {
      if (this.capture !== capture) return
      if (mode === 'stop') this.stopCapture(capture, 'abort')
      else this.blocked()
    }, 5_000)
    try { capture.engine[mode]() } catch { this.blocked() }
  }
  private captureEnded(capture: Capture) {
    if (this.capture !== capture) return
    this.clearCaptureTimers(capture)
    const engine = capture.engine
    engine.onstart = engine.onaudiostart = engine.onaudioend = engine.onspeechstart = engine.onend = null
    engine.onresult = engine.onerror = null
    this.capture = null
    this.trace('Recognition ended; microphone release pause')
    if (!capture.cancelled && this.live(capture.session)) {
      const recoverable = ['', 'no-speech', 'aborted'].includes(capture.error)
      if (recoverable) {
        const text = capture.error && !capture.finishedAnswer ? '' : capture.text
        this.pending = { session: capture.session, run: () => this.evaluate(text) }
      } else {
        this.update({ active: false, error: capture.error === 'not-allowed'
          ? '麦克风或语音权限被拒绝，请使用“查看答案”。 / Microphone or speech access denied. Use Show answer.'
          : '语音识别失败，请再试一次。 / Speech recognition failed. Please try again.' })
      }
    }
    this.settle()
  }
  private evaluate(text: string) {
    const result = text.trim() ? classifyAnswer(text, this.phrase) : 'unmatched'
    this.attemptOutcome({ outcome: text.trim() ? result : 'No final text to evaluate' })
    if (result === 'correct') {
      this.respond('对，这是本次安排的药。', 'Yes, that is the scheduled medicine.')
    } else if (result === 'help' || ++this.failures >= 2) {
      this.respond(`本次安排的药品是：${this.phrase}。`, `The scheduled medicine is: ${this.phrase}.`)
    } else {
      this.beginAttempt('manual / automatic retry')
      this.update({ error: '' })
      this.speak(text.trim() ? '请再想一想，现在该吃什么药？' : '没有听清，请再说一次。现在该吃什么药？',
        'Please try once more. Which medicine is scheduled now?', true)
    }
  }

  private visibility = () => {
    this.trace('visibilitychange')
    if (document.visibilityState !== 'visible') this.cancel('App hidden')
  }
  private pagehide = () => this.cancel('pagehide')
  private pageshow = () => this.trace('pageshow; waiting for an explicit Start/Resume')
  private focus = (event: Event) => this.trace(`Window ${event.type}`)
  attach = () => {
    this.attached = true
    this.trace('Voice controller attached')
    document.addEventListener('visibilitychange', this.visibility)
    window.addEventListener('pagehide', this.pagehide)
    window.addEventListener('pageshow', this.pageshow)
    window.addEventListener('focus', this.focus)
    window.addEventListener('blur', this.focus)
    return () => {
      this.cancel('Voice controller detached')
      this.attached = false
      document.removeEventListener('visibilitychange', this.visibility)
      window.removeEventListener('pagehide', this.pagehide)
      window.removeEventListener('pageshow', this.pageshow)
      window.removeEventListener('focus', this.focus)
      window.removeEventListener('blur', this.focus)
    }
  }
}

export function useSpeechInteraction(onComplete: () => void) {
  const [controller] = useState(() => new VoiceController())
  useLayoutEffect(() => { controller.setCompletionHandler(onComplete) }, [controller, onComplete])
  useEffect(() => controller.attach(), [controller])
  const view = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot)
  return { ...view, start: controller.start, showAnswer: controller.showAnswer,
    cancel: controller.cancel, trace: controller.trace, clearEvents: controller.clearEvents }
}
