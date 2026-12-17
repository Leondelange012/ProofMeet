-- Password reset tokens.
--
-- No password reset existed anywhere in the codebase. Both founders were
-- locked out of their own accounts within minutes of starting the first test
-- session on 2026-12-11, and recovery required editing password_hash directly
-- in production. For a round that adds testers over time, a locked-out tester
-- simply stops testing.
--
-- Kept separate from the verification token so that requesting a reset cannot
-- interfere with email verification, and so a reset token can be invalidated
-- the moment it is used.
--
-- Written by hand rather than generated: `prisma migrate diff` against
-- production also reports pre-existing drift unrelated to this change.
ALTER TABLE "users" ADD COLUMN "reset_token" TEXT;
ALTER TABLE "users" ADD COLUMN "reset_token_expiry" TIMESTAMP(3);
CREATE UNIQUE INDEX "users_reset_token_key" ON "users"("reset_token");
