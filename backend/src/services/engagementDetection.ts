/**
 * Engagement Detection Service
 * AI-powered analysis of participant behavior to detect genuine engagement
 */

import { logger } from '../utils/logger';

/**
 * Whether the camera was on, off, or simply unknowable.
 *
 * UNKNOWN is the common case, not an edge case: Zoom does not appear to emit
 * participant video webhooks at all, and even if it did it would only deliver
 * them for meetings whose host is in our account or has installed our app.
 * Treating UNKNOWN as "camera off" penalises every participant for a gap on
 * our side - see calculateEngagementScore.
 */
export type VideoState = 'ON' | 'OFF' | 'UNKNOWN';

export interface EngagementMetrics {
  mouseMovements: number;
  keyboardActivity: number;
  tabFocusTimeMs: number; // Time tab was actually focused
  audioActive: boolean; // Was microphone ever used?
  videoState: VideoState; // Camera on, off, or no data at all
  zoomReactions: number; // Zoom reactions (thumbs up, etc)
  activityEvents: number; // Total activity heartbeat events
  idleEvents: number; // Idle detection events
}

export interface EngagementAnalysis {
  score: number; // 0-100
  level: 'HIGH' | 'MEDIUM' | 'LOW' | 'SUSPICIOUS';
  flags: string[];
  recommendation: 'APPROVE' | 'FLAG_FOR_REVIEW' | 'REJECT';
  details: {
    focusTimePercent: number;
    activityRate: number;
    engagementPattern: string;
  };
}

/**
 * Calculate engagement score based on multiple signals
 */
export function calculateEngagementScore(
  metrics: EngagementMetrics,
  meetingDurationMin: number
): EngagementAnalysis {
  const flags: string[] = [];
  const meetingDurationMs = meetingDurationMin * 60 * 1000;

  // Calculate individual scores
  const focusTimePercent = (metrics.tabFocusTimeMs / meetingDurationMs) * 100;
  const activityRate = metrics.activityEvents / meetingDurationMin; // Events per minute

  // Weighted scoring system - REALISTIC for actual meetings.
  //
  // Audio and video are separate components rather than one combined 0.50
  // block, so that an unobservable signal can be dropped without dragging the
  // observable one with it. Their weights sum to the original 0.50.
  const weights = {
    video: 0.35,              // MOST IMPORTANT - is camera on and are they visible?
    audio: 0.15,              // Audio helps but is not required
    hasAnyActivity: 0.30,     // Did they show ANY signs of presence?
    consistency: 0.20,        // Pattern consistency (not a bot)
  };

  // 1. Audio/Video Participation - PRIMARY CHECK
  // This proves they're actually present and visible.
  const videoKnown = metrics.videoState !== 'UNKNOWN';

  // Audio is only ever observed positively: Zoom emits no mute/unmute webhook,
  // so there is no such thing as an observed "audio off". Absent an AUDIO_ON
  // event, audio is unknown rather than inactive - scoring it as inactive
  // would penalise every participant for the same missing-capability reason
  // video did.
  const audioKnown = metrics.audioActive;

  const videoScore = metrics.videoState === 'ON' ? 100 : 0;
  const audioScore = metrics.audioActive ? 100 : 0;

  // Only assert "no camera" when we actually observed the camera being off.
  // Flagging NO_VIDEO on absent data would mark every participant, since video
  // data is normally absent entirely - and NO_VIDEO feeds the review
  // recommendation below.
  if (metrics.videoState === 'OFF') {
    flags.push('NO_VIDEO'); // No camera = can't verify presence
  } else if (!videoKnown) {
    flags.push('VIDEO_STATE_UNKNOWN'); // Informational: a gap in our data, not the participant's conduct
  }

  // 2. Activity Presence Score (0-100)
  // ANY activity (mouse/keyboard) proves they're actually there
  // We don't care if it's frequent - just that it exists
  let activityScore = 0;
  const hasAnyActivity = (metrics.mouseMovements > 0 || metrics.keyboardActivity > 0 || metrics.activityEvents > 0);
  
  if (hasAnyActivity) {
    activityScore = 100; // ANY activity is good enough
  } else {
    activityScore = 0;
    // Only flag if there's literally ZERO activity in a meeting > 10 min
    if (meetingDurationMin > 10) {
      flags.push('ZERO_ACTIVITY');
    }
  }

  // 3. Tab Focus is REMOVED - people in meetings look at notes, other screens, etc.
  // We care about video + any activity, not constant tab focus

  // 4. Consistency Score - check for suspicious patterns (bot detection)
  let consistencyScore = 100;
  
  // DEBUG: Log activity rate calculation
  logger.info(`🔍 Bot Detection Analysis:`);
  logger.info(`   - Activity Events: ${metrics.activityEvents}`);
  logger.info(`   - Meeting Duration: ${meetingDurationMin} min`);
  logger.info(`   - Activity Rate: ${activityRate.toFixed(2)} events/min`);
  logger.info(`   - Mouse Movements: ${metrics.mouseMovements}`);
  logger.info(`   - Keyboard Activity: ${metrics.keyboardActivity}`);
  
  // Check for automation patterns (too consistent = possible bot)
  // UPDATED THRESHOLDS: Much more lenient for normal meeting behavior
  // Activity rate of 34/min is normal (heartbeat every 30s + mouse/keyboard events)
  if (metrics.activityEvents > 0 && activityRate > 60) {
    flags.push('SUSPICIOUSLY_HIGH_ACTIVITY'); // Possible bot/automation
    consistencyScore -= 50;
    logger.info(`   ⚠️ SUSPICIOUSLY_HIGH_ACTIVITY flagged (rate > 60)`);
  }

  // Extremely high activity with perfect timing suggests automation
  if (activityRate > 100) {
    flags.push('LIKELY_AUTOMATED');
    consistencyScore = 0;
    logger.info(`   ⚠️ LIKELY_AUTOMATED flagged (rate > 100)`);
  }

  // Calculate final weighted score over only the components we can actually
  // observe, renormalising by the weight that remains.
  //
  // Unobservable components are DROPPED rather than scored zero. Scoring a
  // participant zero on video (weight 0.35) because Zoom never sent an event
  // we cannot receive is a false negative: it made genuinely engaged attendees
  // look disengaged and capped every record at 65.
  const components: Array<{ score: number; weight: number }> = [
    { score: activityScore, weight: weights.hasAnyActivity },
    { score: consistencyScore, weight: weights.consistency },
  ];
  if (videoKnown) components.push({ score: videoScore, weight: weights.video });
  if (audioKnown) components.push({ score: audioScore, weight: weights.audio });

  const weightTotal = components.reduce((sum, c) => sum + c.weight, 0);
  const rawScore =
    components.reduce((sum, c) => sum + c.score * c.weight, 0) / weightTotal;

  // Ceiling when the primary signal is missing.
  //
  // Renormalising alone produced a perverse ordering: a record with video
  // UNKNOWN scored 100 while video ON scored 85, because the surviving
  // components were both perfect. Not knowing must never outrank knowing. The
  // cap keeps such a record out of the HIGH band - we decline to claim strong
  // engagement we cannot evidence - while leaving it comfortably approvable,
  // so the participant is not punished for our data gap either.
  const UNVERIFIED_VIDEO_SCORE_CAP = 75;
  const finalScore = Math.round(
    videoKnown ? rawScore : Math.min(rawScore, UNVERIFIED_VIDEO_SCORE_CAP)
  );

  // Determine engagement level and recommendation
  let level: 'HIGH' | 'MEDIUM' | 'LOW' | 'SUSPICIOUS';
  let recommendation: 'APPROVE' | 'FLAG_FOR_REVIEW' | 'REJECT';

  // Simple, clear rules:
  // - Video ON + ANY activity = APPROVE (they're clearly there)
  // - Video OFF but activity present = FLAG FOR REVIEW (can't verify visual presence)
  // - No activity at all = REJECT (tab left open)
  // - Bot-like behavior = REJECT (automation detected)

  if (flags.includes('LIKELY_AUTOMATED')) {
    level = 'SUSPICIOUS';
    recommendation = 'REJECT';
  } else if (flags.includes('ZERO_ACTIVITY')) {
    level = 'SUSPICIOUS';
    recommendation = 'REJECT';
  } else if (finalScore >= 80) {
    // Video ON + activity = great!
    level = 'HIGH';
    recommendation = 'APPROVE';
  } else if (finalScore >= 50) {
    // Some presence indicators but maybe no video
    level = 'MEDIUM';
    // Only flag NO_VIDEO for review if there are OTHER concerns (high activity rate, low engagement)
    // If NO_VIDEO is the ONLY flag and they have good activity, approve it
    const hasOtherFlags = flags.some(f => f !== 'NO_VIDEO');
    recommendation = (flags.includes('NO_VIDEO') && hasOtherFlags) ? 'FLAG_FOR_REVIEW' : 'APPROVE';
  } else if (finalScore >= 30) {
    // Minimal engagement
    level = 'LOW';
    recommendation = 'FLAG_FOR_REVIEW';
  } else {
    level = 'SUSPICIOUS';
    recommendation = 'REJECT';
  }

  return {
    score: finalScore,
    level,
    flags,
    recommendation,
    details: {
      focusTimePercent: Math.round(focusTimePercent * 10) / 10,
      activityRate: Math.round(activityRate * 10) / 10,
      engagementPattern: determinePattern(metrics, meetingDurationMin),
    },
  };
}

/**
 * Determine engagement pattern
 */
function determinePattern(metrics: EngagementMetrics, durationMin: number): string {
  const hasActivity = (metrics.mouseMovements > 0 || metrics.keyboardActivity > 0 || metrics.activityEvents > 0);
  const activityRate = metrics.activityEvents / durationMin;

  // Simple pattern detection - UPDATED THRESHOLDS
  if (!hasActivity) return 'NO_ACTIVITY';
  if (activityRate > 100) return 'LIKELY_AUTOMATED'; // Too perfect = bot
  if (activityRate > 60) return 'VERY_HIGH_ACTIVITY'; // Suspicious
  if (metrics.videoState === 'ON' && hasActivity) return 'PRESENT_AND_ENGAGED';
  if (hasActivity && metrics.videoState === 'OFF') return 'ACTIVE_NO_VIDEO';
  // Video unknown: describe what we observed rather than implying the camera
  // was off, which we did not observe.
  if (hasActivity) return 'ACTIVE_VIDEO_UNKNOWN';
  return 'NORMAL_ENGAGEMENT';
}

/**
 * Extract engagement metrics from attendance record
 */
export function extractEngagementMetrics(attendanceRecord: any): EngagementMetrics {
  const timeline = attendanceRecord.activityTimeline?.events || [];
  
  // Count activity types
  const activityEvents = timeline.filter((e: any) => e.type === 'ACTIVE').length;
  const idleEvents = timeline.filter((e: any) => e.type === 'IDLE').length;
  
  // Extract focus time (if tracked)
  const focusEvents = timeline.filter((e: any) => e.data?.tabFocused === true);
  const tabFocusTimeMs = focusEvents.length * 30 * 1000; // Assume 30s per heartbeat
  
  // Check for audio/video usage.
  //
  // Previously both of these read e.data.audioActive / e.data.videoActive -
  // fields that NOTHING in the codebase ever writes. Both were therefore
  // permanently false, which zeroed the heaviest-weighted scoring component
  // and flagged NO_VIDEO on every record. The webhook handler writes
  // type: 'VIDEO_ON' / 'VIDEO_OFF' instead (see zoom-webhooks.ts), which is
  // what courtCardService already reads correctly.
  const hasVideoOn = timeline.some((e: any) => e.type === 'VIDEO_ON');
  const hasVideoOff = timeline.some((e: any) => e.type === 'VIDEO_OFF');

  // Latest event wins: someone who turned the camera on then off ended OFF,
  // but someone who toggled off then on again ended ON.
  let videoState: VideoState = 'UNKNOWN';
  if (hasVideoOn || hasVideoOff) {
    const lastVideoEvent = [...timeline]
      .filter((e: any) => e.type === 'VIDEO_ON' || e.type === 'VIDEO_OFF')
      .sort(
        (a: any, b: any) =>
          new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime()
      )
      .pop();
    videoState = lastVideoEvent?.type === 'VIDEO_ON' ? 'ON' : 'OFF';
  }

  // Audio has no event type of its own - Zoom emits no mute/unmute webhook, so
  // this stays false until the Meeting SDK work lands. Kept rather than
  // removed so the scoring path is ready for it.
  const audioActive = timeline.some(
    (e: any) => e.type === 'AUDIO_ON' || e.data?.audioActive === true
  );

  // Count Zoom reactions
  const zoomReactions = timeline.filter((e: any) => e.type === 'ZOOM_REACTION').length;
  
  // Count mouse and keyboard activity
  const mouseMovements = timeline.filter((e: any) => 
    e.data?.mouseMovement === true || e.type === 'MOUSE_MOVEMENT'
  ).length;
  
  const keyboardActivity = timeline.filter((e: any) => 
    e.data?.keyboardActivity === true || e.type === 'KEYBOARD_ACTIVITY'
  ).length;

  return {
    mouseMovements,
    keyboardActivity,
    tabFocusTimeMs,
    audioActive,
    videoState,
    zoomReactions,
    activityEvents,
    idleEvents,
  };
}

/**
 * Analyze engagement and log results
 */
export async function analyzeAttendanceEngagement(
  attendanceId: string,
  attendanceRecord: any
): Promise<EngagementAnalysis> {
  try {
    const metrics = extractEngagementMetrics(attendanceRecord);
    const durationMin = attendanceRecord.totalDurationMin || 0;
    
    const analysis = calculateEngagementScore(metrics, durationMin);
    
    logger.info(`Engagement analysis for ${attendanceId}:`, {
      score: analysis.score,
      level: analysis.level,
      recommendation: analysis.recommendation,
      flags: analysis.flags,
    });
    
    return analysis;
  } catch (error: any) {
    logger.error('Engagement analysis error:', error);
    
    // Return safe default on error
    return {
      score: 0,
      level: 'SUSPICIOUS',
      flags: ['ANALYSIS_ERROR'],
      recommendation: 'FLAG_FOR_REVIEW',
      details: {
        focusTimePercent: 0,
        activityRate: 0,
        engagementPattern: 'ERROR',
      },
    };
  }
}

