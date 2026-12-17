/// <reference path="../types/express.d.ts" />

import { Router, Request, Response } from 'express';
import { body, validationResult } from 'express-validator';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import crypto from 'crypto';
import { prisma } from '../index';
import { logger } from '../utils/logger';
import { sendVerificationEmail, sendPasswordResetEmail } from '../services/emailService';

const router = Router();

// ============================================
// HELPER FUNCTIONS
// ============================================

/**
 * Generate JWT token
 */
function generateToken(userId: string, userType: string): string {
  const secret: string = process.env['JWT_SECRET'];
  if (!secret) {
    logger.error('CRITICAL: JWT_SECRET environment variable is not set');
    throw new Error('Server configuration error - JWT_SECRET is required');
  }
  return jwt.sign(
    { userId, userType },
    secret,
    { expiresIn: '7d' }
  );
}

/**
 * Generate email verification token
 */
function generateVerificationToken(): string {
  return crypto.randomBytes(32).toString('hex');
}

/**
 * Check if email domain is approved for Court Reps
 */
async function isApprovedCourtDomain(email: string): Promise<boolean> {
  // Temporarily bypass domain check for testing
  // TODO: Re-enable domain verification in production
  return true;
  
  /*
  const domain = email.split('@')[1];
  
  const approvedDomain = await prisma.approvedCourtDomain.findFirst({
    where: {
      domain,
      isActive: true,
    },
  });
  
  return !!approvedDomain;
  */
}

// Email service imported from services/emailService.ts

// ============================================
// COURT REPRESENTATIVE REGISTRATION
// ============================================

router.post(
  '/register/court-rep',
  [
    body('email').isEmail().normalizeEmail(),
    body('password').isLength({ min: 8 }),
    body('firstName').trim().notEmpty(),
    body('lastName').trim().notEmpty(),
    body('courtName').optional().trim(),
    body('badgeNumber').optional().trim(),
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

      const { email, password, firstName, lastName, courtName, badgeNumber } = req.body;

      // Check if email domain is approved
      const isApproved = await isApprovedCourtDomain(email);
      if (!isApproved) {
        const domain = email.split('@')[1];
        return res.status(400).json({
          success: false,
          error: 'Email domain not approved for Court Representatives',
          details: {
            domain,
            message: 'Please use your official court or probation email address',
          },
        });
      }

      // Check if user already exists
      const existingUser = await prisma.user.findUnique({
        where: { email },
      });

      if (existingUser) {
        return res.status(409).json({
          success: false,
          error: 'Email already registered',
        });
      }

      // Hash password
      const passwordHash = await bcrypt.hash(password, parseInt(process.env.BCRYPT_ROUNDS || '12'));

      // Generate verification token
      const verificationToken = generateVerificationToken();
      const verificationTokenExpiry = new Date(Date.now() + 24 * 60 * 60 * 1000); // 24 hours

      // Create user
      const user = await prisma.user.create({
        data: {
          email,
          passwordHash,
          userType: 'COURT_REP',
          firstName,
          lastName,
          courtDomain: email.split('@')[1],
          courtName,
          badgeNumber,
          verificationToken,
          verificationTokenExpiry,
          isEmailVerified: true, // Auto-verify for testing
          isActive: true,
        },
      });

      // Send verification email (skip for testing)
      // TODO: Re-enable email verification in production
      /*
      if (process.env.BYPASS_EMAIL_VERIFICATION !== 'true') {
        await sendVerificationEmail(email, verificationToken);
      }
      */

      logger.info(`Court Rep registered: ${email}`);

      res.status(201).json({
        success: true,
        message: 'Court Representative registered successfully',
        data: {
          userId: user.id,
          email: user.email,
          userType: user.userType,
          verificationEmailSent: false,
        },
      });
    } catch (error: any) {
      logger.error('Court Rep registration error:', error);
      logger.error('Error stack:', error.stack);
      res.status(500).json({
        success: false,
        error: 'Internal server error',
        details: process.env.NODE_ENV === 'development' ? error.message : undefined,
      });
    }
  }
);

// ============================================
// PARTICIPANT REGISTRATION
// ============================================

router.post(
  '/register/participant',
  [
    body('email').isEmail().normalizeEmail(),
    body('password').isLength({ min: 8 }),
    body('firstName').trim().notEmpty(),
    body('lastName').trim().notEmpty(),
    body('caseNumber').trim().notEmpty(),
    body('courtRepEmail').isEmail().normalizeEmail(),
    body('phoneNumber').optional().trim(),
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

      const { email, password, firstName, lastName, caseNumber, courtRepEmail, phoneNumber } = req.body;

      // Check if participant email already exists
      const existingUser = await prisma.user.findUnique({
        where: { email },
      });

      if (existingUser) {
        return res.status(409).json({
          success: false,
          error: 'Email already registered',
        });
      }

      // Find Court Representative by email
      const courtRep = await prisma.user.findFirst({
        where: {
          email: courtRepEmail,
          userType: 'COURT_REP',
        },
      });

      if (!courtRep) {
        return res.status(404).json({
          success: false,
          error: 'Court Representative not found',
          details: {
            courtRepEmail,
            message: 'Please verify the Court Representative email address',
          },
        });
      }

      // Hash password
      const passwordHash = await bcrypt.hash(password, parseInt(process.env.BCRYPT_ROUNDS || '12'));

      // Generate verification token
      const verificationToken = generateVerificationToken();
      const verificationTokenExpiry = new Date(Date.now() + 24 * 60 * 60 * 1000); // 24 hours

      // Create participant
      const participant = await prisma.user.create({
        data: {
          email,
          passwordHash,
          userType: 'PARTICIPANT',
          firstName,
          lastName,
          caseNumber,
          courtRepId: courtRep.id,
          phoneNumber,
          isHost: false, // Always false - host is assigned within Zoom meeting
          verificationToken,
          verificationTokenExpiry,
          isEmailVerified: true, // Auto-verify for testing
          isActive: true,
        },
      });

      // Automatically create default meeting requirement for the participant
      try {
        await prisma.meetingRequirement.create({
          data: {
            participantId: participant.id,
            courtRepId: courtRep.id,
            createdById: courtRep.id,
            meetingsPerWeek: 1, // Default: 1 meeting per week
            meetingsPerMonth: 4,
            requiredPrograms: ['TEST', 'AA'], // Allow test meetings and AA
            minimumDurationMinutes: 5, // Minimum 5 minutes
            minimumAttendancePercent: 80, // 80% attendance required
            isActive: true,
          },
        });
        logger.info(`Default meeting requirement created for participant: ${email}`);
      } catch (reqError: any) {
        logger.error('Failed to create default meeting requirement:', reqError);
        // Don't fail registration if requirement creation fails
      }

      // Send verification email
      if (process.env.BYPASS_EMAIL_VERIFICATION !== 'true') {
        await sendVerificationEmail(email, verificationToken);
      }

      logger.info(`Participant registered: ${email}, Court Rep: ${courtRepEmail}`);

      res.status(201).json({
        success: true,
        message: process.env.BYPASS_EMAIL_VERIFICATION === 'true'
          ? 'Participant registered successfully'
          : 'Participant registered successfully. Please verify your email.',
        data: {
          userId: participant.id,
          email: participant.email,
          userType: participant.userType,
          caseNumber: participant.caseNumber,
          courtRepId: courtRep.id,
          courtRepName: `${courtRep.firstName} ${courtRep.lastName}`,
          verificationEmailSent: process.env.BYPASS_EMAIL_VERIFICATION !== 'true',
        },
      });
    } catch (error: any) {
      logger.error('Participant registration error:', error);
      res.status(500).json({
        success: false,
        error: 'Internal server error',
      });
    }
  }
);

// ============================================
// EMAIL VERIFICATION
// ============================================

router.get('/verify-email/:token', async (req: Request, res: Response) => {
  try {
    const { token } = req.params;

    const user = await prisma.user.findFirst({
      where: {
        verificationToken: token,
        verificationTokenExpiry: {
          gte: new Date(),
        },
      },
    });

    if (!user) {
      return res.status(400).json({
        success: false,
        error: 'Invalid or expired verification token',
      });
    }

    // Update user as verified
    await prisma.user.update({
      where: { id: user.id },
      data: {
        isEmailVerified: true,
        verificationToken: null,
        verificationTokenExpiry: null,
      },
    });

    logger.info(`Email verified: ${user.email}`);

    res.json({
      success: true,
      message: 'Email verified successfully. You can now log in.',
      data: {
        email: user.email,
        isEmailVerified: true,
      },
    });
  } catch (error: any) {
    logger.error('Email verification error:', error);
    res.status(500).json({
      success: false,
      error: 'Internal server error',
    });
  }
});

// ============================================
// LOGIN
// ============================================

router.post(
  '/login',
  [
    body('email').isEmail().normalizeEmail(),
    body('password').notEmpty(),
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

      const { email, password } = req.body;

      // Find user
      const user = await prisma.user.findUnique({
        where: { email },
        include: {
          courtRep: {
            select: {
              id: true,
              firstName: true,
              lastName: true,
              email: true,
            },
          },
        },
      });

      if (!user) {
        return res.status(401).json({
          success: false,
          error: 'Invalid credentials',
        });
      }

      // Email verification check (disabled for testing)
      // TODO: Re-enable in production
      /*
      if (!user.isEmailVerified) {
        return res.status(403).json({
          success: false,
          error: 'Please verify your email before logging in',
        });
      }
      */

      // Check if account is active
      if (!user.isActive) {
        return res.status(403).json({
          success: false,
          error: 'Account is inactive. Please contact support.',
        });
      }

      // Verify password
      const isPasswordValid = await bcrypt.compare(password, user.passwordHash);
      if (!isPasswordValid) {
        return res.status(401).json({
          success: false,
          error: 'Invalid credentials',
        });
      }

      // Update last login
      await prisma.user.update({
        where: { id: user.id },
        data: { lastLogin: new Date() },
      });

      // Generate token
      const token = generateToken(user.id, user.userType);

      logger.info(`User logged in: ${email} (${user.userType})`);

      res.json({
        success: true,
        message: 'Login successful',
        data: {
          token,
          user: {
            id: user.id,
            email: user.email,
            firstName: user.firstName,
            lastName: user.lastName,
            userType: user.userType,
            ...(user.userType === 'PARTICIPANT' && {
              caseNumber: user.caseNumber,
              courtRepId: user.courtRepId,
              courtRep: user.courtRep,
            }),
            ...(user.userType === 'COURT_REP' && {
              courtName: user.courtName,
              badgeNumber: user.badgeNumber,
            }),
          },
        },
      });
    } catch (error: any) {
      logger.error('Login error:', error);
      res.status(500).json({
        success: false,
        error: 'Internal server error',
      });
    }
  }
);

// ============================================
// GET CURRENT USER
// ============================================

// ============================================
// PASSWORD RESET
// ============================================

/**
 * POST /api/auth/forgot-password
 *
 * Always responds success, whether or not the address exists. Confirming
 * which emails have accounts would let anyone enumerate participants of
 * court-ordered recovery meetings, which is a disclosure worth avoiding
 * regardless of the convenience cost.
 */
router.post(
  '/forgot-password',
  [body('email').isEmail().normalizeEmail()],
  async (req: Request, res: Response) => {
    const genericResponse = {
      success: true,
      message:
        'If an account exists for that email, a reset link has been sent. ' +
        'Check your inbox, including spam.',
    };

    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        // Even a malformed address gets the generic answer.
        return res.json(genericResponse);
      }

      const { email } = req.body;
      const user = await prisma.user.findUnique({ where: { email } });

      if (!user || !user.isActive) {
        logger.info(`Password reset requested for unknown/inactive address: ${email}`);
        return res.json(genericResponse);
      }

      const resetToken = crypto.randomBytes(32).toString('hex');
      const resetTokenExpiry = new Date(Date.now() + 60 * 60 * 1000); // 1 hour

      await prisma.user.update({
        where: { id: user.id },
        data: { resetToken, resetTokenExpiry },
      });

      const sent = await sendPasswordResetEmail(user.email, resetToken);
      logger.info(`Password reset email ${sent ? 'sent' : 'FAILED'} for ${user.email}`);

      res.json(genericResponse);
    } catch (error: any) {
      logger.error('Forgot password error:', error);
      // Still generic - an error here must not reveal whether the account exists.
      res.json(genericResponse);
    }
  }
);

/**
 * POST /api/auth/reset-password
 *
 * Consumes a reset token and sets a new password. The token is cleared on
 * use, so a link cannot be replayed if it is later found in an inbox.
 */
router.post(
  '/reset-password',
  [body('token').isString().isLength({ min: 32 }), body('password').isLength({ min: 8 })],
  async (req: Request, res: Response) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({
          success: false,
          error: 'Password must be at least 8 characters',
          details: errors.array(),
        });
      }

      const { token, password } = req.body;

      const user = await prisma.user.findFirst({
        where: { resetToken: token, resetTokenExpiry: { gt: new Date() } },
      });

      if (!user) {
        return res.status(400).json({
          success: false,
          error: 'This reset link is invalid or has expired. Please request a new one.',
        });
      }

      const passwordHash = await bcrypt.hash(password, parseInt(process.env.BCRYPT_ROUNDS || '12'));

      await prisma.user.update({
        where: { id: user.id },
        data: { passwordHash, resetToken: null, resetTokenExpiry: null },
      });

      logger.info(`Password reset completed for ${user.email}`);
      res.json({ success: true, message: 'Password updated. You can now sign in.' });
    } catch (error: any) {
      logger.error('Reset password error:', error);
      res.status(500).json({ success: false, error: 'Internal server error' });
    }
  }
);

router.get('/me', async (req: Request, res: Response) => {
  try {
    // Get token from header
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({
        success: false,
        error: 'No token provided',
      });
    }

    const token = authHeader.substring(7);

    // Verify token
    const decoded = jwt.verify(
      token,
      process.env.JWT_SECRET || 'dev-secret-change-in-production'
    ) as { userId: string; userType: string };

    // Get user
    const user = await prisma.user.findUnique({
      where: { id: decoded.userId },
      include: {
        courtRep: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            email: true,
          },
        },
      },
    });

    if (!user) {
      return res.status(404).json({
        success: false,
        error: 'User not found',
      });
    }

    res.json({
      success: true,
      data: {
        id: user.id,
        email: user.email,
        firstName: user.firstName,
        lastName: user.lastName,
        userType: user.userType,
        ...(user.userType === 'PARTICIPANT' && {
          caseNumber: user.caseNumber,
          courtRepId: user.courtRepId,
          courtRep: user.courtRep,
        }),
        ...(user.userType === 'COURT_REP' && {
          courtName: user.courtName,
          badgeNumber: user.badgeNumber,
        }),
      },
    });
  } catch (error: any) {
    if (error.name === 'JsonWebTokenError' || error.name === 'TokenExpiredError') {
      return res.status(401).json({
        success: false,
        error: 'Invalid or expired token',
      });
    }

    logger.error('Get current user error:', error);
    res.status(500).json({
      success: false,
      error: 'Internal server error',
    });
  }
});

export { router as authV2Routes };

