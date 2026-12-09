# ProofMeet Testing Phase Readiness — Implementation Plan

**Date:** 2026-12-08
**Based on:** `2026-12-08-testing-phase-readiness-design.md`
**Status:** Ready to build

---

## Overview

Six phases to get ProofMeet from "paused for ten months" to "link sent to a tester." Phases 1 and 3 are diagnostic and may add work to later phases; everything else is a known quantity.

**The demo moment is the end of Phase 3** — at that point the full loop has been proven against production with real data, and the remaining phases are tester enablement and paperwork.

Production is already healthy (sync `HEALTHY`, 1,854 meetings, last run 23h before the design check), so this is verification plus a small number of correctness fixes — not a rescue.

**Estimated effort:** Phases 0–2 roughly a day; Phase 3 depends on scheduling a live test meeting; Phases 4–5 roughly a day.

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

Run `npm run readiness` and capture the output. Known-good values from the design check, for comparison:

- Sync: `HEALTHY`, ~23h since last run
- Meetings: 1,854 total — AA 1,657, NA 197, SMART 0
- Users: 7 before Phase 0, 9 after

**Any FAIL here becomes a Phase 2 step.** This is the point where the plan is allowed to grow.

**Done when:** every check passes, or each failure is written down as a new Phase 2 step.

---

## Phase 2 — Known correctness fixes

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

### Step 10 — Soften email promises in the UI

Email has never worked: `emailService.ts:30` short-circuits to `[EMAIL MOCK]` whenever `SENDGRID_API_KEY` is unset, and the SendGrid call is still commented out behind a `TODO` at lines 37-39. Separately, no cron drains the digest queue — `initializeCronJobs` (`cronService.ts:108-128`) schedules only the meeting sync, leaving 14 digests PENDING since 2025-12-29 with `retryCount: 0`.

Building email is explicitly out of scope. Instead:

```bash
grep -rniE "email (sent|notification)|check your (email|inbox)|we'?ll email|verification email|daily digest" frontend/src
```

Soften or remove each hit so the product makes no promise it cannot keep. Leave the backend untouched.

**Done when:** no authenticated UI copy tells a user to expect an email.

### Step 11 — Deploy Phase 2

```bash
git add -A && git commit -m "Derive verificationMethod from timeline; correct SMART and email claims"
git push origin main
```

**Done when:** Railway reports a successful deploy and `npm run readiness` still passes.

---

## Phase 3 — Journey walk (Diagnostic; blocked on scheduling a live meeting)

Driven through Claude in Chrome against production, as a genuinely new user. Breakages are fixed in the order encountered.

### Step 12 — Walk registration and the dashboards

New Court Rep registration → dashboard loads; new Participant registration → dashboard loads; search and filter meetings.

**Confirm one specific thing:** that `RegisterParticipantPage.tsx` surfaces the backend's `Court Representative not found` detail (`auth-v2.ts:223-232`) rather than collapsing it into a generic failure. The page keeps a single `error` string (line 23) set from `result.error` (line 73), so the nested `details.message` may be dropped. A tester who mistypes an email needs to see what went wrong.

**Done when:** both roles can register and reach a working dashboard, and a deliberately wrong Court Rep email produces a comprehensible message.

### Step 13 — Run a live Court Rep test meeting

**Dependency: needs a second human, or two devices.** This is the one step that cannot be done alone or hurried.

Court Rep creates a 10-minute test meeting; two attendees join; let it end. Then verify: attendance records appear, a court card generates with sane metrics, and the PDF downloads.

This exercises finalization, the compliance thresholds (80% attendance, 40% active time), PDF generation, and both dashboards in one pass. These meetings are on the ProofMeet Zoom account, so **webhooks genuinely fire here** — this is the good case, and it validates Step 8's `ZOOM_WEBHOOK` / `BOTH` branch.

**Done when:** a court card exists with correct duration and percentage, and its `verificationMethod` reflects real webhook data.

### Step 14 — Settle the external-meeting webhook question

The most consequential unknown in the project.

Join a real external AA meeting from the directory with the test participant account, stay several minutes, then leave. Read that attendance record's `activityTimeline` and check whether **any** event carries `source: 'ZOOM_WEBHOOK'`.

- **Webhook events present** → external meetings are genuinely Zoom-verified. Document why, and move on.
- **No webhook events** → confirmed: external attendance is self-reported browser activity. The ~1,854 synced meetings are tracked on the honor system. This does not block the tester round, but it becomes the top post-test roadmap item and it **must not be discovered by a court**.

Either way, Step 8 now labels these records honestly as `SCREEN_ACTIVITY` — which is the point of doing Step 8 before this one.

Also confirm the Zoom Marketplace app's webhook URL matches one of the two mounted paths, `/api/webhooks/zoom` or `/api/v2/webhooks/zoom` (`index.ts:133`, `index.ts:140`).

**Done when:** the answer is written into the spec and `SYSTEM_MEMORY_BANK.md`.

### Step 15 — Check the `idleDurationMin` suspicion

`finalizationService.ts:100` hardcodes `const idleDurationMin = 0;`, so idle time may always report as none — resembling the video-tracking false positive fixed on 2026-01-28.

Using the Step 13 record, check whether reported idle time matches observed behaviour. Fix only if genuinely wrong; this is unverified and may be deliberate.

**Done when:** either confirmed correct, or fixed and redeployed.

---

## Phase 4 — Tester enablement

### Step 16 — Invite-link onboarding

Removes the chicken-and-egg where a participant must already know a registered Court Rep's email.

**Edit `frontend/src/pages/RegisterParticipantPage.tsx`** — read a `rep` query param via `useSearchParams`, use it as the initial value of `formData.courtRepEmail` (line 33), and render that field (line 199) as read-only when the param is present. Fall back to the current editable field when absent, so direct registration still works.

**Edit `frontend/src/pages/CourtRepDashboardPage.tsx`** — add a card near the existing Test Meetings card (line 369) showing the Court Rep's own invite URL with a copy button:

```
https://proof-meet-frontend.vercel.app/register/participant?rep=<their email>
```

No backend change and no migration — this hits an endpoint that already works. Adding tester #2 becomes "send them your link."

**Done when:** opening the invite URL prefills and locks the Court Rep field, and registration succeeds through it.

### Step 17 — "Report a problem" button

**Create `frontend/src/components/ReportProblemButton.tsx`** and render it from `Layout.tsx` inside the main content `Box` (line 103-113), so it appears on every authenticated page.

A floating action button opening a dialog that auto-assembles context — page URL, user email, user type, backend version from `/health`, timestamp — and offers:

1. A `mailto:leondelange001@gmail.com` link with prefilled subject and body
2. The same text in a selectable box with a copy button, **and the address visible in plain text**

The second path is not optional. A tester on mobile without a configured mail client is dead-ended by a bare `mailto:`, and that is exactly the tester most likely to hit a bug worth hearing about.

**Done when:** the button appears on every authenticated page and produces a report containing all five context fields.

### Step 18 — Deploy Phase 4

```bash
git add -A && git commit -m "Add invite-link onboarding and in-app problem reporting"
git push origin main
```

Vercel auto-deploys the frontend from `main`.

**Done when:** both features work on the live site.

---

## Phase 5 — Relaunch materials

### Step 19 — Write the one-page quickstart

**Create `TESTER_QUICKSTART.md`.** The existing `FIELD_USER_GUIDE.md` is 17 KB covering three roles; a single tester should not have to find their path through it.

One page: register via invite link → find a meeting → join → see your court card → report a problem. Plus a short **"What is not working yet"** section naming:

- Email notifications are inactive — no digests or confirmations will arrive, and their absence is not a bug worth reporting
- Whatever Step 14 determined about external-meeting tracking

Link to `FIELD_USER_GUIDE.md` as the detailed reference.

**Done when:** a new tester can get from zero to a court card using only this page.

### Step 20 — Correct the field guide

**Edit `FIELD_USER_GUIDE.md`** — three changes:

1. The external-meeting vs. test-meeting tracking distinction, per Step 14. It currently presents the two as equivalent.
2. Invite-link registration, replacing "Ask your Court Representative for the Join URL" (line 99)
3. The Report a Problem button, replacing the "email us" instruction

**Done when:** no instruction in the guide contradicts live behaviour.

### Step 21 — Set up uptime monitoring

`/api/admin/sync-health` already returns **503 on CRITICAL** specifically so an external monitor can watch it — recommended in `SYSTEM_MEMORY_BANK.md` but never set up. A sync failure mid-test would look to the tester like a broken product.

Point UptimeRobot (or equivalent) at:

```
https://proofmeet-backend-production.up.railway.app/api/admin/sync-health?adminSecret=<ADMIN_SECRET_KEY>
```

The query-param form exists because `requireAdminSecret` accepts it (`admin.ts:16`). Check hourly; alert on non-200. Add `/api/admin/zoom-health` as a second monitor if Step 4 gave it the same 503 convention.

**Note:** the secret sits in the monitor's configuration. Rotate both together.

**Done when:** the monitor reports green and a deliberately bad secret produces an alert.

### Step 22 — Rewrite the memory bank

**Edit `SYSTEM_MEMORY_BANK.md`.** It is sync-focused and silent on attendance tracking, which is precisely why the two-path distinction was lost over ten months.

Corrections:

- `ADMIN_SECRET` → `ADMIN_SECRET_KEY` (`admin.ts:18`)
- Add the `/system-health`, `/meeting-stats`, `/test-meeting-apis`, and new `/zoom-health` endpoints
- Remove the references at lines 323-326 to four files deleted by the 2026-02-10 cleanup

New section recording what cost real time to establish and is not evident from the code:

- The two tracking paths — browser activity vs. Zoom webhook — and that webhooks only arrive for meetings on the ProofMeet Zoom account, plus the Step 14 verdict
- That email is entirely mocked (`emailService.ts:30`) and no cron drains the digest queue
- That SMART Recovery sync is an unimplemented stub
- That `verificationMethod` was hardcoded, and which fraud rule that silently disabled
- That `npm run readiness` now exists and is the first thing to run after any pause

**Done when:** a reader picking this up cold in six months can orient from this file alone.

### Step 23 — Commit and send the link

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
| 5, 11, 18, 23 | Railway / Vercel auto-deploy, 2–3 minutes each |
| 13 | **A second human or second device**, and a scheduled 10-minute window |
| 14 | A live external AA meeting at a convenient time |
| 20 | Step 14's outcome |
| 21 | An UptimeRobot account |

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
- [ ] No UI copy promises an email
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
