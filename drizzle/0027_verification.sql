ALTER TABLE "schools" ADD COLUMN "verification" text DEFAULT 'verified' NOT NULL;--> statement-breakpoint
ALTER TABLE "schools" ADD COLUMN "verified_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "schools" ADD COLUMN "verified_by" text;--> statement-breakpoint
ALTER TABLE "schools" ADD COLUMN "signup_info" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
CREATE INDEX "schools_verification_idx" ON "schools" USING btree ("verification","created_at");