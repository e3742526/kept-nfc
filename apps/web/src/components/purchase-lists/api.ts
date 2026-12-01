import type {
  PurchaseLists,
  PurchaseProject,
  PurchaseWish,
  PurchaseWishChange,
  PurchaseWishFields,
} from '@kept/shared';
import { useQuery } from '@tanstack/react-query';
import { api, ifMatch } from '@/api/client';
import { inventoryPaths as p } from '@/api/inventory/paths';

export const purchaseListsKey = (locationId: string) => ['purchase-lists', locationId] as const;

export function usePurchaseLists(locationId: string) {
  return useQuery({
    queryKey: purchaseListsKey(locationId),
    queryFn: ({ signal }) => api.get<PurchaseLists>(p.purchaseLists(locationId), signal),
    enabled: Boolean(locationId),
  });
}

export const purchaseListsApi = {
  createProject: (locationId: string, name: string) =>
    api.post<PurchaseProject>(p.purchaseProjects(locationId), { name }),
  createWish: (locationId: string, fields: PurchaseWishFields) =>
    api.post<PurchaseWish>(p.purchaseWishes(locationId), fields),
  updateWish: (locationId: string, wish: PurchaseWish, change: PurchaseWishChange) =>
    api.patch<PurchaseWish>(p.purchaseWish(locationId, wish.id), change, ifMatch(wish.rowVersion)),
};
