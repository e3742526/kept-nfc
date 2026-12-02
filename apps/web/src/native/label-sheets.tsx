import { labelStock, newId, usesThermalLabelEditor } from '@kept/shared';
import { Trans, useLingui } from '@lingui/react/macro';
import { ChevronRight, ListPlus, Printer, Tags } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { capturePaths } from '@/api/capture/paths';
import type { CreateLabelBatchBody, CreateLabelBatchResult, LabelBatch } from '@/api/capture/types';
import { qs } from '@/api/inventory/paths';
import type { Page } from '@/api/inventory/types';
import { PrintQueue, type QueueTarget } from '@/components/labels/print-queue';
import { DEFAULT_THERMAL_OPTIONS } from '@/components/labels/thermal/document';
import { PrinterSettingsPanel } from '@/components/labels/thermal/printer-settings';
import { TemplateLibrary } from '@/components/labels/thermal/template-library';
import { useErrorText } from '@/components/page';
import { Button } from '@/components/ui/button';
import { Dialog, DialogTrigger, Modal } from '@/components/ui/dialog';
import { Select, SelectItem } from '@/components/ui/select';
import { sep } from '@/lib/format';
import { usePlatform } from './adapters';
import { ScreenHeader } from './back-button';
import type { Connection } from './bridge';
import { LocationPicker, writableLocations } from './destination';
import type { InventoryCache } from './inventory';
import {
  approvedLabel,
  labelBase,
  labelOrigins,
  labelUrl,
  loadLabelAddress,
  resolveLabel,
} from './labels';
import { useNfcStatusText } from './nfc-status';
import { isAuthRefusal, isRestoreEpochMismatch } from './outbox';
import { useNativePrintQueue } from './print-queue';
import { NativeThermalPrint, usePreferredNiimbot } from './thermal-print';

const counts = [8, 12, 24];

export function LabelSheets({
  connection,
  cache,
  online,
  queueOnly,
  onOpenPrintQueue,
  onClose,
  onAuthError,
}: {
  connection: Connection;
  cache: InventoryCache;
  online: boolean;
  queueOnly: boolean;
  onOpenPrintQueue: () => void;
  onClose: () => void;
  onAuthError: (reason: 'expired' | 'restored') => void;
}) {
  const { t } = useLingui();
  const adapters = usePlatform();
  const bluetooth = useMemo(() => adapters.niimbot?.(connection), [adapters, connection]);
  const queue = useNativePrintQueue(connection);
  const errorText = useErrorText();
  const nfcStatus = useNfcStatusText();
  const [location, setLocation] = useState(writableLocations(cache)[0]?.id ?? null);
  const [count, setCount] = useState(12);
  const [id, setId] = useState(newId);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [batches, setBatches] = useState<LabelBatch[]>([]);
  const [thermalOverride, setThermal] = useState<boolean>();
  const preferredPrinter = usePreferredNiimbot(connection.id, !!bluetooth);
  const thermal = thermalOverride ?? !!preferredPrinter;
  const loadingPrinter = preferredPrinter === null && thermalOverride === undefined;
  const [reprint, setReprint] = useState<LabelBatch>();

  useEffect(() => {
    let current = true;
    setBatches([]);
    if (location && !queueOnly)
      void adapters.transport
        .request<Page<LabelBatch>>(
          connection,
          capturePaths.labelBatches + qs({ locationId: location }),
        )
        .then((page) => {
          if (current)
            setBatches(
              page.items.filter(
                (batch) =>
                  batch.stock.startsWith('letter_writable_') ||
                  usesThermalLabelEditor(batch.stock, Boolean(batch.thermal)),
              ),
            );
        })
        .catch((error: unknown) => {
          if (!current) return;
          if (isAuthRefusal(error)) onAuthError('expired');
          else if (isRestoreEpochMismatch(error)) onAuthError('restored');
        });
    return () => {
      current = false;
    };
  }, [adapters, connection, location, onAuthError, queueOnly]);

  async function scanQueueTarget(signal: AbortSignal): Promise<QueueTarget | string | undefined> {
    const cancel = () => void adapters.nfc.cancelTag().catch(() => {});
    signal.addEventListener('abort', cancel, { once: true });
    try {
      const tag = await adapters.nfc
        .scanTag(connection, {
          mode: 'read',
          messages: {
            scan: t`Hold the top of your iPhone near one NFC tag.`,
            multiple: t`Move other tags away and scan one tag.`,
          },
        })
        .finally(() => signal.removeEventListener('abort', cancel));
      if (signal.aborted) return;
      if (tag.status !== 'read') return nfcStatus(tag);
      if (!tag.url) return nfcStatus({ status: 'malformed' });
      const result = await resolveLabel(
        connection,
        cache,
        tag.url,
        'nfc',
        undefined,
        true,
        adapters,
      );
      if (signal.aborted) return;
      if (result.status === 'resolved') {
        const { id, kind, locationId } = result.target;
        return { recordId: id, kind, locationId };
      }
      if (result.status === 'unassigned') return t`This label has not been assigned.`;
      if (result.status === 'foreign') return t`This tag belongs to a different SheepKeep server.`;
      if (result.status === 'malformed') return nfcStatus(result);
      return t`This label is unavailable in your SheepKeep.`;
    } catch (error) {
      if (signal.aborted) return;
      if (isAuthRefusal(error)) onAuthError('expired');
      else if (isRestoreEpochMismatch(error)) onAuthError('restored');
      else throw error;
    }
  }

  async function share(batch?: LabelBatch) {
    if (!location || !adapters.media.shareLabelSheet) return;
    setBusy(true);
    setStatus('');
    try {
      let sheet = batch;
      if (!sheet) {
        const body: CreateLabelBatchBody = {
          id,
          locationId: location,
          kind: 'blank',
          stock: `letter_writable_${count}`,
          blankCount: count,
        };
        const response = await adapters.transport.request<CreateLabelBatchResult>(
          connection,
          capturePaths.labelBatches,
          {
            method: 'POST',
            body,
            idempotencyKey: id,
          },
        );
        sheet = response.batch;
        setBatches((previous) => [
          response.batch,
          ...previous.filter((entry) => entry.id !== response.batch.id),
        ]);
        setId(newId());
      } else {
        sheet = await adapters.transport.request<LabelBatch>(
          connection,
          capturePaths.labelBatch(sheet.id),
        );
      }
      const stock = labelStock(sheet.stock);
      // The server's link: its label address, and a numbered label's alias.
      await loadLabelAddress(connection, adapters);
      const origins = labelOrigins(connection);
      const labels = sheet.labels.map((label) => {
        const url = label.url || labelUrl(labelBase(connection), label.alias ?? label.code);
        if (approvedLabel(url, origins).status !== 'approved') throw new Error('Invalid label');
        return { url, ...(label.name ? { name: label.name } : {}) };
      });
      await adapters.media.shareLabelSheet(connection, {
        columns: stock.cols,
        rows: stock.rows,
        labels,
      });
    } catch (error) {
      if (isAuthRefusal(error)) onAuthError('expired');
      else if (isRestoreEpochMismatch(error)) onAuthError('restored');
      else setStatus(errorText(error));
    } finally {
      setBusy(false);
    }
  }

  const printQueue = (
    <PrintQueue
      heading={queueOnly ? false : 'h3'}
      request={queue}
      scanLabel={{ read: scanQueueTarget, disabled: !online }}
      supportsThermalPrinting={!!bluetooth}
      preferredThermalStock={preferredPrinter?.stock}
      locationName={(id) => cache.locations.find((entry) => entry.id === id)?.name}
      openBatch={async (id) => {
        const batch = await adapters.transport.request<LabelBatch>(
          connection,
          capturePaths.labelBatch(id),
        );
        if (usesThermalLabelEditor(batch.stock, Boolean(batch.thermal))) {
          setLocation(batch.locationId);
          setReprint(batch);
          setThermal(true);
        } else await share(batch);
      }}
      confirmPrinted={(id) =>
        adapters.transport.request(connection, capturePaths.labelBatchPrinted(id), {
          method: 'POST',
        })
      }
    />
  );

  if (queueOnly) {
    return (
      <section className="grid gap-4">
        <ScreenHeader
          title={<Trans>Print queue</Trans>}
          onBack={onClose}
          icon={<ListPlus size={18} aria-hidden />}
        />
        {reprint && (
          <div className="kept-card">
            <NativeThermalPrint
              key={reprint.id}
              connection={connection}
              locationId={reprint.locationId}
              batch={reprint}
              canManageLabels
            />
          </div>
        )}
        {loadingPrinter ? (
          <p role="status">
            <Trans>Loading printer settings…</Trans>
          </p>
        ) : (
          printQueue
        )}
        {status && <p role="alert">{status}</p>}
      </section>
    );
  }

  const locationPicker = (
    <LocationPicker
      cache={cache}
      value={location}
      onChange={(value) => {
        setReprint(undefined);
        setLocation(value);
        setId(newId());
      }}
      disabled={busy}
    />
  );
  const switchStockType = (useThermal: boolean) => {
    setThermal(useThermal);
    setReprint(undefined);
  };
  const history = batches.filter(
    (batch) => usesThermalLabelEditor(batch.stock, Boolean(batch.thermal)) === thermal,
  );

  return (
    <section className="grid gap-4">
      <ScreenHeader
        title={<Trans>Print label sheets</Trans>}
        onBack={onClose}
        icon={<Tags size={18} aria-hidden />}
      />
      <Button variant="secondary" className="justify-self-start" onPress={onOpenPrintQueue}>
        <ListPlus size={16} aria-hidden />
        <Trans>View print queue</Trans>
      </Button>
      <div className="kept-card">
        {loadingPrinter ? (
          <p role="status">
            <Trans>Loading printer settings…</Trans>
          </p>
        ) : thermal && location ? (
          <NativeThermalPrint
            key={reprint?.id ?? location}
            connection={connection}
            locationId={location}
            batch={reprint}
            canManageLabels
            sheetSettings={
              <>
                {locationPicker}
                <Button variant="secondary" onPress={() => switchStockType(false)}>
                  <Trans>Office sheets and other stock</Trans>
                </Button>
              </>
            }
          />
        ) : (
          <>
            <DialogTrigger>
              <Button variant="secondary" className="justify-self-start" isDisabled={busy}>
                <Trans>Select printer</Trans>
              </Button>
              <Modal>
                <Dialog title={<Trans>Select printer</Trans>}>
                  {bluetooth && (
                    <PrinterSettingsPanel
                      owner={connection.id}
                      output={bluetooth}
                      onSelect={(printer) => {
                        if (printer.adapter === 'niimbot-b1-pro') switchStockType(true);
                      }}
                    />
                  )}
                  <Select
                    label={t`Labels per US Letter sheet`}
                    items={counts.map((value) => ({ id: value }))}
                    selectedKey={count}
                    onSelectionChange={(key) => {
                      if (key != null) setCount(Number(key));
                      setId(newId());
                    }}
                    isDisabled={busy}
                  >
                    {(option) => <SelectItem id={option.id}>{String(option.id)}</SelectItem>}
                  </Select>
                  {locationPicker}
                  {!thermal && (
                    <Button variant="secondary" onPress={() => switchStockType(true)}>
                      <Trans>Thermal printing</Trans>
                    </Button>
                  )}
                </Dialog>
              </Modal>
            </DialogTrigger>
            {!thermal && (
              <>
                <TemplateLibrary
                  stock={`letter_writable_${count}`}
                  options={DEFAULT_THERMAL_OPTIONS}
                />
                <Button
                  isDisabled={!location || !adapters.media.shareLabelSheet}
                  isPending={busy}
                  onPress={() => void share()}
                >
                  <Printer size={18} aria-hidden />
                  <Trans>Create blank labels</Trans>
                </Button>
              </>
            )}
          </>
        )}
      </div>
      {!loadingPrinter && !(thermal && preferredPrinter) && printQueue}
      {history.length > 0 && (
        <details className="kept-card" key={JSON.stringify([location, thermal])}>
          <summary className="min-h-11 cursor-pointer py-3 font-semibold">
            <Trans>Print history</Trans>
          </summary>
          <ul className="m-0 grid list-none gap-2 p-0">
            {history.map((batch) => (
              <li key={batch.id}>
                <Button
                  variant="secondary"
                  className="kept-phone-row"
                  isDisabled={busy}
                  onPress={() => (thermal ? setReprint(batch) : void share(batch))}
                >
                  <span className="kept-row-lead" aria-hidden>
                    <Printer size={18} />
                  </span>
                  <span className="kept-row-body">
                    <span className="font-semibold">
                      <Trans>Reprint label sheet</Trans>
                    </span>
                    <span className="text-small font-normal text-ink-2">
                      <time dateTime={batch.createdAt}>
                        {new Date(batch.createdAt).toLocaleString()}
                      </time>
                      {batch.labels[0]?.code && (
                        <>
                          {sep()}
                          <bdi className="ltr">{batch.labels[0].code}</bdi>
                        </>
                      )}
                    </span>
                  </span>
                  <ChevronRight size={18} className="kept-row-chevron rtl:rotate-180" aria-hidden />
                </Button>
              </li>
            ))}
          </ul>
        </details>
      )}
      {status && <p role="alert">{status}</p>}
    </section>
  );
}
