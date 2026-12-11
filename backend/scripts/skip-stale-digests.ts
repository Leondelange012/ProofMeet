/**
 * Skip stale queued digests.
 *
 * Email delivery never worked until 2026-12-10, and no cron ever drained the
 * digest queue, so rows accumulated untouched - 14 of them going back to
 * 2025-12-29, every one with sentAt null and retryCount 0.
 *
 * Enabling the digest cron without clearing those first would deliver a year
 * of backdated compliance reports into a Court Rep's inbox in one burst.
 * Those reports describe meetings from months ago and are worse than useless:
 * a Court Rep could mistake them for current activity.
 *
 * This marks everything older than a cutoff as SKIPPED - keeping the rows for
 * audit purposes rather than deleting them.
 *
 * Usage:
 *   npx tsx scripts/skip-stale-digests.ts            # dry run, shows what would change
 *   npx tsx scripts/skip-stale-digests.ts --apply    # actually update
 *   npx tsx scripts/skip-stale-digests.ts --apply --before 2026-12-01
 */

import 'dotenv/config';
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

// Anything queued before this date predates working email delivery.
const DEFAULT_CUTOFF = '2026-12-01';

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const apply = args.includes('--apply');
  const beforeIdx = args.indexOf('--before');
  const cutoffStr = beforeIdx >= 0 ? args[beforeIdx + 1] : DEFAULT_CUTOFF;
  const cutoff = new Date(`${cutoffStr}T00:00:00.000Z`);

  if (Number.isNaN(cutoff.getTime())) {
    console.error(`Invalid --before date: ${cutoffStr}`);
    process.exit(1);
  }

  console.log('');
  console.log('Skip stale digests');
  console.log(`Cutoff : digests dated before ${cutoff.toISOString().slice(0, 10)}`);
  console.log(`Mode   : ${apply ? 'APPLY' : 'DRY RUN (pass --apply to commit)'}`);
  console.log('='.repeat(64));

  const stale = await prisma.dailyDigestQueue.findMany({
    where: { status: 'PENDING', digestDate: { lt: cutoff } },
    orderBy: { digestDate: 'asc' },
    select: { id: true, digestDate: true, courtRepId: true, attendanceRecordIds: true },
  });

  if (stale.length === 0) {
    console.log('No stale PENDING digests found. Nothing to do.');
    await prisma.$disconnect();
    return;
  }

  console.log(`Found ${stale.length} stale PENDING digest(s):`);
  for (const d of stale) {
    console.log(
      `  ${d.digestDate.toISOString().slice(0, 10)}  ` +
        `${d.attendanceRecordIds.length} record(s)  courtRep=${d.courtRepId.slice(0, 8)}…`
    );
  }

  // Report what will still be sendable, so it is obvious nothing current is
  // being thrown away.
  const remaining = await prisma.dailyDigestQueue.count({
    where: { status: 'PENDING', digestDate: { gte: cutoff } },
  });
  console.log('');
  console.log(`Still PENDING after this change (on/after cutoff): ${remaining}`);

  if (!apply) {
    console.log('');
    console.log('Dry run - nothing changed. Re-run with --apply to commit.');
    await prisma.$disconnect();
    return;
  }

  const result = await prisma.dailyDigestQueue.updateMany({
    where: { status: 'PENDING', digestDate: { lt: cutoff } },
    data: {
      status: 'SKIPPED',
      errorMessage: 'Skipped: queued before email delivery was configured (2026-12-10)',
    },
  });

  console.log('');
  console.log(`✅ Marked ${result.count} digest(s) as SKIPPED.`);
  await prisma.$disconnect();
}

main().catch(async (err) => {
  console.error('skip-stale-digests failed:', err);
  await prisma.$disconnect();
  process.exit(1);
});
