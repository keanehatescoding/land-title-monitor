ALTER TABLE "alerts" ADD CONSTRAINT "alerts_ack_consistent" CHECK ("alerts"."acknowledged_by" IS NULL OR "alerts"."acknowledged_at" IS NOT NULL);--> statement-breakpoint
ALTER TABLE "parcels" ADD CONSTRAINT "parcels_monitor_interval_positive" CHECK ("parcels"."monitor_interval_days" IS NULL OR "parcels"."monitor_interval_days" >= 1);--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_monthly_price_kes_nonnegative" CHECK ("subscriptions"."monthly_price_kes" >= 0);--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_parcels_included_nonnegative" CHECK ("subscriptions"."parcels_included" >= 0);--> statement-breakpoint
ALTER TABLE "title_snapshots" ADD CONSTRAINT "title_snapshots_payload_sha256_hex" CHECK ("title_snapshots"."payload_sha256" ~ '^[0-9a-f]{64}$');--> statement-breakpoint
ALTER TABLE "verifications" ADD CONSTRAINT "verifications_fee_kes_nonnegative" CHECK ("verifications"."fee_kes" >= 0);