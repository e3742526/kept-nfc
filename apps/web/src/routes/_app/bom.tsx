import { createFileRoute } from '@tanstack/react-router';
import { BomScreen } from '@/components/bom/screen';
import { BomRouteError } from '@/components/portability/route-error';

export const Route = createFileRoute('/_app/bom')({
  component: BomScreen,
  errorComponent: BomRouteError,
});
