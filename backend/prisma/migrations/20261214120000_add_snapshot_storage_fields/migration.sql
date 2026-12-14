-- Object-storage fields for webcam snapshots.
--
-- photo_storage records where the image actually lives, so the retention job
-- knows whether to delete an object from R2 or simply clear an inline base64
-- column.
--
-- photo_deleted_at distinguishes "captured, then purged on schedule" from
-- "never captured". Without it, a court card cannot tell a reader whether
-- missing images mean the participant declined, the capture failed, or the
-- retention policy did its job - and those mean very different things.
--
-- The hash is deliberately NOT cleared on purge: it is 64 bytes and it keeps
-- the integrity claim on the court card intact after the image is gone.
--
-- Written by hand rather than generated: `prisma migrate diff` against
-- production also reports pre-existing drift unrelated to this change (an
-- extra index court_cards_signatures_idx, and court_cards.violations /
-- validation_status nullable in the DB but NOT NULL in the schema).
ALTER TABLE "webcam_snapshots" ADD COLUMN "photo_storage" TEXT NOT NULL DEFAULT 'INLINE';
ALTER TABLE "webcam_snapshots" ADD COLUMN "photo_deleted_at" TIMESTAMP(3);
