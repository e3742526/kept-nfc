/**
 * The step-2 mock routes, one handler array per area, composed by api/mock/server.ts. Parallel
 * web tasks each extend their own area's file (plan Phase C), so they never edit the same one.
 */
import type { MockState } from '../../mock/fixtures';
import type { MockRoute } from '../../mock/kit';
import { bomRoutes } from './bom';
import { codesRoutes } from './codes';
import { filesRoutes } from './files';
import { furnitureRoutes } from './furniture';
import { homeRoutes } from './home';
import { placeTemplatesRoutes } from './place-templates';
import { placesRoutes } from './places';
import { purchaseListRoutes } from './purchase-lists';
import { registriesRoutes } from './registries';
import { reportsRoutes } from './reports';
import { searchRoutes } from './search';
import { thingsRoutes } from './things';
import { trashRoutes } from './trash';

export function inventoryMockRoutes(state: MockState): MockRoute[] {
  return [
    ...registriesRoutes(state),
    ...placesRoutes(state),
    // #238: place templates, and furniture made from one.
    ...placeTemplatesRoutes(state),
    ...furnitureRoutes(state),
    ...thingsRoutes(state),
    ...bomRoutes(state),
    ...purchaseListRoutes(state),
    ...filesRoutes(state),
    ...searchRoutes(state),
    ...trashRoutes(state),
    ...homeRoutes(state),
    ...reportsRoutes(state),
    // T17a (D208): own codes, and a location's numbering and format rule.
    ...codesRoutes(state),
  ];
}
