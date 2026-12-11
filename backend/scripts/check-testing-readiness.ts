/**
 * Testing Readiness Check
 *
 * Verifies everything an external tester depends on, against a live
 * deployment. Built because ProofMeet has twice been picked up after a long
 * pause, and both times the first hours went to "is it still alive?"
 * archaeology. This collapses that into one command.
 *
 * Each check prints the NUMBER that justifies its verdict, not just the
 * verdict - after a long pause "CRITICAL" tells you nothing, "last sync 7000
 * hours ago" tells you everything.
 *
 * Usage:
 *   npm run readiness
 *
 * Config (from backend/.env, production defaults):
 *   READINESS_BASE_URL      backend base URL
 *   READINESS_FRONTEND_URL  frontend base URL
 *   ADMIN_SECRET_KEY        admin secret for /api/admin/*
 *   READINESS_EMAIL         persistent test participant account
 *   READINESS_PASSWORD      its password
 *
 * Exits non-zero if any check FAILs, so it can serve as a cron or uptime
 * target later.
 */

import 'dotenv/config';
import axios from 'axios';

const BASE_URL =
  process.env['READINESS_BASE_URL'] ||
  'https://proofmeet-backend-production.up.railway.app';
const FRONTEND_URL =
  process.env['READINESS_FRONTEND_URL'] || 'https://proof-meet-frontend.vercel.app';
const ADMIN_SECRET = process.env['ADMIN_SECRET_KEY'];
const TEST_EMAIL = process.env['READINESS_EMAIL'];
const TEST_PASSWORD = process.env['READINESS_PASSWORD'];

const AA_FEED_URL = 'https://data.aa-intergroup.org/6436f5a3f03fdecef8459055.json';

// Thresholds. Sync runs daily at 02:00, so 30h allows a late run before we
// start complaining; 48h matches the backend's own CRITICAL threshold.
const SYNC_WARN_HOURS = 30;
const SYNC_FAIL_HOURS = 48;
const MIN_AA_MEETINGS = 500;
const MIN_FEED_BYTES = 1_000_000;

type Verdict = 'PASS' | 'WARN' | 'FAIL';

interface Result {
  name: string;
  verdict: Verdict;
  detail: string;
}

const results: Result[] = [];

function record(name: string, verdict: Verdict, detail: string): void {
  results.push({ name, verdict, detail });
  const icon = verdict === 'PASS' ? '✅' : verdict === 'WARN' ? '⚠️ ' : '❌';
  console.log(`${icon} ${verdict.padEnd(4)} ${name}`);
  console.log(`        ${detail}`);
}

const adminHeaders = { 'x-admin-secret': ADMIN_SECRET || '' };

/** Shared timeout. The AA feed is ~8MB, so it gets a longer one. */
const TIMEOUT = 30_000;

async function checkBackendAlive(): Promise<void> {
  const name = 'Backend alive + database connected';
  try {
    const { data } = await axios.get(`${BASE_URL}/health`, { timeout: TIMEOUT });
    const detail = `version ${data.version}, database ${data.database}, ${data.userCount} users`;
    if (data.status === 'OK' && data.database === 'Connected') {
      record(name, 'PASS', detail);
    } else {
      record(name, 'FAIL', detail);
    }
  } catch (err: any) {
    record(name, 'FAIL', `unreachable: ${err.message}`);
  }
}

async function checkSyncFreshness(): Promise<void> {
  const name = 'Meeting sync freshness';
  try {
    const { data } = await axios.get(`${BASE_URL}/api/admin/sync-health`, {
      headers: adminHeaders,
      timeout: TIMEOUT,
      // 503 is a meaningful answer here, not a transport failure.
      validateStatus: (s) => s === 200 || s === 503,
    });
    const h = data.data;
    const hours = h.hoursSinceLastSync;
    const detail =
      hours == null
        ? 'never synced'
        : `${hours.toFixed(1)}h since last sync (${h.lastSyncAt}), backend says ${h.status}`;

    if (hours == null || hours > SYNC_FAIL_HOURS) {
      record(name, 'FAIL', detail);
    } else if (hours > SYNC_WARN_HOURS) {
      record(name, 'WARN', detail);
    } else {
      record(name, 'PASS', detail);
    }
  } catch (err: any) {
    record(name, 'FAIL', describeError(err));
  }
}

async function checkMeetingVolume(): Promise<void> {
  const name = 'Meeting directory volume';
  try {
    const { data } = await axios.get(`${BASE_URL}/api/admin/sync-statistics`, {
      headers: adminHeaders,
      timeout: TIMEOUT,
    });
    const s = data.data;
    const counts = s.programCounts || {};
    const aa = counts.AA || 0;
    const detail = `${s.totalMeetings} total, ${s.meetingsWithProof} with proof capability — ${Object.entries(
      counts
    )
      .map(([k, v]) => `${k} ${v}`)
      .join(', ')}`;

    // AA is the backbone of the directory; if it collapses, search is empty
    // and the tester's first action fails.
    record(name, aa < MIN_AA_MEETINGS ? 'FAIL' : 'PASS', detail);
  } catch (err: any) {
    record(name, 'FAIL', describeError(err));
  }
}

async function checkUpstreamFeed(): Promise<void> {
  const name = 'Upstream AA feed reachable';
  try {
    // Distinguishes "our sync broke" from "the source moved".
    const res = await axios.get(AA_FEED_URL, {
      timeout: 90_000,
      responseType: 'arraybuffer',
    });
    const bytes = res.data.byteLength ?? res.data.length ?? 0;
    const detail = `HTTP ${res.status}, ${(bytes / 1_000_000).toFixed(1)} MB`;
    record(name, bytes < MIN_FEED_BYTES ? 'FAIL' : 'PASS', detail);
  } catch (err: any) {
    record(name, 'FAIL', describeError(err));
  }
}

async function checkZoomCredentials(): Promise<void> {
  const name = 'Zoom credentials valid';
  try {
    const { data, status } = await axios.get(`${BASE_URL}/api/admin/zoom-health`, {
      headers: adminHeaders,
      timeout: TIMEOUT,
      validateStatus: (s) => s === 200 || s === 503 || s === 404,
    });

    if (status === 404) {
      record(name, 'WARN', 'endpoint not deployed yet (see plan Step 5)');
      return;
    }

    const r = data.data || {};
    if (r.ok) {
      record(name, 'PASS', `account ${r.accountId}`);
    } else if (r.missingConfig?.length) {
      record(name, 'FAIL', `not configured: ${r.missingConfig.join(', ')}`);
    } else {
      record(name, 'FAIL', r.error || 'credentials rejected');
    }
  } catch (err: any) {
    record(name, 'FAIL', describeError(err));
  }
}

async function checkEmailDelivery(): Promise<void> {
  const name = 'Email delivery configured';
  try {
    const { data, status } = await axios.get(`${BASE_URL}/api/admin/email-health`, {
      headers: adminHeaders,
      timeout: TIMEOUT,
      validateStatus: (s) => s === 200 || s === 503 || s === 404,
    });

    if (status === 404) {
      record(name, 'WARN', 'endpoint not deployed yet');
      return;
    }

    const r = data.data || {};
    const backlog =
      r.pendingDigests > 0
        ? `, ${r.pendingDigests} digest(s) pending (oldest ${String(r.oldestPendingDigest).slice(0, 10)})`
        : ', no digest backlog';

    if (r.configured) {
      record(name, 'PASS', `sending as ${r.from}${backlog}`);
    } else {
      record(name, 'FAIL', `${r.reason}${backlog}`);
    }
  } catch (err: any) {
    record(name, 'FAIL', describeError(err));
  }
}

async function checkWebhookReachable(): Promise<void> {
  const name = 'Zoom webhook endpoint reachable';
  try {
    // Only a 404 is a real failure. A 400 is the handler correctly rejecting
    // an empty GET, which means it is mounted and listening.
    const res = await axios.get(`${BASE_URL}/api/webhooks/zoom`, {
      timeout: TIMEOUT,
      validateStatus: () => true,
    });
    const detail = `HTTP ${res.status} at /api/webhooks/zoom`;
    record(name, res.status === 404 ? 'FAIL' : 'PASS', detail);
  } catch (err: any) {
    record(name, 'FAIL', describeError(err));
  }
}

async function checkMeetingSearch(): Promise<void> {
  const name = 'Meeting search end to end';
  if (!TEST_EMAIL || !TEST_PASSWORD) {
    record(name, 'FAIL', 'READINESS_EMAIL / READINESS_PASSWORD not set');
    return;
  }
  try {
    // The one check that exercises the authenticated path a tester actually
    // hits. Uses a persistent account rather than registering a throwaway.
    const login = await axios.post(
      `${BASE_URL}/api/auth/login`,
      { email: TEST_EMAIL, password: TEST_PASSWORD },
      { timeout: TIMEOUT }
    );
    const token = login.data?.data?.token;
    if (!token) {
      record(name, 'FAIL', 'login returned no token');
      return;
    }

    const { data } = await axios.get(
      `${BASE_URL}/api/participant/meetings/available?limit=5`,
      { headers: { Authorization: `Bearer ${token}` }, timeout: TIMEOUT }
    );

    const payload = data.data;
    const count = Array.isArray(payload)
      ? payload.length
      : Object.values(payload || {}).flat().length;

    record(
      name,
      count > 0 ? 'PASS' : 'FAIL',
      `logged in as ${TEST_EMAIL}, search returned ${count} meeting(s)`
    );
  } catch (err: any) {
    record(name, 'FAIL', describeError(err));
  }
}

async function checkFrontendServing(): Promise<void> {
  const name = 'Frontend serving';
  try {
    const res = await axios.get(FRONTEND_URL, { timeout: TIMEOUT });
    record(name, res.status === 200 ? 'PASS' : 'FAIL', `HTTP ${res.status} at ${FRONTEND_URL}`);
  } catch (err: any) {
    record(name, 'FAIL', describeError(err));
  }
}

function describeError(err: any): string {
  if (err.response) {
    const body =
      typeof err.response.data === 'string'
        ? err.response.data.slice(0, 120)
        : JSON.stringify(err.response.data).slice(0, 120);
    return `HTTP ${err.response.status}: ${body}`;
  }
  return err.message;
}

async function main(): Promise<void> {
  console.log('');
  console.log('ProofMeet Testing Readiness Check');
  console.log(`Backend:  ${BASE_URL}`);
  console.log(`Frontend: ${FRONTEND_URL}`);
  console.log(`Time:     ${new Date().toISOString()}`);
  console.log('='.repeat(72));
  console.log('');

  if (!ADMIN_SECRET) {
    console.log('❌ ADMIN_SECRET_KEY is not set — admin checks cannot run.');
    console.log('   Add it to backend/.env (see Railway → Variables).');
    console.log('');
    process.exit(1);
  }

  await checkBackendAlive();
  await checkSyncFreshness();
  await checkMeetingVolume();
  await checkUpstreamFeed();
  await checkZoomCredentials();
  await checkEmailDelivery();
  await checkWebhookReachable();
  await checkMeetingSearch();
  await checkFrontendServing();

  const failed = results.filter((r) => r.verdict === 'FAIL');
  const warned = results.filter((r) => r.verdict === 'WARN');

  console.log('');
  console.log('='.repeat(72));
  console.log(
    `${results.length - failed.length - warned.length} passed, ${warned.length} warning(s), ${failed.length} failure(s)`
  );

  if (failed.length > 0) {
    console.log('');
    console.log('NOT READY for testers. Failures:');
    failed.forEach((r) => console.log(`  • ${r.name} — ${r.detail}`));
    console.log('');
    process.exit(1);
  }

  if (warned.length > 0) {
    console.log('');
    console.log('Ready, with warnings:');
    warned.forEach((r) => console.log(`  • ${r.name} — ${r.detail}`));
  }

  console.log('');
  console.log('READY for testers.');
  console.log('');
}

main().catch((err) => {
  console.error('Readiness check crashed:', err);
  process.exit(1);
});
