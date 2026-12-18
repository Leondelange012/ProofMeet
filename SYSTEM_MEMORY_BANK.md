# ProofMeet System Memory Bank

**Last Updated**: 2026-12-19
**Purpose**: Critical system knowledge and architecture reference

> **Picking this project up after a pause? Start here:**
> ```bash
> cd backend && npm run readiness
> ```
> Nine checks against production — backend, sync freshness, meeting volume,
> upstream feed, Zoom credentials, email delivery, webhook endpoint, meeting
> search, frontend. Each prints the number behind its verdict. This replaces
> the day of archaeology that the last two pickups each began with.
>
> If `node` fails to read files with `EUNKNOWN: unknown error, read`, the
> OneDrive copy is dehydrated — see "Local environment traps" below.

---

## 🏗️ System Architecture Overview

### Deployment Model
- **Backend**: Runs on Railway/cloud hosting (NOT local files)
- **Frontend**: Separate deployment
- **Database**: PostgreSQL via Prisma
- **Changes Flow**: Local → GitHub → Railway auto-deploys → Production

**IMPORTANT**: Changes must be committed and pushed to GitHub to take effect in production!

---

## 📡 Meeting Sync System

### How It Actually Works

#### AA Meeting Source
- **Source**: aa-intergroup.org (Online Intergroup of AA - OIAA)
- **Data Format**: Direct JSON feed (NOT web scraping)
- **Endpoint**: `https://data.aa-intergroup.org/6436f5a3f03fdecef8459055.json`
- **Access Method**: **DIRECT HTTP GET** - No proxy, no authentication, no ScraperAPI needed
- **Data Volume**: ~8,423 meetings available (8.6 MB JSON)
- **Update Frequency**: Should sync daily

**Key Discovery (2026-02-09)**: The JSON feed is completely open and accessible. Previous assumptions about needing ScraperAPI were incorrect.

#### Sync Process
1. Direct HTTP GET to JSON feed
2. Parse 8,000+ meetings
3. Filter for:
   - Must have Zoom URL (`zoom.us/j/` or `zoom.us/s/`)
   - Must have valid extractable Zoom ID
   - Must be updated within last 12 months (active meetings only)
4. Save to `ExternalMeeting` table with `hasProofCapability: true`
5. Result: ~1,800-2,000 AA meetings synced

#### What Gets Filtered Out
- **5,400+** meetings not updated in 12+ months (inactive)
- **1,000+** meetings without Zoom links (in-person only)
- Meetings with malformed Zoom URLs

---

## 🗂️ File Structure & Responsibilities

### Core Services

#### `backend/src/services/meetingSyncService.ts`
- **Main sync logic** for all meeting sources. Only **AA and NA** actually
  produce meetings. `fetchSMARTMeetings()` is a stub that logs "not yet
  implemented (requires scraping)" and returns an empty array, as is the
  In The Rooms source — so the directory holds zero SMART meetings. The
  README and field guide no longer advertise SMART. The participant program
  dropdown is data-driven from `/api/participant/meetings/programs`, which
  returns only programs actually present, so SMART never renders as an
  option.
- `syncAllMeetings()` - Orchestrates full sync
- `fetchAAMeetingGuideMeetings()` - AA-specific sync (direct JSON access)
- **Direct access** - no proxy needed for aa-intergroup.org
- Enhanced logging with metrics and auto-alerts

#### `backend/src/services/syncMonitoringService.ts` ⭐ NEW
- Health check system
- `checkSyncHealth()` - Returns HEALTHY/WARNING/CRITICAL status
- `getSyncStatistics()` - Detailed metrics
- `checkMeetingExists(zoomId)` - Check if specific meeting in DB

#### `backend/src/routes/admin.ts`
- Admin API endpoints
- `POST /api/admin/sync-meetings` - Trigger manual sync
- `GET /api/admin/sync-health` - Health status (returns 503 if CRITICAL)
- `GET /api/admin/sync-statistics` - Detailed stats
- `GET /api/admin/check-meeting/:zoomId` - Check specific meeting
- **Auth**: Requires `x-admin-secret` header

#### `backend/src/routes/participant.ts`
- Participant-facing endpoints
- `GET /api/participant/meetings/available` - Search meetings
  - Query params: `zoomId`, `program`, `format`, `day`, `limit`
  - Only returns meetings with `hasProofCapability: true`

### Scripts

#### `backend/scripts/sync-aa-intergroup.ts`
- **Standalone sync script** for AA meetings
- Uses same direct JSON access as main service
- Can be run manually: `npx ts-node scripts/sync-aa-intergroup.ts`
- **Status**: UPDATED 2026-02-09 to use direct access

#### `backend/scripts/diagnose-missing-meeting.ts` ⭐ NEW
- Diagnostic tool for troubleshooting missing meetings
- Checks both database and source data
- Shows filter reasons
- Usage: `npx ts-node scripts/diagnose-missing-meeting.ts 908141096`

#### `backend/scripts/add-meeting-interactive.ts` ⭐ NEW
- Manual meeting addition tool
- Interactive or command-line mode
- Usage: `npx ts-node scripts/add-meeting-interactive.ts [zoomId] [name] [program] [day] [time]`

### Helper Scripts (PowerShell)

#### `diagnose-meeting.ps1`
- Quick diagnostic wrapper
- Usage: `.\diagnose-meeting.ps1 908141096`

#### `check-meeting.ps1`
- Quick database check
- Usage: `.\check-meeting.ps1 908141096`

---

## 🔑 Key System Principles

### 1. Deployment Flow
```
Local Code Changes
    ↓
git commit + push
    ↓
GitHub Repository
    ↓
Railway Auto-Deploy (2-3 minutes)
    ↓
Production Backend
```

**Remember**: Local scripts test functionality, but production needs GitHub push!

### 2. Meeting Visibility Requirements

For a meeting to appear in participant search:
- ✅ Must be in `ExternalMeeting` table
- ✅ Must have `hasProofCapability: true`
- ✅ Must have valid `zoomId`
- ✅ Must match participant's search filters

### 3. Sync Health Thresholds

**HEALTHY**:
- Last sync < 30 hours ago
- Total meetings > 100
- AA meetings > 50

**WARNING**:
- Last sync 30-48 hours ago
- Total meetings 50-100
- AA meetings < 50

**CRITICAL**:
- Last sync > 48 hours ago
- Total meetings < 50
- AA meetings = 0
- No sync ever run

### 4. Common Issues & Solutions

#### Issue: "Meeting not found in search"
**Check**:
1. Is it in database? `GET /api/admin/check-meeting/:zoomId`
2. Does it have `hasProofCapability: true`?
3. Run diagnostic: `npx ts-node scripts/diagnose-missing-meeting.ts <ZOOM_ID>`

**Solutions**:
- If in source but not DB: Run sync
- If filtered out: Check if inactive (12+ months)
- If not in source: Add manually with `add-meeting-interactive.ts`

#### Issue: "Sync returns 0 meetings"
**Check**:
1. Can production server access internet?
2. Is JSON endpoint accessible: `curl https://data.aa-intergroup.org/6436f5a3f03fdecef8459055.json`
3. Check Railway logs for errors

**Solutions**:
- Verify Railway can make outbound HTTP requests
- Check for network/firewall issues
- Verify JSON endpoint still active

#### Issue: "Meeting in DB but not searchable"
**Fix**:
```sql
UPDATE "ExternalMeeting" 
SET "has_proof_capability" = true 
WHERE "zoomId" LIKE '%908141096%';
```

---

## 🐛 The recurring bug class — read this before trusting any metric

**Six separate defects in this codebase shared one shape: a reader checking
a field, event type, or condition that no writer ever produces.** Each was
silent — no error, no warning, just a plausible-looking wrong number on a
court document. Assume more exist.

| Reader expected | Writer actually produced | Effect |
|---|---|---|
| `e.data.videoActive` | `type: 'VIDEO_ON'` | Heaviest-weighted engagement factor permanently zero; `NO_VIDEO` flagged on every record |
| `e.source === 'FRONTEND_MONITOR'` | `e.metadata.source` | Every card claimed "0 activity heartbeats" and blamed the participant |
| `metadata.totalSnapshots` | nothing | Snapshot count always zero |
| `metadata.videoOnPercentage` fallback | nothing | Video percentage always zero |
| `meetingDate` as a timestamp | date-only column (midnight UTC) | "846 min late" CRITICAL violation on **every** card — nothing could ever pass |
| heartbeat count × 30s | beats throttled to ~60s | Everyone's active time halved; compliant participants at risk of failing |

**When touching any metric that appears on a court card, verify the writer
exists.** `grep` for the field name and confirm something assigns it. A
reader with no writer compiles, runs, and produces a confident wrong
answer.

Two helpers exist to stop the first two recurring: `getEventSource()` in
`activityTrackingService` handles both event source shapes, and
`deriveVerificationMethod()` derives verification from the timeline rather
than hardcoding it.

---

## ⏱️ Presence and duration — the rules that matter

Established the hard way during the December 2026 tester round.

**Presence is heartbeat continuity, not tab focus.** `ActivityMonitor`
tracks visibility for reporting only. It previously recorded a LEAVE event
when the tab was hidden for five seconds — while the guides instruct
participants to background that tab and attend on Zoom. The app told people
to do something and recorded them absent for doing it.

**Active time is measured as elapsed time between heartbeats**, never as a
count multiplied by an assumed interval. Browsers throttle background tabs
to roughly once a minute; the heartbeat fires every 30s when foregrounded.
Counting assumes a cadence that does not hold.

**The attendance window follows presence, not the schedule.** It used to run
from `joinTime + scheduled duration`, which truncates anyone arriving early
by exactly how early they were, and ignores overruns. A tester joined 16
minutes early to a 60-minute meeting that ran 78; his record closed at 61
while heartbeats continued. `PRESENCE_SILENCE_MIN` (15) of silence is what
establishes someone has gone.

**Active and idle are clamped to the recorded total** at every write site.
Heartbeats can span past the recorded leave, and active > total is
nonsensical on a court document.

**A participant can only be in one meeting at a time.** The guard checks
exactly that. It once scoped to `externalMeetingId`, which does not identify
a meeting: one Zoom room legitimately appears as many directory rows, one
per scheduled slot — "AA The Way Out" has **22 rows for one room**. Do not
"deduplicate" that; the rows are correct.

**Joining a meeting the host never starts must be escapable.** Three routes
out exist (dashboard banner, meeting page, join-refused dialog) plus
auto-cancel after 15 minutes of no activity. `CANCELLED` is a distinct
status: no attendance occurred, so `COMPLETED` would produce a phantom
failing court card.

---

## 🕐 Court card rendering — timezone rules

**Timestamps** render in the meeting's IANA zone and are **always labelled**.
A bare `toLocaleTimeString()` uses the server zone — UTC on Railway — and
prints no label: a participant attending at 11:17 PM in China got a card
reading "3:17 PM".

**Dates do NOT convert.** `meetingDate` is `@db.Date`, stored as midnight
UTC — a calendar date, not an instant. Converting it shifts it back a day in
any negative offset, so a 17 December meeting printed as 16 December on a
US card. Read its UTC components and attach no zone label.

Use `formatCourtDateTime()` in `pdfGenerator`. Never format a court-facing
date or time by hand.

---

## 🎥 Attendance Tracking — how it actually works

**This section exists because its absence cost real time.** The memory bank
was entirely sync-focused, so the distinction below was lost over a
ten-month pause and had to be rediscovered from scratch.

There are **two independent tracking paths**:

### Path A — Browser activity tracking
`frontend/src/components/ActivityMonitor.tsx` runs inside the ProofMeet tab,
listening to `mousemove`, `mousedown`, `scroll`, `touchstart` and
`visibilitychange`, plus a tab-focus timer. It heartbeats to
`POST /api/participant/track-activity`, and on sustained tab blur fires
`leave-meeting-temp` / `rejoin-meeting`.

Events carry `metadata.source = 'FRONTEND_MONITOR'`.

Works for **any** meeting — but measures presence on a web page, not
presence in a meeting.

### Path B — Zoom webhooks
`backend/src/routes/zoom-webhooks.ts` handles `meeting.participant_joined`,
`_left`, `_video_on`, `_video_off`. Events carry top-level
`source = 'ZOOM_WEBHOOK'` and Zoom's server-side timestamps. Far stronger
evidence.

**Readers must check both shapes** — top-level `source` for webhook events,
`metadata.source` for browser events. See `getEventSource()` in
`activityTrackingService.ts`.

### When Path B is available — the critical constraint

Zoom's docs: *"The meeting host must be a user in your account or a user in
any other accounts that have installed your webhook-enabled app."*

Court Rep **test meetings** are on the ProofMeet Zoom account, so webhooks
fire. The ~1,800 synced **external AA/NA meetings** belong to other people,
so they almost certainly do not.

**STATUS: CONFIRMED 2026-12-11, and again across the tester round.**

Webhooks arrive **only** for ProofMeet-hosted TEST meetings. Every
externally hosted AA/NA meeting records `SCREEN_ACTIVITY`. Verified by
pattern across every attendance record since 11 December:

| Meeting type | verificationMethod |
|---|---|
| TEST (ProofMeet-hosted) | `ZOOM_WEBHOOK` / `BOTH` |
| AA/NA (externally hosted) | `SCREEN_ACTIVITY`, always |

**This required a paid Zoom plan.** On the Basic/free tier the entire
configuration completes successfully — event subscription enabled, endpoint
URL validated, events selected, app activated — and Zoom silently delivers
nothing. Account upgraded to Pro on 2026-12-11; webhooks began arriving
immediately. If they ever stop, check the plan before the code.

An absence of webhooks for AA/NA meetings is **not a regression**. It is the
architecture. Do not go looking for a bug.

### Zoom API capability limits (researched 2026-12-09)

| Signal | Available via webhook? |
|---|---|
| Join / leave + timestamps | **Yes** |
| Camera on/off | **Almost certainly not** |
| Mic mute/unmute | **No** — Zoom has no such event |
| Raise hand | **No** — open feature request, never shipped |
| Screen share | Yes |

The code subscribes to `meeting.participant_video_on` / `_video_off`, and no
evidence of those events exists in Zoom's catalogue. `courtCardService.ts`
logs *"No VIDEO_ON/OFF events found — video state UNKNOWN"*, which is
probably the normal path.

**Camera events confirmed absent 2026-12-11.** A live meeting with
deliberate camera on/off/on cycling produced exactly two events,
`ZOOM_JOINED` and `ZOOM_LEFT`, on a Pro account with both video events
subscribed. The handler for `meeting.participant_video_on` has never been
reachable and never will be.

**The Zoom Meeting SDK would unlock video, mute and raise hand** — it emits
`user-updated` covering all three, observable for any meeting because the
client runs in our page. But since **2 March 2026** it cannot join
externally hosted meetings without an OBF/ZAK token, which requires every
participant to hold a Zoom account and complete an OAuth consent flow, and
the host must permit web client joins. Straightforward for our own
meetings; friction-heavy at three steps for the external meetings that
constitute the real use case.

**The open question is whether a browser can read the camera while Zoom
holds it.** If yes, continuous photographic capture is ~1 day's work with no
Zoom dependency and works for all external meetings. If no, continuous
capture needs the SDK. `ActiveMeetingPage` now probes this automatically
three minutes into every meeting; read the verdict at
`GET /api/admin/camera-probe-results`. The claim in the old code that "camera
can only be accessed by one app at a time" was never tested — treat it as
unverified until the probe reports.

See `docs/superpowers/specs/2026-12-11-video-attendance-capture-scoping.md`
and `2026-12-09-product-roadmap.md`.

### `verificationMethod` — do not hardcode it

`finalizationService.ts` once wrote `verificationMethod: 'ZOOM_WEBHOOK'` on
every finalized record regardless of evidence. That also made the
`MISSING_VERIFICATION_DATA` fraud rule (`fraudDetection.ts`) permanently
unable to fire, since it tests for the absence of that exact value.

Now derived by `deriveVerificationMethod()` from the timeline:
webhook events → `ZOOM_WEBHOOK`, browser only → `SCREEN_ACTIVITY`, both →
`BOTH`. Surfaced to readers in plain language via
`verificationMethodLabel()` (backend `pdfGenerator.ts`, frontend
`utils/verificationMethod.ts`).

### Engagement scoring — video state is three-valued

`engagementDetection.ts` previously read `data.videoActive` /
`data.audioActive`, **fields nothing ever wrote**, so the heaviest-weighted
component was permanently zero and `NO_VIDEO` was flagged on every record.

Video is now `ON` / `OFF` / `UNKNOWN`. Unobservable components are dropped
and remaining weights renormalised, with a **75-point ceiling** when video
is unknown — because renormalising alone scored video-`UNKNOWN` at 100
against video-`ON` at 85, so not knowing outranked knowing. Audio is
likewise treated as unobservable rather than absent.

---

## 📧 Email — working since 2026-12-10

**Before that date ProofMeet had never sent a single email.** `emailService`
only logged `[EMAIL MOCK]` lines with the SendGrid call commented out, and
no cron ever drained the digest queue. 14 digests had accumulated going back
to 2025-11-03, none ever attempted.

**Infrastructure:**

| Piece | Value |
|---|---|
| Domain | `proofmeet.net` — Cloudflare Registrar + DNS, renews 2027-12-10 |
| Sending | SendGrid, domain-authenticated (`em4196.proofmeet.net`) |
| **Trial expiry** | **2027-02-07** — sending stops silently after this |
| From address | `noreply@proofmeet.net` (`EMAIL_FROM`, or `SENDGRID_FROM_EMAIL`) |
| Receiving | Cloudflare Email Routing → `proofmeet.ops@gmail.com` |
| Test Court Rep inbox | `courtrep-test@proofmeet.net` |
| DMARC | `p=reject` — **strict** |

**`p=reject` means mail failing authentication is refused outright, not
spam-foldered.** Any new sending service must complete domain authentication
*before* sending anything, or every message hard-bounces.

**Never use a `.test` address for anything that must receive mail** — it is
a reserved, non-routable TLD. The test Court Rep was originally
`readiness-rep@proofmeet.test` and could never have received a digest.

Digest cron runs **03:00 daily**, after the 02:00 sync. It skips the run
when email is unconfigured rather than churning the queue into `FAILED`.

`DigestStatus` has a `SKIPPED` value for digests deliberately retired
without sending — distinct from `FAILED`, which claims a send was attempted.
Retire a backlog with `scripts/skip-stale-digests.ts` (dry run by default).

**Email links**: always route through `getFrontendUrl()`. Several templates
once interpolated `FRONTEND_URL` with no fallback, producing links reading
literally `undefined/court-rep/dashboard`.

---

## ⚠️ Local environment traps

**OneDrive dehydration.** The repo lives under OneDrive and files are often
cloud placeholders. `node` fails on them with `EUNKNOWN: unknown error,
read` — including `package.json`, which looks like corruption but isn't. Fix
with `attrib +P -U "<path>\*" /s /d` to pin them.

**Git ref failures.** Pushes can fail to update `refs/remotes/origin/main`
on OneDrive. Fix: `git config windows.appendAtomically false`.

**`DATABASE_URL` in `backend/.env` points at PRODUCTION**
(`switchyard.proxy.rlwy.net`). Never run `prisma migrate dev` here — it is
built for dev databases and can prompt to reset. Use `prisma migrate deploy`,
which is forward-only.

**Railway does not apply migrations.** `railway.json` sets
`startCommand: "npm start"`, not `start:with-migrate`. A pushed migration
does **not** reach production on deploy — run `prisma migrate deploy`
manually.

**Schema drift exists.** `prisma migrate status` reports "up to date"
because it only compares migration history, not actual schema.
`prisma migrate diff` reveals an index `court_cards_signatures_idx` present
in the database but not the schema, and `court_cards.violations` /
`validation_status` nullable in the database but `NOT NULL` in the schema.
**Write migrations by hand** — a generated one would try to drop that index
and could fail on existing NULL rows. This is also why switching Railway to
auto-migrate is not yet safe.

**Every deploy triggers a full sync.** `initializeCronJobs(true)` at
`index.ts:165` runs an initial sync 30s after startup — an 8.4 MB fetch and
~2 minutes per restart.

---

## 🚨 Monitoring Setup

### Health Check Endpoints

All live behind `requireAdminSecret`, which reads **`ADMIN_SECRET_KEY`**
(not `ADMIN_SECRET`) and accepts either an `x-admin-secret` header **or an
`?adminSecret=` query param** — the query form is what makes external uptime
monitoring possible.

| Endpoint | Purpose | 503 when |
|---|---|---|
| `/api/admin/sync-health` | Meeting sync status | CRITICAL |
| `/api/admin/zoom-health` | Zoom credentials valid | invalid/unset |
| `/api/admin/email-health` | Email configured + digest backlog | unsendable |
| `/api/admin/system-health` | Users, meetings, attendance, cards | — |
| `/api/admin/sync-statistics` | Per-program meeting counts | — |
| `/api/admin/meeting-stats` | Meeting counts by program/format | — |
| `/api/admin/digest-queue` | Pending digest rows | — |
| `/api/admin/check-meeting/:zoomId` | Is a specific meeting present | — |

Note `/api/admin/test-meeting-apis` checks the **meeting source feeds**, not
Zoom, writes results only to the log, and still probes the legacy pre-2026
`buildProxyUrl` path. Not useful programmatically.

**Routes are double-mounted** at both `/api/*` and `/api/v2/*`
(`index.ts:126-141`).

### Legacy single-endpoint reference
```bash
GET /api/admin/sync-health
Header: x-admin-secret: YOUR_SECRET
```

**Returns**:
- `200` = HEALTHY or WARNING
- `503` = CRITICAL (requires immediate attention)

### Recommended Monitoring
- **Frequency**: Every 30-60 minutes
- **Tools**: UptimeRobot, Railway health checks, or cron job
- **Alert On**: HTTP 503 status
- **Dashboard**: Show last sync time, total meetings, AA count

### Alert Triggers (Already in Code)
- Sync returns < 50 meetings → Log ERROR
- AA source returns 0 meetings → Log ERROR
- Last sync > 48 hours → Health returns CRITICAL

---

## 📊 Expected Metrics

### Normal Operation
- **Total Meetings**: 1,800-2,000
- **AA Meetings**: 1,700-1,900
- **Sync Duration**: 60-120 seconds
- **Sync Frequency**: Every 24 hours
- **Success Rate**: >95%

### After Fresh Sync
```
📋 Got 8423 meetings from OIAA JSON feed
✅ Processed 1894 meetings
   📊 Skipped 5436 inactive meetings
   📊 Skipped 1093 without Zoom links
💾 Saving 1894 meetings to database...
✅ Sync complete! 1894 meetings saved
⏱️  Duration: 109 seconds
```

---

## 🔧 Troubleshooting Commands

### Check Production Health
```bash
curl -H "x-admin-secret: YOUR_SECRET" \
  https://your-backend.railway.app/api/admin/sync-health
```

### Trigger Production Sync
```bash
curl -X POST -H "x-admin-secret: YOUR_SECRET" \
  https://your-backend.railway.app/api/admin/sync-meetings
```

### Check Specific Meeting
```bash
curl -H "x-admin-secret: YOUR_SECRET" \
  https://your-backend.railway.app/api/admin/check-meeting/908141096
```

### Local Testing
```bash
cd backend
npx ts-node scripts/sync-aa-intergroup.ts
npx ts-node scripts/diagnose-missing-meeting.ts 908141096
```

### Database Queries
```sql
-- Meeting count by program
SELECT program, COUNT(*) 
FROM "ExternalMeeting" 
GROUP BY program;

-- Recently synced
SELECT name, "lastSyncedAt" 
FROM "ExternalMeeting" 
ORDER BY "lastSyncedAt" DESC 
LIMIT 10;

-- Find specific meeting
SELECT * FROM "ExternalMeeting" 
WHERE "zoomId" LIKE '%908141096%';
```

---

## 🎯 Development Workflow

### Making Changes to Sync Logic

1. **Edit locally**: Modify `meetingSyncService.ts` or related files
2. **Test locally**: 
   ```bash
   cd backend
   npx ts-node scripts/sync-aa-intergroup.ts
   ```
3. **Verify results**: Check logs, count meetings
4. **Commit**: 
   ```bash
   git add backend/src/services/meetingSyncService.ts
   git commit -m "Description of changes"
   ```
5. **Push**: `git push origin main`
6. **Monitor**: Watch Railway deployment logs
7. **Test production**: Trigger sync via admin API
8. **Verify**: Check health endpoint

### Adding New Meeting Source

1. Create fetch function in `meetingSyncService.ts`
2. Add to `syncAllMeetings()` parallel fetch
3. Map to `ExternalMeeting` interface
4. Set `hasProofCapability: true`
5. Test locally
6. Push and deploy

---

## 📚 Important References

### External APIs
- **AA Meetings**: https://data.aa-intergroup.org/6436f5a3f03fdecef8459055.json
- **Meeting Guide Spec**: https://github.com/code4recovery/spec

### Internal Docs

> The four files previously listed here (`MEETING_SYNC_FIXED.md`,
> `SUMMARY_FOR_USER.md`, `SYNC_QUICK_REFERENCE.md`,
> `MEETING_SYNC_INVESTIGATION.md`) were deleted by the 2026-02-10 repository
> cleanup. Current docs:

- **Testing readiness design**: `docs/superpowers/specs/2026-12-08-testing-phase-readiness-design.md`
- **Implementation plan**: `docs/superpowers/specs/2026-12-08-testing-phase-readiness-implementation-plan.md`
- **Product roadmap**: `docs/superpowers/specs/2026-12-09-product-roadmap.md`
- **Field testing guide**: `FIELD_USER_GUIDE.md`
- **Tracking rules**: `docs/TRACKING_AND_VALIDATION_RULES.md`

### Database Schema
```prisma
model ExternalMeeting {
  id                String    @id @default(uuid())
  externalId        String?   @unique
  name              String
  program           String    // 'AA', 'NA', 'SMART'
  zoomUrl           String?
  zoomId            String?
  zoomPassword      String?
  hasProofCapability Boolean  @default(true)
  lastSyncedAt      DateTime?
  // ... other fields
}
```

---

## 🚫 Common Mistakes to Avoid

1. ❌ **Testing locally and expecting production to work** → Must push to GitHub!
2. ❌ **Assuming ScraperAPI is needed** → Direct access works fine
3. ❌ **Not checking hasProofCapability** → Meetings won't appear in search
4. ❌ **Ignoring inactive filter** → 12+ month old meetings are intentionally excluded
5. ❌ **Running old sync script** → Use updated version with direct access
6. ❌ **Not monitoring health endpoint** → Silent failures possible without monitoring

---

## 💡 Key Learnings (2026-02-09)

1. **Direct access works**: aa-intergroup.org JSON feed is completely open, no proxy/auth needed
2. **ScraperAPI was unnecessary**: Previous documentation was incorrect
3. **Monitoring is critical**: Sync can fail silently without health checks
4. **Local testing != production**: Always push to GitHub for production changes
5. **Filters are important**: 5,400+ inactive meetings intentionally excluded
6. **Diagnostic tools help**: Built tools to troubleshoot missing meetings quickly

---

## 🔄 Maintenance Checklist

### Daily
- [ ] Check sync health status (automated via monitoring)
- [ ] Verify last sync completed within 24 hours

### Weekly
- [ ] Review sync logs for errors
- [ ] Check meeting count trends
- [ ] Verify sync duration is reasonable

### Monthly
- [ ] Review filtered meeting statistics
- [ ] Consider adjusting 12-month threshold if needed
- [ ] Clean up old documentation files
- [ ] Update this memory bank with new learnings

---

**Next Update**: When significant changes are made to sync logic or architecture
