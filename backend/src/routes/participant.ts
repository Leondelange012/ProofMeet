/**
 * Participant Dashboard Routes
 * 
 * IMPORTANT: TypeScript errors are expected until setup is complete!
 * Run these commands first:
 *   1. npm install
 *   2. npx prisma generate    <- This regenerates Prisma Client with V2 schema
 *   3. npx prisma migrate dev
 * 
 * See: backend/SETUP_INSTRUCTIONS.md for details
 */

/// <reference path="../types/express.d.ts" />

import { Router, Request, Response } from 'express';
import { body, validationResult } from 'express-validator';
import { prisma } from '../index';
import { logger } from '../utils/logger';
import { authenticate, requireParticipant } from '../middleware/auth';
import { generateCourtCard, getCourtCard, verifyCourtCard } from '../services/courtCardService';
import { queueDailyDigest, sendAttendanceConfirmation } from '../services/emailService';
import {
  addActivityEvent,
  recordLeaveEvent,
  recordRejoinEvent,
  calculateActiveDuration,
  getLastActivityTimestamp,
  calculateEngagementMetrics,
  deriveVerificationMethod,
  ActivityEvent,
} from '../services/activityTrackingService';
import { hashImageData } from '../services/webcamVerification';
import { storeSnapshotImage } from '../services/objectStorage';
import { formatCourtDateTime } from '../services/pdfGenerator';

const router = Router();

// All routes require authentication and Participant role
router.use(authenticate);
router.use(requireParticipant);

// ============================================
// DASHBOARD OVERVIEW
// ============================================

/**
 * GET /api/participant/dashboard
 * Get participant dashboard with progress and requirements
 */
router.get('/dashboard', async (req: Request, res: Response) => {
  try {
    const participantId = req.user!.id;

    // Get participant with Court Rep info
    const participant = await prisma.user.findUnique({
      where: { id: participantId },
      include: {
        courtRep: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            email: true,
          },
        },
        requirements: {
          where: { isActive: true },
        },
      },
    });

    if (!participant) {
      return res.status(404).json({
        success: false,
        error: 'Participant not found',
      });
    }

    // Get this week's attendance
    const weekStart = new Date();
    weekStart.setDate(weekStart.getDate() - weekStart.getDay());
    weekStart.setHours(0, 0, 0, 0);

    const thisWeekAttendance = await prisma.attendanceRecord.findMany({
      where: {
        participantId,
        meetingDate: { gte: weekStart },
        status: 'COMPLETED',
      },
    });

    // Calculate average attendance
    const avgAttendance = thisWeekAttendance.length > 0
      ? thisWeekAttendance.reduce((sum, r) => sum + Number(r.attendancePercent || 0), 0) / thisWeekAttendance.length
      : 0;

    const requirement = participant.requirements[0];
    const meetingsRequired = requirement?.meetingsPerWeek || 0;
    const meetingsAttended = thisWeekAttendance.length;

    // Determine status
    let status = 'ON_TRACK';
    if (meetingsRequired > 0) {
      if (meetingsAttended === 0) {
        status = 'BEHIND';
      } else if (meetingsAttended < meetingsRequired) {
        status = 'AT_RISK';
      } else {
        status = 'ON_TRACK';
      }
    }

    // Get recent meetings with court cards
    const recentMeetings = await prisma.attendanceRecord.findMany({
      where: { participantId },
      orderBy: { meetingDate: 'desc' },
      take: 5,
      include: {
        courtCard: {
          select: {
            id: true,
            cardNumber: true,
            validationStatus: true,
            confidenceLevel: true,
            verificationMethod: true,
            generatedAt: true,
          },
        },
      },
    });

    res.json({
      success: true,
      data: {
        participant: {
          firstName: participant.firstName,
          lastName: participant.lastName,
          caseNumber: participant.caseNumber,
          courtRep: participant.courtRep ? {
            name: `${participant.courtRep.firstName} ${participant.courtRep.lastName}`,
            email: participant.courtRep.email,
          } : null,
        },
        progress: {
          thisWeek: {
            attended: meetingsAttended,
            required: meetingsRequired,
            status,
            averageAttendance: Math.round(avgAttendance * 10) / 10,
          },
        },
        requirements: requirement ? {
          meetingsPerWeek: requirement.meetingsPerWeek,
          requiredPrograms: requirement.requiredPrograms,
          minimumDuration: requirement.minimumDurationMinutes,
          courtName: participant.courtRep ? `${participant.courtRep.firstName} ${participant.courtRep.lastName}` : 'N/A',
        } : {
          meetingsPerWeek: 0,
          requiredPrograms: [],
          minimumDuration: 60,
          courtName: 'N/A',
        },
        recentMeetings: recentMeetings.map(record => ({
          id: record.id,
          meetingName: record.meetingName,
          meetingProgram: record.meetingProgram,
          meetingDate: record.meetingDate,
          totalDurationMin: record.totalDurationMin,
          attendancePercent: record.attendancePercent,
          status: record.status,
          // Self-report, so the dashboard can prompt where it is still missing
          meetingTopic: record.meetingTopic,
          participantReflection: record.participantReflection,
          // Webcam consent state, so the dashboard knows whether to offer the
          // closing photo and whether consent was already given or refused.
          webcamConsentAt: record.webcamConsentAt,
          webcamConsentDeclined: record.webcamConsentDeclined,
          webcamSnapshotCount: record.webcamSnapshotCount,
          courtCard: record.courtCard ? {
            id: record.courtCard.id,
            cardNumber: record.courtCard.cardNumber,
            validationStatus: record.courtCard.validationStatus,
            confidenceLevel: record.courtCard.confidenceLevel,
            verificationMethod: record.courtCard.verificationMethod,
            generatedAt: record.courtCard.generatedAt,
          } : null,
        })),
      },
    });
  } catch (error: any) {
    logger.error('Participant dashboard error:', error);
    res.status(500).json({
      success: false,
      error: 'Internal server error',
    });
  }
});

// ============================================
// MEETINGS
// ============================================

/**
 * GET /api/participant/meetings/programs
 * Get list of all available meeting programs/categories
 */
router.get('/meetings/programs', async (req: Request, res: Response) => {
  try {
    // Get distinct programs from meetings with proof capability
    const programs = await prisma.externalMeeting.findMany({
      where: {
        hasProofCapability: true,
      },
      distinct: ['program'],
      select: {
        program: true,
      },
      orderBy: {
        program: 'asc',
      },
    });

    const programList = programs.map(p => p.program);

    res.json({
      success: true,
      data: programList,
    });
  } catch (error: any) {
    logger.error('Get available programs error:', error);
    res.status(500).json({
      success: false,
      error: 'Internal server error',
    });
  }
});

/**
 * GET /api/participant/meetings/available
 * Get all available external meetings
 */
router.get('/meetings/available', async (req: Request, res: Response) => {
  try {
    const program = req.query.program as string;
    const format = req.query.format as string;
    const day = req.query.day as string;
    const zoomId = req.query.zoomId as string;
    const limit = req.query.limit ? parseInt(req.query.limit as string) : undefined;

    const where: any = {
      hasProofCapability: true,
    };

    if (program) where.program = program;
    if (format) where.format = format;
    if (day) where.dayOfWeek = day;
    
    // Zoom ID search (partial match, spaces removed for flexibility)
    if (zoomId) {
      // Strip spaces from search term (e.g., "881 1306 9602" -> "88113069602")
      const cleanedZoomId = zoomId.replace(/\s+/g, '');
      where.zoomId = {
        contains: cleanedZoomId,
      };
      
      logger.info(`🔍 Zoom ID Search: "${zoomId}" -> cleaned: "${cleanedZoomId}"`);
    }

    const meetings = await prisma.externalMeeting.findMany({
      where,
      orderBy: [
        { program: 'asc' },
        { dayOfWeek: 'asc' },
        { time: 'asc' },
      ],
      take: limit, // Limit results if specified
    });
    
    logger.info(`📊 Query returned ${meetings.length} meetings`);

    // Group by program
    const meetingsByProgram: { [key: string]: any[] } = {};
    for (const meeting of meetings) {
      if (!meetingsByProgram[meeting.program]) {
        meetingsByProgram[meeting.program] = [];
      }
      meetingsByProgram[meeting.program].push({
        id: meeting.id,
        name: meeting.name,
        program: meeting.program,
        type: meeting.meetingType,
        day: meeting.dayOfWeek,
        time: meeting.time,
        timezone: meeting.timezone,
        duration: meeting.durationMinutes,
        format: meeting.format,
        zoomUrl: meeting.zoomUrl,
        zoomId: meeting.zoomId,
        hasProofCapability: meeting.hasProofCapability, // ✅ CRITICAL: Required for Join button
        location: meeting.location,
        address: meeting.address,
        description: meeting.description,
        tags: meeting.tags,
      });
    }

    res.json({
      success: true,
      data: meetingsByProgram,
    });
  } catch (error: any) {
    logger.error('Get available meetings error:', error);
    res.status(500).json({
      success: false,
      error: 'Internal server error',
    });
  }
});

/**
 * GET /api/participant/meetings/assigned
 * Get assigned meetings and requirements progress
 */
router.get('/meetings/assigned', async (req: Request, res: Response) => {
  try {
    const participantId = req.user!.id;

    // Get requirements
    const requirement = await prisma.meetingRequirement.findFirst({
      where: {
        participantId,
        isActive: true,
      },
    });

    if (!requirement) {
      return res.json({
        success: true,
        data: {
          requirements: null,
          thisWeekProgress: null,
          completedMeetings: [],
          upcomingOpportunities: [],
        },
      });
    }

    // Get this week's progress
    const weekStart = new Date();
    weekStart.setDate(weekStart.getDate() - weekStart.getDay());
    weekStart.setHours(0, 0, 0, 0);

    const completedMeetings = await prisma.attendanceRecord.findMany({
      where: {
        participantId,
        meetingDate: { gte: weekStart },
        status: 'COMPLETED',
      },
      orderBy: { meetingDate: 'desc' },
    });

    const status = completedMeetings.length >= requirement.meetingsPerWeek
      ? 'COMPLETED'
      : completedMeetings.length > 0
      ? 'IN_PROGRESS'
      : 'NOT_STARTED';

    // Get upcoming meeting opportunities (that match requirements)
    const upcomingMeetings = await prisma.externalMeeting.findMany({
      where: {
        program: requirement.requiredPrograms.length > 0
          ? { in: requirement.requiredPrograms }
          : undefined,
        hasProofCapability: true,
      },
      take: 10,
      orderBy: [
        { dayOfWeek: 'asc' },
        { time: 'asc' },
      ],
    });

    res.json({
      success: true,
      data: {
        requirements: {
          meetingsPerWeek: requirement.meetingsPerWeek,
          requiredPrograms: requirement.requiredPrograms,
        },
        thisWeekProgress: {
          completed: completedMeetings.length,
          required: requirement.meetingsPerWeek,
          status,
        },
        completedMeetings: completedMeetings.map(record => ({
          id: record.id,
          meetingName: record.meetingName,
          program: record.meetingProgram,
          date: record.meetingDate,
          duration: record.totalDurationMin,
          status: record.isValid ? 'VALID' : 'FLAGGED',
        })),
        upcomingOpportunities: upcomingMeetings.map(meeting => ({
          id: meeting.id,
          name: meeting.name,
          program: meeting.program,
          day: meeting.dayOfWeek,
          time: meeting.time,
          format: meeting.format,
        })),
      },
    });
  } catch (error: any) {
    logger.error('Get assigned meetings error:', error);
    res.status(500).json({
      success: false,
      error: 'Internal server error',
    });
  }
});

// ============================================
// ATTENDANCE
// ============================================

/**
 * GET /api/participant/my-attendance
 * Get participant's attendance history
 */
router.get('/my-attendance', async (req: Request, res: Response) => {
  try {
    const participantId = req.user!.id;
    const page = parseInt(req.query.page as string) || 1;
    const limit = parseInt(req.query.limit as string) || 20;
    const skip = (page - 1) * limit;

    const startDate = req.query.startDate as string;
    const endDate = req.query.endDate as string;

    const where: any = { participantId };

    if (startDate || endDate) {
      where.meetingDate = {};
      if (startDate) where.meetingDate.gte = new Date(startDate);
      if (endDate) where.meetingDate.lte = new Date(endDate);
    }

    const [records, total] = await Promise.all([
      prisma.attendanceRecord.findMany({
        where,
        skip,
        take: limit,
        orderBy: { meetingDate: 'desc' },
        include: {
          courtCard: {
            select: {
              id: true,
              cardNumber: true,
            },
          },
        },
      }),
      prisma.attendanceRecord.count({ where }),
    ]);

    res.json({
      success: true,
      data: records.map(record => ({
        id: record.id,
        meeting: {
          name: record.meetingName,
          program: record.meetingProgram,
          type: record.meetingProgram,
        },
        date: record.meetingDate,
        joinTime: record.joinTime,
        leaveTime: record.leaveTime,
        duration: record.totalDurationMin,
        attendancePercentage: record.attendancePercent,
        status: record.status,
        courtCardId: record.courtCard?.id,
        sentToCourtRep: !!record.courtCardSentAt,
        // Participant self-report, so the dashboard can offer to fill it in
        // where it is still missing.
        meetingTopic: record.meetingTopic,
        participantReflection: record.participantReflection,
      })),
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
    });
  } catch (error: any) {
    logger.error('Get my attendance error:', error);
    res.status(500).json({
      success: false,
      error: 'Internal server error',
    });
  }
});

/**
 * POST /api/participant/join-meeting
 * Join a meeting and start attendance tracking
 */
router.post(
  '/join-meeting',
  [
    body('meetingId').isString(),
    body('joinMethod').isIn(['ONLINE', 'IN_PERSON']),
  ],
  async (req: Request, res: Response) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({
          success: false,
          error: 'Validation failed',
          details: errors.array(),
        });
      }

      const participantId = req.user!.id;
      const { meetingId, joinMethod } = req.body;

      // Get meeting details
      const meeting = await prisma.externalMeeting.findUnique({
        where: { id: meetingId },
      });

      if (!meeting) {
        return res.status(404).json({
          success: false,
          error: 'Meeting not found',
        });
      }

      // Get participant's court rep
      const participant = await prisma.user.findUnique({
        where: { id: participantId },
        select: { courtRepId: true },
      });

      if (!participant?.courtRepId) {
        return res.status(400).json({
          success: false,
          error: 'No Court Representative assigned',
        });
      }

      // A participant can only be in one meeting at a time. The guard used to
      // scope to this externalMeetingId, which failed in practice: a single
      // Zoom room legitimately appears as many directory rows, one per
      // scheduled slot - "AA The Way Out" has 22 rows for one room - so
      // joining a different row created a second IN_PROGRESS record. The
      // first external tester produced three.
      const existingAttendance = await prisma.attendanceRecord.findFirst({
        where: { participantId, status: 'IN_PROGRESS' },
        include: { externalMeeting: { select: { name: true } } },
        orderBy: { joinTime: 'desc' },
      });

      if (existingAttendance) {
        // Name the meeting and offer the way out, rather than a bare refusal.
        // Without this the participant is simply stuck - which is exactly
        // what happened on 2026-12-16.
        return res.status(400).json({
          success: false,
          error: 'You are already in a meeting',
          details: {
            attendanceId: existingAttendance.id,
            meetingName: existingAttendance.externalMeeting?.name || existingAttendance.meetingName,
            joinedAt: existingAttendance.joinTime,
            message:
              'Finish or cancel that meeting before joining another. If the host never started it, cancel it.',
            cancelUrl: `/api/participant/attendance/${existingAttendance.id}/cancel`,
          },
        });
      }

      // Create attendance record
      const attendance = await prisma.attendanceRecord.create({
        data: {
          participantId,
          courtRepId: participant.courtRepId,
          externalMeetingId: meetingId,
          meetingName: meeting.name,
          meetingProgram: meeting.program,
          meetingDate: new Date(),
          joinTime: new Date(),
          status: 'IN_PROGRESS',
        },
      });

      logger.info(`Participant ${participantId} joined meeting ${meetingId}`);

      res.status(201).json({
        success: true,
        message: 'Attendance tracking started',
        data: {
          attendanceId: attendance.id,
          meetingName: meeting.name,
          joinTime: attendance.joinTime,
          trackingActive: true,
          meetingUrl: meeting.zoomUrl,
        },
      });
    } catch (error: any) {
      logger.error('Join meeting error:', error);
      res.status(500).json({
        success: false,
        error: 'Internal server error',
      });
    }
  }
);

/**
 * POST /api/participant/leave-meeting
 * Leave a meeting and complete attendance record
 */
router.post(
  '/leave-meeting',
  [
    body('attendanceId').isString(),
    // Optional self-report. Length-capped rather than required: a participant
    // who skips these still gets a court card, by design.
    body('meetingTopic').optional({ nullable: true }).isString().trim().isLength({ max: 500 }),
    body('participantReflection').optional({ nullable: true }).isString().trim().isLength({ max: 2000 }),
  ],
  async (req: Request, res: Response) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({
          success: false,
          error: 'Validation failed',
          details: errors.array(),
        });
      }

      const participantId = req.user!.id;
      const { attendanceId, meetingTopic, participantReflection } = req.body;

      // Get attendance record
      const attendance = await prisma.attendanceRecord.findFirst({
        where: {
          id: attendanceId,
          participantId,
          status: 'IN_PROGRESS',
        },
        include: {
          externalMeeting: true,
        },
      });

      if (!attendance) {
        return res.status(404).json({
          success: false,
          error: 'Attendance record not found or already completed',
        });
      }

      const leaveTime = new Date();
      const joinTime = attendance.joinTime;

      // Record final leave event
      await recordLeaveEvent(attendanceId, 'Final leave');

      // Calculate durations using activity timeline
      // Timeline is stored as { events: [...] } - extract the events array
      const rawTimeline = attendance.activityTimeline as any;
      const activityTimeline: ActivityEvent[] = (() => {
        if (!rawTimeline) return [];
        if (Array.isArray(rawTimeline)) return rawTimeline;
        if (rawTimeline.events && Array.isArray(rawTimeline.events)) return rawTimeline.events;
        return [];
      })();
      
      const durationCalc = calculateActiveDuration(
        joinTime,
        leaveTime,
        activityTimeline
      );

      // Calculate attendance percentage
      const expectedDuration = attendance.externalMeeting?.durationMinutes || 60;
      const attendancePercent = Math.min(
        (durationCalc.activeDurationMin / expectedDuration) * 100,
        100
      );

      // Calculate engagement metrics
      const engagementMetrics = calculateEngagementMetrics(
        activityTimeline,
        durationCalc.totalDurationMin
      );

      // Update attendance record
      const updated = await prisma.attendanceRecord.update({
        where: { id: attendanceId },
        data: {
          leaveTime,
          totalDurationMin: durationCalc.totalDurationMin,
          activeDurationMin: durationCalc.activeDurationMin,
          idleDurationMin: durationCalc.idleDurationMin,
          attendancePercent,
          status: 'COMPLETED',
          // Derive rather than assume browser-only: if Zoom webhooks also
          // fired for this meeting, the record deserves BOTH.
          verificationMethod: deriveVerificationMethod(activityTimeline) || 'SCREEN_ACTIVITY',
          // Optional self-report; omit the field entirely when not supplied so
          // a blank submission cannot wipe an earlier value.
          ...(meetingTopic ? { meetingTopic } : {}),
          ...(participantReflection ? { participantReflection } : {}),
        },
      });

      // Generate Court Card automatically
      let courtCard = null;
      try {
        courtCard = await generateCourtCard(attendanceId);
        logger.info(`Court Card generated: ${courtCard.cardNumber} for participant ${participantId}`);
      } catch (error: any) {
        logger.error(`Failed to generate Court Card: ${error.message}`);
        // Don't fail the request, just log the error
      }

      // Queue daily digest for Court Rep
      if ((req.user as any)?.courtRepId && courtCard) {
        try {
          await queueDailyDigest((req.user as any).courtRepId, [attendanceId]);
          logger.info(`Queued daily digest for Court Rep ${(req.user as any).courtRepId}`);
        } catch (error: any) {
          logger.error(`Failed to queue daily digest: ${error.message}`);
        }
      }

      // Send attendance confirmation to participant
      if (courtCard) {
        try {
          await sendAttendanceConfirmation(
            req.user!.email,
            attendance.meetingName,
            durationCalc.totalDurationMin,
            Number(attendancePercent),
            courtCard.cardNumber
          );
          logger.info(`Attendance confirmation sent to ${req.user!.email}`);
        } catch (error: any) {
          logger.error(`Failed to send confirmation: ${error.message}`);
        }
      }

      logger.info(`Participant ${participantId} left meeting, duration: ${durationCalc.totalDurationMin}min`);

      res.json({
        success: true,
        message: 'Meeting attendance recorded successfully',
        data: {
          attendanceId: updated.id,
          duration: durationCalc.totalDurationMin,
          attendancePercentage: attendancePercent,
          courtCardGenerated: !!courtCard,
          courtCardId: courtCard?.id,
          courtCardNumber: courtCard?.cardNumber,
          sentToCourtRep: true,
        },
      });
    } catch (error: any) {
      logger.error('Leave meeting error:', error);
      res.status(500).json({
        success: false,
        error: 'Internal server error',
      });
    }
  }
);

/**
 * GET /api/participant/requirements
 * Get participant's meeting requirements
 */
router.get('/requirements', async (req: Request, res: Response) => {
  try {
    const participantId = req.user!.id;

    const requirement = await prisma.meetingRequirement.findFirst({
      where: {
        participantId,
        isActive: true,
      },
    });

    if (!requirement) {
      return res.json({
        success: true,
        data: null,
      });
    }

    res.json({
      success: true,
      data: {
        meetingsPerWeek: requirement.meetingsPerWeek,
        meetingsPerMonth: requirement.meetingsPerMonth,
        requiredPrograms: requirement.requiredPrograms,
        minimumDurationMinutes: requirement.minimumDurationMinutes,
        minimumAttendancePercent: requirement.minimumAttendancePercent,
      },
    });
  } catch (error: any) {
    logger.error('Get requirements error:', error);
    res.status(500).json({
      success: false,
      error: 'Internal server error',
    });
  }
});

// ============================================
// ACTIVITY TRACKING
// ============================================

/**
 * POST /api/participant/track-activity
 * Record activity event (mouse, keyboard, etc.)
 */
router.post(
  '/track-activity',
  [
    body('attendanceId').isString(),
    body('eventType').isIn(['MOUSE_MOVE', 'KEYBOARD', 'SCROLL', 'CLICK', 'IDLE', 'ACTIVE']),
    body('metadata').optional().isObject(),
  ],
  async (req: Request, res: Response) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({
          success: false,
          error: 'Validation failed',
          details: errors.array(),
        });
      }

      const participantId = req.user!.id;
      const { attendanceId, eventType, metadata } = req.body;

      // Verify attendance belongs to this participant
      // Allow tracking for IN_PROGRESS or recently COMPLETED (within 10 minutes) to catch late events
      const tenMinutesAgo = new Date(Date.now() - 10 * 60 * 1000);
      const attendance = await prisma.attendanceRecord.findFirst({
        where: {
          id: attendanceId,
          participantId,
          OR: [
            { status: 'IN_PROGRESS' },
            {
              status: 'COMPLETED',
              updatedAt: { gte: tenMinutesAgo }, // Recently completed - allow late events
            },
          ],
        },
      });

      if (!attendance) {
        logger.warn(`Track activity rejected: attendance ${attendanceId} not found or too old for participant ${participantId}`);
        return res.status(404).json({
          success: false,
          error: 'Attendance record not found, not in progress, or too old',
        });
      }

      // Add activity event with source tag for proper counting
      await addActivityEvent(attendanceId, {
        timestamp: new Date().toISOString(),
        type: eventType as any,
        metadata: {
          ...metadata,
          source: 'FRONTEND_MONITOR', // Tag for activity duration calculation
        },
      });
      
      logger.debug(`Activity event recorded: ${eventType} for attendance ${attendanceId}`);

      res.json({
        success: true,
        message: 'Activity recorded',
      });
    } catch (error: any) {
      logger.error('Track activity error:', error);
      res.status(500).json({
        success: false,
        error: 'Internal server error',
      });
    }
  }
);

/**
 * POST /api/participant/leave-meeting-temp
 * Record temporary leave (user can rejoin)
 */
router.post(
  '/leave-meeting-temp',
  [body('attendanceId').isString(), body('reason').optional().isString()],
  async (req: Request, res: Response) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({
          success: false,
          error: 'Validation failed',
          details: errors.array(),
        });
      }

      const participantId = req.user!.id;
      const { attendanceId, reason } = req.body;

      // Verify attendance belongs to this participant
      // Allow leave events for IN_PROGRESS or recently COMPLETED (within 10 minutes)
      const tenMinutesAgo = new Date(Date.now() - 10 * 60 * 1000);
      const attendance = await prisma.attendanceRecord.findFirst({
        where: {
          id: attendanceId,
          participantId,
          OR: [
            { status: 'IN_PROGRESS' },
            {
              status: 'COMPLETED',
              updatedAt: { gte: tenMinutesAgo },
            },
          ],
        },
      });

      if (!attendance) {
        return res.status(404).json({
          success: false,
          error: 'Attendance record not found, not in progress, or too old',
        });
      }

      // Record leave event
      const leaveEvent = await recordLeaveEvent(attendanceId, reason);

      res.json({
        success: true,
        message: 'Leave event recorded',
        data: leaveEvent,
      });
    } catch (error: any) {
      logger.error('Leave meeting temp error:', error);
      res.status(500).json({
        success: false,
        error: 'Internal server error',
      });
    }
  }
);

/**
 * POST /api/participant/rejoin-meeting
 * Record rejoin after temporary leave
 */
router.post(
  '/rejoin-meeting',
  [body('attendanceId').isString()],
  async (req: Request, res: Response) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({
          success: false,
          error: 'Validation failed',
          details: errors.array(),
        });
      }

      const participantId = req.user!.id;
      const { attendanceId } = req.body;

      // Verify attendance belongs to this participant
      // Allow rejoin events for IN_PROGRESS or recently COMPLETED (within 10 minutes)
      const tenMinutesAgo = new Date(Date.now() - 10 * 60 * 1000);
      const attendance = await prisma.attendanceRecord.findFirst({
        where: {
          id: attendanceId,
          participantId,
          OR: [
            { status: 'IN_PROGRESS' },
            {
              status: 'COMPLETED',
              updatedAt: { gte: tenMinutesAgo },
            },
          ],
        },
      });

      if (!attendance) {
        return res.status(404).json({
          success: false,
          error: 'Attendance record not found, not in progress, or too old',
        });
      }

      // Record rejoin event
      const rejoinEvent = await recordRejoinEvent(attendanceId);

      res.json({
        success: true,
        message: 'Rejoin event recorded',
        data: rejoinEvent,
      });
    } catch (error: any) {
      logger.error('Rejoin meeting error:', error);
      res.status(500).json({
        success: false,
        error: 'Internal server error',
      });
    }
  }
);

// ============================================
// COURT CARDS
// ============================================

/**
 * GET /api/participant/court-card/:attendanceId
 * Get Court Card for a specific attendance record
 */
router.get('/court-card/:attendanceId', async (req: Request, res: Response) => {
  try {
    const participantId = req.user!.id;
    const { attendanceId } = req.params;

    // Verify attendance belongs to this participant
    const attendance = await prisma.attendanceRecord.findFirst({
      where: {
        id: attendanceId,
        participantId,
      },
    });

    if (!attendance) {
      return res.status(404).json({
        success: false,
        error: 'Attendance record not found',
      });
    }

    // Get Court Card
    const courtCard = await getCourtCard(attendanceId);

    if (!courtCard) {
      return res.status(404).json({
        success: false,
        error: 'Court Card not found',
      });
    }

    res.json({
      success: true,
      data: {
        courtCard,
      },
    });
  } catch (error: any) {
    logger.error('Get court card error:', error);
    res.status(500).json({
      success: false,
      error: 'Internal server error',
    });
  }
});

/**
 * POST /api/participant/attendance/:attendanceId/self-report
 *
 * Record the participant's own account of a meeting: the topic or speaker, and
 * what they took from it. Optional and display-only - this NEVER feeds
 * compliance scoring, validation, or fraud rules, because it is unverifiable
 * free text.
 *
 * Addresses the "radio on" problem: someone who leaves Zoom running in the
 * background cannot say what the topic was. The value is behavioural rather
 * than evidentiary - it makes passive non-attendance effortful, and gives a
 * court representative something concrete to follow up on.
 *
 * Applies AFTER finalization rather than at leave time: attendance records are
 * completed by Zoom webhooks, not by a user action, so there is no "I am
 * leaving" moment in the UI to attach this to.
 */
router.post(
  '/attendance/:attendanceId/self-report',
  [
    body('meetingTopic').optional({ nullable: true }).isString().trim().isLength({ max: 500 }),
    body('participantReflection').optional({ nullable: true }).isString().trim().isLength({ max: 2000 }),
  ],
  async (req: Request, res: Response) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({
          success: false,
          error: 'Validation failed',
          details: errors.array(),
        });
      }

      const participantId = req.user!.id;
      const { attendanceId } = req.params;
      const { meetingTopic, participantReflection } = req.body;

      if (!meetingTopic && !participantReflection) {
        return res.status(400).json({
          success: false,
          error: 'Provide a topic/speaker or a takeaway',
        });
      }

      // Scope to this participant's own records so one participant cannot
      // annotate another's attendance.
      const attendance = await prisma.attendanceRecord.findFirst({
        where: { id: attendanceId, participantId },
        select: { id: true },
      });

      if (!attendance) {
        return res.status(404).json({
          success: false,
          error: 'Attendance record not found',
        });
      }

      const updated = await prisma.attendanceRecord.update({
        where: { id: attendanceId },
        data: {
          ...(meetingTopic ? { meetingTopic } : {}),
          ...(participantReflection ? { participantReflection } : {}),
        },
        select: { id: true, meetingTopic: true, participantReflection: true },
      });

      logger.info(`Self-report recorded for attendance ${attendanceId}`);

      res.json({ success: true, data: updated });
    } catch (error: any) {
      logger.error('Self-report error:', error);
      res.status(500).json({
        success: false,
        error: 'Internal server error',
      });
    }
  }
);

/**
 * POST /api/participant/attendance/:attendanceId/cancel
 *
 * Abandon a join without recording attendance. The usual case is that the
 * host never started the meeting.
 *
 * Marks the record CANCELLED rather than COMPLETED: no attendance occurred,
 * so claiming otherwise would put a 0% court card on the participant's
 * history for a meeting that never happened. Cancelled records generate no
 * court card and do not count against compliance.
 *
 * Only IN_PROGRESS records can be cancelled - a completed meeting cannot be
 * retroactively withdrawn.
 */
router.post('/attendance/:attendanceId/cancel', async (req: Request, res: Response) => {
  try {
    const participantId = req.user!.id;
    const { attendanceId } = req.params;

    const attendance = await prisma.attendanceRecord.findFirst({
      where: { id: attendanceId, participantId },
      select: { id: true, status: true, meetingName: true },
    });

    if (!attendance) {
      return res.status(404).json({ success: false, error: 'Attendance record not found' });
    }

    if (attendance.status !== 'IN_PROGRESS') {
      return res.status(400).json({
        success: false,
        error: `Cannot cancel a meeting that is already ${attendance.status.toLowerCase()}`,
      });
    }

    const updated = await prisma.attendanceRecord.update({
      where: { id: attendanceId },
      data: {
        status: 'CANCELLED',
        leaveTime: new Date(),
        totalDurationMin: 0,
        activeDurationMin: 0,
        idleDurationMin: 0,
        attendancePercent: 0,
      },
      select: { id: true, status: true, meetingName: true },
    });

    logger.info(`Attendance cancelled by participant: ${attendanceId} (${attendance.meetingName})`);
    res.json({
      success: true,
      message: 'Meeting cancelled. You can now join another meeting.',
      data: updated,
    });
  } catch (error: any) {
    logger.error('Cancel attendance error:', error);
    res.status(500).json({ success: false, error: 'Internal server error' });
  }
});

/**
 * POST /api/participant/attendance/:attendanceId/camera-probe
 *
 * Record whether the browser could open the camera during a meeting.
 *
 * This answers the question blocking continuous video verification: can a
 * browser read the camera while Zoom holds it? If yes, continuous
 * photographic capture works for externally hosted meetings with no Zoom
 * dependency. If no, it requires the Meeting SDK and per-participant OAuth.
 *
 * Stores only the OUTCOME - never an image, and nothing identifying beyond
 * the attendance record it belongs to. Deliberately not gated on webcam
 * consent, because no image is produced.
 */
router.post(
  '/attendance/:attendanceId/camera-probe',
  [
    body('availability').isIn(['AVAILABLE', 'IN_USE', 'DENIED', 'NO_CAMERA', 'UNSUPPORTED', 'ERROR']),
    body('detail').optional({ nullable: true }).isString().isLength({ max: 200 }),
    body('platform').optional({ nullable: true }).isString().isLength({ max: 200 }),
  ],
  async (req: Request, res: Response) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({ success: false, error: 'Validation failed' });
      }

      const participantId = req.user!.id;
      const { attendanceId } = req.params;
      const { availability, detail, platform } = req.body;

      const attendance = await prisma.attendanceRecord.findFirst({
        where: { id: attendanceId, participantId },
        select: { id: true, metadata: true },
      });
      if (!attendance) {
        return res.status(404).json({ success: false, error: 'Attendance record not found' });
      }

      // Keep every probe for this record: a camera that is free before the
      // meeting and busy during it is itself the finding.
      const md = (attendance.metadata as any) || {};
      const probes = Array.isArray(md.cameraProbes) ? md.cameraProbes : [];
      probes.push({ availability, detail: detail || null, platform: platform || null, at: new Date().toISOString() });

      await prisma.attendanceRecord.update({
        where: { id: attendanceId },
        data: { metadata: { ...md, cameraProbes: probes.slice(-10) } },
      });

      logger.info(`📷 Camera probe for ${attendanceId}: ${availability}${detail ? ' (' + detail + ')' : ''}`);
      res.json({ success: true });
    } catch (error: any) {
      logger.error('Camera probe error:', error);
      res.status(500).json({ success: false, error: 'Internal server error' });
    }
  }
);

/**
 * POST /api/participant/attendance/:attendanceId/webcam-consent
 *
 * Record whether the participant consents to webcam verification for this
 * meeting. Declining is a first-class outcome, not a failure: these
 * participants are under court compulsion, and consent that cannot be
 * refused is not consent. A declined record simply carries no photographs
 * and says so on the court card.
 */
router.post(
  '/attendance/:attendanceId/webcam-consent',
  [body('granted').isBoolean()],
  async (req: Request, res: Response) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({ success: false, error: 'Validation failed', details: errors.array() });
      }

      const participantId = req.user!.id;
      const { attendanceId } = req.params;
      const { granted } = req.body;

      const attendance = await prisma.attendanceRecord.findFirst({
        where: { id: attendanceId, participantId },
        select: { id: true },
      });
      if (!attendance) {
        return res.status(404).json({ success: false, error: 'Attendance record not found' });
      }

      const updated = await prisma.attendanceRecord.update({
        where: { id: attendanceId },
        data: granted
          ? { webcamConsentAt: new Date(), webcamConsentDeclined: false }
          : { webcamConsentAt: null, webcamConsentDeclined: true },
        select: { id: true, webcamConsentAt: true, webcamConsentDeclined: true },
      });

      logger.info(`Webcam consent ${granted ? 'granted' : 'declined'} for attendance ${attendanceId}`);
      res.json({ success: true, data: updated });
    } catch (error: any) {
      logger.error('Webcam consent error:', error);
      res.status(500).json({ success: false, error: 'Internal server error' });
    }
  }
);

/**
 * POST /api/participant/attendance/:attendanceId/snapshot
 *
 * Store a webcam snapshot. Captured at the start and end of a meeting -
 * "bookend" verification - because Zoom holds the camera exclusively while a
 * meeting is running, so continuous capture is not possible without the
 * Meeting SDK.
 *
 * IMPORTANT, and it must be described this way everywhere it surfaces:
 * bookend snapshots evidence presence at the START and END of a meeting.
 * They do NOT prove continuous attendance. Someone could leave in between.
 *
 * Images are stored, not just hashed. A hash of an image nobody kept proves
 * only that some image once existed unaltered, which is not evidence a court
 * can weigh. The hash accompanies the image for integrity.
 */
router.post(
  '/attendance/:attendanceId/snapshot',
  [
    body('photoData').isString().isLength({ min: 100 }),
    body('position').isIn(['START', 'END']),
    body('faceDetected').optional().isBoolean(),
    body('metadata').optional().isObject(),
  ],
  async (req: Request, res: Response) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({ success: false, error: 'Validation failed', details: errors.array() });
      }

      const participantId = req.user!.id;
      const { attendanceId } = req.params;
      const { photoData, position, faceDetected, metadata } = req.body;

      const attendance = await prisma.attendanceRecord.findFirst({
        where: { id: attendanceId, participantId },
        select: { id: true, joinTime: true, webcamConsentAt: true },
      });
      if (!attendance) {
        return res.status(404).json({ success: false, error: 'Attendance record not found' });
      }

      // Refuse without recorded consent. Capturing a face because a client
      // asked nicely is not acceptable for this data.
      if (!attendance.webcamConsentAt) {
        return res.status(403).json({
          success: false,
          error: 'Webcam consent has not been granted for this attendance record',
        });
      }

      const minuteIntoMeeting = Math.max(
        0,
        Math.floor((Date.now() - attendance.joinTime.getTime()) / 60000)
      );

      // Hash the image as submitted, before any storage decision, so the
      // integrity claim is over what the participant's camera produced.
      const photoHash = hashImageData(photoData);

      // Create first to obtain an id for the storage key, then move the image
      // out of Postgres if object storage is configured.
      const snapshot = await prisma.webcamSnapshot.create({
        data: {
          attendanceRecordId: attendanceId,
          participantId,
          photoUrl: '',
          photoHash,
          capturedAt: new Date(),
          minuteIntoMeeting,
          faceDetected: Boolean(faceDetected),
          metadata: { ...(metadata || {}), position },
        },
        select: { id: true },
      });

      const { photoUrl, backend } = await storeSnapshotImage(
        attendanceId,
        snapshot.id,
        photoData
      );

      const stored = await prisma.webcamSnapshot.update({
        where: { id: snapshot.id },
        data: { photoUrl, photoStorage: backend },
        select: {
          id: true,
          photoHash: true,
          capturedAt: true,
          minuteIntoMeeting: true,
          faceDetected: true,
          photoStorage: true,
        },
      });

      // Keep the denormalised counter on the attendance record in step.
      await prisma.attendanceRecord.update({
        where: { id: attendanceId },
        data: { webcamSnapshotCount: { increment: 1 } },
      });

      logger.info(
        `Webcam snapshot stored (${position}, ${backend}) for attendance ${attendanceId}`
      );
      res.status(201).json({ success: true, data: stored });
    } catch (error: any) {
      logger.error('Webcam snapshot error:', error);
      res.status(500).json({ success: false, error: 'Internal server error' });
    }
  }
);

/**
 * GET /api/participant/attendance/:attendanceId
 * Get attendance record details for viewing court card
 */
router.get('/attendance/:attendanceId', async (req: Request, res: Response) => {
  try {
    const participantId = req.user!.id;
    const { attendanceId } = req.params;

    // Get attendance record with court card
    const attendance = await prisma.attendanceRecord.findFirst({
      where: {
        id: attendanceId,
        participantId,
      },
      include: {
        courtCard: true,
        participant: {
          select: {
            firstName: true,
            lastName: true,
            email: true,
          },
        },
      },
    });

    if (!attendance) {
      return res.status(404).json({
        success: false,
        error: 'Attendance record not found',
      });
    }

    res.json({
      success: true,
      data: attendance,
    });
  } catch (error: any) {
    logger.error('Get attendance error:', error);
    res.status(500).json({
      success: false,
      error: 'Internal server error',
    });
  }
});

/**
 * GET /api/participant/court-card-pdf/:attendanceId
 * Download Court Card PDF for a specific attendance record
 */
router.get('/court-card-pdf/:attendanceId', async (req: Request, res: Response) => {
  try {
    const participantId = req.user!.id;
    const { attendanceId } = req.params;

    logger.info(`PDF download requested for attendance ${attendanceId} by participant ${participantId}`);

    // Verify attendance belongs to this participant
    const attendance = await prisma.attendanceRecord.findFirst({
      where: {
        id: attendanceId,
        participantId,
      },
      include: {
        courtCard: true,
        // Needed for the meeting's timezone, so times on the court card can
        // be shown in the zone the meeting is actually scheduled in rather
        // than the server's.
        externalMeeting: { select: { timezone: true } },
        participant: {
          include: {
            courtRep: {
              select: {
                firstName: true,
                lastName: true,
                email: true,
              },
            },
          },
        },
      },
    });

    if (!attendance) {
      logger.warn(`Attendance record not found: ${attendanceId} for participant ${participantId}`);
      return res.status(404).json({
        success: false,
        error: 'Attendance record not found',
      });
    }

    if (!attendance.courtCard) {
      logger.warn(`Court Card not yet generated for attendance: ${attendanceId}`);
      return res.status(404).json({
        success: false,
        error: 'Court Card not yet generated',
      });
    }

    logger.info(`Generating PDF for court card: ${attendance.courtCard.cardNumber}`);

    // Render all times in the meeting's own timezone, named explicitly.
    // Falls back to UTC rather than the server's zone, which is what
    // produced unlabelled, misleading times on every card until now.
    const meetingZone = attendance.externalMeeting?.timezone || 'UTC';

    // Generate PDF with court card data
    const PDFDocument = require('pdfkit');
    const doc = new PDFDocument({ margin: 50 });

    // Set response headers
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="CourtCard_${attendance.courtCard.cardNumber}.pdf"`);

    // Pipe PDF to response
    doc.pipe(res);
    
    // Handle PDF generation errors
    doc.on('error', (err: any) => {
      logger.error('PDF generation error:', err);
    });

    // Add content
    doc.fontSize(20).text('ProofMeet Court Card', { align: 'center' });
    doc.moveDown();

    // Card information
    doc.fontSize(14).text(`Card Number: ${attendance.courtCard.cardNumber}`, { bold: true });
    doc.fontSize(12).text(`Participant: ${attendance.courtCard.participantName}`);
    doc.text(`Case Number: ${attendance.courtCard.caseNumber}`);
    doc.text(`Court Rep: ${attendance.courtCard.courtRepName}`);
    doc.moveDown();

    // Meeting information
    doc.fontSize(14).text('Meeting Details', { underline: true });
    doc.fontSize(12).text(`Meeting: ${attendance.courtCard.meetingName}`);
    doc.text(`Program: ${attendance.courtCard.meetingProgram}`);
    doc.text(`Date: ${formatCourtDateTime(attendance.courtCard.meetingDate, meetingZone, { dateOnly: true })}`);
    doc.text(`Scheduled Duration: ${attendance.courtCard.meetingDurationMin} minutes`);
    doc.moveDown();

    // Attendance metrics
    doc.fontSize(14).text('Attendance Metrics', { underline: true });
    doc.fontSize(12).text(`Time Joined: ${formatCourtDateTime(attendance.courtCard.joinTime, meetingZone, { timeOnly: true })}`);
    doc.text(`Time Left: ${formatCourtDateTime(attendance.courtCard.leaveTime, meetingZone, { timeOnly: true })}`);
    doc.text(`Total Duration: ${attendance.courtCard.totalDurationMin} minutes`);
    doc.text(`Attendance: ${attendance.courtCard.attendancePercent.toFixed(1)}%`);
    doc.moveDown();

    // Validation status
    doc.fontSize(14).text('Validation Status', { underline: true });
    const status = attendance.courtCard.validationStatus === 'PASSED' ? 'COMPLIANT' : 'NON-COMPLIANT';
    doc.fontSize(12).text(`Status: ${status}`, { 
      bold: true,
      color: attendance.courtCard.validationStatus === 'PASSED' ? 'green' : 'red',
    });
    doc.text(`Confidence Level: ${attendance.courtCard.confidenceLevel}`);
    doc.text(`Verification Method: ${attendance.courtCard.verificationMethod}`);
    doc.moveDown();

    // QR Code and verification
    doc.fontSize(10).text('Verification URL:', { continued: false });
    doc.text(attendance.courtCard.verificationUrl, { link: attendance.courtCard.verificationUrl });
    doc.moveDown();

    doc.fontSize(8).text(
      `Generated: ${formatCourtDateTime(attendance.courtCard.generatedAt, meetingZone)}`,
      { align: 'center' }
    );

    // Finalize PDF
    doc.end();

    logger.info(`Court Card PDF generated for participant ${participantId}, attendance ${attendanceId}`);
  } catch (error: any) {
    logger.error('Generate court card PDF error:', error);
    res.status(500).json({
      success: false,
      error: 'Internal server error',
    });
  }
});

export { router as participantRoutes };

