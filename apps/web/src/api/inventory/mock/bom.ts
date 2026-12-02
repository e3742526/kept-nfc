import { BomCheckBody, matchBom } from '@kept/shared';
import type { MockState } from '../../mock/fixtures';
import { err, type MockRoute, notFound, reply, route } from '../../mock/kit';
import { inventoryPaths } from '../paths';
import { accessOf, derivedStateOf, thingPath } from './db';

export function bomRoutes(state: MockState): MockRoute[] {
  return [
    ...[inventoryPaths.instructionPlan, inventoryPaths.instructionPlanPdf].map((path) =>
      route('POST', path(':locationId'), () =>
        err(409, 'ai_unavailable', 'Instruction reading needs an AI provider.'),
      ),
    ),
    route('POST', inventoryPaths.bomCheck, ({ body }) => {
      const parsed = BomCheckBody.safeParse(body);
      if (!parsed.success) return err(400, 'validation', 'Invalid bill of materials.');
      const { locationId, lines } = parsed.data;
      const visible = accessOf(state).visibleIds();
      const hidden = new Set(state.locations.filter((loc) => loc.hidden).map((loc) => loc.id));
      if (locationId && !visible.has(locationId)) return notFound();
      const stock = state.inventory.things.flatMap((item) => {
        if (
          item.deletedAt ||
          !item.name ||
          item.reviewState !== 'confirmed' ||
          (item.lifecycle !== 'in_use' && item.lifecycle !== 'archived') ||
          !visible.has(item.locationId) ||
          (locationId ? locationId !== item.locationId : hidden.has(item.locationId))
        )
          return [];
        const states = derivedStateOf(item, state.inventory);
        const available =
          item.lifecycle === 'in_use' &&
          item.condition !== 'broken' &&
          !states.some(
            (s) => s === 'lent' || s === 'borrowed' || s === 'in_repair' || s === 'uncertain',
          );
        return [
          {
            id: item.id,
            name: item.name,
            model: item.model,
            barcode: item.barcode,
            shortCode: item.shortCode,
            aliases: item.aliases,
            locationId: item.locationId,
            quantity: available ? item.quantity : 0,
            path: thingPath(state.inventory, item)
              .filter((step) => !step.isUnplaced && step.name)
              .map((step) => step.name),
          },
        ];
      });
      return reply(200, {
        rows: matchBom(lines, stock).map(({ candidates, ...row }) => ({
          ...row,
          candidates: candidates.map(
            ({ item: { aliases: _aliases, ...item }, reason, available }) => ({
              ...item,
              quantity: available,
              reason,
            }),
          ),
        })),
      });
    }),
  ];
}
