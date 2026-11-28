import { Trans, useLingui } from '@lingui/react/macro';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogFooter, Modal } from '@/components/ui/dialog';
import { type PlatformAdapters, usePlatform } from './adapters';
import type { Connection } from './bridge';

const promptKey = (id: string) => `upc-tag-offered:${id}`;

export function rememberUpcTagOffer(
  connection: Connection,
  adapters: PlatformAdapters,
  id: string,
) {
  return adapters.outbox.setValue(connection, promptKey(id), 'yes');
}

export function UpcTagDialog({ onDecision }: { onDecision: (assign: boolean) => void }) {
  const { t } = useLingui();
  return (
    <Modal isOpen isDismissable={false} onOpenChange={(open) => !open && onDecision(false)}>
      <Dialog role="alertdialog" title={t`Assign an NFC tag?`} showClose={false}>
        <p className="text-ink-2">
          <Trans>Link an NFC tag to open this item by tapping it with your iPhone.</Trans>
        </p>
        <DialogFooter>
          <Button variant="secondary" autoFocus onPress={() => onDecision(false)}>
            <Trans>Not now</Trans>
          </Button>
          <Button onPress={() => onDecision(true)}>
            <Trans>Assign NFC tag</Trans>
          </Button>
        </DialogFooter>
      </Dialog>
    </Modal>
  );
}

export function StoredUpcTagOffer({
  connection,
  id,
  onAssign,
}: {
  connection: Connection;
  id: string;
  onAssign: () => void;
}) {
  const adapters = usePlatform();
  const [open, setOpen] = useState(false);
  const { outbox } = adapters;

  useEffect(() => {
    let current = true;
    void outbox
      .getValue(connection, promptKey(id))
      .then((remembered) => {
        if (current && !remembered) setOpen(true);
      })
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [connection, id, outbox]);

  return (
    open && (
      <UpcTagDialog
        onDecision={(assign) => {
          setOpen(false);
          void rememberUpcTagOffer(connection, adapters, id).catch(() => {});
          if (assign) onAssign();
        }}
      />
    )
  );
}
