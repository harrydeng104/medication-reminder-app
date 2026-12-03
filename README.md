# medication-reminder-app

## Development

The app defaults to the Reminder view. The corner ellipsis opens an option to
enter Caregiver settings, followed by a bilingual confirmation dialog with
Stay on reminder focused by default. Mandarin labels are centered and bold,
with smaller English translations below. A prominent Back
to reminder button returns in one action. Caregiver setup, notification testing,
schedule editing, simulated openings, history, and transcript diagnostics are
grouped in that view. View switches preserve form state and move keyboard focus
to the return button or reminder heading. Entering Caregiver stops active
speech/listening without evaluating an unfinished answer. Confirmation prevents
accidental navigation; it is not authorization. Setup guidance and duplicate
headings are omitted from the elder view. The speech flow itself is unchanged.

Requires Node.js compatible with Vite 8 (`^20.19.0` or `>=22.12.0`) and npm.
The initial setup was verified with Node.js 22.17.0 and npm 10.9.2.

```sh
npm install
npm run dev
npm run build
npm run lint
npm run preview
```

On Windows PowerShell, use `npm.cmd` instead of `npm` if script execution policy
blocks the npm PowerShell wrapper. The build command includes TypeScript checks.
Preview serves an existing production build; it does not build it first.

Medication setup stores one familiar Mandarin phrase and daily Eastern time in
Supabase through the temporary credential-protected backend. Enter the test
credential and enable notifications first; registration loads the schedule linked
to that subscription. Save schedule updates the same record. Refreshing requires
entering the credential and enabling notifications again to load the saved record.
No medication configuration is read from or written to localStorage; previously
saved local configuration is not migrated or deleted. Supabase Cron sends due reminders;
the owner has verified initial scheduled delivery with the screen off/phone locked.
Manual reminder start remains available
for speech testing. Full sign-in and caregiver-only permissions remain unfinished.

It also provides a Simulate box opening button and a newest-first
history for one box. It stores only timestamps in browser localStorage under
`medication-reminder.openings`. History persists in the same browser unless site
data is cleared; it is not shared across devices or synchronized between open
tabs. Load/save failures are shown on screen. No physical sensor is connected.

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
English controls/status explain when listening starts or ends; no silence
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
the flag and opens the elder reminder screen. For an existing window, it also
cancels the prior interaction and closes caregiver settings. Every reminder now
requires pressing Start reminder, including subsequent notifications in an
already-active page session. Notification taps never start speech or microphone
capture. Start reminder is enabled once the device's schedule is loaded and
plays speech directly from the button tap. All speech uses rate `0.85` and volume
`1`, the API maximum (device volume remains separate). There is no automatic
notification-start timer.
Receiving a push alone does not change the screen or speak.
This also applies to manual test-notification taps. The flag contains no secrets;
acknowledgement still happens separately in the worker. The app currently uses
the device's current single schedule, not a historical schedule snapshot.
The visible prompt remains available during the interaction. When a recall
question finishes speaking, the app waits half
a second, then attempts Mandarin speech recognition automatically. No custom
beep is played; the device may provide its own microphone activation sound.
This includes the retry question. Answer playback and correct-answer confirmation
do not open the microphone. Start reminder and Show answer are the remaining
elder interaction controls; the three manual speech controls have been removed.
Microphone permission is still required and automatic startup needs device testing.
Switching to caregiver settings or starting another speech/listening action
invalidates pending speech-completion callbacks and delayed microphone startup. Starting new
speech aborts the previous recognition session without evaluating its answer.
Hiding the app or leaving the page also cancels speech, recognition, and pending
starts. Ordinary reopening does not resume an old interaction. A notification
tap opens the reminder screen, and the user presses Start reminder to begin.
The current speech utterance is retained until completion/error or cancellation;
cancelled playback cannot trigger listening later. Caregiver Speech diagnostics
shows the last 40 timestamped lifecycle events in localStorage, without medication
names, transcript contents, or credentials. Times are Eastern. Each event includes
page visibility, window focus, and the recognition stage. Visibility/focus events,
app-issued stop/abort calls, and browser audio-capture start/end events are logged.
A new page-session marker preserves the prior event sequence across reloads;
Clear event log removes it. Storage failure leaves the in-memory log usable.
These events help distinguish missing speech completion from failed microphone
startup and test whether background cancellation interrupts microphone setup.
The browser does not expose a speech-permission-popup event: "permission may be
pending" describes the interval between a start request and recognition starting,
not confirmation that a popup is visible. A reload marker alone does not prove
a crash. Cancellation behavior is unchanged; this update gathers evidence only.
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
listening ends. The one-minute overall limit remains. A missing end event after
Stop is handled by aborting and releasing the session after 1.5 seconds. Browser
errors and early termination remain possible. Recovery is bounded to one retry,
with no third listening attempt unless the user presses Start reminder again.
If the schedule cannot load, Start reminder stays disabled; caregiver setup or reload
is needed to recover. No offline schedule copy is used.
Service workers require HTTPS or a trusted localhost
environment. The owner has verified Home Screen launching on the test phone.

The temporary caregiver-facing Notification setup and testing section accepts
the private test credential in memory only. Enable notifications requests
permission and registers the installation through the configured Supabase
`smart-service` function; Send test notification requests a generic test push.
Only the function URL and public VAPID key are embedded in the app. The backend
table, function, and secrets must be configured separately. During caregiver
registration, the app saves the device ID and its read-only token in localStorage.
On reopening, it uses these to load that device's current schedule automatically.
The caregiver credential remains in memory and is still required for edits,
registration, and test pushes. Clearing browser storage requires setup again.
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
The `load-device-schedule` action permits reading only the matching device's
enabled schedule; it cannot edit schedules, register devices, or send pushes.
Treat the saved token as a password for schedule viewing. To revoke it, change
that row's `read_token` in Supabase; the device will need setup again. No token
is placed in notification URLs or logs. Full user sign-in remains unfinished.
It adds `load-schedule` alongside `save-schedule`, registration, and test sending.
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
test schedules. The temporary credential also authorizes this action.

The acknowledgement/follow-up revision requires the added
`acknowledged_at`, `acknowledgement_token`, `followup_status`, and
`followup_accepted_at` occurrence columns. Scheduled pushes carry an
occurrence-scoped token in the encrypted payload; visible text stays generic.
The worker posts acknowledgement when a notification is tapped, without the
caregiver test credential. This records notification opening, not completion of
speech or medication intake. The scheduler conditionally claims one follow-up
10 minutes after the scheduled occurrence, with a five-minute catch-up window.
Acknowledged occurrences and disabled schedules suppress pending follow-ups.
Opening either notification acknowledges the same occurrence. Test pushes have
no occurrence and do not acknowledge anything. No third send is scheduled.

Offline/failed acknowledgement is not queued for later retry, so a follow-up may
still arrive. An already claimed/in-transit follow-up cannot reliably be canceled.
Failed/interrupted follow-ups are not automatically retried; inspect occurrence
status when investigating failures. Deploy the backend from this repository to
Supabase, then deploy the worker via GitHub Pages. Close/reopen the installed app
to allow the updated worker to activate before testing with newly scheduled
notifications; older notifications have no acknowledgement token. This revision
has been deployed to Supabase by the owner; the worker requires Pages deployment and on-device verification.
The `medication_schedules` table must already exist with the schema discussed
during setup and SELECT/INSERT/UPDATE grants for `service_role`. JWT verification
remains off for this temporary function because it checks the test credential.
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
