import { z } from 'zod';

const Id = z.uuid().transform((value) => value.toLowerCase());
export const PurchaseProjectBody = z.object({ name: z.string().trim().min(1).max(120) });
export const PurchaseWishBody = z.object({
  name: z.string().trim().min(1).max(200),
  partNumber: z.string().trim().min(1).max(120).nullable().default(null),
  quantity: z.number().positive().max(999_999_999).multipleOf(0.001),
  projectIds: z
    .array(Id)
    .min(1)
    .max(50)
    .transform((ids) => [...new Set(ids)].sort()),
});
export const PurchaseWishUpdate = z.discriminatedUnion('action', [
  PurchaseWishBody.extend({ action: z.literal('edit') }),
  z.object({ action: z.literal('record'), purchasedOn: z.iso.date() }),
  z.object({ action: z.literal('link'), thingId: Id }),
  z.object({ action: z.literal('reopen') }),
]);

export const PurchaseProjectView = z.object({ id: z.uuid(), name: z.string() });
export const PurchaseWishView = z.object({
  id: z.uuid(),
  name: z.string(),
  partNumber: z.string().nullable(),
  quantity: z.number(),
  projectIds: z.array(z.uuid()),
  purchasedOn: z.iso.date().nullable(),
  thing: z.object({ id: z.uuid(), name: z.string() }).nullable(),
  rowVersion: z.number().int(),
});
export const PurchaseListsView = z.object({
  canEdit: z.boolean(),
  projects: z.array(PurchaseProjectView),
  wishes: z.array(PurchaseWishView),
});

export type PurchaseProject = z.infer<typeof PurchaseProjectView>;
export type PurchaseWish = z.infer<typeof PurchaseWishView>;
export type PurchaseLists = z.infer<typeof PurchaseListsView>;
export type PurchaseWishFields = z.input<typeof PurchaseWishBody>;
export type PurchaseWishChange = z.input<typeof PurchaseWishUpdate>;
