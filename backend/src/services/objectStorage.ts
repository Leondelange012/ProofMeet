/**
 * Object Storage (Cloudflare R2 via the S3-compatible API)
 *
 * Webcam snapshots must not live in Postgres. At 500 participants attending
 * three 60-minute meetings a week with capture every two minutes, retained for
 * 30 days, that is roughly 11 GB. In Postgres that means TOAST overhead on
 * every attendance query, backups that balloon from megabytes to gigabytes,
 * and restores measured in hours. The same 11 GB in R2 costs cents per month
 * and never touches a database backup.
 *
 * The schema was always designed for this - the column is named photoUrl -
 * but capture was short-circuited to inline base64.
 *
 * Configuration (all required for R2; absent any of them we fall back):
 *   R2_ACCOUNT_ID
 *   R2_ACCESS_KEY_ID
 *   R2_SECRET_ACCESS_KEY
 *   R2_BUCKET
 *
 * FALLBACK BEHAVIOUR: with no R2 configuration, callers store inline base64
 * exactly as before. That keeps local development credential-free and means
 * this ships before the bucket exists - but it logs loudly, because inline
 * storage is not viable beyond testing.
 */

import { S3Client, PutObjectCommand, DeleteObjectCommand, GetObjectCommand } from '@aws-sdk/client-s3';
import { logger } from '../utils/logger';

const R2_ACCOUNT_ID = process.env['R2_ACCOUNT_ID'];
const R2_ACCESS_KEY_ID = process.env['R2_ACCESS_KEY_ID'];
const R2_SECRET_ACCESS_KEY = process.env['R2_SECRET_ACCESS_KEY'];
const R2_BUCKET = process.env['R2_BUCKET'];

export type StorageBackend = 'R2' | 'INLINE';

let client: S3Client | null = null;

export function isObjectStorageConfigured(): boolean {
  return Boolean(R2_ACCOUNT_ID && R2_ACCESS_KEY_ID && R2_SECRET_ACCESS_KEY && R2_BUCKET);
}

export function getObjectStorageStatus(): {
  configured: boolean;
  backend: StorageBackend;
  bucket: string | null;
  missing: string[];
} {
  const missing = [
    !R2_ACCOUNT_ID && 'R2_ACCOUNT_ID',
    !R2_ACCESS_KEY_ID && 'R2_ACCESS_KEY_ID',
    !R2_SECRET_ACCESS_KEY && 'R2_SECRET_ACCESS_KEY',
    !R2_BUCKET && 'R2_BUCKET',
  ].filter(Boolean) as string[];

  return {
    configured: missing.length === 0,
    backend: missing.length === 0 ? 'R2' : 'INLINE',
    bucket: R2_BUCKET || null,
    missing,
  };
}

function getClient(): S3Client {
  if (!client) {
    client = new S3Client({
      region: 'auto',
      endpoint: `https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
      credentials: {
        accessKeyId: R2_ACCESS_KEY_ID as string,
        secretAccessKey: R2_SECRET_ACCESS_KEY as string,
      },
    });
  }
  return client;
}

/** Strip a data URI prefix and return raw bytes plus the declared mime type. */
function decodeDataUri(dataUri: string): { buffer: Buffer; contentType: string } {
  const match = /^data:([^;]+);base64,(.*)$/s.exec(dataUri);
  if (!match) {
    // Caller passed raw base64 without a prefix - assume JPEG.
    return { buffer: Buffer.from(dataUri, 'base64'), contentType: 'image/jpeg' };
  }
  return { buffer: Buffer.from(match[2], 'base64'), contentType: match[1] };
}

/**
 * Store a snapshot image.
 *
 * Returns the value to persist in WebcamSnapshot.photoUrl along with which
 * backend was used, so the retention job knows how to delete it later.
 */
export async function storeSnapshotImage(
  attendanceId: string,
  snapshotId: string,
  dataUri: string
): Promise<{ photoUrl: string; backend: StorageBackend }> {
  if (!isObjectStorageConfigured()) {
    logger.warn(
      '⚠️  Object storage not configured - storing snapshot inline in Postgres. ' +
        'This is acceptable for testing only; see getObjectStorageStatus() for missing variables.'
    );
    return { photoUrl: dataUri, backend: 'INLINE' };
  }

  const { buffer, contentType } = decodeDataUri(dataUri);
  // Keyed by attendance record so retention can delete a whole meeting's
  // images without a per-object lookup.
  const key = `snapshots/${attendanceId}/${snapshotId}.jpg`;

  await getClient().send(
    new PutObjectCommand({
      Bucket: R2_BUCKET,
      Key: key,
      Body: buffer,
      ContentType: contentType,
      // Images are retrieved through the API by an authorised Court Rep, never
      // served publicly.
      Metadata: { attendanceId },
    })
  );

  logger.info(`📷 Snapshot stored in R2: ${key} (${Math.round(buffer.length / 1024)} KB)`);
  return { photoUrl: key, backend: 'R2' };
}

/**
 * Retrieve a snapshot image as a data URI, for an authorised reviewer.
 * Returns null when the image has been purged or cannot be read.
 */
export async function fetchSnapshotImage(
  photoUrl: string,
  backend: StorageBackend
): Promise<string | null> {
  if (backend === 'INLINE') return photoUrl;
  if (!isObjectStorageConfigured()) return null;

  try {
    const res = await getClient().send(
      new GetObjectCommand({ Bucket: R2_BUCKET, Key: photoUrl })
    );
    const bytes = await res.Body?.transformToByteArray();
    if (!bytes) return null;
    return `data:${res.ContentType || 'image/jpeg'};base64,${Buffer.from(bytes).toString('base64')}`;
  } catch (error: any) {
    logger.error(`Failed to fetch snapshot ${photoUrl}: ${error.message}`);
    return null;
  }
}

/**
 * Delete a stored image. Used by the retention job.
 *
 * Returns true when the object is gone (including when it was already
 * absent), so a partially-completed previous run cannot block progress.
 */
export async function deleteSnapshotImage(
  photoUrl: string,
  backend: StorageBackend
): Promise<boolean> {
  // Inline images are cleared by the caller updating the column; there is no
  // external object to remove.
  if (backend === 'INLINE') return true;
  if (!isObjectStorageConfigured()) {
    logger.error(`Cannot delete ${photoUrl}: object storage not configured`);
    return false;
  }

  try {
    await getClient().send(new DeleteObjectCommand({ Bucket: R2_BUCKET, Key: photoUrl }));
    return true;
  } catch (error: any) {
    logger.error(`Failed to delete snapshot ${photoUrl}: ${error.message}`);
    return false;
  }
}
