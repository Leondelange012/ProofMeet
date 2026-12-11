-- Per-attendance webcam consent.
--
-- Photographic capture of people in court-ordered recovery is sensitive
-- personal data, and these participants are under compulsion. Consent must
-- therefore be explicit, recorded, and refusable without penalty.
--
-- Recorded per attendance record rather than once per user so that:
--   * consent is contemporaneous with the meeting it covers, and
--   * a court card can state plainly that verification was offered and
--     declined, rather than leaving a reader to infer that missing photos
--     mean missing attendance.
--
-- Written by hand rather than generated: `prisma migrate diff` against
-- production also reports pre-existing drift unrelated to this change (an
-- extra index court_cards_signatures_idx, and court_cards.violations /
-- validation_status nullable in the DB but NOT NULL in the schema).
ALTER TABLE "attendance_records" ADD COLUMN "webcam_consent_at" TIMESTAMP(3);
ALTER TABLE "attendance_records" ADD COLUMN "webcam_consent_declined" BOOLEAN NOT NULL DEFAULT false;
