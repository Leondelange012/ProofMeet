/// <reference path="../types/express.d.ts" />

import { Router, Request, Response } from 'express';
import { prisma } from '../index';
import { logger } from '../utils/logger';
import { processPendingDigests, getEmailConfig } from '../services/emailService';
import { syncAllMeetings, testMeetingAPIs } from '../services/meetingSyncService';
import { checkSyncHealth, getSyncStatistics, checkMeetingExists } from '../services/syncMonitoringService';
import { zoomService } from '../services/zoomService';
import { getWebhookAuthStatus } from './zoom-webhooks';
import { getObjectStorageStatus } from '../services/objectStorage';
import { RETENTION_DAYS } from '../services/webcamVerification';

const router = Router();

/**
 * Admin secret validation middleware
 */
function requireAdminSecret(req: Request, res: Response, next: Function) {
  const adminSecret = req.headers['x-admin-secret'] || req.query.adminSecret;
  
  if (adminSecret !== process.env.ADMIN_SECRET_KEY) {
    return res.status(403).json({
      success: false,
      error: 'Invalid admin secret',
    });
  }
  
  next();
}

router.use(requireAdminSecret);

// ============================================
// DAILY DIGEST MANAGEMENT
// ============================================

/**
 * POST /api/admin/send-daily-digests
 * Process and send all pending daily digests
 * Should be called by a cron job daily
 */
router.post('/send-daily-digests', async (req: Request, res: Response) => {
  try {
    logger.info('Admin triggered: Send daily digests');

    const result = await processPendingDigests();

    res.json({
      success: true,
      message: 'Daily digests processed',
      data: {
        digestsSent: result.sent,
        digestsFailed: result.failed,
      },
    });
  } catch (error: any) {
    logger.error('Admin send daily digests error:', error);
    res.status(500).json({
      success: false,
      error: 'Internal server error',
    });
  }
});

/**
 * GET /api/admin/digest-queue
 * View current digest queue status
 */
router.get('/digest-queue', async (req: Request, res: Response) => {
  try {
    const status = req.query.status as string;

    const where: any = {};
    if (status) where.status = status;

    const digests = await prisma.dailyDigestQueue.findMany({
      where,
      orderBy: { digestDate: 'desc' },
      take: 100,
      include: {
        courtRep: {
          select: {
            email: true,
            firstName: true,
            lastName: true,
          },
        },
      },
    });

    res.json({
      success: true,
      data: digests.map(d => ({
        id: d.id,
        courtRepEmail: d.courtRep.email,
        courtRepName: `${d.courtRep.firstName} ${d.courtRep.lastName}`,
        digestDate: d.digestDate,
        attendanceCount: d.attendanceRecordIds.length,
        status: d.status,
        sentAt: d.sentAt,
        retryCount: d.retryCount,
      })),
    });
  } catch (error: any) {
    logger.error('Get digest queue error:', error);
    res.status(500).json({
      success: false,
      error: 'Internal server error',
    });
  }
});

// ============================================
// DATABASE MANAGEMENT
// ============================================

/**
 * DELETE /api/admin/clear-database
 * Clear all data (development/testing only)
 */
router.delete('/clear-database', async (req: Request, res: Response) => {
  try {
    if (process.env.NODE_ENV === 'production') {
      return res.status(403).json({
        success: false,
        error: 'Cannot clear database in production',
      });
    }

    logger.warn('Admin triggered: Clear database');

    // Delete in order (respecting foreign key constraints)
    await prisma.courtCard.deleteMany({});
    await prisma.attendanceRecord.deleteMany({});
    await prisma.dailyDigestQueue.deleteMany({});
    await prisma.meetingRequirement.deleteMany({});
    await prisma.externalMeeting.deleteMany({});
    await prisma.user.deleteMany({});
    await prisma.auditLog.deleteMany({});

    logger.info('Database cleared successfully');

    res.json({
      success: true,
      message: 'Database cleared successfully',
    });
  } catch (error: any) {
    logger.error('Clear database error:', error);
    res.status(500).json({
      success: false,
      error: 'Internal server error',
    });
  }
});

// ============================================
// SYSTEM HEALTH
// ============================================

/**
 * GET /api/admin/system-health
 * Get system health and statistics
 */
router.get('/system-health', async (req: Request, res: Response) => {
  try {
    const [
      totalUsers,
      totalCourtReps,
      totalParticipants,
      totalMeetings,
      totalAttendance,
      totalCourtCards,
      pendingDigests,
    ] = await Promise.all([
      prisma.user.count(),
      prisma.user.count({ where: { userType: 'COURT_REP' } }),
      prisma.user.count({ where: { userType: 'PARTICIPANT' } }),
      prisma.externalMeeting.count(),
      prisma.attendanceRecord.count(),
      prisma.courtCard.count(),
      prisma.dailyDigestQueue.count({ where: { status: 'PENDING' } }),
    ]);

    res.json({
      success: true,
      data: {
        version: '2.0.0',
        environment: process.env.NODE_ENV,
        database: 'Connected',
        statistics: {
          users: {
            total: totalUsers,
            courtReps: totalCourtReps,
            participants: totalParticipants,
          },
          meetings: totalMeetings,
          attendance: totalAttendance,
          courtCards: totalCourtCards,
          pendingDigests,
        },
        timestamp: new Date().toISOString(),
      },
    });
  } catch (error: any) {
    logger.error('System health error:', error);
    res.status(500).json({
      success: false,
      error: 'Internal server error',
      database: 'Disconnected',
    });
  }
});

// ============================================
// APPROVED COURT DOMAINS
// ============================================

/**
 * GET /api/admin/approved-court-domains
 * Get list of approved court email domains
 */
router.get('/approved-court-domains', async (req: Request, res: Response) => {
  try {
    const domains = await prisma.approvedCourtDomain.findMany({
      where: { isActive: true },
      orderBy: { state: 'asc' },
    });

    res.json({
      success: true,
      data: domains,
    });
  } catch (error: any) {
    logger.error('Get approved domains error:', error);
    res.status(500).json({
      success: false,
      error: 'Internal server error',
    });
  }
});

/**
 * POST /api/admin/approved-court-domains
 * Add a new approved court domain
 */
router.post('/approved-court-domains', async (req: Request, res: Response) => {
  try {
    const { domain, state, organization, contactEmail } = req.body;

    if (!domain || !state || !organization) {
      return res.status(400).json({
        success: false,
        error: 'Missing required fields: domain, state, organization',
      });
    }

    const newDomain = await prisma.approvedCourtDomain.create({
      data: {
        domain,
        state,
        organization,
        contactEmail,
      },
    });

    logger.info(`New court domain approved: ${domain}`);

    res.status(201).json({
      success: true,
      message: 'Court domain added successfully',
      data: newDomain,
    });
  } catch (error: any) {
    logger.error('Add approved domain error:', error);
    res.status(500).json({
      success: false,
      error: 'Internal server error',
    });
  }
});

// ============================================
// MEETING SYNC MANAGEMENT
// ============================================

/**
 * POST /api/admin/sync-meetings
 * Manually trigger meeting sync from external sources
 */
router.post('/sync-meetings', async (req: Request, res: Response) => {
  try {
    logger.info('Admin triggered: Manual meeting sync');

    const result = await syncAllMeetings();

    res.json({
      success: result.success,
      message: result.success ? 'Meeting sync completed successfully' : 'Meeting sync failed',
      data: {
        totalFetched: result.totalFetched,
        totalSaved: result.totalSaved,
        totalCleaned: result.totalCleaned,
        sources: result.sources,
        errors: result.errors,
      },
    });
  } catch (error: any) {
    logger.error('Admin sync meetings error:', error);
    res.status(500).json({
      success: false,
      error: 'Internal server error',
    });
  }
});

/**
 * GET /api/admin/sync-health
 * Check health status of meeting sync system
 * MONITORING: Use this for dashboards and alerts
 */
router.get('/sync-health', async (req: Request, res: Response) => {
  try {
    logger.info('Admin triggered: Sync health check');

    const health = await checkSyncHealth();

    // Return appropriate status code based on health
    const statusCode = health.status === 'CRITICAL' ? 503 : 200;

    res.status(statusCode).json({
      success: health.status !== 'CRITICAL',
      data: health,
    });
  } catch (error: any) {
    logger.error('Admin sync health check error:', error);
    res.status(500).json({
      success: false,
      error: 'Internal server error',
    });
  }
});

/**
 * GET /api/admin/zoom-health
 * Verify Zoom API credentials are configured and currently valid.
 * Returns 503 when they are not, matching /sync-health so an external
 * uptime monitor can watch it the same way.
 * MONITORING: Court Reps cannot create test meetings if this fails.
 */
router.get('/zoom-health', async (req: Request, res: Response) => {
  try {
    logger.info('Admin triggered: Zoom credential check');

    const result = await zoomService.verifyCredentials();

    res.status(result.ok ? 200 : 503).json({
      success: result.ok,
      data: result,
    });
  } catch (error: any) {
    logger.error('Admin zoom health check error:', error);
    res.status(500).json({
      success: false,
      error: 'Internal server error',
    });
  }
});

/**
 * GET /api/admin/email-health
 * Report whether email delivery is configured, and how many digests are
 * waiting. Returns 503 when email cannot send, matching /sync-health and
 * /zoom-health so one uptime monitor can watch all three.
 *
 * NEVER returns the API key - only whether it is present and plausible, plus
 * the sender address, which is not a secret.
 */
router.get('/email-health', async (req: Request, res: Response) => {
  try {
    const config = getEmailConfig();

    const [pendingDigests, oldestPending] = await Promise.all([
      prisma.dailyDigestQueue.count({ where: { status: 'PENDING' } }),
      prisma.dailyDigestQueue.findFirst({
        where: { status: 'PENDING' },
        orderBy: { digestDate: 'asc' },
        select: { digestDate: true },
      }),
    ]);

    res.status(config.configured ? 200 : 503).json({
      success: config.configured,
      data: {
        ...config,
        pendingDigests,
        oldestPendingDigest: oldestPending?.digestDate || null,
      },
    });
  } catch (error: any) {
    logger.error('Admin email health check error:', error);
    res.status(500).json({
      success: false,
      error: 'Internal server error',
    });
  }
});

/**
 * GET /api/admin/webhook-health
 * Report Zoom webhook signature verification status and the most recent
 * checks, so the rollout from audit mode to enforcement can be confirmed
 * without reading deployment logs. Never returns the secret itself.
 */
router.get('/webhook-health', async (_req: Request, res: Response) => {
  try {
    res.json({ success: true, data: await getWebhookAuthStatus() });
  } catch (error: any) {
    logger.error('Admin webhook health error:', error);
    res.status(500).json({ success: false, error: 'Internal server error' });
  }
});

/**
 * GET /api/admin/storage-health
 * Report where webcam snapshots are being stored and how many images are
 * currently retained. Inline storage is flagged as a WARNING rather than an
 * error: it works, but it puts images in Postgres backups and does not scale.
 */
router.get('/storage-health', async (_req: Request, res: Response) => {
  try {
    const storage = getObjectStorageStatus();

    const [total, inline, purged, pendingRetention] = await Promise.all([
      prisma.webcamSnapshot.count(),
      prisma.webcamSnapshot.count({ where: { photoStorage: 'INLINE', photoDeletedAt: null } }),
      prisma.webcamSnapshot.count({ where: { photoDeletedAt: { not: null } } }),
      prisma.webcamSnapshot.count({
        where: {
          photoDeletedAt: null,
          capturedAt: { lt: new Date(Date.now() - RETENTION_DAYS.PASSED * 24 * 60 * 60 * 1000) },
        },
      }),
    ]);

    res.json({
      success: true,
      data: {
        ...storage,
        snapshots: {
          total,
          imagesHeldInline: inline,
          imagesPurged: purged,
          eligibleForRetentionRun: pendingRetention,
        },
        retentionDays: RETENTION_DAYS,
        warning: storage.configured
          ? undefined
          : 'Snapshots are being stored inline in Postgres. Configure R2 before real use.',
      },
    });
  } catch (error: any) {
    logger.error('Admin storage health error:', error);
    res.status(500).json({ success: false, error: 'Internal server error' });
  }
});

/**
 * GET /api/admin/camera-probe-results
 *
 * Aggregate the camera availability probes collected during real meetings.
 *
 * This is the evidence for the single decision blocking continuous video
 * verification: if browsers can open the camera while Zoom holds it,
 * continuous photographic capture works for externally hosted meetings with
 * no Zoom dependency. If they cannot, it requires the Meeting SDK and
 * per-participant OAuth.
 */
router.get('/camera-probe-results', async (_req: Request, res: Response) => {
  try {
    const records = await prisma.attendanceRecord.findMany({
      // Prisma's JSON null filters are awkward to type here; the probe
      // extraction below skips records without probes anyway.
      where: {},
      select: { id: true, meetingName: true, metadata: true, joinTime: true },
      orderBy: { joinTime: 'desc' },
      take: 200,
    });

    const counts: Record<string, number> = {};
    const samples: any[] = [];

    for (const r of records) {
      const probes = (r.metadata as any)?.cameraProbes;
      if (!Array.isArray(probes)) continue;
      for (const p of probes) {
        counts[p.availability] = (counts[p.availability] || 0) + 1;
        if (samples.length < 20) {
          samples.push({
            at: p.at,
            availability: p.availability,
            detail: p.detail,
            platform: p.platform,
            meeting: r.meetingName,
          });
        }
      }
    }

    const total = Object.values(counts).reduce((a, b) => a + b, 0);
    const available = counts.AVAILABLE || 0;
    const inUse = counts.IN_USE || 0;

    res.json({
      success: true,
      data: {
        totalProbes: total,
        counts,
        samples,
        verdict:
          total === 0
            ? 'No probes recorded yet. A participant must attend a meeting through ProofMeet.'
            : available > 0 && inUse === 0
            ? 'Camera CAN be opened during meetings. Continuous browser capture is viable.'
            : inUse > 0 && available === 0
            ? 'Camera is held exclusively during meetings. Continuous capture needs the Meeting SDK.'
            : 'Mixed results - likely platform-dependent. Review the samples.',
      },
    });
  } catch (error: any) {
    logger.error('Camera probe results error:', error);
    res.status(500).json({ success: false, error: 'Internal server error' });
  }
});

/**
 * GET /api/admin/sync-statistics
 * Get detailed sync statistics
 */
router.get('/sync-statistics', async (req: Request, res: Response) => {
  try {
    logger.info('Admin triggered: Sync statistics');

    const stats = await getSyncStatistics();

    res.json({
      success: true,
      data: stats,
    });
  } catch (error: any) {
    logger.error('Admin sync statistics error:', error);
    res.status(500).json({
      success: false,
      error: 'Internal server error',
    });
  }
});

/**
 * GET /api/admin/check-meeting/:zoomId
 * Check if a specific meeting exists in database
 */
router.get('/check-meeting/:zoomId', async (req: Request, res: Response) => {
  try {
    const { zoomId } = req.params;
    logger.info(`Admin triggered: Check meeting ${zoomId}`);

    const result = await checkMeetingExists(zoomId);

    res.json({
      success: true,
      data: result,
    });
  } catch (error: any) {
    logger.error('Admin check meeting error:', error);
    res.status(500).json({
      success: false,
      error: 'Internal server error',
    });
  }
});

/**
 * GET /api/admin/test-meeting-apis
 * Test connectivity to external meeting APIs
 */
router.get('/test-meeting-apis', async (req: Request, res: Response) => {
  try {
    logger.info('Admin triggered: Test meeting APIs');

    await testMeetingAPIs();

    res.json({
      success: true,
      message: 'API tests complete - check server logs for results',
    });
  } catch (error: any) {
    logger.error('Admin test meeting APIs error:', error);
    res.status(500).json({
      success: false,
      error: 'Internal server error',
    });
  }
});

/**
 * GET /api/admin/meeting-stats
 * Get statistics about synced meetings
 */
router.get('/meeting-stats', async (req: Request, res: Response) => {
  try {
    const totalMeetings = await prisma.externalMeeting.count();
    
    const meetingsByProgram = await prisma.externalMeeting.groupBy({
      by: ['program'],
      _count: true,
    });
    
    const meetingsByFormat = await prisma.externalMeeting.groupBy({
      by: ['format'],
      _count: true,
    });
    
    const recentlySynced = await prisma.externalMeeting.count({
      where: {
        lastSyncedAt: {
          gte: new Date(Date.now() - 24 * 60 * 60 * 1000) // Last 24 hours
        }
      }
    });

    res.json({
      success: true,
      data: {
        totalMeetings,
        recentlySynced,
        byProgram: meetingsByProgram.reduce((acc: any, curr: any) => {
          acc[curr.program] = curr._count;
          return acc;
        }, {}),
        byFormat: meetingsByFormat.reduce((acc: any, curr: any) => {
          acc[curr.format] = curr._count;
          return acc;
        }, {}),
      },
    });
  } catch (error: any) {
    logger.error('Get meeting stats error:', error);
    res.status(500).json({
      success: false,
      error: 'Internal server error',
    });
  }
});

export { router as adminRoutes };

