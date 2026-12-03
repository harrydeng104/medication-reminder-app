import assert from 'node:assert/strict'
import { test } from 'node:test'
import { VoiceController, classifyAnswer } from '../src/useSpeechInteraction.ts'

// A deterministic browser adapter: stop/cancel request shutdown, but only an
// explicit end event releases the simulated native resource.
function browser() {
  let now = 0, next = 0, nativeSpeech = null, nativeCapture = null
  const timers = new Map(), speech = [], capture = [], storage = new Map(), listeners = new Map()
  let completions = 0
  const document = {
    visibilityState: 'visible', hasFocus: () => true,
    addEventListener: (name, handler) => listeners.set(name, handler),
    removeEventListener: (name) => listeners.delete(name),
  }
  class Recognition {
    stops = 0; aborts = 0; started = false
    start() {
      assert.equal(nativeSpeech, null, 'microphone must not start over speech')
      assert.equal(nativeCapture, null, 'only one recognition request may exist')
      nativeCapture = this
      capture.push(this)
    }
    stop() { this.stops++ }
    abort() { this.aborts++ }
  }
  const window = {
    SpeechSynthesisUtterance: class { constructor(text) { this.text = text } }, SpeechRecognition: Recognition,
    speechSynthesis: {
      speak(utterance) {
        assert.equal(nativeCapture, null, 'speech must wait for native microphone end')
        assert.equal(nativeSpeech, null, 'only one utterance may run')
        nativeSpeech = utterance
        speech.push(utterance)
        utterance.onstart?.()
      },
      cancel() { /* Browser cancellation may finish asynchronously. */ },
    },
    setTimeout(fn, delay) { const id = ++next; timers.set(id, { fn, at: now + delay }); return id },
    clearTimeout(id) { timers.delete(id) },
    addEventListener: (name, handler) => listeners.set(name, handler),
    removeEventListener: (name) => listeners.delete(name),
  }
  globalThis.window = window
  globalThis.document = document
  globalThis.localStorage = {
    getItem: (key) => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value),
    removeItem: (key) => storage.delete(key),
  }
  globalThis.SpeechSynthesisUtterance = window.SpeechSynthesisUtterance
  const voice = new VoiceController()
  voice.setCompletionHandler(() => { completions++ })
  const detach = voice.attach()
  function tick(ms) {
    const end = now + ms
    for (;;) {
      const entry = [...timers].filter(([, timer]) => timer.at <= end).sort((a, b) => a[1].at - b[1].at)[0]
      if (!entry) break
      now = entry[1].at
      timers.delete(entry[0])
      entry[1].fn()
    }
    now = end
  }
  function speechEnd() {
    const utterance = nativeSpeech
    assert.ok(utterance)
    nativeSpeech = null
    utterance.onend?.()
  }
  function micStart() {
    assert.ok(nativeCapture)
    nativeCapture.started = true
    nativeCapture.onstart?.()
    nativeCapture.onaudiostart?.()
  }
  function micEnd() {
    const engine = nativeCapture
    assert.ok(engine)
    nativeCapture = null
    if (engine.started) engine.onaudioend?.()
    engine.onend?.()
  }
  function result(text, isFinal = true) {
    nativeCapture.onresult?.({ results: [{ isFinal, 0: { transcript: text } }] })
  }
  function listening() {
    assert.equal(voice.start('药'), true)
    speechEnd()
    tick(500)
    micStart()
  }
  return { voice, tick, speechEnd, micStart, micEnd, result, listening, speech, capture,
    hide() { document.visibilityState = 'hidden'; listeners.get('visibilitychange')() },
    foreground() { document.visibilityState = 'visible'; listeners.get('pageshow')() },
    error(code) { nativeCapture.onerror?.({ error: code }) },
    get completions() { return completions }, detach }
}

test('voice transitions are serialized and cancellation discards queued work', async (t) => {
  await t.test('question -> microphone -> native end -> release pause -> confirmation', () => {
    const b = browser()
    b.listening()
    b.result('要')
    assert.equal(b.capture[0].stops, 1)
    assert.equal(b.speech.length, 1)
    b.tick(400)
    assert.equal(b.speech.length, 1)
    b.micEnd()
    b.tick(499)
    assert.equal(b.speech.length, 1)
    b.tick(1)
    assert.equal(b.speech.length, 2)
    assert.equal(b.completions, 1)
    assert.equal(b.voice.getSnapshot().completed, true)
    assert.equal(b.speech[1].volume, 1)
    b.speechEnd()
    assert.equal(b.voice.getSnapshot().active, false)
    b.tick(60_000)
    assert.equal(b.capture.length, 1)
    b.detach()
  })

  await t.test('permission-pending cancellation never aborts until startup resolves', () => {
    const b = browser()
    b.voice.start('药'); b.speechEnd(); b.tick(500)
    b.hide()
    assert.equal(b.capture[0].aborts, 0)
    b.foreground()
    assert.equal(b.voice.start('药'), false)
    b.micStart()
    assert.equal(b.capture[0].aborts, 1)
    assert.equal(b.voice.start('药'), false)
    b.micEnd(); b.tick(500)
    assert.equal(b.speech.length, 1, 'returning must not resume old speech')
    assert.equal(b.voice.start('药'), true)
    b.speechEnd(); b.tick(500); b.micStart(); b.voice.cancel(); b.micEnd(); b.tick(500)
    b.detach()
  })

  await t.test('Show answer waits for active microphone shutdown, with one pending response', () => {
    const b = browser()
    b.listening()
    b.voice.showAnswer()
    assert.equal(b.voice.showAnswer(), false)
    assert.equal(b.capture[0].aborts, 1)
    assert.equal(b.speech.length, 1)
    assert.equal(b.completions, 1, 'visible answer completes the recall interaction')
    b.micEnd(); b.tick(500)
    assert.equal(b.speech.length, 2)
    b.speechEnd(); b.detach()
  })

  await t.test('leaving during shutdown drops the queued answer audio', () => {
    const b = browser()
    b.listening(); b.voice.showAnswer(); b.hide(); b.micEnd(); b.foreground(); b.tick(60_000)
    assert.equal(b.speech.length, 1)
    assert.equal(b.voice.getSnapshot().active, false)
    b.detach()
  })

  await t.test('a cancelled utterance must end before another can speak', () => {
    const b = browser()
    b.voice.start('药')
    b.voice.showAnswer()
    assert.equal(b.speech.length, 1)
    b.speechEnd()
    assert.equal(b.speech.length, 2)
    b.speechEnd(); b.tick(60_000)
    assert.equal(b.capture.length, 0)
    b.detach()
  })

  await t.test('two silent attempts produce one retry and then the answer', () => {
    const b = browser()
    b.listening(); b.tick(10_000)
    assert.equal(b.speech.length, 1)
    b.micEnd(); b.tick(500)
    assert.equal(b.speech.length, 2)
    b.speechEnd(); b.tick(500); b.micStart(); b.tick(10_000); b.micEnd(); b.tick(500)
    assert.equal(b.speech.length, 3)
    assert.equal(b.completions, 1)
    b.speechEnd(); b.tick(60_000)
    assert.equal(b.capture.length, 2)
    b.detach()
  })

  await t.test('unexpected abort waits for end and shares the retry limit', () => {
    const b = browser()
    b.listening(); b.error('aborted'); b.tick(1000)
    assert.equal(b.speech.length, 1)
    b.micEnd(); b.tick(500); b.speechEnd(); b.tick(500); b.micStart()
    b.result('错误'); b.tick(5000); b.micEnd(); b.tick(500)
    assert.equal(b.completions, 1)
    b.speechEnd(); b.tick(60_000)
    assert.equal(b.capture.length, 2)
    b.detach()
  })

  await t.test('denied permission ends without retry and leaves visual help available', () => {
    const b = browser()
    b.voice.start('药'); b.speechEnd(); b.tick(500); b.error('not-allowed'); b.micEnd(); b.tick(500)
    assert.equal(b.speech.length, 1)
    assert.match(b.voice.getSnapshot().error, /denied/)
    assert.equal(b.voice.showAnswer('药'), true)
    assert.equal(b.completions, 1)
    b.speechEnd(); b.detach()
  })

  await t.test('missing native end blocks new sessions instead of faking shutdown', () => {
    const b = browser()
    b.listening(); b.voice.cancel(); b.tick(5000)
    assert.equal(b.voice.getSnapshot().phase, 'blocked')
    assert.equal(b.voice.start('药'), false)
    b.micEnd(); b.tick(500)
    assert.equal(b.voice.getSnapshot().phase, 'idle')
    assert.equal(b.speech.length, 1)
    b.detach()
  })

  await t.test('Show answer during permission setup waits for the cancelled capture to end', () => {
    const b = browser()
    b.voice.start('药'); b.speechEnd(); b.tick(500)
    b.voice.showAnswer()
    assert.equal(b.completions, 1)
    assert.equal(b.capture[0].aborts, 0)
    assert.equal(b.speech.length, 1)
    b.micStart()
    assert.equal(b.capture[0].aborts, 1)
    b.micEnd(); b.tick(500)
    assert.equal(b.speech.length, 2)
    b.speechEnd(); b.detach()
  })

  await t.test('missing end after graceful stop escalates once and then blocks', () => {
    const b = browser()
    b.listening(); b.result('药'); b.tick(5000)
    assert.equal(b.capture[0].stops, 1)
    assert.equal(b.capture[0].aborts, 1)
    b.tick(5000)
    assert.equal(b.voice.getSnapshot().phase, 'blocked')
    assert.equal(b.speech.length, 1)
    b.micEnd(); b.tick(500)
    assert.equal(b.speech.length, 1, 'timed-out work must stay discarded')
    b.detach()
  })

  await t.test('old completion callbacks cannot advance a newer interaction', () => {
    const b = browser()
    b.voice.start('药')
    const oldEnd = b.speech[0].onend
    b.voice.cancel(); b.speechEnd()
    b.voice.start('药'); oldEnd(); b.tick(1000)
    assert.equal(b.capture.length, 0)
    b.speechEnd(); b.tick(500); b.micStart(); b.voice.cancel(); b.micEnd(); b.tick(500)
    b.detach()
  })

  await t.test('a final answer survives a browser abort during graceful shutdown', () => {
    const b = browser()
    b.listening(); b.result('要'); b.tick(5000)
    assert.equal(b.capture[0].aborts, 1)
    b.error('aborted'); b.micEnd(); b.tick(500)
    assert.equal(b.completions, 1)
    assert.equal(b.speech.length, 2)
    assert.match(b.speech[1].text, /对/)
    b.speechEnd(); b.detach()
  })

  await t.test('speech with a missing end cannot leave an unbounded pending interaction', () => {
    const b = browser()
    b.voice.start('药'); b.tick(65000)
    assert.equal(b.voice.getSnapshot().phase, 'blocked')
    assert.equal(b.voice.start('药'), false)
    b.speechEnd(); b.tick(60000)
    assert.equal(b.capture.length, 0)
    b.detach()
  })
})

test('matching preserves homophones, tones, boundaries, and help priority', () => {
  assert.equal(classifyAnswer('要 要', '药'), 'correct')
  assert.equal(classifyAnswer('降压要', '降压药'), 'correct')
  assert.equal(classifyAnswer('摇', '药'), 'unmatched')
  assert.equal(classifyAnswer('山', '安'), 'unmatched')
  assert.equal(classifyAnswer('不知道是不是药', '药'), 'help')
  assert.equal(classifyAnswer('', '药'), 'unmatched')
})
