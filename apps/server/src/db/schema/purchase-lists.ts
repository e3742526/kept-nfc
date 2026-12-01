import { sql } from 'drizzle-orm';
import {
  check,
  date,
  foreignKey,
  index,
  numeric,
  pgTable,
  primaryKey,
  text,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { id, mutable } from './common.js';
import { locations } from './tenancy.js';
import { things } from './things.js';

export const purchaseProjects = pgTable(
  'purchase_projects',
  {
    id: id(),
    locationId: uuid('location_id')
      .notNull()
      .references(() => locations.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    createdBy: uuid('created_by').notNull(),
  },
  (t) => [
    unique('purchase_projects_location_id_uq').on(t.locationId, t.id),
    uniqueIndex('purchase_projects_location_name_uq').on(t.locationId, sql`lower(${t.name})`),
    check('purchase_projects_name_chk', sql`char_length(btrim(${t.name})) BETWEEN 1 AND 120`),
  ],
);

export const purchaseWishes = pgTable(
  'purchase_wishes',
  {
    id: id(),
    locationId: uuid('location_id')
      .notNull()
      .references(() => locations.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    partNumber: text('part_number'),
    quantity: numeric('quantity', { precision: 12, scale: 3 }).notNull(),
    /** Completion is historical, even if the acquired inventory record moves or is purged. */
    purchasedOn: date('purchased_on'),
    thingId: uuid('thing_id').references(() => things.id, { onDelete: 'set null' }),
    createdBy: uuid('created_by').notNull(),
    ...mutable(),
  },
  (t) => [
    unique('purchase_wishes_location_id_uq').on(t.locationId, t.id),
    index('purchase_wishes_thing_idx').on(t.thingId),
    check('purchase_wishes_name_chk', sql`char_length(btrim(${t.name})) BETWEEN 1 AND 200`),
    check(
      'purchase_wishes_part_number_chk',
      sql`char_length(btrim(${t.partNumber})) BETWEEN 1 AND 120`,
    ),
    check('purchase_wishes_quantity_chk', sql`${t.quantity} > 0 AND ${t.quantity} <= 999999999`),
    check(
      'purchase_wishes_purchase_chk',
      sql`${t.thingId} IS NULL OR ${t.purchasedOn} IS NOT NULL`,
    ),
  ],
);

export const purchaseWishProjects = pgTable(
  'purchase_wish_projects',
  {
    locationId: uuid('location_id').notNull(),
    wishId: uuid('wish_id').notNull(),
    projectId: uuid('project_id').notNull(),
  },
  (t) => [
    primaryKey({
      name: 'purchase_wish_projects_pk',
      columns: [t.locationId, t.wishId, t.projectId],
    }),
    index('purchase_wish_projects_project_idx').on(t.locationId, t.projectId, t.wishId),
    foreignKey({
      name: 'purchase_wish_projects_wish_fk',
      columns: [t.locationId, t.wishId],
      foreignColumns: [purchaseWishes.locationId, purchaseWishes.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'purchase_wish_projects_project_fk',
      columns: [t.locationId, t.projectId],
      foreignColumns: [purchaseProjects.locationId, purchaseProjects.id],
    }).onDelete('cascade'),
  ],
);
