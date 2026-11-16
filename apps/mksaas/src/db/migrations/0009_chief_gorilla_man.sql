ALTER TABLE "credit_transaction" ALTER COLUMN "expiration_date" SET DATA TYPE timestamp with time zone;--> statement-breakpoint
ALTER TABLE "credit_transaction" ALTER COLUMN "expiration_date_processed_at" SET DATA TYPE timestamp with time zone;--> statement-breakpoint
ALTER TABLE "credit_transaction" ALTER COLUMN "created_at" SET DATA TYPE timestamp with time zone;--> statement-breakpoint
ALTER TABLE "credit_transaction" ALTER COLUMN "updated_at" SET DATA TYPE timestamp with time zone;--> statement-breakpoint
ALTER TABLE "payment" ALTER COLUMN "period_start" SET DATA TYPE timestamp with time zone;--> statement-breakpoint
ALTER TABLE "payment" ALTER COLUMN "period_end" SET DATA TYPE timestamp with time zone;--> statement-breakpoint
ALTER TABLE "payment" ALTER COLUMN "trial_start" SET DATA TYPE timestamp with time zone;--> statement-breakpoint
ALTER TABLE "payment" ALTER COLUMN "trial_end" SET DATA TYPE timestamp with time zone;--> statement-breakpoint
ALTER TABLE "payment" ALTER COLUMN "created_at" SET DATA TYPE timestamp with time zone;--> statement-breakpoint
ALTER TABLE "payment" ALTER COLUMN "updated_at" SET DATA TYPE timestamp with time zone;--> statement-breakpoint
ALTER TABLE "user_credit" ALTER COLUMN "last_refresh_at" SET DATA TYPE timestamp with time zone;--> statement-breakpoint
ALTER TABLE "user_credit" ALTER COLUMN "created_at" SET DATA TYPE timestamp with time zone;--> statement-breakpoint
ALTER TABLE "user_credit" ALTER COLUMN "updated_at" SET DATA TYPE timestamp with time zone;