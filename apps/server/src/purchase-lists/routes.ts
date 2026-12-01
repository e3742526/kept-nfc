import {
  PurchaseListsView,
  PurchaseProjectBody,
  PurchaseProjectView,
  PurchaseWishBody,
  PurchaseWishUpdate,
  PurchaseWishView,
} from '@kept/shared';
import { z } from 'zod';
import type { KeptApp } from '../http/app.js';
import { requireIfMatch } from '../http/conventions.js';
import type { InventoryDeps } from '../http/routes.js';
import { scopedRead, scopedWrite } from '../http/write.js';
import { createProject, createWish, purchaseLists, updateWish } from './service.js';

const Location = z.object({ locationId: z.uuid() });
const Wish = Location.extend({ id: z.uuid() });

export async function purchaseListRoutes(app: KeptApp, deps: InventoryDeps): Promise<void> {
  const { pools, files, jobs } = deps;
  app.get(
    '/api/v1/locations/:locationId/purchase-lists',
    {
      schema: { params: Location, response: { 200: PurchaseListsView } },
    },
    (req) => scopedRead(pools, req, (_tx, client) => purchaseLists(client, req.params.locationId)),
  );

  app.post(
    '/api/v1/locations/:locationId/purchase-projects',
    {
      schema: {
        params: Location,
        body: PurchaseProjectBody,
        response: { 201: PurchaseProjectView },
      },
    },
    (req, reply) =>
      scopedWrite(pools, req, reply, async (tx, client, scope) => ({
        status: 201,
        body: await createProject(
          { tx, client, scope, files, jobs, requestId: req.id },
          req.params.locationId,
          req.body.name,
        ),
      })),
  );

  app.post(
    '/api/v1/locations/:locationId/purchase-wishes',
    {
      schema: { params: Location, body: PurchaseWishBody, response: { 201: PurchaseWishView } },
    },
    (req, reply) =>
      scopedWrite(pools, req, reply, async (tx, client, scope) => ({
        status: 201,
        body: await createWish(
          { tx, client, scope, files, jobs, requestId: req.id },
          req.params.locationId,
          req.body,
        ),
      })),
  );

  app.patch(
    '/api/v1/locations/:locationId/purchase-wishes/:id',
    {
      schema: { params: Wish, body: PurchaseWishUpdate, response: { 200: PurchaseWishView } },
    },
    (req, reply) => {
      const expected = requireIfMatch(req);
      return scopedWrite(pools, req, reply, async (tx, client, scope) => ({
        status: 200,
        body: await updateWish(
          { tx, client, scope, files, jobs, requestId: req.id },
          req.params.locationId,
          req.params.id,
          expected,
          req.body,
        ),
      }));
    },
  );
}
