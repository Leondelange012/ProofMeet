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
| Meeting sync health | Unverified — requires `ADMIN_SECRET_KEY` |

This is therefore a **verify-and-relaunch**, not a rescue. The scope is to confirm the live system works end to end, fix only what genuinely blocks a tester, and hand over a link.

### Constraints

- **One tester initially, growing over time.** Onboarding must be repeatable and self-serve enough that adding tester #2 costs a link, not a database edit.
- **Tester's role is undecided.** Onboarding must work whether they register as a Participant or a Court Representative.
- **No throwaway accounts in the production database.** Automated checks use one persistent test account.

---

## Findings from code review

Six issues were identified by reading the codebase. They are **candidates**, not a confirmed work list — Phase 1 and Phase 3 are diagnostic and determine which are real.

1. **Sync freshness is unverified.** The sync cron fires daily at 02:00 (`cronService.ts:18`), but nobody has confirmed it ran during the ten-month pause. Meeting search is a participant's first action; a stale or empty directory is the failure mode that makes the entire product look broken.

2. **Registration chicken-and-egg.** Participant registration requires the email of an already-registered Court Rep (`auth-v2.ts:216-232`). A tester who picks "Participant" first receives a 404 with no path forward.

3. **External-meeting attendance may not be Zoom-verified.** See the dedicated section below. This is the most significant finding.

4. **No in-app feedback path.** The field guide instructs testers to send email. Reports are lost, and those that arrive lack the context needed to act on them.

5. **Two security gates are stubbed out.** `isApprovedCourtDomain()` hard-returns `true` (`auth-v2.ts:44-47`), and email verification is commented out with `isEmailVerified: true` hardcoded (`auth-v2.ts:138-149`). Anyone can currently register as a Court Representative. Appropriate for testing; a pre-launch blocker.

6. **Local development is broken.** Project files are dehydrated OneDrive cloud placeholders. `node` cannot read `backend/package.json`, which blocks every local command.

---

## The external-meeting attendance question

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

## Component 3: Invite-link onboarding

The Court Rep dashboard surfaces a shareable registration URL:

```
/register/participant?rep=<courtRepEmail>
```

`RegisterParticipantPage.tsx` reads the `rep` query param, prefills the Court Rep field, and locks it. Adding a tester becomes "send them your link."

This is preferred over alternatives because it is also the **correct product behavior**, not a testing shim — in real use a probation officer invites their own caseload, which is exactly this flow. It requires no schema change and no backend change; the frontend reads a query param against an endpoint that already works.

**Accepted trade-off**: the Court Rep's work email appears in a URL, deliberately shared by that Court Rep. The alternative — an opaque invite code — costs a migration and a resolution endpoint, and is not justified at this scale.

---

## Component 4: Feedback path

A floating **"Report a problem"** button in `Layout.tsx`, present on every authenticated page.

It opens a small dialog that auto-assembles report context — page URL, user email, user type, backend version, timestamp — so the tester writes only what went wrong. The dialog offers:

1. A `mailto:` link carrying the prefilled subject and body
2. The same text with a copy button, and the support address in plain view

The copy-and-address fallback exists because a tester without a configured mail client — common on mobile — would otherwise be dead-ended by a bare `mailto:`.

A stored `POST /api/feedback` endpoint with a `TesterFeedback` table was considered and rejected for this round as disproportionate at one tester. Revisit if the group grows.

---

## Component 5: Relaunch materials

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
- Must be rewritten at the end to record the webhook finding — the single most valuable thing to leave behind

---

## Phases

| Phase | Work | Diagnostic? |
|---|---|---|
| 0 | Hydrate OneDrive files; create the Court Rep + Participant test accounts; obtain `ADMIN_SECRET_KEY` | No |
| 1 | Add `ZoomService.verifyCredentials()` + `GET /api/admin/zoom-health`; build and run `npm run readiness` | **Yes** |
| 2 | Fix whatever Phase 1 flags | No |
| 3 | Journey walk, including the webhook determination | **Yes** |
| 4 | Invite links; Report a Problem button | No |
| 5 | Quickstart; guide corrections; uptime monitor; memory bank rewrite | No |

Phases 1 and 3 are explicitly allowed to change the Phase 2 work list. Discovering the real state is preferred over planning around an assumption.

**Deployment ordering.** The readiness check runs against production, so the new `/api/admin/zoom-health` endpoint must be committed, pushed, and auto-deployed by Railway before that one check can pass. Every other check works against the currently deployed `v2.0.6` and can be run immediately — so the script is built and run first, with the Zoom row reporting as unavailable until the deploy lands.

---

## Out of scope

Named explicitly to prevent creep:

- **Re-enabling email verification and court-domain gating.** Real pre-launch blockers, but actively helpful while testing. Post-test.
- **Fixing external-meeting webhook verification**, if confirmed broken. Architectural; the tester round produces value without it.
- Automated test suite
- SMS notifications, mobile app, bulk court-card downloads, advanced analytics

---

## Success criteria

The testing phase is ready to launch when:

1. `npm run readiness` passes every check, with meeting counts and sync age printed and sane
2. A new user can register in either role and reach a working dashboard without manual intervention
3. A Court Rep test meeting produces a court card with correct metrics, downloadable as a PDF
4. The external-meeting webhook question is answered, and the field guide reflects the answer
5. A tester can report a problem from inside the app, with context attached automatically
6. An uptime monitor watches sync health for the duration of the test window
