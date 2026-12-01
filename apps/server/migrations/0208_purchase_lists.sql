CREATE TABLE "purchase_projects" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"location_id" uuid NOT NULL,
	"name" text NOT NULL,
	"created_by" uuid NOT NULL,
	CONSTRAINT "purchase_projects_location_id_uq" UNIQUE("location_id","id"),
	CONSTRAINT "purchase_projects_name_chk" CHECK (char_length(btrim("purchase_projects"."name")) BETWEEN 1 AND 120)
);
--> statement-breakpoint
CREATE TABLE "purchase_wish_projects" (
	"location_id" uuid NOT NULL,
	"wish_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	CONSTRAINT "purchase_wish_projects_pk" PRIMARY KEY("location_id","wish_id","project_id")
);
--> statement-breakpoint
CREATE TABLE "purchase_wishes" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"location_id" uuid NOT NULL,
	"name" text NOT NULL,
	"part_number" text,
	"quantity" numeric(12, 3) NOT NULL,
	"purchased_on" date,
	"thing_id" uuid,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"row_version" integer DEFAULT 1 NOT NULL,
	"change_seq" bigint,
	CONSTRAINT "purchase_wishes_location_id_uq" UNIQUE("location_id","id"),
	CONSTRAINT "purchase_wishes_name_chk" CHECK (char_length(btrim("purchase_wishes"."name")) BETWEEN 1 AND 200),
	CONSTRAINT "purchase_wishes_part_number_chk" CHECK (char_length(btrim("purchase_wishes"."part_number")) BETWEEN 1 AND 120),
	CONSTRAINT "purchase_wishes_quantity_chk" CHECK ("purchase_wishes"."quantity" > 0 AND "purchase_wishes"."quantity" <= 999999999),
	CONSTRAINT "purchase_wishes_purchase_chk" CHECK ("purchase_wishes"."thing_id" IS NULL OR "purchase_wishes"."purchased_on" IS NOT NULL)
);
--> statement-breakpoint
ALTER TABLE "purchase_projects" ADD CONSTRAINT "purchase_projects_location_id_locations_id_fk" FOREIGN KEY ("location_id") REFERENCES "public"."locations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_wish_projects" ADD CONSTRAINT "purchase_wish_projects_wish_fk" FOREIGN KEY ("location_id","wish_id") REFERENCES "public"."purchase_wishes"("location_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_wish_projects" ADD CONSTRAINT "purchase_wish_projects_project_fk" FOREIGN KEY ("location_id","project_id") REFERENCES "public"."purchase_projects"("location_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_wishes" ADD CONSTRAINT "purchase_wishes_location_id_locations_id_fk" FOREIGN KEY ("location_id") REFERENCES "public"."locations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_wishes" ADD CONSTRAINT "purchase_wishes_thing_id_things_id_fk" FOREIGN KEY ("thing_id") REFERENCES "public"."things"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "purchase_projects_location_name_uq" ON "purchase_projects" USING btree ("location_id",lower("name"));--> statement-breakpoint
CREATE INDEX "purchase_wish_projects_project_idx" ON "purchase_wish_projects" USING btree ("location_id","project_id","wish_id");--> statement-breakpoint
CREATE INDEX "purchase_wishes_thing_idx" ON "purchase_wishes" USING btree ("thing_id");