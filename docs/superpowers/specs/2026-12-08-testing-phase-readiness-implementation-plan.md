# ProofMeet Testing Phase Readiness — Implementation Plan

**Date:** 2026-12-08 (revised 2026-12-09)
**Based on:** `2026-12-08-testing-phase-readiness-design.md`
**See also:** `2026-12-09-product-roadmap.md` for deferred items
**Status:** Ready to build

---

## Overview

Six phases and 25 steps to get ProofMeet from "paused for ten months" to "link sent to a tester." Phases 1 and 3 are diagnostic and may add work to later phases; everything else is a known quantity.

**The demo moment is the end of Phase 3** — at that point the full loop has been proven against production with real data, and the remaining phases are tester enablement and paperwork.

Production is already healthy (sync `HEALTHY`, 1,854 meetings, last run 23h before the design check), so this is verification plus a set of correctness fixes — not a rescue.

**Revised 2026-12-09** after feedback from a US law enforcement contact. Three items were pulled into Phase 2 — the video engagement fix (Step 10), optional topic capture (Step 11), and email with direct-to-PO delivery (Step 12, reversing the earlier decision to defer email). Everything else from that call went to the roadmap.

**Estimated effort:** Phases 0–2 roughly two to three days, now that email and a migration are included; Phase 3 depends on scheduling a live test meeting; Phases 4–5 roughly a day.

---

## Status as of 2026-12-15

**The system is ready for testers.** `npm run readiness` reports 9/9 passing.

| Phase | State |
|---|---|
| 0 — Unblock local work | Complete |
| 1 — Diagnose | Complete. Nine checks, all passing. |
| 2 — Correctness fixes | Complete, plus six further defects found during live testing |
| 3 — Journey walk | Complete. Webhooks confirmed working after the Zoom Pro upgrade; camera events confirmed **not** to exist. |
| 4 — Tester enablement | Complete |
| 5 — Relaunch materials | Quickstart, PDF and guide corrections done. **Uptime monitor outstanding.** |

### Shipped beyond the original plan

Work that emerged from the live sessions and was not in the 2026-12-08 scope:

- **Email delivery end to end** — SendGrid transport, `proofmeet.net` domain authentication, Cloudflare Email Routing, digest cron, and retirement of the 14-digest backlog. No email had ever been sent before 2026-12-10.
- **Zoom webhook signature verification**, shipped in audit mode so a secret mismatch could not silently discard real events.
- **Bookend webcam verification** — consent-gated capture, image storage, SHA-256 integrity hashes.
- **Object storage and tiered retention** — an R2 adapter with inline fallback, replacing a cleanup stub that deleted nothing while the privacy notice promised automatic deletion.
- **Topic and reflection capture**, addressing the "radio on" problem raised by the law-enforcement contact.

### Known gaps carried into the tester round

Documented in `TESTER_QUICKSTART.md` so testers do not report them as bugs:

- No password reset (Step 12b) — **this will bite; both founders were locked out during testing**
- Webhook identity matching by Zoom email (Step 12d) — can credit the wrong account
- Unmatched webhook events discarded silently (Step 12c)
- No participant confirmation emails
- SMART Recovery unavailable
- Compliance page removed (Step 12a)

### The open product question

Continuous video verification remains unsolved. Zoom emits no camera events on any plan, and bookend capture evidences only the start and end of a meeting. See `2026-12-11-video-attendance-capture-scoping.md`.

The cheap next step is still unrun: establish whether a browser can capture camera frames while Zoom holds the camera. That single test decides whether continuous capture is a day's work or needs the Meeting SDK with its per-participant OAuth friction.

---

## Phase 0 — Unblock local work (Do Now)

### Step 1 — Hydrate the OneDrive working copy

Project files are dehydrated OneDrive placeholders. `node` fails on them with `EUNKNOWN: unknown error, read`, which blocks every local command including reading `backend/package.json`.

Pin the source directories (not `node_modules`, which is large and will be reinstalled anyway):

```powershell
attrib +P -U "C:\Users\leond\OneDrive\Documents\ProofMeet\*.md" /s
attrib +P -U "C:\Users\leond\OneDrive\Documents\ProofMeet\backend\src\*" /s /d
attrib +P -U "C:\Users\leond\OneDrive\Documents\ProofMeet\backend\scripts\*" /s /d
attrib +P -U "C:\Users\leond\OneDrive\Documents\ProofMeet\backend\prisma\*" /s /d
attrib +P -U "C:\Users\leond\OneDrive\Documents\ProofMeet\backend\package.json"
attrib +P -U "C:\Users\leond\OneDrive\Documents\ProofMeet\backend\tsconfig.json"
attrib +P -U "C:\Users\leond\OneDrive\Documents\ProofMeet\frontend\src\*" /s /d
attrib +P -U "C:\Users\leond\OneDrive\Documents\ProofMeet\frontend\package.json"
```

Then refresh backend dependencies so `node_modules` consists of normal local files:

```bash
cd backend && rm -rf node_modules && npm install
```

**Done when:** `node -e "console.log(require('./backend/package.json').version)"` prints `2.0.10` instead of throwing.

### Step 2 — Store the admin secret locally

Append to `backend/.env` (gitignored, already loaded by `dotenv`):

```
ADMIN_SECRET_KEY=<value from Railway Variables>
```

**Note:** this value passed through conversation during design. Rotate it in Railway once the test window closes, and update this file to match.

**Done when:** `backend/.env` contains the key and `git status` still shows a clean tree.

### Step 3 — Create the two persistent test accounts

Two accounts, created once and reused by the readiness check. A Court Rep must exist first, because participant registration requires one.

```bash
B=https://proofmeet-backend-production.up.railway.app

curl -s -X POST "$B/api/auth/register/court-rep" \
  -H 'Content-Type: application/json' \
  -d '{"email":"readiness-rep@proofmeet.test","password":"<CHOSEN_PASSWORD>",
       "firstName":"Readiness","lastName":"Rep","courtName":"ProofMeet Internal"}'

curl -s -X POST "$B/api/auth/register/participant" \
  -H 'Content-Type: application/json' \
  -d '{"email":"readiness-participant@proofmeet.test","password":"<CHOSEN_PASSWORD>",
       "firstName":"Readiness","lastName":"Participant","caseNumber":"READINESS-001",
       "courtRepEmail":"readiness-rep@proofmeet.test"}'
```

`<CHOSEN_PASSWORD>` must be at least 8 characters (`auth-v2.ts:73`). Use two distinct passwords, and record both in `backend/.env`:

```
READINESS_EMAIL=readiness-participant@proofmeet.test
READINESS_PASSWORD=<CHOSEN_PASSWORD>
```

**Expected side effect:** production user count rises from 7 to 9. This is intentional and permanent — these accounts replace the rejected register-and-delete approach.

**Route prefix confirmed:** every router is double-mounted at both `/api/*` and `/api/v2/*` (`index.ts:126-141`), so `/api/auth/register/court-rep` is correct and `/api/v2/auth/...` is equivalent.

**Done when:** both calls return `201`, and `/api/admin/system-health` reports 9 users.

---

## Phase 1 — Diagnose (Do Now)

### Step 4 — Add a Zoom credential check to the backend

No existing endpoint can verify Zoom credentials. `/api/admin/test-meeting-apis` tests the *meeting source feeds* and only writes to the log, and `ZoomService.getAccessToken()` is private (`zoomService.ts:52`).

**Edit `backend/src/services/zoomService.ts`** — add a public method to the `ZoomService` class that calls the existing private `getAccessToken()` inside a try/catch and returns a structured result rather than throwing:

```ts
async verifyCredentials(): Promise<{ ok: boolean; accountId?: string; error?: string }>
```

On success return `ok: true` plus the configured `ZOOM_ACCOUNT_ID`. On failure return `ok: false` with the error message. Never return the token or the client secret.

**Edit `backend/src/routes/admin.ts`** — add alongside the other routes (all already behind `requireAdminSecret` via `router.use` at line 28):

```ts
router.get('/zoom-health', async (req, res) => { ... })
```

Respond `200` when `ok`, `503` when not, matching the convention `/sync-health` already uses so an uptime monitor can watch it too.

**Done when:** `npm run build` in `backend/` compiles with no TypeScript errors.

### Step 5 — Deploy the Zoom check

```bash
git add backend/src/services/zoomService.ts backend/src/routes/admin.ts
git commit -m "Add admin endpoint to verify Zoom credentials"
git push origin main
```

Railway auto-deploys from `main` in 2–3 minutes.

**Done when:** `curl -H "x-admin-secret: $ADMIN_SECRET_KEY" $B/api/admin/zoom-health` returns JSON rather than a 404.

### Step 6 — Write the readiness script

**Create `backend/scripts/check-testing-readiness.ts`**, following the existing `backend/scripts/*.ts` pattern. Uses `axios` and `dotenv`, both already dependencies — no new packages.

Config, read from env with production defaults:

| Variable | Default |
|---|---|
| `READINESS_BASE_URL` | `https://proofmeet-backend-production.up.railway.app` |
| `READINESS_FRONTEND_URL` | `https://proof-meet-frontend.vercel.app` |
| `ADMIN_SECRET_KEY` | *(required, no default)* |
| `READINESS_EMAIL` / `READINESS_PASSWORD` | *(required, no default)* |

Each check prints `PASS` / `WARN` / `FAIL` **plus the number that justifies the verdict** — not a bare verdict. The eight checks:

1. **Backend alive** — `GET /health`; assert `status: OK` and `database: Connected`
2. **Sync freshness** — `GET /api/admin/sync-health`; print `hoursSinceLastSync`; WARN >30h, FAIL >48h
3. **Meeting volume** — `GET /api/admin/sync-statistics`; print per-program counts; FAIL if AA < 500
4. **Upstream AA feed** — `GET https://data.aa-intergroup.org/6436f5a3f03fdecef8459055.json`; assert 200 and body > 1 MB
5. **Zoom credentials** — `GET /api/admin/zoom-health`; assert `ok: true`
6. **Webhook reachable** — `GET /api/webhooks/zoom`; FAIL only on 404 (a 400 is the handler rejecting an empty GET, which is correct)
7. **Meeting search end to end** — log in as `READINESS_EMAIL`, then `GET /api/participant/meetings/available?limit=5` with the JWT; assert a non-empty array
8. **Frontend serving** — `GET` the frontend root; assert 200

**Repeated runs will not trip the rate limiter.** `authLimiter` allows 20 attempts per 15 minutes but sets `skipSuccessfulRequests: true` (`index.ts:71-79`), so successful logins are not counted. Only a broken password would accumulate against the limit — which is itself a useful signal.

Exit `1` if any check FAILs, `0` otherwise, so the script can later serve as a cron or uptime target.

**Edit `backend/package.json`** — add to `scripts`:

```json
"readiness": "tsx scripts/check-testing-readiness.ts"
```

**Done when:** `cd backend && npm run readiness` prints eight labelled lines and a summary.

### Step 7 — Run it and record the baseline

Run `npm run readiness` and capture the output.

**COMPLETED 2026-12-09 — baseline recorded. All 8 checks PASS, exit code 0:**

| Check | Result |
|---|---|
| Backend alive + DB | PASS — `v2.0.6`, Connected, 9 users |
| Sync freshness | PASS — `HEALTHY`, 0.2h since last run |
| Meeting volume | PASS — 1,819 total, all with proof capability (AA 1,622, NA 197) |
| Upstream AA feed | PASS — HTTP 200, 8.4 MB |
| Zoom credentials | PASS — account `csxjpAf5Ruml6T-ol_hJBQ` |
| Webhook reachable | PASS — HTTP 400 at `/api/webhooks/zoom` (mounted; 400 is correct for an empty GET) |
| Meeting search e2e | PASS — login + 5 meetings returned |
| Frontend serving | PASS — HTTP 200 |

**No failures, so Phase 2 gains no new steps.** Known work stands as Steps 8-13.

Observations recorded for the memory bank (Step 24):

- **Zoom credentials survived the ten-month pause.** This was a genuine dormancy risk and is now cleared.
- **Every deploy triggers a full sync.** `initializeCronJobs(true)` (`index.ts:165`) runs an initial sync 30 seconds after startup, which is why freshness read 0.2h immediately after the Step 5 deploy. Harmless, but it means each Railway restart costs an 8.4 MB fetch and a ~2-minute sync.
- **Meeting counts drift normally**: 1,854 → 1,818 → 1,819 across three runs on 2026-12-08/09. Treat the `MIN_AA_MEETINGS = 500` floor as the signal, not day-to-day movement.
- **The local `.env` Zoom credentials are stale.** It holds `ZOOM_API_KEY` / `ZOOM_API_SECRET` (old JWT style), while the code reads `ZOOM_ACCOUNT_ID` / `ZOOM_CLIENT_ID` / `ZOOM_CLIENT_SECRET` (`zoomService.ts:10-12`). Production is correct; local Zoom calls would fail. Not blocking, since the readiness check targets production.

**Done when:** every check passes, or each failure is written down as a new Phase 2 step.

---

## Phase 2 — Known correctness fixes

**Steps 8-11 COMPLETED 2026-12-10** (commit `b243f55`). Step 12 (email) remains blocked on a SendGrid key. Notes and deviations:

**Step 11 was captured after the meeting, not at leave time.** The plan assumed a leave-meeting flow to attach the prompt to. There isn't one — the frontend never calls `/leave-meeting` at all. `ActiveMeetingPage.tsx` is purely informational ("Zoom tells us when you exit the meeting"), because records are finalized by Zoom webhooks. A manual finish button would also fight the architecture, since `/leave-meeting` requires `status: IN_PROGRESS` and webhooks may already have set `COMPLETED`. So a new `POST /api/participant/attendance/:id/self-report` annotates a completed record from the dashboard. Intent preserved exactly — optional, display-only, on the court card — and asking afterwards arguably tests recall better.

**Step 10 needed a score ceiling, not just renormalisation.** Dropping the unobservable component and renormalising produced a perverse ordering: video `UNKNOWN` scored **100** while video `ON` scored **85**, because the surviving components were both perfect, and adding audio evidence *lowered* the score from 100 to 65. Audio and video are now separate weighted components (0.15 / 0.35, summing to the original 0.50), unobservable ones are dropped, and a 75-point ceiling applies when video is unknown. Verified ordering: ON+activity 100 (HIGH) > UNKNOWN+activity 75 (MEDIUM, approved) > OFF+activity 59 (MEDIUM, `NO_VIDEO`) > zero activity 40 (REJECT).

**Step 9 reached beyond the README.** `FIELD_USER_GUIDE.md:205` told testers the directory contains SMART meetings, which is tester-facing, and two dev docs presented SMART and In The Rooms as working integrations. All corrected.

### New findings from Phase 2

1. **Railway never applies migrations.** `backend/railway.json` sets `startCommand: "npm start"` (`node dist/index.js`), not `start:with-migrate`. A pushed migration does **not** reach production on deploy. The Step 11 migration was applied deliberately with `npx prisma migrate deploy`, which is forward-only and safe; `prisma migrate dev` must never be used here because the local `.env` `DATABASE_URL` points at the **production** database (`switchyard.proxy.rlwy.net`). Consider switching the start command, but only after resolving finding 2.

2. **Pre-existing schema drift.** `prisma migrate status` reports "up to date" because it only compares migration history, not actual schema. `prisma migrate diff` reveals real drift: an index `court_cards_signatures_idx` exists in the database but not the schema, and `court_cards.violations` / `court_cards.validation_status` are nullable in the database but `NOT NULL` in the schema. Any future generated migration would try to drop that index and set those columns NOT NULL, which could fail on existing NULL rows. **This is why switching Railway to `start:with-migrate` is not yet safe.**

3. **`CompliancePage.tsx` is entirely hardcoded mock data** — fabricated attendance history dated 2024, compliance periods labelled "October 2023". A tester opening Compliance sees invented records in a court-compliance product. Not yet fixed; see Step 12a below.

### Findings from the live test session (2026-12-11)

4. **No password reset exists.** Both founders were locked out of their own prior-round accounts within minutes. See Step 12b.

5. **Unmatched webhook events are silently discarded.** A meeting created directly in Zoom rather than through ProofMeet is never tracked, and nothing records that fact. The first attempt at the test session was lost this way. See Step 12c.

6. **Court Rep test meetings do not appear in the participant's default meeting list.** The participant had to search by Zoom ID to find it. The meeting carries `program: "TEST"`, which is likely excluded from default listings — plausible for the 1,800-meeting public directory, but wrong for a meeting the participant's own Court Rep just created for them. Needs a decision: surface assigned/test meetings separately rather than relying on search.

7. **Attendance percentage is relative to the meeting's configured duration, not the time the participant was expected to attend.** The test meeting was created at 30 minutes; a participant staying 15 scores 50% and fails the 80% threshold. Correct arithmetic, but a Court Rep creating a test meeting has no indication that duration directly determines pass/fail.

### Step 8 — Derive `verificationMethod` from the timeline

The highest-value fix in this plan. `finalizationService.ts:130` currently hardcodes `verificationMethod: 'ZOOM_WEBHOOK'` on every finalized record, which makes the `MISSING_VERIFICATION_DATA` rule at `fraudDetection.ts:154-164` unable to ever fire — a safeguard disabled by a label.

**Edit `backend/src/services/finalizationService.ts`.** Before the `prisma.attendanceRecord.update` call at lines 121-133, derive the value from the record's own timeline using the existing `normalizeTimeline` helper exported by `activityTrackingService.ts:200`:

- any event with `source === 'ZOOM_WEBHOOK'` **and** any browser-sourced event → `'BOTH'`
- webhook events only → `'ZOOM_WEBHOOK'`
- browser events only, or an empty timeline → `'SCREEN_ACTIVITY'`

Replace the hardcoded field with the derived variable and delete the now-false `// Changed from SCREEN_ACTIVITY` comment.

**Then check the read side.** Grep `courtCardService.ts` and the public verification view for anywhere `verificationMethod` is displayed, and make sure a reader can tell *Zoom-verified* from *self-reported with activity monitoring*. If no surface shows it, add it to the court card — the distinction is worthless if it only lives in the database.

**Do not back-fill the 6 existing attendance records.** They carry the old hardcoded label and are pre-existing test data. Critically: **do not use them as reference examples** when judging whether this fix works — only records finalized after this change are meaningful.

**Done when:** `npm run build` passes, and a newly finalized record whose timeline has no webhook events is stored as `SCREEN_ACTIVITY`.

### Step 9 — Stop advertising SMART Recovery

`fetchSMARTMeetings()` (`meetingSyncService.ts:748-757`) is a stub that returns an empty array, so the directory holds zero SMART meetings.

**Edit `README.md` only** — two lines:

- Line 12: remove `SMART Recovery` from the list of supported programs
- Line 45: change `Filter by program (AA, NA, SMART)` to `(AA, NA)`

**No UI change.** The program dropdown is data-driven — `MeetingPage.tsx:256` loads it from `/api/participant/meetings/programs`, which returns only `distinct` programs present in the database (`participant.ts:195-213`). With zero SMART meetings, SMART never renders as an option. The label at `MeetingPage.tsx:633` is unreachable dead code and stays. Leave the sync stub and its call site so the feature is easy to reinstate.

**Done when:** `grep -n SMART README.md` returns nothing in a feature-claim context.

### Step 10 — Fix the engagement score's video factor

Added 2026-12-09. The audio/video subscore carries a **0.50 weight — the heaviest factor** (`engagementDetection.ts:47`) — and is permanently zero, because lines 195-196 read `e.data?.videoActive` / `e.data?.audioActive`, fields **nothing in the codebase ever writes**. The webhook writes `type: 'VIDEO_ON'` with `data: { participantName, participantEmail, zoomUserId }` (`zoom-webhooks.ts:759-767`). So `NO_VIDEO` is flagged on every record and `PRESENT_AND_ENGAGED` is unreachable.

**Do not simply repoint those lines at `type === 'VIDEO_ON'`.** That matches the correct reader in `courtCardService.ts:583`, but leaves the score equally broken — Zoom probably never sends `participant_video_on` at all, so there would be no events to find and `videoActive` would stay false forever.

**Edit `backend/src/services/engagementDetection.ts`** to make video state three-valued:

| State | Condition | Scoring |
|---|---|---|
| `ON` | any `type === 'VIDEO_ON'` | Full AV credit |
| `OFF` | `VIDEO_OFF` present, no `VIDEO_ON` | No credit; `NO_VIDEO` flag justified |
| `UNKNOWN` | no video events at all | **Drop the AV weight and renormalise the remaining weights; raise no flag** |

The `UNKNOWN` branch is the point of this step. Scoring someone zero on a 50%-weighted factor because Zoom does not emit an event is a false negative that makes genuine attendees look disengaged. Mirrors `courtCardService.ts:659`, which already treats missing video events as UNKNOWN rather than asserting absence.

Apply the same correction to `digitalSignatureService.ts:558`, which repeats the broken `data.videoActive` pattern.

**Done when:** `npm run build` passes; a record with no video events scores without an AV penalty and carries no `NO_VIDEO` flag; a record with `VIDEO_ON` events receives full AV credit.

### Step 11 — Add optional topic and reflection capture

Added 2026-12-09. Directly addresses the "radio on" problem — participants who leave Zoom running in the background and request verification without knowing the topic or speaker. Depends on no Zoom capability.

**Migration.** Add two nullable columns to `AttendanceRecord` in `backend/prisma/schema.prisma`:

```prisma
meetingTopic          String?
participantReflection String?
```

```bash
cd backend && npx prisma migrate dev --name add_participant_topic_and_reflection
```

**Backend.** Accept both as optional body fields on `POST /api/participant/leave-meeting` (`participant.ts:594`) and persist them. Never reject the request when they are absent.

**Frontend.** Prompt for both in the leave-meeting flow:
- "What was the topic, or who was the speaker?"
- "What did you get from this meeting?"

Both skippable, with a visible skip path — not a dialog the user has to defeat.

**Display.** Render on the court card PDF (`pdfGenerator.ts`) and the Court Rep dashboard.

**Must not affect compliance.** Do not feed either field into scoring, validation, or fraud rules. It is self-reported free text; treating it as evidence is the same overclaim Step 8 removes. Its value is that it makes "radio on" effortful and gives a PO a follow-up question to ask.

**Done when:** a participant can leave with both fields filled, with one filled, or with neither, and all three produce a valid court card — with the text shown when present.

### Step 12 — Build email transport and PO delivery

Added 2026-12-09, reversing the original decision to leave email out of scope. A law-enforcement contact identified direct-to-PO delivery as the thing he already does manually and values most.

**Dependency: a SendGrid account, API key, and verified sender domain or address.** The only hard external dependency in this plan. Everything else in Step 12 is blocked until it exists.

**Transport.** Edit `backend/src/services/emailService.ts`:
- Install `@sendgrid/mail`
- Implement the call sketched in the comment at lines 37-39
- Change the line 30 short-circuit so the mock applies only when `SENDGRID_API_KEY` is **absent**, keeping local development credential-free. Drop `NODE_ENV === 'development'` as a mock trigger, or local testing against a real key becomes impossible.

**Scheduling.** `processPendingDigests()` already exists (`emailService.ts:243`) and already does the work — nothing calls it on a schedule. Edit `backend/src/services/cronService.ts` to add a daily digest job to `initializeCronJobs` (lines 108-128), running after the 02:00 sync — `0 3 * * *`.

**Skip the backlog first.** 14 digests have been PENDING since 2025-12-29. Mark them skipped **before** enabling the cron, or the first successful run dumps a year of backdated reports into a Court Rep's inbox:

```sql
UPDATE "DailyDigest" SET status = 'SKIPPED'
WHERE status = 'PENDING' AND "digestDate" < '2026-12-01';
```

Confirm the table and status-enum names against `schema.prisma` before running, and prefer a one-off script in `backend/scripts/` over raw SQL against production.

**Done when:** a real digest email arrives at a Court Rep address, the queue shows zero stale PENDING rows, and `/api/admin/digest-queue` stays clean after the next cron run.

### Step 12a — Stop showing fabricated compliance data

Added 2026-12-10 from Phase 2 finding 3. `frontend/src/pages/CompliancePage.tsx` renders a hardcoded `complianceData` object: attendance history dated 2024, compliance periods labelled "October 2023", invented percentages and pass/fail statuses. None of it comes from the API.

This is the most serious tester-facing issue found so far. A participant or Court Rep opening Compliance sees fabricated attendance records presented identically to real ones, in a product whose entire purpose is evidentiary accuracy. It is worse than a missing feature.

Two options, user's call:

- **Wire it to real data.** `GET /api/participant/my-attendance` and `GET /api/participant/requirements` both already exist and return what the page needs. Roughly half a day, and the page becomes genuinely useful.
- **Remove the route and nav entry.** Minutes. The participant dashboard already shows recent meetings and court cards, so little is lost for a one-tester round.

**Recommendation: remove it for this round, wire it afterwards.** Shipping a fabricated-data page to a tester risks them reporting it as a data-integrity bug — or worse, believing it.

**Done when:** no screen presents data that did not come from the API.

### Step 12b — Add a password reset path

Added 2026-12-11, discovered during the live test session. **There is no
password reset anywhere in the codebase** — no forgot-password endpoint, no
reset token, no admin reset. `grep -rn "reset-password\|forgot-password\|resetToken"` returns nothing.

Both the founder and the co-founder were locked out of their own accounts
from the previous testing round within minutes of starting. Recovery
required editing `passwordHash` directly in the production database.

This compounds with two existing conditions:

- Email verification is disabled, so there is no verified address to send a
  reset to by the normal route — though Component 3f now makes sending
  possible.
- The "Email already registered" error is a dead end: it tells the user the
  address is taken but offers no next step, no sign-in link, no reset.

**For a round that adds testers over time, this will recur.** A locked-out
tester has no self-service path and will simply stop testing.

Minimum viable scope: a `POST /auth/forgot-password` issuing a short-lived
token, a reset page consuming it, and a "Forgot password?" link on the login
form plus a "sign in instead" affordance on the already-registered error.
Email transport now exists, so this is bounded work.

**Done when:** a user who has forgotten their password can recover it
without anyone touching the database.

### Step 12c — Surface unmatched webhook events

Added 2026-12-11. A meeting started directly in Zoom rather than through
ProofMeet is invisible: `handleParticipantJoined` looks the meeting up by
`zoomId` (`zoom-webhooks.ts:281`), finds nothing, and returns early. The
same happens when a participant's Zoom account email does not match their
ProofMeet email.

In both cases the event is **silently discarded**. The system cannot tell
the difference between "no webhooks were sent" and "webhooks arrived but
matched nothing" — which is exactly the ambiguity that made diagnosing the
first failed test session slow.

Log unmatched webhook events with the incoming `zoomId` and participant
email, and expose a count via `/api/admin/email-health`-style monitoring.
Cheap, and it converts a silent failure into an obvious one.

**Done when:** a webhook that matches no meeting or no participant leaves a
visible trace.

### Step 12d — Fix webhook identity matching

Added 2026-12-11, observed in production the moment webhooks began working.

`handleParticipantJoined` matches an attendee to a ProofMeet user **by Zoom
account email** (`zoom-webhooks.ts:291`). The first real webhook event
demonstrated three failures at once:

The tester signed into ProofMeet as `readiness-participant@proofmeet.test`
and clicked Join, but their **Zoom** account email is
`leondelange001@gmail.com`. So:

1. **Attendance was credited to the wrong user** — the gmail account, which
   is a different ProofMeet participant.
2. **It was attached to the wrong Court Rep.** That gmail account belongs to
   `testpo@test.com`, an unrelated account from an earlier round. A Court
   Rep received Zoom-verified attendance for someone outside their caseload.
   For a court-evidence product this is the most serious failure mode of the
   three.
3. **A duplicate record was created.** The webhook made one record at
   16:47:08; the participant's own Join click made a second at 16:51:42.
   `/join-meeting`'s existing-record guard did not catch it because the two
   records belong to different `participantId`s.

**This is not an edge case.** Participants will routinely have a different
Zoom email from their ProofMeet login — personal Zoom accounts, work
accounts, or no account at all. Matching on an identifier the participant
never told us is unsound.

Options, in rough order of robustness:

- **Join via a tracked link carrying a token.** ProofMeet already mediates
  the join; put a per-attendance identifier in the Zoom registrant or display
  name and match on that instead of email.
- **Let participants register their Zoom email** in their profile, and match
  against a known set rather than their login address.
- **Refuse to credit unmatched attendees** rather than creating a record for
  whoever happens to own that email, and surface them for review (see Step
  12c).

At minimum, never create or credit a record where the matched user's Court
Rep differs from the meeting's — that single guard would have prevented the
worst of the three failures.

**Done when:** attendance can only be credited to the participant who
actually joined through ProofMeet, and a mismatch is surfaced rather than
silently attributed.

### Step 13 — Deploy Phase 2

```bash
git add -A && git commit -m "Fix video engagement scoring, add topic capture, enable email delivery"
git push origin main
```

Set `SENDGRID_API_KEY` in Railway Variables before or alongside this deploy.

**Done when:** Railway reports a successful deploy and `npm run readiness` still passes.

---

## Phase 3 — Journey walk (Diagnostic; blocked on scheduling a live meeting)

Driven through Claude in Chrome against production, as a genuinely new user. Breakages are fixed in the order encountered.

### Step 14 — Walk registration and the dashboards

New Court Rep registration → dashboard loads; new Participant registration → dashboard loads; search and filter meetings.

**Confirm one specific thing:** that `RegisterParticipantPage.tsx` surfaces the backend's `Court Representative not found` detail (`auth-v2.ts:223-232`) rather than collapsing it into a generic failure. The page keeps a single `error` string (line 23) set from `result.error` (line 73), so the nested `details.message` may be dropped. A tester who mistypes an email needs to see what went wrong.

**Done when:** both roles can register and reach a working dashboard, and a deliberately wrong Court Rep email produces a comprehensible message.

### Step 15 — Run a live Court Rep test meeting

**Dependency: needs a second human, or two devices.** This is the one step that cannot be done alone or hurried.

Court Rep creates a 10-minute test meeting; two attendees join; let it end. Then verify: attendance records appear, a court card generates with sane metrics, and the PDF downloads.

This exercises finalization, the compliance thresholds (80% attendance, 40% active time), PDF generation, and both dashboards in one pass. These meetings are on the ProofMeet Zoom account, so **webhooks genuinely fire here** — this is the good case, and it validates Step 8's `ZOOM_WEBHOOK` / `BOTH` branch.

**Done when:** a court card exists with correct duration and percentage, and its `verificationMethod` reflects real webhook data.

### Step 16 — Settle the external-meeting webhook question

The most consequential unknown in the project.

Join a real external AA meeting from the directory with the test participant account, stay several minutes, then leave. Read that attendance record's `activityTimeline` and check whether **any** event carries `source: 'ZOOM_WEBHOOK'`.

- **Webhook events present** → external meetings are genuinely Zoom-verified. Document why, and move on.
- **No webhook events** → confirmed: external attendance is self-reported browser activity. The ~1,854 synced meetings are tracked on the honor system. This does not block the tester round, but it becomes the top post-test roadmap item and it **must not be discovered by a court**.

Either way, Step 8 now labels these records honestly as `SCREEN_ACTIVITY` — which is the point of doing Step 8 before this one.

Also confirm the Zoom Marketplace app's webhook URL matches one of the two mounted paths, `/api/webhooks/zoom` or `/api/v2/webhooks/zoom` (`index.ts:133`, `index.ts:140`).

**Done when:** the answer is written into the spec and `SYSTEM_MEMORY_BANK.md`.

### Step 17 — Check the `idleDurationMin` suspicion

`finalizationService.ts:100` hardcodes `const idleDurationMin = 0;`, so idle time may always report as none — resembling the video-tracking false positive fixed on 2026-01-28.

Using the Step 15 record, check whether reported idle time matches observed behaviour. Fix only if genuinely wrong; this is unverified and may be deliberate.

**Done when:** either confirmed correct, or fixed and redeployed.

---

## Phase 4 — Tester enablement

### Step 18 — Invite-link onboarding

Removes the chicken-and-egg where a participant must already know a registered Court Rep's email.

**Edit `frontend/src/pages/RegisterParticipantPage.tsx`** — read a `rep` query param via `useSearchParams`, use it as the initial value of `formData.courtRepEmail` (line 33), and render that field (line 199) as read-only when the param is present. Fall back to the current editable field when absent, so direct registration still works.

**Edit `frontend/src/pages/CourtRepDashboardPage.tsx`** — add a card near the existing Test Meetings card (line 369) showing the Court Rep's own invite URL with a copy button:

```
https://proof-meet-frontend.vercel.app/register/participant?rep=<their email>
```

No backend change and no migration — this hits an endpoint that already works. Adding tester #2 becomes "send them your link."

**Done when:** opening the invite URL prefills and locks the Court Rep field, and registration succeeds through it.

### Step 19 — "Report a problem" button

**Create `frontend/src/components/ReportProblemButton.tsx`** and render it from `Layout.tsx` inside the main content `Box` (line 103-113), so it appears on every authenticated page.

A floating action button opening a dialog that auto-assembles context — page URL, user email, user type, backend version from `/health`, timestamp — and offers:

1. A `mailto:leondelange001@gmail.com` link with prefilled subject and body
2. The same text in a selectable box with a copy button, **and the address visible in plain text**

The second path is not optional. A tester on mobile without a configured mail client is dead-ended by a bare `mailto:`, and that is exactly the tester most likely to hit a bug worth hearing about.

**Done when:** the button appears on every authenticated page and produces a report containing all five context fields.

### Step 20 — Deploy Phase 4

```bash
git add -A && git commit -m "Add invite-link onboarding and in-app problem reporting"
git push origin main
```

Vercel auto-deploys the frontend from `main`.

**Done when:** both features work on the live site.

---

## Phase 5 — Relaunch materials

### Step 21 — Write the one-page quickstart

**Create `TESTER_QUICKSTART.md`.** The existing `FIELD_USER_GUIDE.md` is 17 KB covering three roles; a single tester should not have to find their path through it.

One page: register via invite link → find a meeting → join → see your court card → report a problem. Plus a short **"What is not working yet"** section naming:

- Email notifications are inactive — no digests or confirmations will arrive, and their absence is not a bug worth reporting
- Whatever Step 16 determined about external-meeting tracking

Link to `FIELD_USER_GUIDE.md` as the detailed reference.

**Done when:** a new tester can get from zero to a court card using only this page.

### Step 22 — Correct the field guide

**Edit `FIELD_USER_GUIDE.md`** — three changes:

1. The external-meeting vs. test-meeting tracking distinction, per Step 16. It currently presents the two as equivalent.
2. Invite-link registration, replacing "Ask your Court Representative for the Join URL" (line 99)
3. The Report a Problem button, replacing the "email us" instruction

**Done when:** no instruction in the guide contradicts live behaviour.

### Step 23 — Set up uptime monitoring

`/api/admin/sync-health` already returns **503 on CRITICAL** specifically so an external monitor can watch it — recommended in `SYSTEM_MEMORY_BANK.md` but never set up. A sync failure mid-test would look to the tester like a broken product.

Point UptimeRobot (or equivalent) at:

```
https://proofmeet-backend-production.up.railway.app/api/admin/sync-health?adminSecret=<ADMIN_SECRET_KEY>
```

The query-param form exists because `requireAdminSecret` accepts it (`admin.ts:16`). Check hourly; alert on non-200. Add `/api/admin/zoom-health` as a second monitor if Step 4 gave it the same 503 convention.

**Note:** the secret sits in the monitor's configuration. Rotate both together.

**Done when:** the monitor reports green and a deliberately bad secret produces an alert.

### Step 24 — Rewrite the memory bank

**Edit `SYSTEM_MEMORY_BANK.md`.** It is sync-focused and silent on attendance tracking, which is precisely why the two-path distinction was lost over ten months.

Corrections:

- `ADMIN_SECRET` → `ADMIN_SECRET_KEY` (`admin.ts:18`)
- Add the `/system-health`, `/meeting-stats`, `/test-meeting-apis`, and new `/zoom-health` endpoints
- Remove the references at lines 323-326 to four files deleted by the 2026-02-10 cleanup

New section recording what cost real time to establish and is not evident from the code:

- The two tracking paths — browser activity vs. Zoom webhook — and that webhooks only arrive for meetings whose host is in our account or has installed our app, plus the Step 16 verdict
- That email is entirely mocked (`emailService.ts:30`) and no cron drains the digest queue
- That SMART Recovery sync is an unimplemented stub
- That `verificationMethod` was hardcoded, and which fraud rule that silently disabled
- That `npm run readiness` now exists and is the first thing to run after any pause

**Done when:** a reader picking this up cold in six months can orient from this file alone.

### Step 25 — Commit and send the link

```bash
git add -A && git commit -m "Add tester quickstart, correct field guide, update memory bank"
git push origin main
```

Run `npm run readiness` one final time, then send the tester their invite link and `TESTER_QUICKSTART.md`.

---

## Dependencies and blockers

| Step | Blocked on |
|---|---|
| 2 | `ADMIN_SECRET_KEY` from Railway Variables — **already obtained** |
| 3 | Choosing two passwords (8+ characters) |
| 5, 13, 20, 25 | Railway / Vercel auto-deploy, 2–3 minutes each |
| 11 | A Prisma migration against the production database |
| 12 | **A SendGrid API key (`SG.` prefix) and a verified sender identity.** SendGrid is now part of Twilio, so the account lives under Twilio's console. The hardest external dependency in the plan. |
| 15 | **A second human or second device**, and a scheduled 10-minute window |
| 16 | A live external AA meeting at a convenient time |
| 22 | Step 16's outcome |
| 23 | An UptimeRobot account |

---

## Handover checklist

- [ ] `node` can read `backend/package.json`; `npm install` completed
- [ ] `ADMIN_SECRET_KEY`, `READINESS_EMAIL`, `READINESS_PASSWORD` in `backend/.env`; `git status` clean
- [ ] Two persistent test accounts exist; production shows 9 users
- [ ] `GET /api/admin/zoom-health` deployed and returning `ok: true`
- [ ] `npm run readiness` passes all eight checks with numbers printed
- [ ] `verificationMethod` is derived, not hardcoded; a non-webhook record stores `SCREEN_ACTIVITY`
- [ ] `MISSING_VERIFICATION_DATA` is demonstrably able to fire
- [ ] Court cards show verification strength to a reader
- [ ] `README.md` no longer advertises SMART Recovery
- [ ] Video state is three-valued; a record with no video events carries no `NO_VIDEO` flag and no AV penalty
- [ ] `digitalSignatureService.ts:558` no longer reads the never-written `data.videoActive`
- [ ] `meetingTopic` and `participantReflection` migrated, captured optionally, shown on the court card, and feeding nothing in compliance
- [ ] A real digest email delivered to a Court Rep address
- [ ] The 14 stale PENDING digests marked skipped **before** the digest cron was enabled
- [ ] `SENDGRID_API_KEY` set in Railway; the mock fallback still works without a key
- [ ] No UI copy promises a notification the build cannot deliver
- [ ] A Court Rep test meeting produced a correct court card and a downloadable PDF
- [ ] The external-meeting webhook question is answered and written down
- [ ] `idleDurationMin` either confirmed correct or fixed
- [ ] Invite link prefills and locks the Court Rep field; Court Rep dashboard shows it with a copy button
- [ ] "Report a problem" appears on every authenticated page with all five context fields
- [ ] `TESTER_QUICKSTART.md` exists, including "What is not working yet"
- [ ] `FIELD_USER_GUIDE.md` contradicts nothing in live behaviour
- [ ] Uptime monitor green on `/api/admin/sync-health`
- [ ] `SYSTEM_MEMORY_BANK.md` corrected and carrying the new findings
- [ ] Tester has their invite link and the quickstart
- [ ] **Post-test:** rotate `ADMIN_SECRET_KEY` in Railway, `backend/.env`, and the uptime monitor
- [ ] **Post-test:** rotate the SendGrid credential, which also passed through conversation
