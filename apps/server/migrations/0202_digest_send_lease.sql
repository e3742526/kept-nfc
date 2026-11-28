ALTER TABLE "notification_digests" ADD COLUMN "send_claim" uuid;--> statement-breakpoint
ALTER TABLE "notification_digests" ADD COLUMN "send_claimed_at" timestamp with time zone;--> statement-breakpoint
GRANT UPDATE (send_claim, send_claimed_at) ON public.notification_digests TO kept_system;
