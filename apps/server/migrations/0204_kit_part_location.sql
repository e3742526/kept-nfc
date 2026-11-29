-- Check the final location after a move has updated both the kit and its parts.
-- Keep existing mismatches intact for repair, and enforce the invariant on new writes.
ALTER TABLE "kit_parts" ADD CONSTRAINT "kit_parts_thing_location_fk" FOREIGN KEY ("location_id","thing_id") REFERENCES "public"."things"("location_id","id")
  DEFERRABLE INITIALLY DEFERRED NOT VALID;
