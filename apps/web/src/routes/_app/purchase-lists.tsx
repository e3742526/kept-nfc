import { createFileRoute } from '@tanstack/react-router';
import { z } from 'zod';
import { PurchaseListsScreen } from '@/components/purchase-lists/screen';

export const Route = createFileRoute('/_app/purchase-lists')({
  validateSearch: z.object({
    locationId: z.uuid().optional().catch(undefined),
    projectId: z.uuid().optional().catch(undefined),
  }),
  component: PurchaseListsScreen,
});
