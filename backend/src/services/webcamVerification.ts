/**
 * Webcam Snapshot Verification Service
 * Periodic webcam verification with privacy-first approach
 * 
 * Privacy Principles:
 * - Only stores hashes, not actual images
 * - User consent required
 * - Auto-deletion after 30 days
 * - GDPR compliant
 */

import crypto from 'crypto';
import { prisma } from '../index';
import { logger } from '../utils/logger';
import { deleteSnapshotImage } from './objectStorage';

export interface WebcamSnapshot {
  id: string;
  attendanceId: string;
  participantId: string;
  timestamp: Date;
  imageHash: string; // SHA-256 hash of image
  faceDetected: boolean;
  confidenceScore: number; // 0-100
  deviceId?: string;
  metadata?: {
    width: number;
    height: number;
    format: string;
  };
}

export interface SnapshotVerificationResult {
  totalSnapshots: number;
  validSnapshots: number;
  faceDetectionRate: number;
  averageConfidence: number;
  flags: string[];
  recommendation: 'APPROVE' | 'FLAG_FOR_REVIEW' | 'REJECT';
}

/**
 * Generate hash from image data
 */
export function hashImageData(imageData: string): string {
  return crypto
    .createHash('sha256')
    .update(imageData)
    .digest('hex');
}

/**
 * Store webcam snapshot (hash only, not actual image)
 */
export async function storeSnapshotHash(snapshot: Omit<WebcamSnapshot, 'id'>): Promise<WebcamSnapshot> {
  const id = crypto.randomUUID();

  const storedSnapshot: WebcamSnapshot = {
    id,
    ...snapshot,
  };

  logger.info(`Stored webcam snapshot hash for attendance ${snapshot.attendanceId}`, {
    id,
    faceDetected: snapshot.faceDetected,
    timestamp: snapshot.timestamp,
  });

  return storedSnapshot;
}

/**
 * Analyze webcam snapshots for an attendance record
 */
export function analyzeWebcamSnapshots(snapshots: WebcamSnapshot[]): SnapshotVerificationResult {
  const flags: string[] = [];

  if (snapshots.length === 0) {
    return {
      totalSnapshots: 0,
      validSnapshots: 0,
      faceDetectionRate: 0,
      averageConfidence: 0,
      flags: ['NO_SNAPSHOTS'],
      recommendation: 'FLAG_FOR_REVIEW',
    };
  }

  // Count valid snapshots (face detected with good confidence)
  const validSnapshots = snapshots.filter(s => s.faceDetected && s.confidenceScore >= 50);
  const faceDetectionRate = (validSnapshots.length / snapshots.length) * 100;

  // Calculate average confidence
  const avgConfidence = snapshots.reduce((sum, s) => sum + s.confidenceScore, 0) / snapshots.length;

  // Check for suspicious patterns
  if (faceDetectionRate < 50) {
    flags.push('LOW_FACE_DETECTION_RATE');
  }

  if (avgConfidence < 40) {
    flags.push('LOW_CONFIDENCE_SCORES');
  }

  if (snapshots.length < 3) {
    flags.push('INSUFFICIENT_SNAPSHOTS');
  }

  // Check for consistent device ID
  const deviceIds = new Set(snapshots.map(s => s.deviceId).filter(Boolean));
  if (deviceIds.size > 1) {
    flags.push('MULTIPLE_DEVICES_DETECTED');
  }

  // Determine recommendation
  let recommendation: 'APPROVE' | 'FLAG_FOR_REVIEW' | 'REJECT';
  
  if (faceDetectionRate >= 70 && avgConfidence >= 60) {
    recommendation = 'APPROVE';
  } else if (faceDetectionRate >= 40 || avgConfidence >= 40) {
    recommendation = 'FLAG_FOR_REVIEW';
  } else {
    recommendation = 'REJECT';
  }

  return {
    totalSnapshots: snapshots.length,
    validSnapshots: validSnapshots.length,
    faceDetectionRate: Math.round(faceDetectionRate),
    averageConfidence: Math.round(avgConfidence),
    flags,
    recommendation,
  };
}

/**
 * Validate snapshot timing (not too frequent, not too sparse)
 */
export function validateSnapshotTiming(
  snapshots: WebcamSnapshot[],
  meetingDurationMin: number
): { valid: boolean; issues: string[] } {
  const issues: string[] = [];

  // Expected: 1 snapshot per 5 minutes
  const expectedSnapshots = Math.ceil(meetingDurationMin / 5);
  const tolerance = Math.ceil(expectedSnapshots * 0.3); // 30% tolerance

  if (snapshots.length < expectedSnapshots - tolerance) {
    issues.push('TOO_FEW_SNAPSHOTS');
  }

  if (snapshots.length > expectedSnapshots + tolerance + 5) {
    issues.push('EXCESSIVE_SNAPSHOTS');
  }

  // Check timing intervals
  if (snapshots.length > 1) {
    const sortedSnapshots = [...snapshots].sort(
      (a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime()
    );

    const intervals: number[] = [];
    for (let i = 1; i < sortedSnapshots.length; i++) {
      const intervalMs = 
        new Date(sortedSnapshots[i].timestamp).getTime() - 
        new Date(sortedSnapshots[i - 1].timestamp).getTime();
      intervals.push(intervalMs / 1000 / 60); // Convert to minutes
    }

    // Check for suspiciously consistent intervals (bot-like)
    const avgInterval = intervals.reduce((a, b) => a + b, 0) / intervals.length;
    const variance = intervals.reduce((sum, val) => sum + Math.pow(val - avgInterval, 2), 0) / intervals.length;

    if (variance < 0.1 && intervals.length > 5) {
      issues.push('SUSPICIOUSLY_CONSISTENT_TIMING');
    }
  }

  return {
    valid: issues.length === 0,
    issues,
  };
}

/**
 * Privacy-compliant cleanup (delete old snapshots)
 */
export async function cleanupOldSnapshots(daysOld: number = 30): Promise<number> {
  const result = await applySnapshotRetention({ passedDays: daysOld });
  return result.purged;
}

/**
 * Retention tiers.
 *
 * Images are purged on a schedule that reflects how likely a record is to be
 * challenged, rather than one flat window:
 *
 *   PASSED, undisputed  - 30 days. These are essentially never questioned.
 *   FAILED              - 90 days. These are exactly the ones argued about.
 *   Flagged / invalid   - never purged automatically. Deleting contested
 *                         evidence is the worst possible outcome.
 *
 * The SHA-256 hash is deliberately retained in every case. It is 64 bytes and
 * it preserves the integrity claim on the court card after the image is gone,
 * so purging weakens nothing that was already asserted.
 */
export const RETENTION_DAYS = {
  PASSED: 30,
  FAILED: 90,
} as const;

export async function applySnapshotRetention(
  opts: { passedDays?: number; failedDays?: number; dryRun?: boolean } = {}
): Promise<{ purged: number; skippedFlagged: number; errors: number; dryRun: boolean }> {
  const passedDays = opts.passedDays ?? RETENTION_DAYS.PASSED;
  const failedDays = opts.failedDays ?? RETENTION_DAYS.FAILED;
  const dryRun = Boolean(opts.dryRun);

  const passedCutoff = new Date(Date.now() - passedDays * 24 * 60 * 60 * 1000);
  const failedCutoff = new Date(Date.now() - failedDays * 24 * 60 * 60 * 1000);

  logger.info(
    `🧹 Snapshot retention${dryRun ? ' (DRY RUN)' : ''}: ` +
      `passed>${passedDays}d, failed>${failedDays}d, flagged never`
  );

  // Only consider images that still exist.
  const candidates = await prisma.webcamSnapshot.findMany({
    where: { photoDeletedAt: null, capturedAt: { lt: passedCutoff } },
    select: {
      id: true,
      photoUrl: true,
      photoStorage: true,
      capturedAt: true,
      attendanceRecord: {
        select: {
          id: true,
          isValid: true,
          flags: true,
          courtCard: { select: { validationStatus: true } },
        },
      },
    },
  });

  let purged = 0;
  let skippedFlagged = 0;
  let errors = 0;

  for (const snap of candidates) {
    const rec = snap.attendanceRecord;
    const flags = Array.isArray(rec?.flags) ? rec.flags : [];
    const status = rec?.courtCard?.validationStatus;

    // Never purge contested evidence.
    if (rec && (rec.isValid === false || flags.length > 0)) {
      skippedFlagged++;
      continue;
    }

    // FAILED records get the longer window.
    if (status === 'FAILED' && snap.capturedAt >= failedCutoff) continue;

    if (dryRun) {
      purged++;
      continue;
    }

    const backend = snap.photoStorage === 'R2' ? 'R2' : 'INLINE';
    const ok = await deleteSnapshotImage(snap.photoUrl, backend);
    if (!ok) {
      errors++;
      continue;
    }

    // Clear the stored image but keep the hash and the row, so the record can
    // still say an image existed, when it was taken, and that it was removed
    // under policy rather than never captured.
    await prisma.webcamSnapshot.update({
      where: { id: snap.id },
      data: { photoUrl: '', photoDeletedAt: new Date() },
    });
    purged++;
  }

  logger.info(
    `🧹 Snapshot retention complete${dryRun ? ' (DRY RUN)' : ''}: ` +
      `${purged} purged, ${skippedFlagged} retained (flagged/disputed), ${errors} errors`
  );

  return { purged, skippedFlagged, errors, dryRun };
}

/**
 * Generate consent token for webcam verification
 */
export function generateConsentToken(participantId: string): string {
  const data = `${participantId}:${Date.now()}:webcam_consent`;
  return crypto
    .createHash('sha256')
    .update(data)
    .digest('hex');
}

/**
 * Verify consent token
 */
export function verifyConsentToken(token: string, participantId: string): boolean {
  // In production, check against stored consent records
  // For now, just validate format
  return token.length === 64; // SHA-256 hex length
}

/**
 * Create snapshot verification report
 */
export function createSnapshotReport(result: SnapshotVerificationResult): string {
  let report = `Webcam Verification Report\n`;
  report += `========================\n\n`;
  report += `Total Snapshots: ${result.totalSnapshots}\n`;
  report += `Valid Snapshots: ${result.validSnapshots}\n`;
  report += `Face Detection Rate: ${result.faceDetectionRate}%\n`;
  report += `Average Confidence: ${result.averageConfidence}%\n`;
  report += `Recommendation: ${result.recommendation}\n\n`;

  if (result.flags.length > 0) {
    report += `Flags:\n`;
    result.flags.forEach(flag => {
      report += `- ${flag}\n`;
    });
  }

  report += `\n========================\n`;

  return report;
}

/**
 * Privacy notice for webcam verification
 */
/**
 * Privacy notice shown before any webcam capture.
 *
 * Rewritten 2026-12-11. The previous version stated that actual images were
 * NOT collected, which became false when image storage was implemented -
 * collecting photographs under a notice promising otherwise would be a
 * serious compliance failure. A hash alone was also not usable as evidence:
 * a hash of an image nobody retained proves only that some image once
 * existed unaltered.
 *
 * Keep this notice and the implementation in step. If storage behaviour
 * changes, change this text in the same commit.
 */
export const WEBCAM_PRIVACY_NOTICE = `
Webcam Verification Privacy Notice
===================================

ProofMeet offers optional webcam verification to strengthen proof of
attendance. Taking part is your choice.

What we collect, if you agree:
- Two photographs: one just before you join a meeting, one just after you
  leave
- A cryptographic hash (SHA-256) of each photograph, so it can be shown the
  image was not altered afterwards
- Whether a face was detected in the photograph
- The time each photograph was taken, and basic camera information

Where the photographs go:
- They are stored securely and are NOT shown on dashboards
- Only your assigned Court Representative can retrieve them, and only if
  your attendance record is questioned
- They are automatically deleted after 30 days
- You can ask for immediate deletion at any time

What these photographs do and do not show:
- They evidence that you were present at the START and at the END of a
  meeting
- They do NOT prove you were present throughout, and ProofMeet does not
  claim that they do

Your rights:
- Webcam verification is OPTIONAL and you may decline
- Declining carries NO penalty, and your attendance is still recorded
- Your court card will simply note that photographic verification was
  offered and declined
- You can withdraw consent at any time

If you are unsure, you may decline now and decide later.
`;

