# medication-reminder-app

## Development

The app defaults to the Reminder view. The corner ellipsis opens an option to
enter 设置 / Settings, followed by a bilingual confirmation dialog with
Stay on reminder focused by default. Mandarin labels are centered and bold,
with smaller English translations below. A prominent Back
to reminder button returns in one action. Caregiver setup, notification testing,
schedule editing, simulated openings, history, and transcript diagnostics are
grouped in that view. Notification Setup, Medication Setup, and Box Log each
have a simple bordered container. Collapsed Speech diagnostics is at the bottom.
Mandarin interface labels are enlarged; saved phrases and diagnostic text use
normal text sizing. English
translations remain smaller. The Box Log has a small Updated timestamp rather
than a lengthy loading/record-limit explanation. Public demonstration limitations
remain documented here rather than appearing as a settings-screen notice.
View switches preserve form state and move keyboard focus
to the return button or reminder heading. Entering Caregiver stops active
speech/listening without evaluating an unfinished answer. Confirmation prevents
accidental navigation; it is not authorization. Setup guidance and duplicate
headings are omitted from the elder view. Its Reminder heading is available to
screen readers only, with the ellipsis retained in the corner. Start/Resume is
a large circular button centered in the viewport; it and Back to reminder use
a red fill, contrasting border, raised shadow, and pressed state to look
clickable. During an interaction Show
answer occupies that position with the enlarged Mandarin prompt above it.
When returning to an unfinished interaction, only Resume is shown. Show answer
is available after resuming and as the central fallback if voice fails. Mandarin text is larger, with small English
translations beneath. The no-reminder screen centers 暂无提醒 / No reminder on
a pale red background (`#f8d7da`). The background is pale yellow while a question
is speaking, pale green while listening, and white when ready or displaying an
answer/confirmation. Completed results retain white even after the active
reminder record clears. There is no microphone symbol. Startup
text is retained for screen readers but hidden visually. Listening also
shows 正在听 / Listening beneath the central control. Errors remain
available in Speech diagnostics. A completed answer or confirmation is displayed
alone, without voice errors or recovery instructions. If voice fails before a
result, the old prompt is replaced by one short instruction: Close and reopen
for blocked shutdown, or Please view the answer for other voice failures.
The non-voice answer control remains available for started reminders.
The layout can grow and scroll for long text or small screens.
Voice sequencing is described below.

Requires Node.js compatible with Vite 8 (`^20.19.0` or `>=22.12.0`) and npm.
The initial setup was verified with Node.js 22.17.0 and npm 10.9.2.

```sh
npm install
npm run dev
npm run build
npm run lint
npm run preview
```

Voice-controller regression checks (Node.js 22.6 or newer; verified on 22.17):

```sh
node --experimental-strip-types --test scripts/voice-controller.test.mjs
```

These checks use simulated native start/end events and delayed shutdown. They
verify ordering and cancellation, not actual iPhone permissions or audio routing.

On Windows PowerShell, use `npm.cmd` instead of `npm` if script execution policy
blocks the npm PowerShell wrapper. The build command includes TypeScript checks.
Preview serves an existing production build; it does not build it first.

Medication setup stores multiple daily reminders in Supabase, each with a
familiar Mandarin phrase and Eastern time. Saved times display in 12-hour AM/PM
format; the time-entry control keeps the browser's native format. Enable notifications first; public
registration loads the reminders linked to that subscription. A simple list has
Remove buttons, with one Add reminder form below. Change a reminder by removing
it and adding its replacement; there is no edit mode. Removing
sets `enabled` to false, preserving the schedule and all past sent,
acknowledged, started, and completed occurrence records. It stops future sends
and makes that schedule's unfinished occurrence unavailable. On returning, the
saved device ID/token restores the list without entering a credential.

Only one enabled reminder per time per device is allowed, enforced in the UI and
database. The same phrase may appear at several different times. Medicines due
together use one combined phrase: matching still expects that complete phrase
in order (or its tone-preserving pronunciation), not independent names in any
order. No voice matching changes are included.

Apply `supabase/multiple-reminders.sql` after the existing lifecycle migration,
then deploy `smart-service` and the frontend. The migration adds a unique active
device/time index and updates occurrence expiry and follow-up checks for multiple
schedules. If pre-existing enabled rows share a time on the same device, the
migration fails without deleting them; resolve the conflict manually and rerun.
Schedule endpoints now return a `schedules` array instead of one `schedule`.
New occurrences expire at the next enabled time across the device's reminders.
Existing cutoff snapshots are never extended, but new/edited schedules can
shorten them. A later due time supersedes the earlier interaction even if its
scheduler run is delayed; a completed or removed newer occurrence does not
resurrect an older one. There is still one active interaction, not a queue.
No medication configuration is read from or written to localStorage; previously
saved local configuration is not migrated or deleted. Supabase Cron sends due reminders;
the owner has verified initial scheduled delivery with the screen off/phone locked.
Only an active scheduled occurrence offers Start/Resume. Full sign-in and
caregiver-only permissions remain unfinished.

This milestone version is an intentionally public demonstration using fictional
data. Registration, schedule reads/edits, test sending, and shared opening history
do not require a setup password. The UI uses this browser's registered device;
public backend routes do not enforce caregiver ownership. Knowledge of record IDs
can allow changes to other demonstration schedules or test sends to other
registered devices. FR-001 and NFR-004 are not fulfilled. Private device setup and
authorization are deferred. Before private use, disable public access, revoke
old device tokens/registrations, clear demonstration data, and authorize trusted
devices. No database records are cleared by this revision.

Simulate box opening saves an event ID and the opening timestamp to Supabase's
`box_openings` table for one shared box. Reads and writes are public through the
demo backend; notification registration is not required to use history on another
device. History loads when the page opens and Refresh history fetches
newer records. Successful saves refresh the list. The screen shows the last-loaded
time, Eastern timestamps, and up to 10 newest records; older records remain in
the database without automatic deletion. This is one household's shared history,
not a service for multiple households.

Apply `supabase/box-openings.sql` in the Supabase SQL editor, then replace and
deploy the `smart-service` function using
`supabase/functions/smart-service/index.ts` before deploying the updated app.
The table enables RLS, denies direct public access, and grants only select/insert
to the backend service role. Public Edge Function actions perform history reads
and writes; RLS does not make those public function responses private.

Save/load failures are shown separately. A failed or uncertain save offers Retry
opening save, reusing the original ID and timestamp to prevent duplicates. That
pending event lasts only while the page remains open; there is no durable offline
queue. A history refresh failure keeps the previously loaded list marked as
potentially outdated. Existing localStorage history under
`medication-reminder.openings` is neither uploaded nor deleted. No physical sensor
is connected; the history section identifies the events as demonstrations.

After saving a medication, Start reminder displays and speaks a Mandarin recall
prompt using browser speech synthesis with `zh-CN`. Show answer displays and
speaks the saved medication phrase. Repeat prompt, Answer aloud, and Done speaking
have been removed from the elder interface. Visible
text remains available if speech is unsupported or reports an error. Actual voice
availability and playback on iPhone/iPad have not yet been verified.

After a question finishes, browser-provided Mandarin recognition starts automatically.
Continuous recognition collects multiple phrases within each session, starting
a fresh transcript for each attempt. Initial silence has a
10-second limit; after speech starts, a five-second inactivity timer applies.
Each started session has a
60-second limit. The browser can end recognition earlier. Bilingual Mandarin and
English controls and screen-reader status explain when listening starts or ends;
visible listening feedback is a green background rather than text. No silence
countdown is implemented. Timers are cleared on stop, error,
end, or component cleanup. Permission and recognition failures are shown
on screen. Listed Mandarin help expressions reveal the answer first. Medication
matching accepts the normalized saved phrase within the recognized answer;
otherwise, `pinyin-pro` converts both texts to syllables with tone numbers and
checks for the complete expected syllable sequence. For example, 药 and 要 both
match `yao4`, while different tones remain distinct. Pinyin conversion runs in
the browser with no external API. Context-dependent pronunciations can still
be ambiguous; this is not a guarantee for every homophone or medication name.
Unmatched final text gets one retry
before the configured answer is provided. This is a basic heuristic without
negation handling or general intent understanding; it can misclassify responses.
Incorrect final answers, empty answers, and unexpected browser `no-speech` or
`aborted` errors share a two-attempt total. The first unsuccessful attempt speaks
one retry question and starts listening again; the second provides the configured
answer without opening the microphone. Recoverable errors do not show a technical
error message. Denied permission and other technical errors keep their existing
error path. Backgrounding, caregiver navigation, Show answer, and explicit
cancellation do not trigger recovery. A new Start reminder resets the counter.
The app does not save audio or transcripts outside the in-memory diagnostics.
Browser recognition may send audio to its provider's service; it is not guaranteed
to run locally. Speech recognition and synthesis still use browser APIs;
`pinyin-pro` is used only for text matching. No paid speech integration is used.
Recognition requires actual device testing. See below for scheduled notifications.

Application code is in `src/`,
static public assets are in `public/`, and production output goes to `dist/`.
Formatting tooling has not been configured yet.

## Deployment

### Home Screen web app and notification foundation

On iPhone/iPad, open the deployed site in Safari, select Share → Add to Home
Screen, enable Open as Web App, then select Add. Launch it from the Home Screen.
The manifest supplies the app name, scope, and standalone display; no custom
icons are included yet.

The app registers `public/sw.js` to receive push messages and display a
generic bilingual reminder. Tapping a notification focuses an existing app
window or opens the app. On a tap, the worker sends the existing window an
`open-reminder` message, or opens a new window with `?reminder=1`. React consumes
the flag and opens the elder reminder screen. For an existing window, it closes
caregiver settings and reloads the active occurrence. Reloading the same occurrence
does not interrupt ongoing speech/listening or reset attempts. Every reminder
requires pressing Start reminder or Resume reminder, including notifications in an
already-active page session. Notification taps never start speech or microphone
capture. Start/Resume is offered only for a due, unfinished scheduled occurrence and
plays speech directly from the button tap. All speech uses rate `0.85` and volume
`1`, the API maximum (device volume remains separate). There is no automatic
notification-start timer.
Receiving a push alone does not change the screen or speak.
This also applies to manual test-notification taps. The flag contains no secrets;
acknowledgement still happens separately in the worker. Each occurrence snapshots
its configured medication phrase and next scheduled cutoff.
The current UI still supports one daily schedule per device.
The visible prompt remains available during the interaction. When a recall
question finishes speaking, the app waits half
a second, then attempts Mandarin speech recognition automatically. No custom
beep is played; the device may provide its own microphone activation sound.
This includes the retry question. Answer playback and correct-answer confirmation
do not open the microphone. Start reminder and Show answer are the remaining
elder interaction controls; the three manual speech controls have been removed.
Microphone permission is still required and automatic startup needs device testing.
`src/useSpeechInteraction.ts` owns both speech APIs through one controller:
idle → speaking → waiting for microphone → requesting microphone → listening →
stopping microphone → settling → speaking a response/retry. Only one next action
is retained. A new capture cannot start while an older capture or utterance exists.
Microphone shutdown must report its native end event, followed by a half-second
settling pause, before response audio or another question starts.
Switching to caregiver settings, backgrounding, or invalidating the reminder
discards the pending action. Callbacks still release their native resources but
cannot advance a cancelled interaction. A permission-pending capture is marked
unwanted, without calling abort until recognition/audio capture actually starts;
no replacement recognizer is created while that request remains unresolved.
Hiding the app or leaving the page also cancels speech, recognition, and pending
starts, and returns the interaction to its inactive screen. An unfinished occurrence
is restored from Supabase after backgrounding, reloading, or fully reopening.
Resume reminder restarts the question with a fresh two-attempt allowance; it does
not resume midway through audio or change the first-start timestamp. An occurrence
stops being active on completion or at the next scheduled time (including DST).
No expiry duration is configured by the caregiver. "No active reminder" is shown
otherwise. Active state is checked every 30 seconds while visible, on foregrounding,
when connectivity returns, and after notification taps. A local cutoff timer stops
an interaction when its occurrence expires. Offline starts/resumption are unavailable.
The current speech utterance is retained until completion/error or cancellation;
cancelled playback cannot trigger listening later. Caregiver Speech diagnostics
shows the last 40 timestamped lifecycle events in localStorage, without medication
names, transcript contents, or credentials. Times are Eastern. Each event includes
page visibility, window focus, and the controller phase. Visibility/focus events,
app-issued stop/abort calls, and browser audio-capture start/end events are logged.
A new page-session marker preserves the prior event sequence across reloads;
Clear event log removes it. Storage failure leaves the in-memory log usable.
These events help distinguish missing speech completion from failed microphone
startup and test whether background cancellation interrupts microphone setup.
The browser does not expose a speech-permission-popup event: requesting-microphone
can include permission handling or native startup. It does not confirm that a popup
is visible. A controller-attachment marker alone does not prove a crash.
The same diagnostics section also preserves the last two question/answer attempts
in memory, including manual start or automatic retry, a snapshot of
the saved phrase, last provisional text, final text, whether the browser supplied
a final result, and the last observed stage or matching outcome. Normalized phrase
and final text show the character-comparison inputs. Retries do not clear the
previous attempt. These diagnostic snapshots are not saved locally or uploaded;
refreshing clears them. Diagnostics do not affect speech timing. Matching now
also checks tone-preserving pinyin after the character comparison.
Listening allows 10 seconds for initial speech, then stops five seconds after
the last speech-start or recognition update. This approximates silence from
browser events rather than measuring microphone audio. Interim results extend
that timer, but only final text is evaluated. A final medication match or help
request stops listening immediately; other final answers are evaluated when
listening ends. The one-minute overall limit remains. If Stop has not produced an
end event after five seconds, one Abort is requested. If Abort also omits end,
further voice work is blocked with an explanation; shutdown is never assumed to
have finished just because a timeout elapsed. A cancelled permission-pending
request gets a 15-second diagnostic timeout, without issuing an early Abort.
Speech that never starts is cancelled after five seconds; speech that starts
but never reports completion is cancelled after one minute, then also waits for
native cancellation before another voice operation is permitted.
Late end events can release resources, but discarded work is not revived.
Show answer can still provide visible information while voice work is blocked.
Browser errors, permission issues, and volume changes still require phone testing.
Recovery is bounded to one retry,
with no third listening attempt unless the user presses Start reminder again.
If the schedule cannot load, Start reminder stays disabled; caregiver setup or reload
is needed to recover. No offline schedule copy is used.
During saved-device restoration and the first active-reminder lookup, the elder
screen shows Loading reminder instead of briefly claiming no reminder is active.
Service workers require HTTPS or a trusted localhost
environment. The owner has verified Home Screen launching on the test phone.

The caregiver-facing Notification setup and testing section has no password
field. Enable notifications requests
permission and registers the installation through the configured Supabase
`smart-service` function; Send test notification requests a generic test push.
Only the function URL and public VAPID key are embedded in the app. The backend
table, function, and secrets must be configured separately. During caregiver
registration, the app saves the device ID and its device-access token in localStorage.
On reopening, it uses these to load that device's current schedule automatically.
Registration, edits, and test pushes are public for this demonstration.
Clearing browser storage requires notification registration again.
Offline restoration is not supported; failed loads leave Start reminder disabled
and show details in caregiver settings. Reload to retry.
Sign-in and offline caching are not included. Scheduling is configured separately
in Supabase Cron; the prepared acknowledgement/follow-up update below requires
both backend and worker deployment.
The owner verified registration, test-push delivery, and notification-tap opening
on the phone, and reports scheduled delivery with the screen off/phone locked.

The full backend source is `supabase/functions/smart-service/index.ts`. Copy it
into the Supabase dashboard function's `index.ts` and deploy before testing the
new schedule flow; GitHub Pages deployment does not update Supabase functions.
Before deploying this revision, run `supabase/device-access.sql` once in the
Supabase SQL editor. Then deploy the function, deploy the frontend, and perform
caregiver registration once on each existing installation to save its read token.
The device token permits reading its own schedule/active reminder and recording
that reminder's start/completion. It cannot edit schedules, register devices, or
send pushes. The existing database column is still named `read_token`.
Treat the saved token as a password for device access. To revoke it, change
that row's `read_token` in Supabase; the device will need setup again. No token
is placed in notification URLs or logs. Full user sign-in remains unfinished.
Schedule actions are `load-schedule`, `save-schedule`, and `remove-schedule`,
alongside registration and test sending.
The prepared `send-due-reminders` action checks all enabled schedules for the
current and previous four whole minutes in Eastern Time. It claims each occurrence
using the unique `(schedule_id, scheduled_for)` constraint before sending, then
records push-service acceptance or failure. It requires `reminder_occurrences`
with the schema discussed during setup and SELECT/INSERT/UPDATE grants for
`service_role`. The owner reports deploying and scheduling the initial-reminder
action. It skips reminders outside the lookback
window and nonexistent spring DST times; repeated autumn times send only once.
Failed/uncertain sends are not automatically retried. Interrupted runs can leave
`sending` records; these require investigation. Acceptance is not proof of device
delivery. A schedule created or edited within the lookback window can send for
that recent time. Enabling cron will activate all enabled schedules, including
test schedules. Only this scheduler action requires the existing
`PUSH_TEST_CREDENTIAL` Supabase secret in the `x-test-credential` header. Keep its
value and the existing Cron configuration unchanged; the browser never sends it.

The acknowledgement/follow-up revision requires the added
`acknowledged_at`, `acknowledgement_token`, `followup_status`, and
`followup_accepted_at` occurrence columns. Scheduled pushes carry an
occurrence-scoped token in the encrypted payload; visible text stays generic.
The worker posts acknowledgement when a notification is tapped, without the
setup password. This records notification opening, not completion of
speech or medication intake. Opening no longer cancels the follow-up. Until first
Start, its deadline is scheduled time plus 10 minutes. First Start replaces that
deadline with start time plus 10 minutes; Resume preserves it. The existing job
claims at most one follow-up, with a five-minute catch-up window. Completion,
expiry, a newer occurrence, and disabled schedules suppress pending follow-ups.
Opening either notification acknowledges the same occurrence. Test pushes have
no occurrence and do not acknowledge anything. No third send is scheduled.

Offline/failed acknowledgement is not queued for later retry. Completion is recorded
when a correct response is confirmed on screen or the configured answer is shown
(including help or the two-attempt fallback). This is interaction completion only.
Start/completion writes use keepalive fetch; failed writes are explained and the
local interaction is invalidated. They are not queued for offline retry. Speech
starts synchronously from the button while the server records first Start; if
the server rejects the occurrence, the local interaction is cancelled. An already
claimed/in-transit follow-up cannot reliably be cancelled, including a race with
first Start or completion after the scheduler has claimed it.
Failed/interrupted follow-ups are not automatically retried; inspect occurrence
status when investigating failures. Earlier notification/acknowledgement behavior
was tested by the owner. The lifecycle revision requires the deployment below;
its Supabase and iPhone behavior has not yet been verified.
The `medication_schedules` table must already exist with the schema discussed
during setup and SELECT/INSERT/UPDATE grants for `service_role`. JWT verification
remains off for this function: interactive demo routes are public, while the
scheduler checks its secret.
Device interaction actions validate the saved device token; SQL functions are
executable only by `service_role`, not anonymous or authenticated browser roles.

### Deploy and check reminder restoration

1. Run `supabase/reminder-lifecycle.sql` once in the Supabase SQL editor, after
   the existing schedule, occurrence, and device-access setup. It adds four
   occurrence columns and three service-only SQL functions; it preserves history.
2. Replace and deploy `smart-service/index.ts` from this repository.
3. Deploy the frontend to Pages. Existing device registrations remain valid;
   the cron schedule and secrets do not change.
4. Create a new future scheduled occurrence for testing. Earlier rows lack the
   new phrase/cutoff snapshots and deliberately cannot be started or resumed.
   A manual test push does not create an active occurrence.

Check No active reminder before the due time, then Start on a due occurrence.
Leave/reopen while unfinished: it should offer Resume with the same `started_at`.
Full closing/reopening should restore that state after an online fetch. Correct
answers, help, and two failed attempts should set `completed_at` and remove the
Start/Resume action. At the next scheduled occurrence, an older unfinished one
must not reappear. If first Start is five minutes after the scheduled time, the
follow-up should be due 15 minutes after the original time, unless completed.
Tapping a follow-up during a visible active interaction must not reset its speech,
microphone, or attempts. SQL and mocked frontend/Edge Function checks cannot
establish actual device behavior; verify these on the target phone.

This screen supports one enabled schedule per subscription and reports an error
if multiple records exist, rather than arbitrarily editing one. Caregiver access
from another device without registering it as a notification target is not yet
implemented. The owner verified schedule save/load and the stored database row.

### GitHub Pages

GitHub Pages configuration is prepared in `.github/workflows/deploy.yml`.
Enable Settings → Pages → GitHub Actions, then push to `main` or manually run
the workflow. It installs dependencies, lints, builds, and publishes only `dist/`.
Deployment has not yet been run or verified.

The configured base path is `/medication-reminder-app/`, including for local
development/preview URLs. The expected deployed address is
`https://harrydeng104.github.io/medication-reminder-app/`.
Local course materials in `course/` are excluded from Git.

## Project documents

- [Product requirements](docs/requirements.md)
- [Acceptance criteria](docs/acceptance-criteria.md)
- [Stakeholder questions](docs/stakeholder-questions.md)
- [Prototype scope](docs/prototype-plan.md)
- [Milestone 1 stakeholder and assignment brief](course/milestone-1/brief.md)
