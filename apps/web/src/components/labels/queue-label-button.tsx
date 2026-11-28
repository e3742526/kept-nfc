import type { LabelPrintSettings, ThermalBatchSpec } from '@kept/shared';
import { Trans, useLingui } from '@lingui/react/macro';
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
}: {
  target: QueueTarget;
  request?: PrintQueueRequest;
}) {
  const { t } = useLingui();
  const errorText = useErrorText();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  return (
    <div>
      <Button
        variant="secondary"
        isPending={busy}
        onPress={async () => {
          setBusy(true);
          setNotice('');
          try {
            await request({ action: 'add', ...target });
            setNotice(t`Added to print queue.`);
            window.dispatchEvent(new Event('kept-print-queue'));
          } catch (error) {
            setNotice(errorText(error));
          } finally {
            setBusy(false);
          }
        }}
      >
        <Trans>Queue label</Trans>
      </Button>
      {notice && <p role="status">{notice}</p>}
    </div>
  );
}
