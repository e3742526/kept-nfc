import { parseDeviceLabel, usesThermalLabelEditor } from '@kept/shared';
import { Trans, useLingui } from '@lingui/react/macro';
import { liveQuery } from 'dexie';
import { ChevronRight, Printer } from 'lucide-react';
import { type ReactNode, useEffect, useId, useState } from 'react';
import type { LabelBatch } from '@/api/capture/types';
import { Notice } from '@/components/page';
import { Button } from '@/components/ui/button';
import { sep } from '@/lib/format';
import type { LabelPrefix } from '../prefix-picker';
import { PrintPrefixEditor } from './print-prefix';
import { type PrintManifest, type PrintReceipt, printedLabelIdentifier, printStore } from './store';

export function usePrintReceipts(owner: string, enabled = true): readonly PrintReceipt[] {
  const [snapshot, setSnapshot] = useState<{ owner: string; rows: PrintReceipt[] }>();
  useEffect(() => {
    if (!enabled) return;
    const subscription = liveQuery(() =>
      printStore.receipts.where('owner').equals(owner).toArray(),
    ).subscribe({
      next: (rows) => setSnapshot({ owner, rows }),
      error: () => setSnapshot({ owner, rows: [] }),
    });
    return () => subscription.unsubscribe();
  }, [owner, enabled]);
  return enabled && snapshot?.owner === owner ? snapshot.rows : [];
}

export function PrintHistory({
  jobs,
  batches,
  receipts,
  openBatch,
  changeBatchPrefix,
  localActions,
  collapsed = true,
  disabled,
}: {
  jobs?: readonly PrintManifest[];
  batches?: readonly LabelBatch[] | undefined;
  receipts: readonly PrintReceipt[];
  openBatch?: ((batch: LabelBatch) => void) | undefined;
  changeBatchPrefix?: (batch: LabelBatch, prefix: LabelPrefix) => void;
  localActions?: (job: PrintManifest) => ReactNode;
  collapsed?: boolean;
  disabled: boolean;
}) {
  const { t } = useLingui();
  const group = useId();
  const local = jobs ?? [];
  const ids = new Set(local.map(({ id }) => id));
  const byKey = new Map(receipts.map((receipt) => [receipt.key, receipt]));
  const rows = [
    ...local.map((job) => ({ id: job.id, at: job.prints.at(-1)?.at ?? job.createdAt, job })),
    ...(batches ?? [])
      .filter(({ id }) => !ids.has(id))
      .map((batch) => {
        const receipt = byKey.get(`batch:${batch.id}`);
        return { id: batch.id, at: receipt?.printedAt ?? batch.createdAt, batch, receipt };
      }),
  ].sort((a, b) => b.at.localeCompare(a.at));
  if (rows.length === 0) return null;
  const History = collapsed ? 'details' : 'section';
  return (
    <History
      className={collapsed ? 'rounded-lg border border-line p-3' : 'grid gap-2'}
      aria-label={t`Print history`}
    >
      {collapsed ? (
        <summary className="min-h-11 cursor-pointer py-3 font-semibold">
          <Trans>Print history</Trans>
        </summary>
      ) : (
        <h2 className="m-0 font-semibold">
          <Trans>Print history</Trans>
        </h2>
      )}
      <ul className="m-0 list-none divide-y divide-line rounded-lg border border-line p-0">
        {rows.map((row) => {
          const date = <time dateTime={row.at}>{new Date(row.at).toLocaleString()}</time>;
          if ('job' in row) {
            const { job } = row;
            const printer = job.prints.findLast((entry) => entry.printer)?.printer;
            const first = job.codes[0];
            const identifier = first && printedLabelIdentifier(first, job.printedPrefix);
            return (
              <li key={job.id}>
                <details name={group}>
                  <summary className="min-h-11 cursor-pointer px-3 py-3 text-small">
                    <bdi className="font-mono">
                      {identifier}
                      {sep()}
                      {job.codes.length}
                    </bdi>
                    <span className="block text-ink-2">
                      {date}
                      {sep()}
                      <bdi>{printer ?? t`Printer not recorded`}</bdi>
                    </span>
                  </summary>
                  <div className="grid gap-2 px-3 pb-3">
                    <RegistrationStatus job={job} />
                    {first && first !== identifier && (
                      <p className="m-0 text-small text-ink-2">
                        <Trans>Original label code</Trans> <bdi>{first}</bdi>
                      </p>
                    )}
                    {job.confirmedAt && (
                      <p className="m-0 text-small">
                        <Trans>Print confirmed.</Trans>
                      </p>
                    )}
                    {localActions?.(job)}
                  </div>
                </details>
              </li>
            );
          }
          const { batch, receipt } = row;
          const first = batch.labels[0];
          const original =
            batch.kind === 'blank' &&
            usesThermalLabelEditor(batch.stock, Boolean(batch.thermal)) &&
            first?.alias
              ? parseDeviceLabel(first.alias)
              : null;
          const prefix = receipt?.printedPrefix ?? original?.prefix;
          return (
            <li key={batch.id} className="grid gap-1 p-2">
              <Button
                variant="secondary"
                className="kept-phone-row"
                isDisabled={disabled || !openBatch}
                onPress={() => openBatch?.(batch)}
              >
                <span className="kept-row-lead" aria-hidden>
                  <Printer size={18} />
                </span>
                <span className="kept-row-body">
                  <span className="font-semibold">
                    <Trans>Reprint label sheet</Trans>
                  </span>
                  <span className="text-small font-normal text-ink-2">
                    {date}
                    {first && (
                      <>
                        {sep()}
                        <bdi>
                          {printedLabelIdentifier(
                            first.alias ?? first.code,
                            receipt?.printedPrefix,
                          )}
                        </bdi>
                      </>
                    )}
                    {sep()}
                    <bdi>{receipt?.printer ?? t`Printer not recorded`}</bdi>
                  </span>
                </span>
                <ChevronRight size={18} className="kept-row-chevron rtl:rotate-180" aria-hidden />
              </Button>
              {prefix && changeBatchPrefix && (
                <PrintPrefixEditor
                  prefix={prefix}
                  disabled={disabled}
                  onSave={(value) => changeBatchPrefix(batch, value)}
                />
              )}
            </li>
          );
        })}
      </ul>
    </History>
  );
}

export function RegistrationStatus({ job }: { job: PrintManifest }) {
  if (job.registration === 'registered')
    return (
      <p className="m-0 text-small">
        <Trans>Registered</Trans>
      </p>
    );
  if (job.registration === 'collision')
    return (
      <Notice tone="warn">
        <Trans>
          Series collision. Keep this batch for review, remove any stickers printed from it, and
          prepare a new batch. Use the QR to check an affected sticker because its typed code may
          match another batch.
        </Trans>
      </Notice>
    );
  if (job.registration === 'address-changed')
    return (
      <Notice tone="warn">
        <Trans>
          The permanent label address changed. Ask the server administrator to restore that address
          before retrying registration.
        </Trans>
      </Notice>
    );
  if (job.registration === 'blocked')
    return (
      <Notice tone="warn">
        <Trans>
          The server couldn’t register this batch. Check that you can print labels in this location,
          then retry.
        </Trans>
      </Notice>
    );
  return (
    <Notice tone="warn">
      <Trans>
        Pending registration. Other devices won’t resolve these QR codes until the batch syncs.
      </Trans>
    </Notice>
  );
}
