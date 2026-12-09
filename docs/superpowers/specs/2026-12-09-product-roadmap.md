# ProofMeet Product Roadmap

**Date:** 2026-12-09
**Source:** Call with a US law enforcement contact (relayed via Kevin), plus technical research arising from it
**Status:** Captured, not scheduled

---

## Purpose

Items raised on the 2026-12-09 call that are **not** part of the current testing round. Three cheap items from that call were pulled into the testing round instead (Components 3d, 3e, 3f of the readiness design); everything else lives here.

The ordering below is by leverage, not by effort.

---

## 1. Zoom Meeting SDK integration — the single biggest unlock

**Why it ranks first:** it is the answer to two separate problems that were investigated independently and converged on it.

- **Attendance verification for external meetings.** Zoom delivers webhooks only when *"the meeting host must be a user in your account or a user in any other accounts that have installed your webhook-enabled app."* Neither applies to the ~1,854 synced third-party AA meetings, so their attendance is currently browser-side self-reporting.
- **Every engagement signal requested on the call.** Camera on/off, mic use, and raise hand are **all unavailable via Zoom webhooks**. The Meeting SDK's `user-updated` event exposes exactly these — mute, video, and raise hand — and because the SDK client runs in our own page, it observes them for any meeting the participant joins without owning it.

**What it means in practice:** the participant joins the external meeting *inside* ProofMeet rather than clicking out to the Zoom client.

**Known risks:**
- Real integration work, not a configuration change
- Some hosts disable the web client entirely
- Waiting rooms and passwords complicate programmatic joining
- Changes the participant's experience, so it needs its own usability pass

**Prerequisite:** the Phase 3 Step 14 determination. If webhooks turn out to arrive for external meetings after all, the verification half of this justification disappears and only the engagement half remains.

---

## 2. Engagement signals beyond video

Raised on the call: tracking raise-hand, mic activation, and camera-on duration — recording only *that* a function was used and for how long, never audio or video content. The contact's observation was that participants who keep their camera on tend to be the genuinely engaged ones, which the existing scoring already agrees with (`engagementDetection.ts:47` weights audio/video at 0.50).

**Blocked on item 1.** None of these are webhook-accessible.

Periodic mouse-activity prompts at 5/10/15-minute intervals were also discussed. Note that **passive** mouse and keyboard activity tracking already exists and works today (`ActivityMonitor.tsx`, browser-side, independent of Zoom). What does not exist is an active *prompt* requiring a response. Worth weighing carefully: a prompt that interrupts someone during a recovery meeting to prove they are paying attention has an obvious cost to the meeting itself.

---

## 3. Participant testimony collection

The contact's lead point: accountability and results are what sell this to courts. If courts see participants turning their lives around, they are likelier to keep requiring attendance and following up on it. He suggested gathering testimonies from people who say the court-ordered structure was what they needed. Kevin suggested pairing them with results or research data.

**Treat as its own workstream, not a feature.** It carries questions the product side does not:

- Informed consent, in writing, revocable
- Anonymity — AA tradition and the participants' legal exposure both point the same way, and court-ordered participants are a population under coercion, which makes "voluntary" testimony genuinely hard to establish
- Whether ProofMeet should hold such material at all, versus the court or the treatment provider
- Who reviews it before any external use

**Recommendation:** do not begin collection during the testing round. A single tester cannot meaningfully consent to a programme that does not yet have a consent process.

---

## 4. Research data from attendance timestamps

Kevin raised using the timestamp data for research. The system does accumulate genuinely unusual data — precise attendance patterns across thousands of recovery meetings.

**Open questions before anything proceeds:**
- Aggregate and de-identified, or per-participant?
- Does the current privacy posture permit secondary research use? `README.md` claims minimal PII and a HIPAA-aware stance; research use may exceed what participants agreed to
- IRB or ethics review, if findings are ever published
- Who owns the data — ProofMeet, the court, or the participant?

**Recommendation:** park until there is a named research question. "We have interesting data" is not a reason to process it further.

---

## 5. Blockchain-anchored records

Kevin mentioned storing the attendance document on a blockchain so the record can be proven years later.

**Status: not implemented, and previously removed from the README as an unimplemented claim** (see `REPOSITORY_CLEANUP_SUMMARY.md`, which lists stripping blockchain mentions because they were "not implemented").

The underlying need — proving a record was not altered after the fact — is legitimate and courts do care about it. But it should not be described as a current capability in any sales conversation until it exists. **The honest present claim is tamper-resistant server-side records with audit trails**, not independent cryptographic provability.

If pursued, the cheap version is anchoring a periodic hash of the court-card set to a public chain, rather than putting records themselves on-chain. That gives after-the-fact tamper evidence without placing participant data in a permanent public ledger — which would be a serious anonymity problem.

---

## Already addressed, for the record

So these are not re-litigated as open items:

| Call item | Status |
|---|---|
| Direct-to-PO verification delivery | **Pulled into the testing round** (Component 3f). The contact already does this manually by copying the PO; ProofMeet had never sent an email at all. |
| Camera-on as an engagement signal | Already weighted most heavily in scoring — but the calculation was broken. **Fixed in the testing round** (Component 3d). |
| Topic / speaker capture for the "radio on" problem | **Pulled into the testing round** (Component 3e). Needs no Zoom capability. |
| Passive mouse / keyboard activity tracking | Already implemented and working (`ActivityMonitor.tsx`). |
| Only meeting ID and participant's own Zoom account recorded, no other attendees named | Matches current behaviour. |
| Document generated with duration and exact timestamps | Matches current behaviour (court card + PDF). |
