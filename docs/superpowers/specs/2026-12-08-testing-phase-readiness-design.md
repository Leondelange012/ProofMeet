# ProofMeet Testing Phase Readiness — Design

**Date**: 2026-12-08
**Status**: Approved
**Goal**: Return ProofMeet to a live external testing phase after a ten-month pause, starting with one tester and able to absorb more incrementally.

---

## Context

Work on ProofMeet stopped on 2026-02-11. The final three commits were housekeeping — a repository cleanup, a documentation consolidation, and a rewritten `FIELD_USER_GUIDE.md` aimed at external testers. The project paused for unrelated reasons; nothing was known to be broken.

Production is still live and responding as of 2026-12-08:

| Component | Status |
|---|---|
| Backend (Railway) | `v2.0.6`, database connected, 7 users |
| Frontend (Vercel) | HTTP 200 |
| AA-Intergroup JSON feed | HTTP 200, 8.3 MB |
| Local repo vs GitHub | In sync, clean working tree |
| Meeting sync health | `HEALTHY` — last sync 2026-12-08 02:00 UTC, 23.2h before check |
| Meeting directory | 1,854 meetings (AA 1,657 / NA 197 / SMART 0) |
| Users / attendance / court cards | 7 (2 Court Reps, 5 Participants) / 6 / 6 |

This is therefore a **verify-and-relaunch**, not a rescue. The scope is to confirm the live system works end to end, fix only what genuinely blocks a tester, and hand over a link.

### Constraints

- **One tester initially, growing over time.** Onboarding must be repeatable and self-serve enough that adding tester #2 costs a link, not a database edit.
- **Tester's role is undecided.** Onboarding must work whether they register as a Participant or a Court Representative.
- **No throwaway accounts in the production database.** Automated checks use one persistent test account.

---

## Findings

### Resolved by live inspection

**Sync freshness — NOT a problem.** This was the single biggest worry, and production answered it directly. `/api/admin/sync-health` reports `HEALTHY`, with the last sync at 2026-12-08 02:00 UTC — 23.2 hours before the check. The daily cron (`cronService.ts:18`) has been running faithfully throughout the ten-month pause. 1,854 meetings are present, all with Zoom URLs and `hasProofCapability`. The tester-facing directory is current.

The readiness check still covers sync, for ongoing monitoring during the test window. But no remedial work is needed, and these numbers serve as the known-good baseline.

### Confirmed defects

1. **`verificationMethod` is hardcoded, which disables a fraud check.** `finalizationService.ts:130` writes `verificationMethod: 'ZOOM_WEBHOOK'` on every finalized record regardless of whether any Zoom webhook ever fired — the comment reads `// Changed from SCREEN_ACTIVITY`. `fraudDetection.ts:154-164` defines a `MISSING_VERIFICATION_DATA` rule, described as *"No Zoom webhook data received"*, whose check is `verificationMethod !== 'BOTH' && !== 'ZOOM_WEBHOOK' && totalDurationMin > 15`. Because finalization always writes `ZOOM_WEBHOOK`, **that rule can never fire.** The safeguard built for exactly this case is switched off by a hardcoded label, and a court card can assert Zoom-verified attendance for a meeting where no Zoom data was received. Scheduled for Phase 2.

2. **Email has never worked at all.** `emailService.ts:30` short-circuits to `[EMAIL MOCK]` log output whenever `NODE_ENV === 'development'` **or** `SENDGRID_API_KEY` is unset, and the real SendGrid call remains commented out behind a `TODO` (lines 37-39). No verification email, Court Rep daily digest, or participant attendance confirmation has ever been delivered.

3. **No cron drains the digest queue.** `initializeCronJobs` (`cronService.ts:108-128`) schedules only the meeting sync. `/api/admin/send-daily-digests` is a manual-only trigger, so the queue accumulates indefinitely: 14 digests are PENDING, the oldest dated 2025-12-29, every one with `sentAt: null` and `retryCount: 0` — confirming no send was ever attempted. Independent of finding 2; both would need fixing for digests to work.

4. **SMART Recovery is advertised but unimplemented — documentation only.** The directory holds AA 1,657 and NA 197, but **SMART 0**, because `fetchSMARTMeetings()` (`meetingSyncService.ts:748-757`) is a stub that logs "not yet implemented (requires scraping)" and returns an empty array. `README.md` advertises SMART Recovery at lines 12 and 45.

   **Not a tester-visible bug.** An earlier draft of this spec claimed the search UI offers SMART as a filter that returns nothing. It does not: the dropdown is populated from `/api/participant/meetings/programs`, which returns only `distinct` programs actually present in the database (`participant.ts:195-213`, consumed at `MeetingPage.tsx:256`). With zero SMART meetings, SMART never appears as an option. The display label at `MeetingPage.tsx:633` is harmless dead code. The fix is therefore a README correction, not a UI change.

5. **Registration chicken-and-egg.** Participant registration requires the email of an already-registered Court Rep (`auth-v2.ts:216-232`). A tester who picks "Participant" first receives a 404 with no path forward.

6. **No in-app feedback path.** The field guide instructs testers to send email. Reports are lost, and those that arrive lack the context needed to act on them.

### Known and deliberately deferred

7. **Two security gates are stubbed out.** `isApprovedCourtDomain()` hard-returns `true` (`auth-v2.ts:44-47`), and email verification is commented out with `isEmailVerified: true` hardcoded (`auth-v2.ts:138-149`). Anyone can currently register as a Court Representative. Appropriate for testing; a pre-launch blocker. Note that finding 2 makes re-enabling email verification impossible until email transport exists.

8. **Local development is broken.** Project files are dehydrated OneDrive cloud placeholders. `node` cannot read `backend/package.json`, which blocks every local command.

### Unresolved, pending Phase 3

9. **External-meeting attendance is probably not Zoom-verified.** See the dedicated section below.

10. **`idleDurationMin` is hardcoded to zero.** `finalizationService.ts:100` sets `const idleDurationMin = 0;`, so idle time is always reported as none on that path. This resembles the video-tracking false positive fixed on 2026-01-28. Not yet traced; confirm during Phase 3 and fix only if real.

---

## The external-meeting attendance question

The system has **two independent tracking paths**, and the distinction matters:

**Path A — browser activity tracking.** `ActivityMonitor.tsx` runs inside the ProofMeet tab, listening to `mousemove`, `mousedown`, `scroll`, `touchstart` and `visibilitychange`, plus a tab-focus timer. It heartbeats to `POST /api/participant/track-activity`, and on sustained tab blur fires `leave-meeting-temp` / `rejoin-meeting`. This works for **any** meeting, but measures presence on a web page, not presence in a meeting.

**Path B — Zoom webhooks.** `meeting.participant_joined` / `_left` / `_video_on` / `_video_off` arrive at `zoom-webhooks.ts`, are tagged `source: 'ZOOM_WEBHOOK'`, and carry Zoom's server-side timestamps. Far stronger evidence, and the reason the webhook integration was built.

The open question is **when Path B is available**.

`handleParticipantJoined` (`zoom-webhooks.ts:269-300`) looks up an `ExternalMeeting` by `zoomId` and then matches the attendee to a user **by email address**. The code is written as though Zoom webhooks arrive for the ~1,900 synced AA meetings.

Zoom delivers `meeting.participant_joined` only to the app whose account owns the meeting. A third-party AA meeting is not on the ProofMeet Zoom account, so those webhooks would never arrive. Attendance would silently fall back to what `/join-meeting` records (`participant.ts:555-575`): a `joinTime` of whenever the participant clicked the button, plus browser-side activity tracking. That is **self-reported, not Zoom-verified**.

This is an architectural inference, not an observation. It is also possible the webhook path exists only to serve Court Rep test meetings, which *are* hosted on the ProofMeet account and for which webhooks genuinely fire.

**It is too important to assume, so Phase 3 settles it empirically:**

> Join a real external AA meeting with the test account. Remain for several minutes, then leave. Read that attendance record's `activityTimeline` and check whether any event carries `source: 'ZOOM_WEBHOOK'`.

Zero webhook-sourced events confirms the inference.

**Outcomes:**

- **Webhooks arrive** — nothing to fix. Document why it works, for the next pickup.
- **Webhooks never arrive** — the product tracks court-ordered external meetings on the honor system. This does not block the tester round, but it changes what can truthfully be claimed about external meetings, and becomes the top post-test roadmap item. It must not be discovered by a court.

Either way, `FIELD_USER_GUIDE.md` is corrected: it currently presents external-meeting tracking as equivalent to test-meeting tracking, and the tester should know which of the two they are evaluating.

### Longer-term options, out of scope for this round

Recorded so the reasoning is not lost:

- **Zoom Meeting SDK (preferred).** Have the participant join the external meeting *inside* ProofMeet via the embedded Meeting SDK client. ProofMeet's own client then observes real join/leave and participant events without needing to own the meeting — genuine presence data for external meetings. Costs real integration work, and some hosts disable the web client or use waiting rooms.
- **Host attestation (pragmatic).** The AA meeting secretary confirms attendance, mirroring how paper court cards already work, so courts already recognise it. A host-signature system existed and was removed (`docs/archive/HOST_SIGNATURE_REMOVAL_COMPLETE.md`); worth revisiting if that removal was about UX friction rather than principle.
- **Observer bot (rejected).** Having ProofMeet join meetings as a silent participant is technically easiest but runs against AA anonymity traditions and would poison adoption. Not pursued.

---

## Component 1: The readiness check

**Deliverable**: `backend/scripts/check-testing-readiness.ts`, run via `npm run readiness`.

Follows the existing `backend/scripts/*.ts` + `tsx` pattern already present in `package.json`; requires no new dependencies.

Configuration from environment, defaulting to production:

- `READINESS_BASE_URL` — backend base URL
- `READINESS_FRONTEND_URL` — frontend base URL
- `ADMIN_SECRET_KEY` — admin secret, sent as the `x-admin-secret` header
- `READINESS_EMAIL` / `READINESS_PASSWORD` — persistent test participant account

Each check prints `PASS` / `WARN` / `FAIL` together with the number that justifies the verdict. The script exits non-zero if any check FAILs, so it can later serve as a cron or uptime target.

### Checks

| Check | Source | Why a tester cares |
|---|---|---|
| Backend alive + DB connected | `GET /health` | Nothing works without it |
| Sync freshness | `GET /api/admin/sync-health` | Age of newest `lastSyncedAt` — the stale-directory risk |
| Meeting volume by program | `GET /api/admin/sync-statistics` | Search must return results; AA near zero means the feed broke |
| Upstream AA feed reachable | direct `GET` to the OIAA JSON feed | Distinguishes "our sync broke" from "the source moved" |
| Zoom credentials valid | `GET /api/admin/zoom-health` (**new**, see below) | Court Rep cannot create a test meeting without it |
| Webhook endpoint reachable | `GET /api/webhooks/zoom` | Attendance tracking dies silently if this 404s |
| Meeting search end to end | login as test account → `GET /api/participant/meetings/available` | Proves the tester's first action works |
| Frontend serving | `GET` frontend root | It is the link being sent |

### Design decisions

**Persistent test account, not throwaway registration.** An earlier draft registered and deleted a participant on each run, which would have covered the registration path too. Creating and deleting rows in a 7-user production database on every run is not worth that coverage. Registration is instead covered by the Phase 3 journey walk. Two accounts are created once by hand: a Court Rep, and a Participant assigned to it.

**Sync freshness reports numbers, not just a verdict.** `checkSyncHealth` (`syncMonitoringService.ts:28`) calls CRITICAL at >48h. That is correct for ongoing operation but uninformative after a ten-month pause — the result is either "everything CRITICAL" or "fine," with no detail. The script prints actual hours since last sync and actual per-program counts, so staleness is visible by degree.

**Admin auth detail.** `requireAdminSecret` (`admin.ts:15-26`) reads `process.env.ADMIN_SECRET_KEY` and accepts the value as either an `x-admin-secret` header or an `?adminSecret=` query param. The query-param form is what makes an external uptime monitor possible.

**A new endpoint is required for the Zoom check.** No existing endpoint can verify Zoom credentials:

- `/api/admin/test-meeting-apis` tests the **meeting source feeds** (OIAA and similar), not Zoom. It also only writes results to the server log and returns a generic `success: true` (`admin.ts:391-410`, `meetingSyncService.ts:1031`), so it cannot be asserted on programmatically. It is not used by the readiness check. Note also that it probes `aa-intergroup.org/wp-json/tsml/v1/meetings` through `buildProxyUrl`, which is the legacy pre-2026-02 path, not the direct JSON feed the sync now uses — stale, but out of scope here.
- `ZoomService.getAccessToken()` is private (`zoomService.ts:52`), so credential validity is not reachable from outside the service.

So Phase 1 adds a minimal pair: a public `verifyCredentials()` method on `ZoomService` that attempts a server-to-server OAuth token fetch and returns success plus the account id, and a `GET /api/admin/zoom-health` endpoint exposing it behind `requireAdminSecret`. This is the smallest change that makes silent Zoom credential expiry — a live dormancy risk after ten months, and the exact failure that would block a Court Rep from creating a test meeting — visible before a tester hits it.

**Webhook path note.** `zoomWebhookRoutes` is mounted twice, at both `/api/webhooks` and `/api/v2/webhooks` (`index.ts:133`, `index.ts:140`). The readiness check probes `/api/webhooks/zoom`; whichever path is registered in the Zoom Marketplace app is the one that actually matters, and Phase 3 confirms they agree.

---

## Component 2: The journey walk

Driven through Claude in Chrome against production, as a genuinely new user, in the tester's own order: registration → Court Rep test-meeting creation → participant signup → search and filtering → join → court card → PDF download → Court Rep review → public verification. Breakages are fixed in the order encountered.

**Court Rep test meetings are validated first.** Those are hosted on the ProofMeet Zoom account, so webhooks genuinely fire — which is why the field guide leads with them. A 10-minute meeting with two attendees exercises finalization, validation thresholds, PDF generation, and both dashboards in a single pass.

**The external-meeting webhook determination** is carried out as described above.

**One specific thing to confirm**: that `RegisterParticipantPage.tsx` surfaces the backend's "Court Representative not found" detail rather than collapsing it into a generic error. A tester who mistyped an email needs to know that is what happened.

---

## Component 3: Phase 2 correctness fixes

### 3a. Derive `verificationMethod` from the timeline

Replace the hardcoded `verificationMethod: 'ZOOM_WEBHOOK'` at `finalizationService.ts:130` with a value derived from whether the record's `activityTimeline` actually contains events carrying `source: 'ZOOM_WEBHOOK'`:

- Webhook events present → `ZOOM_WEBHOOK`
- Browser activity only → `SCREEN_ACTIVITY`
- Both → `BOTH`

This is a correctness fix, not a feature. Two things follow from it for free:

1. The `MISSING_VERIFICATION_DATA` fraud rule (`fraudDetection.ts:154-164`) becomes live again, flagging records over 15 minutes with no Zoom corroboration — which is what it was written to do.
2. Court cards can distinguish *Zoom-verified* from *self-reported with activity monitoring*, which is the honest claim regardless of how finding 9 resolves.

Court card rendering (`courtCardService.ts`) and the public verification view are checked for anywhere that presents verification strength, so the new distinction surfaces to a reader rather than only sitting in the database.

**The 6 existing attendance records carry the old hardcoded label.** They are pre-existing test data, so they are left alone rather than back-filled — but they must not be used as reference examples when judging whether the fix works.

### 3b. Stop advertising SMART Recovery

Rather than build a scraper, the claim is withdrawn: correct `README.md` lines 12 and 45 so they no longer advertise SMART Recovery as a supported program. The stub and its call site stay, so the work is reinstated easily later.

No UI change is needed — per finding 4, the program dropdown is data-driven and already omits SMART. Scope is one file.

### 3c. Set expectations about email, rather than building it

Given findings 2 and 3, making email work means implementing a transport (SendGrid account, API key, sender-domain verification) **and** adding a digest cron. That is a feature, not a blocker, and it is out of scope for this round.

Instead the round is explicit about it:

- The quickstart states that email notifications are inactive, so the tester knows not to wait for a digest and not to report its absence.
- Any UI copy promising an email is softened or removed, so the product does not make a promise it cannot keep.
- `SYSTEM_MEMORY_BANK.md` records that email is entirely mocked, which is non-obvious from the code and cost real time to establish.

The Court Rep dashboard already shows attendance live, so the digest is a convenience rather than the only path to the data. If the tester turns out to be a Court Rep who depends on digests, this decision gets revisited.

## Component 4: Invite-link onboarding

The Court Rep dashboard surfaces a shareable registration URL:

```
/register/participant?rep=<courtRepEmail>
```

`RegisterParticipantPage.tsx` reads the `rep` query param, prefills the Court Rep field, and locks it. Adding a tester becomes "send them your link."

This is preferred over alternatives because it is also the **correct product behavior**, not a testing shim — in real use a probation officer invites their own caseload, which is exactly this flow. It requires no schema change and no backend change; the frontend reads a query param against an endpoint that already works.

**Accepted trade-off**: the Court Rep's work email appears in a URL, deliberately shared by that Court Rep. The alternative — an opaque invite code — costs a migration and a resolution endpoint, and is not justified at this scale.

---

## Component 5: Feedback path

A floating **"Report a problem"** button in `Layout.tsx`, present on every authenticated page.

It opens a small dialog that auto-assembles report context — page URL, user email, user type, backend version, timestamp — so the tester writes only what went wrong. The dialog offers:

1. A `mailto:` link carrying the prefilled subject and body
2. The same text with a copy button, and the support address in plain view

The copy-and-address fallback exists because a tester without a configured mail client — common on mobile — would otherwise be dead-ended by a bare `mailto:`.

A stored `POST /api/feedback` endpoint with a `TesterFeedback` table was considered and rejected for this round as disproportionate at one tester. Revisit if the group grows.

---

## Component 6: Relaunch materials

**One-page quickstart.** The existing `FIELD_USER_GUIDE.md` is 17 KB of plain text covering three roles; for a single tester the relevant parts are scattered among irrelevant ones. A new quickstart covers register via invite link → find a meeting → join → see your court card → report a problem, and links to the full guide as reference.

**Full guide corrections**, three:

1. The external-meeting vs. test-meeting tracking distinction, per the Phase 3 outcome
2. Invite-link registration, replacing "ask your Court Rep for their email"
3. The Report a Problem button, replacing "email us"

**Uptime monitoring.** `/api/admin/sync-health` already returns **503 on CRITICAL** specifically so an external monitor can watch it — recommended in `SYSTEM_MEMORY_BANK.md` but never set up. UptimeRobot is pointed at it using the `?adminSecret=` query-param form. A sync failure mid-test otherwise looks to the tester like a broken product.

**Memory bank corrections.** `SYSTEM_MEMORY_BANK.md` has drifted and will mislead the next pickup:

- Documents the env var as `ADMIN_SECRET`; the code reads `ADMIN_SECRET_KEY` (`admin.ts:18`)
- Omits the `/system-health`, `/meeting-stats`, and `/test-meeting-apis` admin endpoints
- Lines 323-326 reference four files deleted by the 2026-02-10 cleanup
- Is entirely sync-focused and says nothing about attendance tracking, which is why the Path A / Path B distinction was so easy to lose over ten months

It gains a new section recording the findings that cost real time to establish and are not evident from reading the code:

- The two tracking paths, and that Zoom webhooks only arrive for meetings on the ProofMeet Zoom account — plus the Phase 3 verdict
- That email is entirely mocked (`emailService.ts:30`) and no cron drains the digest queue
- That SMART Recovery sync is an unimplemented stub
- That `verificationMethod` was hardcoded, and which fraud rule that silently disabled

---

## Phases

| Phase | Work | Diagnostic? |
|---|---|---|
| 0 | Hydrate OneDrive files; create the Court Rep + Participant test accounts (`ADMIN_SECRET_KEY` already obtained) | No |
| 1 | Add `ZoomService.verifyCredentials()` + `GET /api/admin/zoom-health`; build and run `npm run readiness` | **Yes** |
| 2 | Known fixes: derive `verificationMethod` (3a), withdraw SMART (3b), email expectations (3c) — plus anything Phase 1 flags | No |
| 3 | Journey walk, including the webhook determination and the `idleDurationMin` check | **Yes** |
| 4 | Invite links (Component 4); Report a Problem button (Component 5) | No |
| 5 | Quickstart; guide corrections; uptime monitor; memory bank rewrite | No |

Phases 1 and 3 are explicitly allowed to add to the Phase 2 work list. Discovering the real state is preferred over planning around an assumption — as the sync finding demonstrated, where the largest assumed problem turned out not to exist at all.

**Secret hygiene.** `ADMIN_SECRET_KEY` was shared in conversation during design, so it should be rotated in Railway once the test window closes. It is stored in `backend/.env` (gitignored) for the readiness script to read via `dotenv`, never committed.

**Deployment ordering.** The readiness check runs against production, so the new `/api/admin/zoom-health` endpoint must be committed, pushed, and auto-deployed by Railway before that one check can pass. Every other check works against the currently deployed `v2.0.6` and can be run immediately — so the script is built and run first, with the Zoom row reporting as unavailable until the deploy lands.

---

## Out of scope

Named explicitly to prevent creep:

- **Implementing email transport.** SendGrid integration, sender-domain verification, and a digest-sending cron. A feature, and nothing in the tester journey depends on it. Component 3c sets expectations instead.
- **Re-enabling email verification and court-domain gating.** Real pre-launch blockers, but actively helpful while testing — and email verification is blocked on email transport anyway. Post-test.
- **Fixing external-meeting webhook verification**, if confirmed broken. Architectural; the tester round produces value without it. Options recorded above.
- **Building a SMART Recovery scraper.** Component 3b withdraws the claim rather than implementing the feature.
- **Back-filling `verificationMethod` on the 6 existing records.** Pre-existing test data, not worth a migration.
- Automated test suite
- SMS notifications, mobile app, bulk court-card downloads, advanced analytics

---

## Success criteria

The testing phase is ready to launch when:

1. `npm run readiness` passes every check, with meeting counts and sync age printed and sane
2. A new user can register in either role and reach a working dashboard without manual intervention
3. A Court Rep test meeting produces a court card with correct metrics, downloadable as a PDF
4. The external-meeting webhook question is answered, and the field guide reflects the answer
5. `verificationMethod` reflects reality, and `MISSING_VERIFICATION_DATA` is demonstrably able to fire
6. No part of the product advertises something that does not work — SMART filtering and email notifications included
7. A tester can report a problem from inside the app, with context attached automatically
8. An uptime monitor watches sync health for the duration of the test window
