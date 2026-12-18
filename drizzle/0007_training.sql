CREATE TABLE "training_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"data" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "game_hits" ADD COLUMN "training_item_id" uuid;--> statement-breakpoint
CREATE INDEX "training_items_kind_updated_idx" ON "training_items" USING btree ("kind","updated_at");--> statement-breakpoint
ALTER TABLE "game_hits" ADD CONSTRAINT "game_hits_training_item_id_training_items_id_fk" FOREIGN KEY ("training_item_id") REFERENCES "public"."training_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "game_hits_session_entry_idx" ON "game_hits" USING btree ("training_item_id","entry_id");