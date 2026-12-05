-- Make invitation lifecycle transitions optimistic-concurrency safe and
-- keep delivery attempts as an immutable audit trail so a failed email can be
-- retried without creating a second invitation row.

CREATE TYPE "TeamInvitationStatus" AS ENUM ('ACTIVE', 'REVOKED', 'ACCEPTED');
CREATE TYPE "InvitationDeliveryStatus" AS ENUM ('PENDING', 'SENT', 'FAILED');
CREATE TYPE "InvitationDeliveryAttemptStatus" AS ENUM ('SUCCEEDED', 'FAILED');

ALTER TABLE "TeamInvitation"
  ADD COLUMN "status" "TeamInvitationStatus" NOT NULL DEFAULT 'ACTIVE',
  ADD COLUMN "version" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "deliveryStatus" "InvitationDeliveryStatus" NOT NULL DEFAULT 'PENDING',
  ADD COLUMN "deliveryAttemptCount" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "lastDeliveryError" TEXT,
  ADD COLUMN "lastDeliveryAttemptAt" TIMESTAMPTZ(3),
  ADD COLUMN "deliveredAt" TIMESTAMPTZ(3),
  ADD COLUMN "revokedAt" TIMESTAMPTZ(3),
  ADD COLUMN "acceptedAt" TIMESTAMPTZ(3),
  ADD COLUMN "acceptedByUid" TEXT,
  ADD COLUMN "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  ADD COLUMN "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

CREATE INDEX "TeamInvitation_teamID_status_idx"
  ON "TeamInvitation"("teamID", "status");

CREATE TABLE "TeamInvitationDeliveryAttempt" (
    "id" TEXT NOT NULL,
    "invitationID" TEXT NOT NULL,
    "status" "InvitationDeliveryAttemptStatus" NOT NULL,
    "provider" TEXT NOT NULL DEFAULT 'smtp',
    "attemptedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "messageId" TEXT,
    "errorCode" TEXT,
    "errorMessage" TEXT,
    "durationMs" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "TeamInvitationDeliveryAttempt_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "TeamInvitationDeliveryAttempt_invitationID_attemptedAt_idx"
  ON "TeamInvitationDeliveryAttempt"("invitationID", "attemptedAt");

ALTER TABLE "TeamInvitationDeliveryAttempt"
  ADD CONSTRAINT "TeamInvitationDeliveryAttempt_invitationID_fkey"
  FOREIGN KEY ("invitationID") REFERENCES "TeamInvitation"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
