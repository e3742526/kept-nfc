import {
  COMPACT_THERMAL_STOCK,
  defaultPrinterProfile,
  hasQr,
  isThermalLabelStock,
  LABEL_STOCKS,
  type LabelPrintSettings,
  MICRO_THERMAL_STOCK,
  supportsDrawerTemplate,
  usesThermalLabelEditor,
} from '@kept/shared';
import { Trans, useLingui } from '@lingui/react/macro';
import { Nfc } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { useErrorText } from '@/components/page';
import { Button } from '@/components/ui/button';
import { Select, SelectItem } from '@/components/ui/select';
import { sep } from '@/lib/format';
import {
  type PrintQueueRequest,
  type PrintQueueRow,
  type QueueTarget,
  webPrintQueue,
} from './queue-label-button';
import { useStockText } from './stock-picker';
import { DEFAULT_THERMAL_OPTIONS } from './thermal/document';
import { printSpec } from './thermal/jobs';
import { isNiimbotStock } from './thermal/niimbot';

export type { PrintQueueRequest, QueueTarget } from './queue-label-button';

export function PrintQueue({
  request = webPrintQueue,
  openBatch,
  confirmPrinted,
  locationName,
  heading = 'h2',
  printerSettings,
  supportsThermalPrinting = false,
  preferredThermalStock,
  scanLabel,
}: {
  request?: PrintQueueRequest;
  openBatch: (id: string) => void | Promise<void>;
  confirmPrinted?: (id: string) => Promise<unknown>;
  locationName: (id: string) => string | undefined;
  heading?: 'h2' | 'h3' | false;
  printerSettings?: ReactNode;
  supportsThermalPrinting?: boolean;
  preferredThermalStock?: string | undefined;
  scanLabel?: {
    read: (signal: AbortSignal) => Promise<QueueTarget | string | undefined>;
    disabled?: boolean;
  };
}) {
  const { t } = useLingui();
  const Heading = heading || 'h2';
  const errorText = useErrorText();
  const [items, setItems] = useState<PrintQueueRow[]>();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<unknown>();
  const [scanNotice, setScanNotice] = useState('');
  const activeScan = useRef<AbortController | null>(null);
  const inFlight = useRef(false);
  const queueVersion = useRef(0);
  const [chosenStock, setStock] = useState<string>();
  const [template, setTemplate] = useState<LabelPrintSettings['template']>('standard');
  const [variant, setVariant] = useState<LabelPrintSettings['variant']>('standard');
  const [chosenPrinter, setPrinter] = useState<'office' | 'thermal'>();
  const allowThermal = supportsThermalPrinting || !!printerSettings;
  const printer = chosenPrinter ?? (allowThermal && preferredThermalStock ? 'thermal' : 'office');
  const defaultThermalStock =
    preferredThermalStock &&
    isNiimbotStock(preferredThermalStock) &&
    usesThermalLabelEditor(preferredThermalStock)
      ? preferredThermalStock
      : COMPACT_THERMAL_STOCK;
  const stock = chosenStock ?? (printer === 'thermal' ? defaultThermalStock : 'letter_writable_12');
  const stockText = useStockText();
  const allowDrawer = supportsDrawerTemplate(stock);
  const showLabelType =
    (stock === COMPACT_THERMAL_STOCK || stock === MICRO_THERMAL_STOCK) &&
    (!allowDrawer || template !== 'drawer');
  const selectedSettings: LabelPrintSettings = {
    stock,
    template: allowDrawer ? template : 'standard',
    variant: showLabelType ? variant : 'standard',
    layout:
      isThermalLabelStock(stock) &&
      ((allowDrawer && template === 'drawer') || (showLabelType && variant === 'identity'))
        ? 'single'
        : null,
  };
  const stocks = LABEL_STOCKS.filter((entry) =>
    allowThermal
      ? printer === 'office'
        ? entry.key.startsWith('letter_writable_')
        : isNiimbotStock(entry.key) && usesThermalLabelEditor(entry.key)
      : confirmPrinted
        ? entry.key.startsWith('letter_writable_')
        : hasQr(entry),
  ).map((entry) => ({ id: entry.key, label: stockText(entry).title }));
  function updateItems(rows: PrintQueueRow[]) {
    // Returning from the NFC reader can trigger a focus refresh before the add completes.
    queueVersion.current += 1;
    setItems(rows);
    setFailure(undefined);
  }
  const reload = useCallback(async () => {
    const version = ++queueVersion.current;
    try {
      const { items } = await request();
      if (version === queueVersion.current) {
        setItems(items);
        setFailure(undefined);
      }
    } catch (error) {
      if (version === queueVersion.current) setFailure(error);
    }
  }, [request]);
  useEffect(() => {
    void reload();
    const refresh = () => void reload();
    window.addEventListener('focus', refresh);
    window.addEventListener('kept-print-queue', refresh);
    return () => {
      window.removeEventListener('focus', refresh);
      window.removeEventListener('kept-print-queue', refresh);
    };
  }, [reload]);
  useEffect(() => () => activeScan.current?.abort(), []);

  async function run(work: () => Promise<void>) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setFailure(undefined);
    setScanNotice('');
    try {
      await work();
    } catch (error) {
      setFailure(error);
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  function scanAndQueue() {
    if (!scanLabel || scanLabel.disabled || inFlight.current || activeScan.current) return;
    const controller = new AbortController();
    activeScan.current = controller;
    void run(async () => {
      try {
        const result = await scanLabel.read(controller.signal);
        if (controller.signal.aborted || !result) return;
        if (typeof result === 'string') {
          setScanNotice(result);
          return;
        }
        const { items } = await request({ action: 'add', ...result });
        if (controller.signal.aborted) return;
        updateItems(items);
        setScanNotice(t`Added to print queue.`);
      } finally {
        activeScan.current = null;
      }
    });
  }

  async function prepare(
    locationId: string,
    kind: QueueTarget['kind'],
    settings: LabelPrintSettings,
    recordId?: string,
  ) {
    const thermal = settings.layout
      ? printSpec(
          settings.stock,
          settings.layout,
          defaultPrinterProfile(),
          {
            ...DEFAULT_THERMAL_OPTIONS,
            ...(settings.template === 'drawer' ? { template: 'drawer' } : {}),
            variant: settings.variant,
          },
          '',
          '',
        )
      : undefined;
    const result = await request({
      action: 'prepare',
      locationId,
      kind,
      stock: settings.stock,
      ...(recordId ? { recordId } : {}),
      ...(thermal ? { thermal } : {}),
    });
    updateItems(result.items);
    if (result.batchId) await openBatch(result.batchId);
  }
  const groups = new Map<string, PrintQueueRow[]>();
  for (const row of items ?? []) {
    const key = `${row.locationId}:${row.kind}`;
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }

  return (
    <section className="grid gap-3 kept-card">
      <div className="flex flex-wrap items-center gap-2">
        {heading && (
          <Heading className="text-title">
            <Trans>Print queue</Trans>
          </Heading>
        )}
        <Button variant="ghost" size="small" isDisabled={busy} onPress={() => void reload()}>
          <Trans>Refresh</Trans>
        </Button>
        {scanLabel && (
          <Button
            variant="secondary"
            isDisabled={busy || scanLabel.disabled}
            onPress={scanAndQueue}
          >
            <Nfc size={16} aria-hidden />
            <Trans>Scan NFC tag</Trans>
          </Button>
        )}
      </div>
      {scanNotice && <p role="status">{scanNotice}</p>}
      {allowThermal && (
        <>
          <Select
            label={t`Printer`}
            selectedKey={printer}
            items={[
              { id: 'office', label: t`AirPrint / share` },
              { id: 'thermal', label: t`NIIMBOT B1 Pro` },
            ]}
            onSelectionChange={(value) => {
              if (value !== 'office' && value !== 'thermal') return;
              setPrinter(value);
              setStock(undefined);
            }}
          >
            {({ id, label }) => <SelectItem id={id}>{label}</SelectItem>}
          </Select>
          {printer === 'thermal' && printerSettings}
        </>
      )}
      {items?.length === 0 && (
        <p>
          <Trans>Your print queue is empty.</Trans>
        </p>
      )}
      {Boolean(items?.length) && (
        <>
          <Select
            label={t`Label stock`}
            items={stocks}
            selectedKey={stock}
            onSelectionChange={(value) => {
              if (value) setStock(String(value));
            }}
          >
            {({ id, label }) => <SelectItem id={id}>{label}</SelectItem>}
          </Select>
          {allowDrawer && (
            <Select
              label={t`Label template`}
              selectedKey={template}
              items={[
                { id: 'standard', label: t`Standard inventory label` },
                { id: 'drawer', label: t`Small-parts drawer` },
              ]}
              onSelectionChange={(value) => setTemplate(value === 'drawer' ? value : 'standard')}
            >
              {({ id, label }) => <SelectItem id={id}>{label}</SelectItem>}
            </Select>
          )}
          {showLabelType && (
            <Select
              label={t`Label type`}
              selectedKey={variant}
              items={[
                { id: 'standard', label: t`Item name and tag indicators` },
                { id: 'identity', label: t`Identification only` },
              ]}
              onSelectionChange={(value) => setVariant(value === 'identity' ? value : 'standard')}
            >
              {({ id, label }) => <SelectItem id={id}>{label}</SelectItem>}
            </Select>
          )}
        </>
      )}
      {[...groups.entries()].map(([key, rows]) => {
        const first = rows[0];
        if (!first) return null;
        const { kind, locationId } = first;
        const batchId = rows.find((row) => row.batchId)?.batchId;
        return (
          <div key={key} className="grid gap-2 rounded-lg border border-line p-3">
            <p className="font-semibold">
              {locationName(locationId) ?? t`Inventory location`}
              {sep()}
              {kind === 'thing' ? t`Items` : t`Places`}
            </p>
            <ul className="grid gap-1">
              {rows.map(({ recordId, name, available, lastUsed }) => {
                const lastStock =
                  lastUsed && LABEL_STOCKS.find(({ key }) => key === lastUsed.stock);
                return (
                  <li className="flex flex-wrap items-center gap-2" key={recordId}>
                    <div className="grid gap-0.5">
                      <bdi>{available ? name || t`Unnamed item` : t`Record unavailable`}</bdi>
                      {available && !batchId && lastUsed && lastStock && (
                        <p className="m-0 text-small text-ink-2">
                          {stockText(lastStock).title}
                          {lastUsed.template === 'drawer' && (
                            <>
                              {sep()}
                              <Trans>Small-parts drawer</Trans>
                            </>
                          )}
                          {lastUsed.variant === 'identity' && (
                            <>
                              {sep()}
                              <Trans>Identification only</Trans>
                            </>
                          )}
                        </p>
                      )}
                    </div>
                    {available && !batchId && lastUsed && lastStock && (
                      <Button
                        size="small"
                        variant="secondary"
                        isDisabled={busy}
                        onPress={() =>
                          void run(() => prepare(locationId, kind, lastUsed, recordId))
                        }
                      >
                        <Trans>Use last print settings</Trans>
                      </Button>
                    )}
                    <Button
                      size="small"
                      variant="ghost"
                      isDisabled={busy}
                      onPress={() =>
                        void run(async () => {
                          updateItems(
                            (await request({ action: 'remove', locationId, kind, recordId })).items,
                          );
                        })
                      }
                    >
                      <Trans>Remove</Trans>
                    </Button>
                  </li>
                );
              })}
            </ul>
            <div className="flex flex-wrap gap-2">
              <Button
                isPending={busy}
                isDisabled={!batchId && !rows.some((row) => row.available)}
                onPress={() =>
                  void run(async () =>
                    batchId ? openBatch(batchId) : prepare(locationId, kind, selectedSettings),
                  )
                }
              >
                {batchId ? <Trans>Open print batch</Trans> : <Trans>Prepare labels</Trans>}
              </Button>
              {batchId && confirmPrinted && (
                <Button
                  variant="secondary"
                  isDisabled={busy}
                  onPress={() =>
                    void run(async () => {
                      await confirmPrinted(batchId);
                      await reload();
                    })
                  }
                >
                  <Trans>Yes, printed OK</Trans>
                </Button>
              )}
            </div>
          </div>
        );
      })}
      {failure !== undefined && <p role="status">{errorText(failure)}</p>}
    </section>
  );
}
