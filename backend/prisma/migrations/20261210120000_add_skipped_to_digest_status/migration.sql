-- AlterEnum
-- Add SKIPPED to DigestStatus.
--
-- Digests queued before email delivery existed must be retired without
-- sending, but marking them FAILED would claim a send was attempted and
-- failed - which never happened. SKIPPED records the truth: queued, then
-- deliberately not sent.
--
-- Follows the same pattern as 20251211000000_add_zoom_webhook_to_enum.
ALTER TYPE "DigestStatus" ADD VALUE IF NOT EXISTS 'SKIPPED';
