import { Trans, useLingui } from '@lingui/react/macro';
import { useMemo, useState } from 'react';
import { useErrorText } from '@/components/page';
import { Button } from '@/components/ui/button';
import { Dialog, DialogTrigger, Modal } from '@/components/ui/dialog';
import { Select, SelectItem } from '@/components/ui/select';
import { TickBox } from '@/components/ui/tick-box';
import { useFormat } from '@/lib/format';
import { useQrEncoder } from '../qr';
import { tagChecks } from '../tag-checklist';
import { nativeThermalDocument } from './native';
import { type NativeThermalOutput, PdfButton, saveThermalPdf, ThermalPreview } from './output';
import { thermalPdf } from './pdf';
import {
  RECORD_TEMPLATE_STOCKS,
  type RecordTemplatePurpose,
  type RecordTemplateSource,
  type RecordTemplateStock,
  recordTemplateDocument,
} from './record-template-document';

export function RecordLabelTemplates({
  record,
  initialStock,
  nativeOutput,
}: {
  record: RecordTemplateSource;
  initialStock?: string;
  nativeOutput?: NativeThermalOutput | undefined;
}) {
  const { t } = useLingui();
  const fmt = useFormat();
  const errorText = useErrorText();
  const encode = useQrEncoder();
  const [stock, setStock] = useState<RecordTemplateStock>(
    () => RECORD_TEMPLATE_STOCKS.find((value) => value === initialStock) ?? 'thermal_2x1in',
  );
  const [purpose, setPurpose] = useState<RecordTemplatePurpose>(
    record.kind === 'place' ? 'fixture' : 'temporary',
  );
  const [nfcOverride, setNfc] = useState<boolean>();
  const [uhfOverride, setUhf] = useState<boolean>();
  const linked = tagChecks(record.label);
  const nfc = nfcOverride ?? linked.nfc;
  const uhf = uhfOverride ?? linked.uhf;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const temporary = t`Temporary`;
  const fixture = t`Permanent fixture`;
  const caption = purpose === 'temporary' ? temporary : fixture;
  const preview = useMemo(() => {
    if (!encode) return undefined;
    try {
      return recordTemplateDocument(stock, record.label, { purpose, caption, nfc, uhf }, encode);
    } catch {
      return null;
    }
  }, [stock, record.label, purpose, caption, nfc, uhf, encode]);
  const sizeName = (width: number, height: number, inches: boolean) => {
    const a = fmt.num(width);
    const b = fmt.num(height);
    return inches ? t`${a} × ${b} in` : t`${a} × ${b} mm`;
  };
  const sizes = [
    { id: 'thermal_4x6in', name: sizeName(4, 6, true) },
    { id: 'thermal_2x1in', name: sizeName(2, 1, true) },
    { id: 'thermal_50x20', name: sizeName(50, 20, false) },
  ] satisfies { id: RecordTemplateStock; name: string }[];
  const purposes = [
    { id: 'temporary', name: temporary },
    { id: 'fixture', name: fixture },
  ];

  async function exportLabel() {
    if (!preview || busy) return;
    setBusy(true);
    setError('');
    try {
      if (nativeOutput) await nativeOutput(nativeThermalDocument(preview.doc), true);
      else await saveThermalPdf(await thermalPdf(preview.doc));
    } catch (error) {
      setError(errorText(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="grid min-w-0 gap-3">
      <div className="grid gap-2 sm:grid-cols-2">
        <Select
          label={t`Label size`}
          items={sizes}
          selectedKey={stock}
          onSelectionChange={(key) => {
            const next = RECORD_TEMPLATE_STOCKS.find((value) => value === key);
            if (next) setStock(next);
          }}
        >
          {(item) => <SelectItem id={item.id}>{item.name}</SelectItem>}
        </Select>
        <Select
          label={t`Label use`}
          items={purposes}
          selectedKey={purpose}
          onSelectionChange={(key) => {
            if (key === 'temporary' || key === 'fixture') setPurpose(key);
          }}
        >
          {(item) => <SelectItem id={item.id}>{item.name}</SelectItem>}
        </Select>
      </div>
      {preview && (
        <div className={stock === 'thermal_4x6in' ? 'mx-auto w-full max-w-52' : 'w-full'}>
          <ThermalPreview doc={preview.doc} />
        </div>
      )}
      {preview === null && (
        <p role="status" className="text-small text-ink-2">
          <Trans>
            The QR and complete identifier need more printable space. Check the stock, margins,
            resolution, and label address.
          </Trans>
        </p>
      )}
      {preview?.compactQr && (
        <p className="text-small text-ink-2">
          <Trans>Scan this QR code with SheepKeep.</Trans>
        </p>
      )}
      <fieldset className="grid grid-cols-2 gap-2 rounded-lg border border-line px-3">
        <legend className="px-1 text-small font-semibold">
          <Trans>Printed tag checklist</Trans>
        </legend>
        <TickBox isSelected={nfc} onChange={setNfc}>
          NFC
        </TickBox>
        <TickBox isSelected={uhf} onChange={setUhf}>
          UHF
        </TickBox>
      </fieldset>
      <PdfButton isDisabled={busy || !preview} onPress={() => void exportLabel()} />
      {error && <p role="status">{error}</p>}
    </div>
  );
}

export function RecordLabelTemplatesButton({
  record,
  nativeOutput,
}: {
  record: RecordTemplateSource;
  nativeOutput?: NativeThermalOutput | undefined;
}) {
  return (
    <DialogTrigger>
      <Button variant="secondary">
        <Trans>Preview label sizes</Trans>
      </Button>
      <Modal>
        <Dialog title={<Trans>Label templates</Trans>}>
          <RecordLabelTemplates record={record} nativeOutput={nativeOutput} />
        </Dialog>
      </Modal>
    </DialogTrigger>
  );
}
