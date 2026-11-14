CREATE TABLE "im_mall_sso_ticket" (
	"jti" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"used_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "im_mall_sso_ticket_used_at_idx" ON "im_mall_sso_ticket" USING btree ("used_at");