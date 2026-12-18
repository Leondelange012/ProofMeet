/**
 * Zoom Webhooks Handler
 * Receives real-time events from Zoom to verify actual attendance
 * FULLY AUTOMATIC - No manual controls needed
 */

import { Router, Request, Response } from 'express';
import crypto from 'crypto';
import { prisma } from '../index';
import { logger } from '../utils/logger';
import { generateCourtCard } from '../services/courtCardService';
import { sendAttendanceConfirmation, queueDailyDigest } from '../services/emailService';
import { websocketService } from '../services/websocketService';
import { deriveVerificationMethod } from '../services/activityTrackingService';

const router = Router();

// Zoom webhook secret token for validation (from Zoom app settings)
const ZOOM_WEBHOOK_SECRET = process.env.ZOOM_WEBHOOK_SECRET || '';

/**
 * Whether to REJECT events that fail signature verification.
 *
 * Defaults to false - audit mode - so verification can be rolled out without
 * risking a configuration mismatch silently discarding every real event. In
 * audit mode the result is logged but the event is still processed. Once the
 * logs show signatures validating against live traffic, set
 * ZOOM_WEBHOOK_ENFORCE_SIGNATURE=true to start rejecting.
 */
const ENFORCE_SIGNATURE = process.env.ZOOM_WEBHOOK_ENFORCE_SIGNATURE === 'true';

/**
 * Rolling record of the last few signature checks, so the rollout can be
 * confirmed via /api/admin/webhook-health instead of trawling Railway logs.
 *
 * Persisted to the database rather than held in memory. The in-memory version
 * was cleared by every deploy, and since deploys are frequent the log was
 * empty every time it was checked - so there was never evidence on which to
 * safely turn enforcement on. An audit trail that disappears on restart
 * cannot answer the question it exists to answer.
 */
const signatureAudit: Array<{ at: string; event: string; result: string }> = [];

async function recordSignatureCheck(event: string, result: string): Promise<void> {
  signatureAudit.push({ at: new Date().toISOString(), event, result });
  if (signatureAudit.length > 20) signatureAudit.shift();

  // Best-effort durable copy. Never let audit bookkeeping break webhook
  // processing - a failure to log must not cost us an attendance event.
  try {
    await prisma.auditLog.create({
      data: {
        action: 'ZOOM_WEBHOOK_SIGNATURE',
        resource: 'zoom_webhooks',
        resourceId: event,
        details: { result, enforcing: ENFORCE_SIGNATURE },
      },
    });
  } catch (err: any) {
    logger.warn(`Could not persist signature audit entry: ${err.message}`);
  }
}

export async function getWebhookAuthStatus() {
  let persisted: Array<{ at: string; event: string; result: string }> = [];
  try {
    const rows = await prisma.auditLog.findMany({
      where: { action: 'ZOOM_WEBHOOK_SIGNATURE' },
      orderBy: { timestamp: 'desc' },
      take: 10,
      select: { timestamp: true, resourceId: true, details: true },
    });
    persisted = rows.map((r) => ({
      at: r.timestamp.toISOString(),
      event: r.resourceId || 'unknown',
      result: (r.details as any)?.result || 'unknown',
    }));
  } catch {
    // Fall back to whatever this process has seen.
  }

  return {
    secretConfigured: Boolean(ZOOM_WEBHOOK_SECRET),
    enforcing: ENFORCE_SIGNATURE,
    recentChecks: persisted.length ? persisted : signatureAudit.slice(-10),
    note: persisted.length
      ? undefined
      : 'No signature checks recorded yet. Zoom only sends webhooks for meetings hosted on this account.',
  };
}

/**
 * Verify that a webhook POST genuinely came from Zoom.
 *
 * Zoom signs every event: x-zm-signature is
 *   "v0=" + HMAC_SHA256(secret, "v0:" + x-zm-request-timestamp + ":" + rawBody)
 *
 * Until 2026-12-11 the secret was used ONLY for the URL-validation handshake
 * and real events were processed unverified. Since this endpoint writes
 * attendance records that become court documents, and the payload's
 * participant email decides whose record is credited, anyone who knew the URL
 * could have posted fabricated attendance.
 *
 * Returns true when the request is authentic, false when it should be
 * rejected. Fails CLOSED when a secret is configured - an attacker must not
 * be able to bypass verification by omitting the header.
 */
function isAuthenticZoomWebhook(req: Request): { ok: boolean; reason?: string } {
  // No secret configured: we cannot verify. Allow, but say so loudly - this
  // is the state every deployment was in before this function existed.
  if (!ZOOM_WEBHOOK_SECRET) {
    logger.error(
      '🚨 ZOOM_WEBHOOK_SECRET is not set - webhook events are being accepted ' +
        'WITHOUT verification. Anyone who knows this URL can write attendance records.'
    );
    return { ok: true, reason: 'no secret configured' };
  }

  const signature = req.header('x-zm-signature');
  const timestamp = req.header('x-zm-request-timestamp');

  if (!signature || !timestamp) {
    return { ok: false, reason: 'missing x-zm-signature or x-zm-request-timestamp' };
  }

  // Reject replays of old captured requests.
  const ageSeconds = Math.abs(Date.now() / 1000 - Number(timestamp));
  if (!Number.isFinite(ageSeconds) || ageSeconds > 300) {
    return { ok: false, reason: `timestamp outside 5 minute window (${Math.round(ageSeconds)}s)` };
  }

  // Must hash the EXACT bytes Zoom sent. express.json() preserves them on
  // req.rawBody via the verify hook in index.ts; fall back to re-serialising
  // only if that is unavailable.
  const raw =
    (req as any).rawBody !== undefined
      ? (req as any).rawBody.toString('utf8')
      : JSON.stringify(req.body);

  const expected =
    'v0=' +
    crypto
      .createHmac('sha256', ZOOM_WEBHOOK_SECRET)
      .update(`v0:${timestamp}:${raw}`)
      .digest('hex');

  // Constant-time compare; timingSafeEqual throws on length mismatch.
  const a = Buffer.from(signature);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { ok: false, reason: 'signature mismatch' };
  }

  return { ok: true };
}

// Zoom webhook verification endpoint (GET request - legacy method)
router.get('/zoom', (req: Request, res: Response) => {
  const challenge = req.query.challenge as string;
  
  if (challenge) {
    logger.info('📞 Zoom webhook verification request received (GET/legacy)');
    return res.status(200).json({ challenge });
  }
  
  return res.status(400).json({ error: 'No challenge parameter provided' });
});

// Zoom webhook events handler (POST request)
router.post('/zoom', async (req: Request, res: Response) => {
  try {
    const event = req.body;
    
    // Handle Zoom URL validation (new method - POST-based)
    if (event.event === 'endpoint.url_validation') {
      logger.info('📞 Zoom webhook URL validation request received (POST/new)');
      
      const plainToken = event.payload?.plainToken;
      
      if (!plainToken) {
        logger.error('❌ No plainToken in validation request');
        return res.status(400).json({ error: 'No plainToken provided' });
      }
      
      // Hash the plainToken using HMAC SHA-256 with webhook secret
      const hashForValidate = crypto
        .createHmac('sha256', ZOOM_WEBHOOK_SECRET)
        .update(plainToken)
        .digest('hex');
      
      logger.info('✅ Responding to Zoom URL validation with encrypted token');
      
      return res.status(200).json({
        plainToken: plainToken,
        encryptedToken: hashForValidate,
      });
    }
    
    // Verify authenticity before acting on anything. The URL-validation
    // handshake above is deliberately exempt: Zoom sends it unsigned, and
    // answering it only echoes a token back.
    const auth = isAuthenticZoomWebhook(req);

    if (!auth.ok) {
      if (ENFORCE_SIGNATURE) {
        logger.error(`🚫 Rejected unauthenticated Zoom webhook: ${auth.reason}`, {
          eventType: event?.event,
          meetingId: event?.payload?.object?.id,
        });
        return res.status(401).json({ error: 'Invalid signature' });
      }

      // Audit mode: surface the failure but keep processing, so a secret
      // mismatch cannot silently discard real attendance data.
      logger.error(
        `⚠️  SIGNATURE CHECK FAILED (audit mode - event STILL PROCESSED): ${auth.reason}. ` +
          'Set ZOOM_WEBHOOK_ENFORCE_SIGNATURE=true only once these stop appearing.',
        { eventType: event?.event, meetingId: event?.payload?.object?.id }
      );
    } else if (!auth.reason) {
      logger.info(
        `🔐 Signature verified${ENFORCE_SIGNATURE ? '' : ' (audit mode - enforcement off)'}`
      );
    }

    const signatureResult = auth.ok
      ? auth.reason
        ? `skipped (${auth.reason})`
        : 'valid'
      : `INVALID (${auth.reason})`;

    // Fire and forget: never delay webhook processing on audit bookkeeping.
    void recordSignatureCheck(event.event, signatureResult);

    logger.info(`📅 Zoom webhook event: ${event.event}`, {
      meetingId: event.payload?.object?.id,
      eventType: event.event,
      signature: signatureResult,
      enforcing: ENFORCE_SIGNATURE,
    });
    
    // Handle different event types
    switch (event.event) {
      case 'meeting.started':
        await handleMeetingStarted(event);
        break;
        
      case 'meeting.ended':
        await handleMeetingEnded(event);
        break;
        
      case 'meeting.participant_joined':
        await handleParticipantJoined(event);
        break;
        
      case 'meeting.participant_left':
        await handleParticipantLeft(event);
        break;
        
      case 'meeting.participant_video_on':
        await handleParticipantVideoOn(event);
        break;
        
      case 'meeting.participant_video_off':
        await handleParticipantVideoOff(event);
        break;
        
      default:
        logger.warn(`⚠️ Unhandled Zoom event type: ${event.event}`);
    }
    
    // Always respond with 200 to acknowledge receipt
    res.status(200).json({ received: true });
    
  } catch (error: any) {
    logger.error('❌ Error processing Zoom webhook:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * Normalize activity timeline - handles both array format and object { events: [...] } format
 */
function normalizeTimeline(activityTimeline: any): any[] {
  if (!activityTimeline) {
    return [];
  }
  
  // If it's already an array, return it
  if (Array.isArray(activityTimeline)) {
    return activityTimeline;
  }
  
  // If it's an object with an events array, return the events
  if (activityTimeline && typeof activityTimeline === 'object' && Array.isArray(activityTimeline.events)) {
    return activityTimeline.events;
  }
  
  // If it's an object without events array, return empty
  logger.warn(`Unexpected activityTimeline format in webhook:`, { 
    type: typeof activityTimeline, 
    keys: Object.keys(activityTimeline || {}) 
  });
  return [];
}

/**
 * Calculate active vs idle duration from activity timeline
 * Uses heartbeat events sent by frontend activity monitor
 */
export function calculateActivityDurations(activityTimeline: any): {
  activeDurationMin: number;
  idleDurationMin: number;
} {
  const events = normalizeTimeline(activityTimeline);
  
  // Count ACTIVE and IDLE events from frontend heartbeats ONLY
  // STRICT: Only count events explicitly tagged as FRONTEND_MONITOR heartbeats
  const activeEvents = events.filter((e: any) => {
    if (e.type !== 'ACTIVE') return false;
    // MUST have source === 'FRONTEND_MONITOR' (no fallback)
    const source = e.metadata?.source || e.source;
    return source === 'FRONTEND_MONITOR';
  });
  
  const idleEvents = events.filter((e: any) => {
    if (e.type !== 'IDLE') return false;
    // MUST have source === 'FRONTEND_MONITOR' (no fallback)
    const source = e.metadata?.source || e.source;
    return source === 'FRONTEND_MONITOR';
  });
  
  // Measure ELAPSED TIME between heartbeats rather than counting them.
  //
  // The previous approach multiplied the heartbeat count by an assumed 30
  // seconds each. ActivityMonitor does fire every 30s, but browsers throttle
  // timers in BACKGROUND tabs to roughly once a minute - and participants are
  // explicitly told to keep the ProofMeet tab in the background while they
  // attend on Zoom. So every heartbeat represented about 60s of presence
  // while being counted as 30s, halving everyone's active time.
  //
  // Observed in production on 2026-12-17: 86 heartbeats with a median gap of
  // 60.0s over a 79-minute span scored as 34 minutes active. The participant
  // had attended throughout. The active-time rule requires 40%, so heavier
  // throttling would fail a compliant participant on a court document.
  //
  // Counting elapsed time is immune to the heartbeat interval: whatever the
  // cadence, the span between consecutive beats is real presence, unless the
  // gap is long enough that they were plainly away.
  const beats = [...activeEvents, ...idleEvents]
    .map((e: any) => ({ t: new Date(e.timestamp).getTime(), idle: e.type === 'IDLE' }))
    .filter((b) => Number.isFinite(b.t))
    .sort((a, b) => a.t - b.t);

  // A gap longer than this means they were away, not merely throttled.
  // Generous relative to the observed 60s cadence so that ordinary
  // throttling, a slow network, or a sleeping laptop lid do not read as
  // absence.
  const AWAY_GAP_MS = 5 * 60 * 1000;

  let activeMs = 0;
  let idleMs = 0;

  for (let i = 1; i < beats.length; i++) {
    const gap = beats[i].t - beats[i - 1].t;
    if (gap <= 0) continue;
    if (gap > AWAY_GAP_MS) {
      idleMs += gap;
    } else if (beats[i - 1].idle) {
      // The span following an IDLE beat counts as idle.
      idleMs += gap;
    } else {
      activeMs += gap;
    }
  }

  const activeDurationMin = Math.max(0, Math.round(activeMs / 60000));
  const idleDurationMin = Math.max(0, Math.round(idleMs / 60000));

  logger.info(
    `Activity calculation: ${activeEvents.length} active, ${idleEvents.length} idle beats over ` +
      `${beats.length > 1 ? Math.round((beats[beats.length - 1].t - beats[0].t) / 60000) : 0} min span`
  );
  logger.info(`Duration breakdown: Active=${activeDurationMin}min, Idle=${idleDurationMin}min`);

  return { activeDurationMin, idleDurationMin };
}

/**
 * Handle meeting started event
 */
async function handleMeetingStarted(event: any) {
  const meetingId = event.payload.object.id.toString();
  const startTime = new Date(event.payload.object.start_time);
  
  logger.info(`🟢 Meeting started: ${meetingId}`, { startTime });
  
  // Find the external meeting
  const meeting = await prisma.externalMeeting.findFirst({
    where: { zoomId: meetingId },
  });
  
  if (meeting) {
    logger.info(`Found meeting in database: ${meeting.name}`);
  }
}

/**
 * Handle meeting ended event
 */
async function handleMeetingEnded(event: any) {
  const meetingId = event.payload.object.id.toString();
  const endTime = new Date(event.payload.object.end_time);
  
  logger.info(`🔴 Meeting ended: ${meetingId}`, { endTime });
  
  // Find all in-progress attendance records for this meeting
  const meeting = await prisma.externalMeeting.findFirst({
    where: { zoomId: meetingId },
  });
  
  if (meeting) {
    const inProgressRecords = await prisma.attendanceRecord.findMany({
      where: {
        externalMeetingId: meeting.id,
        status: 'IN_PROGRESS',
      },
    });
    
    // Auto-complete any records still in progress
    for (const record of inProgressRecords) {
      // Calculate duration from join to meeting end
      const totalDurationMin = Math.max(1, Math.floor((endTime.getTime() - record.joinTime.getTime()) / (1000 * 60)));
      
      // Calculate active/idle from activity timeline
      const { activeDurationMin, idleDurationMin } = calculateActivityDurations(record.activityTimeline);
      
      // If no activity data, use total duration as active (participant was in meeting)
      let finalActiveDuration = activeDurationMin > 0 ? activeDurationMin : totalDurationMin;
      let finalIdleDuration = idleDurationMin > 0 ? idleDurationMin : 0;
      
      // IMPORTANT: Active + Idle cannot exceed total duration
      // Cap active duration to total duration (can't be more active than total time in meeting)
      if (finalActiveDuration > totalDurationMin) {
        logger.warn(`Active duration (${finalActiveDuration}min) exceeds total (${totalDurationMin}min). Capping to total.`);
        finalActiveDuration = totalDurationMin;
        finalIdleDuration = 0; // If active = total, idle must be 0
      } else {
        // Recalculate idle as remainder, ensuring it's never negative
        finalIdleDuration = Math.max(0, totalDurationMin - finalActiveDuration);
      }
      
      // Calculate attendance percentage
      const meetingDuration = meeting.durationMinutes || 60;
      const attendancePercent = Math.min((totalDurationMin / meetingDuration) * 100, 100);
      
      await prisma.attendanceRecord.update({
        where: { id: record.id },
        data: {
          leaveTime: endTime,
          totalDurationMin,
          activeDurationMin: finalActiveDuration,
          idleDurationMin: finalIdleDuration,
          attendancePercent,
          status: 'COMPLETED',
        },
      });
      
      logger.info(`Auto-completed attendance record for meeting end: ${record.id} - Duration: ${totalDurationMin} min, Active: ${finalActiveDuration} min (${attendancePercent.toFixed(1)}%)`);
    }
  }
}

/**
 * Handle participant joined event
 */
async function handleParticipantJoined(event: any) {
  const meetingId = event.payload.object.id.toString();
  const participant = event.payload.object.participant;
  const joinTime = new Date(event.payload.object.participant.join_time);
  
  logger.info(`👋 Participant joined: ${participant.user_name}`, {
    email: participant.email,
    meetingId,
    joinTime,
  });
  
  // Find the meeting
  const meeting = await prisma.externalMeeting.findFirst({
    where: { zoomId: meetingId },
  });
  
  if (!meeting) {
    logger.warn(`Meeting not found in database: ${meetingId}`);
    return;
  }
  
  // Find participant by email
  const user = await prisma.user.findFirst({
    where: {
      email: participant.email?.toLowerCase(),
      userType: 'PARTICIPANT',
    },
  });
  
  if (!user) {
    logger.warn(`Participant not found in database: ${participant.email}`);
    return;
  }
  
  // Check if there's an existing attendance record
  let attendanceRecord = await prisma.attendanceRecord.findFirst({
    where: {
      participantId: user.id,
      externalMeetingId: meeting.id,
      status: 'IN_PROGRESS',
    },
  });
  
  logger.info(`🔍 Attendance record lookup:`, {
    participantId: user.id,
    participantEmail: user.email,
    meetingId: meeting.id,
    meetingZoomId: meetingId,
    existingRecordFound: !!attendanceRecord,
    existingRecordId: attendanceRecord?.id,
    existingJoinTime: attendanceRecord?.joinTime?.toISOString(),
    zoomJoinTime: joinTime.toISOString(),
  });
  
  if (attendanceRecord) {
    // REJOIN or DUPLICATE JOIN: Append to existing timeline (don't replace!)
    const existingTimeline = attendanceRecord.activityTimeline as any || { events: [] };
    const events = normalizeTimeline(existingTimeline);
    
    // Check if this is a rejoin (we have previous ZOOM_LEFT events)
    const previousLeaveEvents = events.filter((e: any) => e.type === 'ZOOM_LEFT');
    const isRejoin = previousLeaveEvents.length > 0;
    
    // Add join event
    events.push({
      type: 'ZOOM_JOINED',
      timestamp: joinTime.toISOString(),
      source: 'ZOOM_WEBHOOK',
      data: {
        participantName: participant.user_name,
        participantEmail: participant.email,
        zoomUserId: participant.user_id,
        isRejoin,
        previousEvents: events.length,
      },
    });
    
    // IMPORTANT: If Zoom's join time is EARLIER than our record's join time,
    // update the join time to the earlier value (more accurate)
    const updateData: any = {
      activityTimeline: { events },
    };
    
    if (joinTime < attendanceRecord.joinTime) {
      updateData.joinTime = joinTime;
      logger.info(`📍 Updating joinTime to earlier Zoom time: ${joinTime.toISOString()} (was ${attendanceRecord.joinTime.toISOString()})`);
    }
    
    // Update record with appended timeline and potentially earlier join time
    await prisma.attendanceRecord.update({
      where: { id: attendanceRecord.id },
      data: updateData,
    });
    
    logger.info(`✅ Recorded ${isRejoin ? 'REJOIN' : 'JOIN'} for ${participant.user_name} (event #${events.length})`, {
      attendanceId: attendanceRecord.id,
      joinTime: joinTime.toISOString(),
      totalEvents: events.length,
      isRejoin,
    });
  } else {
    // Create new attendance record if participant joined directly via Zoom
    if (user.courtRepId) {
      // Calculate if they joined late
      // Use current date/time as the meeting date (actual meeting start time)
      const meetingStart = new Date();
      const minutesLate = 0; // Can't determine without scheduled meeting time
      const joinedLate = false;
      
      attendanceRecord = await prisma.attendanceRecord.create({
        data: {
          participantId: user.id,
          courtRepId: user.courtRepId,
          externalMeetingId: meeting.id,
          meetingName: meeting.name,
          meetingProgram: meeting.program,
          meetingDate: new Date(),
          joinTime,
          status: 'IN_PROGRESS',
          verificationMethod: 'ZOOM_WEBHOOK',
          activityTimeline: {
            events: [
              {
                type: 'ZOOM_JOINED',
                timestamp: joinTime.toISOString(),
                source: 'ZOOM_WEBHOOK',
                data: {
                  participantName: participant.user_name,
                  participantEmail: participant.email,
                  zoomUserId: participant.user_id,
                  scheduledStart: meetingStart.toISOString(),
                  actualJoin: joinTime.toISOString(),
                  minutesLate,
                  joinedLate,
                },
              },
            ],
          },
          // @ts-ignore - Add metadata for punctuality tracking
          metadata: {
            scheduledStart: meetingStart.toISOString(),
            actualJoinTime: joinTime.toISOString(),
            minutesLate,
            joinedLate,
          },
        },
      });
      
      if (joinedLate) {
        logger.warn(`⏰ Participant joined ${minutesLate} minutes late: ${participant.user_name}`, {
          attendanceId: attendanceRecord.id,
          scheduled: meetingStart.toISOString(),
          actual: joinTime.toISOString(),
        });
      } else {
        logger.info(`✅ Participant joined on time: ${participant.user_name}`, {
          attendanceId: attendanceRecord.id,
          minutesLate,
        });
      }
      
      // Send WebSocket notification
      websocketService.notifyParticipantJoined(meetingId, user.id, user.courtRepId);
    }
  }
  
  // Send WebSocket notification if attendance record exists
  if (attendanceRecord && user.courtRepId) {
    websocketService.notifyParticipantJoined(meetingId, user.id, user.courtRepId);
  }
}

/**
 * Handle participant left event
 */
async function handleParticipantLeft(event: any) {
  const meetingId = event.payload.object.id.toString();
  const participant = event.payload.object.participant;
  const leaveTime = new Date(event.payload.object.participant.leave_time);
  
  // Log the full participant object to debug duration issues
  logger.info(`👋 Participant left: ${participant.user_name}`, {
    email: participant.email,
    meetingId,
    leaveTime,
    // Debug: log all participant fields to see what Zoom sends
    participantFields: Object.keys(participant),
    rawDuration: participant.duration,
    rawDurationType: typeof participant.duration,
  });
  
  // Find the meeting
  const meeting = await prisma.externalMeeting.findFirst({
    where: { zoomId: meetingId },
  });
  
  if (!meeting) {
    logger.warn(`Meeting not found in database: ${meetingId}`);
    return;
  }
  
  // Find participant by email
  const user = await prisma.user.findFirst({
    where: {
      email: participant.email?.toLowerCase(),
      userType: 'PARTICIPANT',
    },
  });
  
  if (!user) {
    logger.warn(`Participant not found in database: ${participant.email}`);
    return;
  }
  
  // Find the in-progress attendance record
  const attendanceRecord = await prisma.attendanceRecord.findFirst({
    where: {
      participantId: user.id,
      externalMeetingId: meeting.id,
      status: 'IN_PROGRESS',
    },
  });
  
  if (attendanceRecord) {
    // Get existing activity timeline to find the EARLIEST join time
    const existingTimeline = attendanceRecord.activityTimeline as any || { events: [] };
    const events = normalizeTimeline(existingTimeline);
    
    // Find the earliest ZOOM_JOINED event for accurate join time
    const joinEvents = events.filter((e: any) => e.type === 'ZOOM_JOINED' && e.source === 'ZOOM_WEBHOOK');
    let effectiveJoinTime = attendanceRecord.joinTime;
    
    if (joinEvents.length > 0) {
      // Sort join events by timestamp and use the earliest one
      const sortedJoinEvents = joinEvents.sort((a: any, b: any) => 
        new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime()
      );
      const firstJoinTimestamp = new Date(sortedJoinEvents[0].timestamp);
      
      // Use the earlier of: attendance record joinTime or first Zoom join event
      if (firstJoinTimestamp < effectiveJoinTime) {
        effectiveJoinTime = firstJoinTimestamp;
        logger.info(`📍 Using earlier join time from timeline: ${effectiveJoinTime.toISOString()}`);
      }
    }
    
    // IMPORTANT: Use Zoom's reported duration as the source of truth
    // Zoom provides participant.duration in seconds, which is accurate even if they rejoined
    // However, some Zoom account types may not provide this field, so we need robust fallback
    
    // Parse duration carefully - it might be a string, number, or undefined
    let zoomDurationSeconds = 0;
    if (participant.duration !== undefined && participant.duration !== null) {
      zoomDurationSeconds = typeof participant.duration === 'string' 
        ? parseInt(participant.duration, 10) 
        : Number(participant.duration);
      
      // Handle NaN case
      if (isNaN(zoomDurationSeconds)) {
        zoomDurationSeconds = 0;
      }
    }
    
    const duration = Math.floor(zoomDurationSeconds / 60); // Convert to minutes
    
    // Fallback: calculate from timestamps using EFFECTIVE join time (earliest known)
    const calculatedDuration = Math.max(0, Math.floor((leaveTime.getTime() - effectiveJoinTime.getTime()) / (1000 * 60)));
    
    // Use calculated duration as primary if Zoom duration is 0 or very short (less than 1 min)
    // This handles cases where Zoom's duration field isn't populated
    const finalDuration = (duration >= 1) ? duration : Math.max(calculatedDuration, 1);
    
    const expectedDuration = meeting.durationMinutes || 60;
    const attendancePercent = Math.min((finalDuration / expectedDuration) * 100, 100);
    
    logger.info(`📊 Duration calculation:`, {
      zoomReportedSeconds: zoomDurationSeconds,
      zoomReportedMinutes: duration,
      calculatedFromTimestamps: calculatedDuration,
      finalDurationUsed: finalDuration,
      expectedDuration,
      attendancePercent: `${attendancePercent.toFixed(1)}%`,
      recordJoinTime: attendanceRecord.joinTime.toISOString(),
      effectiveJoinTime: effectiveJoinTime.toISOString(),
      leaveTime: leaveTime.toISOString(),
      timelineJoinEvents: joinEvents.length,
      durationSource: (duration >= 1) ? 'ZOOM_WEBHOOK' : 'CALCULATED_FROM_TIMESTAMPS',
    });
    
    // Calculate if they left early
    // Use the join time as the effective start (since we don't have scheduled meeting times)
    const effectiveMeetingStart = attendanceRecord.joinTime;
    const meetingEnd = new Date(effectiveMeetingStart.getTime() + (meeting.durationMinutes || 60) * 60 * 1000);
    const minutesEarly = Math.max(0, Math.floor((meetingEnd.getTime() - leaveTime.getTime()) / (1000 * 60)));
    const leftEarly = minutesEarly > 5; // More than 5 minutes early
    
    // Count total join/leave pairs from the already loaded events
    const joinEventsCount = events.filter((e: any) => e.type === 'ZOOM_JOINED').length;
    const leaveEventsCount = events.filter((e: any) => e.type === 'ZOOM_LEFT').length;
    const isTemporaryLeave = joinEventsCount > leaveEventsCount + 1; // They might rejoin
    
    // Add leave event
    events.push({
      type: 'ZOOM_LEFT',
      timestamp: leaveTime.toISOString(),
      source: 'ZOOM_WEBHOOK',
      data: {
        participantName: participant.user_name,
        zoomDurationSeconds: zoomDurationSeconds,
        zoomDurationMinutes: duration,
        scheduledEnd: meetingEnd.toISOString(),
        actualLeave: leaveTime.toISOString(),
        minutesEarly,
        leftEarly,
        isTemporaryLeave,
        totalJoins: joinEventsCount,
        totalLeaves: leaveEventsCount + 1,
      },
    });
    
    if (leftEarly && !isTemporaryLeave) {
      logger.warn(`⏰ Participant left ${minutesEarly} minutes early: ${participant.user_name}`, {
        scheduled: meetingEnd.toISOString(),
        actual: leaveTime.toISOString(),
      });
    }
    
    // Calculate active vs idle time from activity timeline (OPTIONAL - for engagement scoring only)
    const { activeDurationMin, idleDurationMin } = calculateActivityDurations({ events });
    
    // TRUST ZOOM DATA: Use Zoom's duration as active time if no browser activity was tracked
    // This ensures attendance is recorded even if the ProofMeet tab was closed.
    //
    // Clamped to Zoom's duration: heartbeats can span slightly beyond the
    // reported leave, and active time exceeding total time is nonsensical on
    // a court document. Idle is bounded by what remains.
    const finalActiveDuration = Math.min(
      activeDurationMin > 0 ? activeDurationMin : finalDuration,
      finalDuration
    );
    const finalIdleDuration = Math.min(
      idleDurationMin > 0 ? idleDurationMin : 0,
      Math.max(0, finalDuration - finalActiveDuration)
    );
    
    // Update attendance record with REAL data from Zoom webhook
    // Also update joinTime to the effective (earliest) join time for accuracy
    const updatedRecord = await prisma.attendanceRecord.update({
      where: { id: attendanceRecord.id },
      data: {
        joinTime: effectiveJoinTime, // Use the earliest known join time
        leaveTime,
        totalDurationMin: finalDuration,
        activeDurationMin: finalActiveDuration,
        idleDurationMin: finalIdleDuration,
        attendancePercent,
        status: 'COMPLETED',
        // Zoom data definitely exists here, but browser heartbeats may too -
        // derive so the record reads BOTH rather than under-reporting the
        // corroboration we actually have.
        verificationMethod: deriveVerificationMethod({ events }) || 'ZOOM_WEBHOOK',
        activityTimeline: { events },
      },
    });
    
    logger.info(`✅ Attendance completed via Zoom webhook: ${attendanceRecord.id}`, {
      zoomDuration: `${zoomDurationSeconds}s (${duration} min)`,
      calculatedDuration: `${calculatedDuration} min`,
      finalDuration: `${finalDuration} min`,
      activeDuration: finalActiveDuration,
      idleDuration: finalIdleDuration,
      attendancePercent: `${attendancePercent.toFixed(1)}%`,
      joinTime: attendanceRecord.joinTime.toISOString(),
      leaveTime: leaveTime.toISOString(),
    });
    
    // ========================================
    // AUTOMATIC COURT CARD GENERATION
    // ========================================
    try {
      const courtCard = await generateCourtCard(updatedRecord.id);
      logger.info(`🎫 Court Card auto-generated: ${courtCard.cardNumber}`, {
        status: courtCard.validationStatus,
        violations: (courtCard.violations as any[]).filter((v: any) => v.severity === 'CRITICAL').length,
      });
      
      // Send confirmation email to participant
      try {
        await sendAttendanceConfirmation(
          user.email,
          meeting.name,
          finalDuration,
          Number(attendancePercent),
          courtCard.cardNumber
        );
        logger.info(`📧 Confirmation email sent to ${user.email}`);
      } catch (emailError: any) {
        logger.error(`Failed to send confirmation email: ${emailError.message}`);
      }
      
      // Send WebSocket notifications
      if (user.courtRepId) {
        websocketService.notifyParticipantLeft(meetingId, user.id, user.courtRepId, finalDuration);
        websocketService.notifyAttendanceUpdated(user.id, user.courtRepId, {
          attendanceRecordId: updatedRecord.id,
          status: 'COMPLETED',
          duration: finalDuration,
          attendancePercent,
        });
        websocketService.notifyCourtCardUpdated(user.id, user.courtRepId, {
          courtCardId: courtCard.id,
          cardNumber: courtCard.cardNumber,
          validationStatus: courtCard.validationStatus,
        });
      }
      
      // Queue daily digest for Court Rep
      if (user.courtRepId) {
        try {
          await queueDailyDigest(user.courtRepId, [updatedRecord.id]);
          logger.info(`📬 Queued daily digest for Court Rep ${user.courtRepId}`);
        } catch (digestError: any) {
          logger.error(`Failed to queue daily digest: ${digestError.message}`);
        }
      }
      
      // Log warnings if validation failed
      if (courtCard.validationStatus === 'FAILED') {
        const criticalViolations = (courtCard.violations as any[])
          .filter((v: any) => v.severity === 'CRITICAL')
          .map((v: any) => v.type)
          .join(', ');
        
        logger.warn(`⚠️ Attendance FAILED validation: ${courtCard.cardNumber}`, {
          participant: user.email,
          meeting: meeting.name,
          violations: criticalViolations,
        });
      }
      
    } catch (cardError: any) {
      logger.error(`❌ Failed to generate Court Card: ${cardError.message}`, {
        attendanceId: updatedRecord.id,
        participant: user.email,
      });
    }
  }
}

/**
 * Handle participant video ON event
 * Tracks when participant turns their camera on
 */
async function handleParticipantVideoOn(event: any) {
  const meetingId = event.payload.object.id.toString();
  const participant = event.payload.object.participant;
  const timestamp = new Date(event.event_ts); // Zoom event timestamp
  
  logger.info(`📹 Participant video ON: ${participant.user_name}`, {
    email: participant.email,
    meetingId,
    timestamp,
  });
  
  // Find the meeting
  const meeting = await prisma.externalMeeting.findFirst({
    where: { zoomId: meetingId },
  });
  
  if (!meeting) {
    logger.warn(`Meeting not found in database: ${meetingId}`);
    return;
  }
  
  // Find participant by email
  const user = await prisma.user.findFirst({
    where: {
      email: participant.email?.toLowerCase(),
      userType: 'PARTICIPANT',
    },
  });
  
  if (!user) {
    logger.warn(`Participant not found in database: ${participant.email}`);
    return;
  }
  
  // Find the in-progress attendance record
  const attendanceRecord = await prisma.attendanceRecord.findFirst({
    where: {
      participantId: user.id,
      externalMeetingId: meeting.id,
      status: 'IN_PROGRESS',
    },
  });
  
  if (attendanceRecord) {
    // Get existing activity timeline
    const existingTimeline = attendanceRecord.activityTimeline as any || { events: [] };
    const events = Array.isArray(existingTimeline) ? existingTimeline : (existingTimeline.events || []);
    
    // Add video ON event
    events.push({
      type: 'VIDEO_ON',
      timestamp: timestamp.toISOString(),
      source: 'ZOOM_WEBHOOK',
      data: {
        participantName: participant.user_name,
        participantEmail: participant.email,
        zoomUserId: participant.user_id,
      },
    });
    
    // Update attendance record
    await prisma.attendanceRecord.update({
      where: { id: attendanceRecord.id },
      data: {
        activityTimeline: { events },
      },
    });
    
    logger.info(`✅ Video ON event recorded for ${participant.user_name}`, {
      attendanceId: attendanceRecord.id,
      totalEvents: events.length,
    });
  } else {
    logger.warn(`No in-progress attendance record found for video ON event`, {
      participantEmail: participant.email,
      meetingId,
    });
  }
}

/**
 * Handle participant video OFF event
 * Tracks when participant turns their camera off
 */
async function handleParticipantVideoOff(event: any) {
  const meetingId = event.payload.object.id.toString();
  const participant = event.payload.object.participant;
  const timestamp = new Date(event.event_ts); // Zoom event timestamp
  
  logger.info(`📹 Participant video OFF: ${participant.user_name}`, {
    email: participant.email,
    meetingId,
    timestamp,
  });
  
  // Find the meeting
  const meeting = await prisma.externalMeeting.findFirst({
    where: { zoomId: meetingId },
  });
  
  if (!meeting) {
    logger.warn(`Meeting not found in database: ${meetingId}`);
    return;
  }
  
  // Find participant by email
  const user = await prisma.user.findFirst({
    where: {
      email: participant.email?.toLowerCase(),
      userType: 'PARTICIPANT',
    },
  });
  
  if (!user) {
    logger.warn(`Participant not found in database: ${participant.email}`);
    return;
  }
  
  // Find the in-progress attendance record
  const attendanceRecord = await prisma.attendanceRecord.findFirst({
    where: {
      participantId: user.id,
      externalMeetingId: meeting.id,
      status: 'IN_PROGRESS',
    },
  });
  
  if (attendanceRecord) {
    // Get existing activity timeline
    const existingTimeline = attendanceRecord.activityTimeline as any || { events: [] };
    const events = Array.isArray(existingTimeline) ? existingTimeline : (existingTimeline.events || []);
    
    // Add video OFF event
    events.push({
      type: 'VIDEO_OFF',
      timestamp: timestamp.toISOString(),
      source: 'ZOOM_WEBHOOK',
      data: {
        participantName: participant.user_name,
        participantEmail: participant.email,
        zoomUserId: participant.user_id,
      },
    });
    
    // Update attendance record
    await prisma.attendanceRecord.update({
      where: { id: attendanceRecord.id },
      data: {
        activityTimeline: { events },
      },
    });
    
    logger.info(`✅ Video OFF event recorded for ${participant.user_name}`, {
      attendanceId: attendanceRecord.id,
      totalEvents: events.length,
    });
  } else {
    logger.warn(`No in-progress attendance record found for video OFF event`, {
      participantEmail: participant.email,
      meetingId,
    });
  }
}

export { router as zoomWebhookRoutes };

