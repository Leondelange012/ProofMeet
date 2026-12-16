ProofMeet - Testing It End to End On Your Own

For anyone who wants to evaluate the whole system themselves: create a
meeting, attend it, and get a court card out the other end.

You do not need a second person. You do need two email addresses - see
below.

Site: https://proof-meet-frontend.vercel.app
Allow about 25 minutes.


---

BEFORE YOU START: TWO EMAIL ADDRESSES

ProofMeet has two roles and an account is one or the other:

  Court Representative  creates meetings, sees attendance, downloads cards
  Participant           attends meetings, gets court cards

To test the full loop you need both, which means two email addresses.

IMPORTANT - the usual tricks do not work with Gmail:

  leon+test@gmail.com   becomes  leon@gmail.com
  le.on@gmail.com       becomes  leon@gmail.com

Gmail dots and +tags are stripped, so these collide with your main address
and you will be told the email is already registered.

Plus-addressing DOES work on most other providers:

  you+courtrep@outlook.com   stays as written
  you+courtrep@proton.me     stays as written

If you only have Gmail, use any second address you control.

You will also want a browser profile, a second browser, or an incognito
window, so you can be signed in as both at once.


---

STEP 1 - REGISTER AS A COURT REPRESENTATIVE

  https://proof-meet-frontend.vercel.app/register/court-rep

Use your first email. Court name can be anything.

No verification email is sent and none is needed. Sign in.


---

STEP 2 - COPY YOUR INVITE LINK

On the Court Rep dashboard there is a card called "Invite a Participant"
with a link and a Copy button.

That link is the only way to create a participant account - every
participant must be attached to a Court Representative.


---

STEP 3 - REGISTER AS A PARTICIPANT

Open the invite link in a DIFFERENT browser or an incognito window, so you
stay signed in as the Court Rep in the first one.

Register with your second email address.

TIP: if you can, use the same email address here as the one on your Zoom
account. Attendance is matched by Zoom account email, and if the two differ
your attendance can occasionally be recorded against the wrong account.


---

STEP 4 - CREATE A TEST MEETING (as Court Rep)

Back in your Court Rep window, click "Create Test Meeting".

  Topic:    anything
  Duration: 15 minutes is plenty
  Start:    2-3 minutes from now

You will get a Zoom join URL back.

You do NOT need to join this meeting as the Court Representative.
ProofMeet hosts it, so it runs without you.


---

STEP 5 - WAIT FOR THE START TIME

This matters. Zoom will not let anyone in before the scheduled start time,
even though the meeting exists. If you try early you will see "waiting for
the host to start this meeting" - that is Zoom, not ProofMeet.

Wait until the start time has passed, then continue.


---

STEP 6 - JOIN AS THE PARTICIPANT

In your participant window:

  1. Go to "Find Meetings"
  2. Find your test meeting - searching the Zoom meeting ID is quickest
  3. Click JOIN IN PROOFMEET first
  4. Then open the Zoom link it gives you

Clicking Join in ProofMeet is what creates the attendance record. Opening
the Zoom link on its own records nothing.


---

STEP 7 - STAY IN THE MEETING

Keep the ProofMeet tab open in the background. Minimise it if you like,
just do not close it.

Stay for at least 80% of the scheduled length if you want a PASSED result.
For a 15-minute meeting that is 12 minutes.

If you leave earlier the card still generates - it will just show as
non-compliant, which is correct behaviour and worth seeing at least once.


---

STEP 8 - LEAVE AND CHECK THE RESULT

Leave the Zoom meeting.

Wait 2-3 minutes. The court card is not instant.

Then on the participant dashboard you should see:

  - The meeting in recent attendance
  - Duration and attendance percentage
  - A court card, which you can view and download as a PDF

Open the PDF. That is the artefact a court would receive.

Then switch to your Court Rep window and refresh. The same attendance
should appear there, with the court card available to download.


---

WHAT TO LOOK AT ON THE COURT CARD

  Verification Method
    For a test meeting you created, this should say Zoom-verified. For real
    AA and NA meetings it will say "Self-reported, with activity
    monitoring" - because Zoom tells us nothing about meetings we do not
    host. That distinction is deliberate and stated on the card.

  Validation Status
    PASSED or FAILED against the 80% attendance threshold.

  Violations
    Listed in plain language if the record fell short.


---

IF THE HOST NEVER STARTS, OR YOU GET STUCK

You cannot join a second meeting while one is still open. To clear it:

  - The banner at the top of your participant dashboard, or
  - "Host never started - cancel this meeting" on the meeting page, or
  - Just walk away - it clears itself after 15 minutes with no activity

Cancelling records no attendance and counts against nobody.


---

KNOWN GAPS

Listed so you do not spend time reporting them:

  - No password reset. If you get locked out, contact us.
  - Participants get no confirmation emails.
  - Only AA and NA meetings are in the directory. No SMART Recovery.
  - The Compliance page is temporarily removed.
  - Photo verification covers the start and end of a meeting, not the
    middle.


---

TELLING US WHAT YOU FIND

Use the "Report a problem" button in the bottom-right of any page. It
attaches the page, your account, the time and your browser automatically.

Or email proofmeet.ops@gmail.com

Confusing counts as a bug. If you had to guess what something meant, we
want to know.
