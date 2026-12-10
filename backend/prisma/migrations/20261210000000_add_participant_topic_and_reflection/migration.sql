-- Optional participant self-report fields.
--
-- Addresses the "radio on" problem raised by a law enforcement contact:
-- participants who leave Zoom running in the background and request
-- verification without knowing the topic or speaker.
--
-- Both are nullable and display-only. They are NEVER used for compliance
-- scoring or fraud rules, because they are unverifiable free text.
--
-- Written by hand rather than generated: `prisma migrate diff` against the
-- production database also reported pre-existing drift (an extra index
-- court_cards_signatures_idx, and court_cards.violations /
-- court_cards.validation_status nullable in the DB but NOT NULL in the
-- schema). Including that drift here would drop an index and could fail on
-- existing NULL rows, so this migration is deliberately limited to the two
-- new columns.
ALTER TABLE "attendance_records" ADD COLUMN "meeting_topic" TEXT;
ALTER TABLE "attendance_records" ADD COLUMN "participant_reflection" TEXT;
