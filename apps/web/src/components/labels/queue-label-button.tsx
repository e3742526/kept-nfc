import type { LabelPrintSettings, ThermalBatchSpec } from '@kept/shared';
import { Trans, useLingui } from '@lingui/react/macro';
import { ListPlus } from 'lucide-react';
import { useState } from 'react';
import { capturePaths } from '@/api/capture/paths';
import { api } from '@/api/client';
import { useErrorText } from '@/components/page';
import { Button } from '@/components/ui/button';

export type QueueTarget = { locationId: string; kind: 'thing' | 'place'; recordId: string };
export type PrintQueueRow = QueueTarget & {
  batchId: string | null;
  name: string | null;
  available: boolean;
  lastUsed?: LabelPrintSettings;
};
type Result = { items: PrintQueueRow[]; batchId?: string };
type Action =
  | (QueueTarget & { action: 'add' | 'remove' })
  | (Omit<QueueTarget, 'recordId'> & {
      action: 'prepare';
      stock: string;
      recordId?: string;
      thermal?: ThermalBatchSpec;
    });
export type PrintQueueRequest = (action?: Action) => Promise<Result>;
export const webPrintQueue: PrintQueueRequest = (action) =>
  action ? api.post(capturePaths.labelQueue, action) : api.get(capturePaths.labelQueue);

export function QueueLabelButton({
  target,
  request = webPrintQueue,
  onOpenQueue,
}: {
  target: QueueTarget;
  request?: PrintQueueRequest;
  onOpenQueue?: () => void;
}) {
  const { t } = useLingui();
  const errorText = useErrorText();
  const [busy, setBusy] = useState(false);
  const [queued, setQueued] = useState(false);
  const [error, setError] = useState('');
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        variant="secondary"
        isPending={busy}
        onPress={async () => {
          setBusy(true);
          setQueued(false);
          setError('');
          try {
            await request({ action: 'add', ...target });
            setQueued(true);
            window.dispatchEvent(new Event('kept-print-queue'));
          } catch (problem) {
            setError(errorText(problem));
          } finally {
            setBusy(false);
          }
        }}
      >
        <ListPlus size={16} aria-hidden />
        <Trans>Queue label</Trans>
      </Button>
      {queued && <p role="status">{t`Added to print queue.`}</p>}
      {error && <p role="status">{error}</p>}
      {queued && onOpenQueue && (
        <Button variant="secondary" onPress={onOpenQueue}>
          <Trans>View print queue</Trans>
        </Button>
      )}
    </div>
  );
}
