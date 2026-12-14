/**
 * Cron Service
 * Schedules automated tasks like DAILY meeting sync
 * CRITICAL: Meetings must sync daily to stay current
 */

import cron from 'node-cron';
import { syncAllMeetings } from './meetingSyncService';
import { checkSyncHealth } from './syncMonitoringService';
import { processPendingDigests, getEmailConfig } from './emailService';
import { applySnapshotRetention } from './webcamVerification';
import { logger } from '../utils/logger';

/**
 * Schedule meeting sync DAILY at 2 AM
 * CHANGED: From every 2 days to EVERY DAY (2026-02-09)
 */
export function scheduleDailyMeetingSync(): void {
  // Run DAILY at 2:00 AM (cron: minute hour day month weekday)
  cron.schedule('0 2 * * *', async () => {
    logger.info('⏰ ========================================');
    logger.info('⏰ Automated DAILY meeting sync triggered');
    logger.info('⏰ ========================================');
    
    try {
      const result = await syncAllMeetings();
      
      if (result.success) {
        logger.info(`✅ Automated sync complete: ${result.totalSaved} meetings saved`);
        logger.info(`   Duration: ${(result.duration! / 1000).toFixed(2)}s`);
        logger.info(`   AA: ${result.sources.aa}, NA: ${result.sources.na}, SMART: ${result.sources.smart}`);
        
        // ALERT if too few meetings synced
        if (result.totalSaved < 100) {
          logger.error('🚨 CRITICAL ALERT: Sync returned very few meetings!', {
            totalSaved: result.totalSaved,
            sources: result.sources,
            errors: result.errors
          });
        }
      } else {
        logger.error('❌ Automated sync FAILED!', {
          errors: result.errors,
          sources: result.sources
        });
        logger.error('🚨 CRITICAL: Meeting sync failure - check logs immediately!');
      }
      
      // Check overall sync health after each run
      const health = await checkSyncHealth();
      if (health.status === 'CRITICAL') {
        logger.error('🚨 CRITICAL: Sync health check FAILED!', {
          issues: health.issues,
          recommendations: health.recommendations
        });
      }
      
    } catch (error: any) {
      logger.error('❌ Automated sync EXCEPTION:', {
        error: error.message,
        stack: error.stack
      });
      logger.error('🚨 CRITICAL: Sync threw exception - check logs immediately!');
    }
  });
  
  logger.info('✅ Meeting sync scheduled for DAILY at 2:00 AM (cron: 0 2 * * *)');
}

/**
 * Schedule the Court Rep daily digest at 03:00, after the 02:00 meeting sync.
 *
 * Added 2026-12-10. processPendingDigests() has existed since the start but
 * nothing ever called it on a schedule, so the queue simply accumulated - 14
 * digests sat PENDING from 2025-12-29 onwards, none ever attempted.
 */
export function scheduleDailyDigests(): void {
  cron.schedule('0 3 * * *', async () => {
    const { configured, reason } = getEmailConfig();
    if (!configured) {
      // Don't silently churn the queue into FAILED when the real problem is
      // configuration - leave rows PENDING so they send once email works.
      logger.warn(`⏭️  Skipping daily digest run - email not configured: ${reason}`);
      return;
    }

    logger.info('⏰ Daily Court Rep digest run starting...');
    try {
      const { sent, failed } = await processPendingDigests();
      logger.info(`✅ Daily digest run complete: ${sent} sent, ${failed} failed`);
      if (failed > 0) {
        logger.error(`🚨 ${failed} digest(s) failed to send - check SendGrid activity`);
      }
    } catch (error: any) {
      logger.error('❌ Daily digest run threw:', { error: error.message, stack: error.stack });
    }
  });

  logger.info('✅ Court Rep daily digest scheduled for 03:00 (cron: 0 3 * * *)');
}

/**
 * Schedule webcam snapshot retention at 04:00, after sync (02:00) and
 * digests (03:00).
 *
 * The privacy notice shown to participants promises automatic deletion. Until
 * 2026-12-14 cleanupOldSnapshots() was a stub that deleted nothing and was
 * never called, so that promise was unkept. A retention commitment that does
 * not run is worse than none - it is a claim made to people under court
 * compulsion about their own photographs.
 */
export function scheduleSnapshotRetention(): void {
  cron.schedule('0 4 * * *', async () => {
    logger.info('⏰ Webcam snapshot retention run starting...');
    try {
      const result = await applySnapshotRetention();
      logger.info(
        `✅ Retention complete: ${result.purged} purged, ` +
          `${result.skippedFlagged} retained as flagged/disputed, ${result.errors} errors`
      );
      if (result.errors > 0) {
        logger.error(`🚨 ${result.errors} snapshot(s) failed to delete - check object storage`);
      }
    } catch (error: any) {
      logger.error('❌ Snapshot retention threw:', { error: error.message, stack: error.stack });
    }
  });

  logger.info('✅ Webcam snapshot retention scheduled for 04:00 (cron: 0 4 * * *)');
}

/**
 * Run meeting sync on server startup (optional)
 */
export async function runInitialMeetingSync(): Promise<void> {
  logger.info('🚀 ========================================');
  logger.info('🚀 Running initial meeting sync on startup...');
  logger.info('🚀 ========================================');
  
  try {
    const result = await syncAllMeetings();
    
    if (result.success) {
      logger.info(`✅ Initial sync complete: ${result.totalSaved} meetings saved in ${(result.duration! / 1000).toFixed(2)}s`);
      logger.info(`   AA: ${result.sources.aa}, NA: ${result.sources.na}, SMART: ${result.sources.smart}`);
      
      // Check health after startup sync
      const health = await checkSyncHealth();
      logger.info(`📊 Sync Health: ${health.status}`);
      logger.info(`📊 Total Meetings: ${health.totalMeetings}`);
      logger.info(`📊 AA Meetings: ${health.meetingsByProgram.AA}`);
      
      if (health.status !== 'HEALTHY') {
        logger.warn('⚠️  Sync health is not optimal:', {
          status: health.status,
          issues: health.issues
        });
      }
    } else {
      logger.error('❌ Initial sync FAILED!', {
        errors: result.errors
      });
    }
  } catch (error: any) {
    logger.error('❌ Initial sync error:', {
      error: error.message,
      stack: error.stack
    });
  }
}

/**
 * Initialize all cron jobs
 */
export function initializeCronJobs(runInitialSync: boolean = false): void {
  logger.info('🕐 Initializing cron jobs...');
  
  // Schedule daily meeting sync
  scheduleDailyMeetingSync();

  // Schedule the Court Rep daily digest (runs after the sync)
  scheduleDailyDigests();

  // Schedule webcam snapshot retention (runs after the digests)
  scheduleSnapshotRetention();
  
  // Optionally run initial sync
  if (runInitialSync) {
    // Run after 30 seconds to allow server to fully start
    setTimeout(() => {
      runInitialMeetingSync();
    }, 30000);
  }
  
  logger.info('✅ Cron jobs initialized');
}

