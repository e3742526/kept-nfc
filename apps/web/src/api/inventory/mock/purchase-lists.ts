import {
  type PurchaseLists,
  PurchaseProjectBody,
  type PurchaseWish,
  PurchaseWishBody,
  PurchaseWishUpdate,
} from '@kept/shared';
import type { MockState } from '../../mock/fixtures';
import { err, forbidden, type MockRoute, notFound, reply, route } from '../../mock/kit';
import { inventoryPaths as p } from '../paths';
import { accessOf, liveThing, newId } from './db';
import { contentsTemplate } from './places';

export function purchaseListRoutes(state: MockState): MockRoute[] {
  const locations = new Map<string, PurchaseLists>();
  const access = accessOf(state);
  const list = (locationId: string): PurchaseLists => {
    const saved = locations.get(locationId);
    if (saved) return saved;
    const empty: PurchaseLists = { projects: [], wishes: [], canEdit: access.canWrite(locationId) };
    locations.set(locationId, empty);
    return empty;
  };
  const editable = (locationId: string) =>
    !access.visible(locationId) ? notFound() : !access.canWrite(locationId) ? forbidden() : null;
  const invalid = () => err(400, 'validation', 'The request is not valid.');

  return [
    route('GET', p.purchaseLists(':locationId'), ({ params }) =>
      params.locationId && access.visible(params.locationId) ? list(params.locationId) : notFound(),
    ),
    route('POST', p.purchaseProjects(':locationId'), ({ params, body }) => {
      const locationId = params.locationId;
      if (!locationId) return notFound();
      const gate = editable(locationId);
      if (gate) return gate;
      const parsed = PurchaseProjectBody.safeParse(body);
      if (!parsed.success) return invalid();
      const data = list(locationId);
      if (data.projects.some((p) => p.name.toLowerCase() === parsed.data.name.toLowerCase()))
        return err(409, 'conflict', 'That project already exists.');
      const project = { id: newId(), ...parsed.data };
      data.projects.push(project);
      data.projects.sort((a, b) => a.name.localeCompare(b.name));
      return reply(201, project);
    }),
    route('POST', p.purchaseWishes(':locationId'), ({ params, body }) => {
      const locationId = params.locationId;
      if (!locationId) return notFound();
      const gate = editable(locationId);
      if (gate) return gate;
      const parsed = PurchaseWishBody.safeParse(body);
      if (!parsed.success) return invalid();
      const data = list(locationId);
      if (parsed.data.projectIds.some((id) => !data.projects.some((p) => p.id === id)))
        return notFound();
      const wish: PurchaseWish = {
        ...parsed.data,
        id: newId(),
        rowVersion: 1,
        purchasedOn: null,
        thing: null,
      };
      data.wishes.push(wish);
      return reply(201, wish);
    }),
    route('PATCH', p.purchaseWish(':locationId', ':id'), ({ params, body, headers }) => {
      const { locationId, id } = params;
      if (!locationId || !id) return notFound();
      const gate = editable(locationId);
      if (gate) return gate;
      const parsed = PurchaseWishUpdate.safeParse(body);
      if (!parsed.success) return invalid();
      const data = list(locationId);
      const wish = data.wishes.find((w) => w.id === id);
      if (!wish) return notFound();
      if (Number(headers['if-match']) !== wish.rowVersion)
        return err(412, 'precondition_failed', 'Reload.');
      const change = parsed.data;
      if (change.action === 'edit') {
        const { action: _action, ...fields } = change;
        if (fields.projectIds.some((p) => !data.projects.some((x) => x.id === p)))
          return notFound();
        Object.assign(wish, fields);
      } else if (change.action === 'reopen') {
        wish.thing = null;
        wish.purchasedOn = null;
      } else if (wish.purchasedOn) {
        return err(409, 'conflict', 'This item is already purchased.');
      } else if (change.action === 'link') {
        const thing = liveThing(state.inventory, change.thingId);
        if (!thing?.name || thing.locationId !== locationId || !thing.purchase?.purchasedOn)
          return invalid();
        wish.thing = { id: thing.id, name: thing.name };
        wish.purchasedOn = thing.purchase.purchasedOn;
      } else {
        const thingId = newId();
        state.inventory.things.push({
          ...contentsTemplate(),
          id: thingId,
          locationId,
          shortCode: null,
          name: wish.name,
          type: null,
          isContainer: false,
          placeId:
            state.inventory.places.find((loc) => loc.locationId === locationId && loc.isUnplaced)
              ?.id ?? null,
          quantity: wish.quantity,
          model: wish.partNumber,
          purchase: {
            purchaseId: newId(),
            purchasedOn: change.purchasedOn,
            vendor: null,
            lineDescription: wish.name,
            quantity: wish.quantity,
            receipts: [],
          },
        });
        wish.thing = { id: thingId, name: wish.name };
        wish.purchasedOn = change.purchasedOn;
      }
      wish.rowVersion++;
      return wish;
    }),
  ];
}
