# Video Attendance Capture — Scoping

**Date:** 2026-12-11
**Status:** Research complete, decision pending
**Why this exists:** Video presence is described as the product's core selling point, and the mechanism currently assumed to provide it does not work.

---

## The situation

Zoom webhooks do not deliver camera events. This was established empirically on 2026-12-11: a live meeting with deliberate camera on/off/on cycling produced exactly two events, `ZOOM_JOINED` and `ZOOM_LEFT`. No `VIDEO_ON` or `VIDEO_OFF`, despite both being subscribed in the Marketplace and the account being upgraded to Pro that same day.

The handler for `meeting.participant_video_on` in `zoom-webhooks.ts` has therefore never been reachable.

### The compounding discovery

`ActiveMeetingPage.tsx:7` reads:

```
WEBCAM CAPTURE: DISABLED (v2.1) - Conflicts with Zoom camera access
```

with the justification at lines 92-95:

> *"Camera can only be accessed by one app at a time. If ProofMeet captures webcam, Zoom cannot use it for video. Since Zoom webhooks are PRIMARY tracking, webcam snapshots are not needed."*

**The second half of that reasoning is false.** Webcam capture was disabled in favour of a capability that has never existed. The camera-exclusivity concern in the first half remains real.

### What is already built and unused

| Asset | State |
|---|---|
| `WebcamSnapshot` model — photo, SHA-256 hash, capturedAt, minuteIntoMeeting, faceDetected, faceMatchScore | Exists, **0 rows ever** |
| `webcamVerification.ts` — hashing, snapshot analysis, timing validation, device-consistency checks, consent tokens, privacy notice | Exists, uncalled |
| `IDPhotoUpload.tsx` — reference photo for face matching | Exists |
| Backend route to submit a snapshot | **Does not exist** |

Roughly two-thirds built, disconnected, and resting on a false premise.

---

## Option A — Zoom Meeting SDK (web)

The participant joins the meeting *inside* ProofMeet rather than in the Zoom client.

### What it provides

Confirmed from Zoom's documentation:

- `user-updated` fires on participant state changes **including video, mute, and raise hand**
- `getCurrentUser()` returns the local user's role and media state
- `getAttendeeslist()` returns all participants with state
- `user-added` / `user-removed` for join and leave

It also **dissolves the camera-conflict problem**: only one application touches the camera, and it is ours. Webcam snapshots become possible alongside video-state tracking.

This single piece of work would answer every open capability question — video, mic, raise-hand, and snapshots.

### The blocker for external meetings

**Since 2 March 2026**, a Meeting SDK app cannot join meetings hosted by external accounts using a Meeting SDK signature alone. It requires an **OBF (On Behalf Of) or ZAK token**, obtained through OAuth. Zoom states anonymous cross-account joins are no longer supported.

Consequences for the actual use case:

- Each participant needs **their own Zoom account**
- Each participant must complete an **OAuth consent flow** authorising ProofMeet
- The **host must permit web-client joins** — many meetings disable this
- Development credentials cannot join external meetings; production credentials are required

### Feasibility

| Context | Verdict |
|---|---|
| ProofMeet-hosted test meetings | **Straightforward.** Signature-only join, no OBF, full media state. |
| External AA/NA meetings | **Feasible but friction-heavy.** Zoom account + OAuth consent + host cooperation, with drop-off at each step. |

The population in question is court-ordered and may be low-tech. A three-step prerequisite chain before attendance can be verified is a significant adoption risk, and two of those three steps are outside ProofMeet's control.

---

## Option B — Bookend webcam snapshots

Capture snapshots immediately **before** joining and **after** leaving, when the camera is provably free, rather than continuously during the meeting.

### Why it is worth doing regardless

- **No Zoom dependency whatsoever.** Works identically for external meetings, which is where real attendance happens.
- **No camera conflict**, by construction.
- **Reuses what exists** — the model, hashing, analysis, and consent machinery are already written.
- **Produces photographic evidence**, which is stronger than a boolean.

### Why snapshots beat a camera-on flag for a court

| Zoom webhook (if it worked) | ProofMeet snapshots |
|---|---|
| "camera was on" — a boolean | Timestamped, SHA-256-hashed images |
| Cannot establish *who* was present | Face detection and match against the ID photo |
| Unavailable in practice | Already modelled and analysable |

### Honest limitation

Bookend capture proves the participant was present at the **start and end**, not throughout. Someone could leave in between. It is meaningfully weaker than continuous verification and must not be described as proof of continuous presence.

It raises the cost of faking attendance without eliminating it — the same honest framing as the topic/reflection capture.

---

## Options considered and rejected

**Screen capture of the Zoom window** (`getDisplayMedia`) — would show the participant's self-view tile without touching the camera, but also captures **other attendees' faces**. Incompatible with AA anonymity traditions. Rejected outright.

**Zoom Cloud Recording analysis** — recording recovery meetings is a non-starter on privacy grounds, and would require host cooperation.

**Zoom Dashboard API** — post-meeting QoS metrics may hint at video stream presence, but it is indirect, and the richer endpoints require Business/Enterprise plans. Not investigated further given the plan cost.

**Phone as a second camera** — ProofMeet open on the participant's phone while Zoom runs on their laptop. Avoids the conflict and permits continuous capture, but requires a second device and more setup than the audience will reliably manage.

---

## Recommendation

**Do not let this block the tester round.** The remaining readiness work is a quickstart, field guide corrections, and an uptime monitor. This is a major feature with unknowns outside our control; starting it now stalls a round that is otherwise close to ready.

**Sequence:**

1. **Bookend webcam capture** — roughly a day. One endpoint, re-enable the component, wire the analysis that already exists. Ships real photographic evidence that works for external meetings.
2. **Finish and launch the tester round.**
3. **Scope the Meeting SDK as its own project**, designing around the OBF consent flow rather than discovering it mid-build. Validate the host-permits-web-client assumption against a sample of real AA meetings *before* committing to the integration.

**Say plainly in the meantime** that external-meeting attendance is self-reported with activity monitoring, corroborated by bookend photographs where consented. That is what the verification labels now state, and it remains true until the SDK lands.

---

## Open question worth answering cheaply

Before committing to the Meeting SDK, test how many real AA/NA meetings in the directory actually permit web-client joins. If a large share disable it, the SDK's value for external meetings drops sharply and host attestation may be the better investment.

This is a few hours of sampling and would de-risk weeks of work.
