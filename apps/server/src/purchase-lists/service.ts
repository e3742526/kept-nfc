import type { PurchaseWishBody, PurchaseWishUpdate } from '@kept/shared';
import { can, type PurchaseLists, type PurchaseWish } from '@kept/shared';
import type pg from 'pg';
import type { z } from 'zod';
import { actorOf } from '../audit/actor.js';
import { audited } from '../audit/audited.js';
import { checkVersion } from '../http/conventions.js';
import { conflict, invalid, notFound } from '../http/errors.js';
import { requireCan, requireMembership } from '../locations/access.js';
import { unplacedOf } from '../places/view.js';
import { type Ctx, insertThing } from '../things/service.js';

type Fields = z.output<typeof PurchaseWishBody>;
type Change = z.output<typeof PurchaseWishUpdate>;

const selectWishes = `
  SELECT w.id, w.name, w.part_number AS "partNumber", w.quantity::float8 AS quantity,
         w.purchased_on::text AS "purchasedOn", w.row_version AS "rowVersion",
         coalesce((SELECT array_agg(wp.project_id ORDER BY wp.project_id)
                     FROM public.purchase_wish_projects wp
                    WHERE wp.location_id = w.location_id AND wp.wish_id = w.id), '{}') AS "projectIds",
         CASE WHEN t.id IS NOT NULL THEN jsonb_build_object('id', t.id, 'name', t.name) END AS thing
    FROM public.purchase_wishes w
    LEFT JOIN public.things t ON t.id = w.thing_id AND t.deleted_at IS NULL AND t.name IS NOT NULL
   WHERE w.location_id = $1`;

export async function purchaseLists(
  client: pg.ClientBase,
  locationId: string,
): Promise<PurchaseLists> {
  const { role } = await requireMembership(client, locationId);
  const { rows } = await client.query<Omit<PurchaseLists, 'canEdit'>>(
    `SELECT
       coalesce((SELECT jsonb_agg(p ORDER BY p.name, p.id)
                   FROM (SELECT id, name FROM public.purchase_projects WHERE location_id = $1) p),
                '[]') AS projects,
       coalesce((SELECT jsonb_agg(w ORDER BY w.name, w.id) FROM (${selectWishes}) w), '[]') AS wishes`,
    [locationId],
  );
  const row = rows[0];
  return {
    projects: row?.projects ?? [],
    wishes: row?.wishes ?? [],
    canEdit: can(role, 'things.edit'),
  };
}

async function requireWriter(client: pg.ClientBase, locationId: string): Promise<void> {
  requireCan((await requireMembership(client, locationId)).role, 'things.edit');
}

export async function createProject(ctx: Ctx, locationId: string, name: string) {
  await requireWriter(ctx.client, locationId);
  const {
    rows: [project],
  } = await ctx.client.query<{ id: string; name: string }>(
    `INSERT INTO public.purchase_projects (location_id, name, created_by)
      VALUES ($1, $2, $3) RETURNING id, name`,
    [locationId, name, ctx.scope.userId],
  );
  if (!project) throw new Error('Purchase project insert returned no row');
  await audited(ctx.tx, {
    locationId,
    actor: actorOf(ctx.scope),
    action: 'purchase_project.create',
    entity: { type: 'purchase_project', id: project.id },
    after: { name },
    requestId: ctx.requestId,
  });
  return project;
}

async function verifyProjects(client: pg.ClientBase, locationId: string, projectIds: string[]) {
  const { rowCount } = await client.query(
    'SELECT id FROM public.purchase_projects WHERE location_id = $1 AND id = ANY ($2::uuid[])',
    [locationId, projectIds],
  );
  if (rowCount !== projectIds.length) throw notFound();
}

async function setProjects(client: pg.ClientBase, locationId: string, id: string, ids: string[]) {
  await client.query(
    `DELETE FROM public.purchase_wish_projects
      WHERE location_id = $1 AND wish_id = $2 AND project_id <> ALL ($3::uuid[])`,
    [locationId, id, ids],
  );
  await client.query(
    `INSERT INTO public.purchase_wish_projects (location_id, wish_id, project_id)
     SELECT $1, $2, p.id FROM unnest($3::uuid[]) AS p(id) ON CONFLICT DO NOTHING`,
    [locationId, id, ids],
  );
}

async function wishView(
  client: pg.ClientBase,
  locationId: string,
  id: string,
): Promise<PurchaseWish> {
  const {
    rows: [wish],
  } = await client.query<PurchaseWish>(`${selectWishes} AND w.id = $2`, [locationId, id]);
  if (!wish) throw notFound();
  return wish;
}

function auditImage(wish: PurchaseWish) {
  return {
    name: wish.name,
    partNumber: wish.partNumber,
    quantity: wish.quantity,
    projectIds: wish.projectIds,
    purchasedOn: wish.purchasedOn,
    thingId: wish.thing?.id ?? null,
  };
}

export async function createWish(ctx: Ctx, locationId: string, fields: Fields) {
  const { client, scope } = ctx;
  await requireWriter(client, locationId);
  await verifyProjects(client, locationId, fields.projectIds);
  const {
    rows: [row],
  } = await client.query<{ id: string }>(
    `INSERT INTO public.purchase_wishes (location_id, name, quantity, part_number, created_by)
      VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [locationId, fields.name, fields.quantity, fields.partNumber, scope.userId],
  );
  if (!row) throw new Error('Purchase wish insert returned no row');
  await setProjects(client, locationId, row.id, fields.projectIds);
  const wish = await wishView(client, locationId, row.id);
  await audited(ctx.tx, {
    locationId,
    actor: actorOf(scope),
    action: 'purchase_wish.create',
    entity: { type: 'purchase_wish', id: wish.id },
    after: auditImage(wish),
    requestId: ctx.requestId,
  });
  return wish;
}

async function existingPurchase(client: pg.ClientBase, locationId: string, thingId: string) {
  const {
    rows: [row],
  } = await client.query<{ purchasedOn: string }>(
    `SELECT p.purchased_on::text AS "purchasedOn"
       FROM public.things t
       JOIN public.purchase_lines pl ON pl.id = t.purchase_line_id
       JOIN public.purchases p ON p.id = pl.purchase_id
      WHERE t.location_id = $1 AND t.id = $2 AND t.deleted_at IS NULL
        AND t.review_state = 'confirmed' AND NOT t.capture_review_only
        AND p.review_state = 'confirmed' AND p.purchased_on IS NOT NULL`,
    [locationId, thingId],
  );
  if (!row) throw invalid('Choose an inventory item with a recorded purchase.');
  return { ...row, thingId };
}

export async function updateWish(
  ctx: Ctx,
  locationId: string,
  id: string,
  expected: number,
  change: Change,
): Promise<PurchaseWish> {
  const { client, scope } = ctx;
  await requireWriter(client, locationId);
  // Claim the wish before adding an inventory record, so concurrent check-offs cannot both buy it.
  const {
    rows: [locked],
  } = await client.query<{ rowVersion: number }>(
    'SELECT row_version AS "rowVersion" FROM public.purchase_wishes WHERE location_id = $1 AND id = $2 FOR UPDATE',
    [locationId, id],
  );
  if (!locked) throw notFound();
  checkVersion(locked, expected);
  const before = await wishView(client, locationId, id);

  if (change.action === 'edit') {
    await verifyProjects(client, locationId, change.projectIds);
    await setProjects(client, locationId, id, change.projectIds);
    await client.query(
      `UPDATE public.purchase_wishes SET name = $3, quantity = $4, part_number = $5
        WHERE location_id = $1 AND id = $2`,
      [locationId, id, change.name, change.quantity, change.partNumber],
    );
  } else {
    if (change.action !== 'reopen' && before.purchasedOn)
      throw conflict('This item is already purchased.');
    let purchase: { thingId: string | null; purchasedOn: string | null };
    if (change.action === 'record') {
      const thingId = await insertThing(ctx, {
        locationId,
        placeId: await unplacedOf(client, locationId),
        name: before.name,
        quantity: before.quantity,
        ...(before.partNumber ? { model: before.partNumber } : {}),
        purchase: { purchasedOn: change.purchasedOn },
      });
      purchase = { thingId, purchasedOn: change.purchasedOn };
    } else if (change.action === 'link') {
      purchase = await existingPurchase(client, locationId, change.thingId);
    } else {
      purchase = { thingId: null, purchasedOn: null };
    }
    await client.query(
      `UPDATE public.purchase_wishes SET thing_id = $3, purchased_on = $4
        WHERE location_id = $1 AND id = $2`,
      [locationId, id, purchase.thingId, purchase.purchasedOn],
    );
  }

  const after = await wishView(client, locationId, id);
  await audited(ctx.tx, {
    locationId,
    actor: actorOf(scope),
    action: 'purchase_wish.update',
    entity: { type: 'purchase_wish', id },
    before: auditImage(before),
    after: auditImage(after),
    requestId: ctx.requestId,
  });
  return after;
}
