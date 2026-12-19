-- Nullable for existing drafts; new approvals write the receipt in the approval transaction.
ALTER TABLE "plan_drafts" ADD COLUMN "approval_receipt_hash" VARCHAR(64);
