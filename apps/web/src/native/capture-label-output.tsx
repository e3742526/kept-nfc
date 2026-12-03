import { Trans, useLingui } from '@lingui/react/macro';
import { QrCode } from 'lucide-react';
import { lazy, Suspense, useEffect, useEffectEvent, useRef, useState } from 'react';
import type { PrintQueueRequest, QueueTarget } from '@/components/labels/queue-label-button';
import { useErrorText } from '@/components/page';
import { Button } from '@/components/ui/button';
import { ScreenHeader } from './back-button';
import type { CompletionState, Connection } from './bridge';

const NativeThermalPrint = lazy(() =>
  import('./thermal-print').then((module) => ({ default: module.NativeThermalPrint })),
);

export function CaptureLabelOutput({
  action,
  connection,
  target,
  online,
  completion,
  failed,
  printQueue,
  onOpenQueue,
  onDone,
}: {
  action: 'queue' | 'print';
  connection: Connection;
  target: QueueTarget;
  online: boolean;
  completion?: CompletionState;
  failed: boolean;
  printQueue: PrintQueueRequest;
  onOpenQueue: () => void;
  onDone: () => void;
}) {
  const { t } = useLingui();
  const errorText = useErrorText();
  const [queueState, setQueueState] = useState<'waiting' | 'adding' | 'queued' | 'failed'>(
    'waiting',
  );
  const [error, setError] = useState('');
  const screenRef = useRef<HTMLElement>(null);
  useEffect(() => {
    screenRef.current?.focus();
  }, []);
  const adding = useRef(false);
  const queueLabel = useEffectEvent(async () => {
    if (adding.current) return;
    adding.current = true;
    setQueueState('adding');
    try {
      await printQueue({ action: 'add', ...target });
      setQueueState('queued');
      window.dispatchEvent(new Event('kept-print-queue'));
    } catch (problem) {
      setError(errorText(problem));
      setQueueState('failed');
    } finally {
      adding.current = false;
    }
  });
  const ready = online && completion === 'synced';
  useEffect(() => {
    if (action === 'queue' && ready && queueState === 'waiting') void queueLabel();
  }, [action, ready, queueState]);

  let status: string | undefined;
  if (completion === 'discarded') status = t`This capture was discarded.`;
  else if (failed) status = t`Retry syncing this item below to continue with its QR label.`;
  else if (queueState === 'queued') status = t`Added to print queue.`;
  else if (!online) status = t`Saved on this iPhone. Reconnect to continue with the QR label.`;
  else if (!ready) status = t`Saved on this iPhone. Waiting for the item to sync…`;
  else if (action === 'queue') status = queueState === 'failed' ? error : t`Adding to print queue…`;

  const title = action === 'queue' ? t`Queue QR label` : t`Print QR label now`;
  return (
    <section ref={screenRef} tabIndex={-1} aria-label={title} className="grid gap-4">
      <ScreenHeader title={title} icon={<QrCode size={18} aria-hidden />} onBack={onDone} />
      {status && <p role="status">{status}</p>}
      {action === 'print' && completion === 'synced' && (
        <Suspense
          fallback={
            <p role="status">
              <Trans>Loading print options…</Trans>
            </p>
          }
        >
          <NativeThermalPrint
            connection={connection}
            thingId={target.recordId}
            locationId={target.locationId}
            canManageLabels
          />
        </Suspense>
      )}
      <div className="flex flex-wrap gap-2">
        {queueState === 'queued' && (
          <Button variant="secondary" onPress={onOpenQueue}>
            <Trans>View print queue</Trans>
          </Button>
        )}
        {queueState === 'failed' && ready && (
          <Button variant="secondary" onPress={() => setQueueState('waiting')}>
            <Trans>Retry queueing label</Trans>
          </Button>
        )}
        <Button variant="secondary" onPress={onDone}>
          <Trans>Done</Trans>
        </Button>
      </div>
    </section>
  );
}
