import {
  canonicalJson,
  createDeviceLabelBatch,
  deviceLabelReference,
  type PrinterProfile,
  parseDeviceLabel,
  type ThermalBatchSpec,
} from '@kept/shared';
import Dexie, { type Table } from 'dexie';
import type { CreateLabelBatchBody, LabelBatch } from '@/api/capture/types';
import type { ThermalContent } from './document';

export type PrintState =
  | 'opened'
  | 'submitted'
  | 'cancelled'
  | 'failed'
  | 'partial'
  | 'confirmed'
  | 'connecting'
  | 'printer-completed'
  | 'uncertain';
export type Registration = 'pending' | 'registered' | 'collision' | 'address-changed' | 'blocked';

export type PrintManifest = {
  id: string;
  owner: string;
  locationId: string;
  prefix: string;
  series: string;
  origin: string;
  stock: string;
  spec: ThermalBatchSpec;
  createdAt: string;
  codes: string[];
  registration: Registration;
  /** Display text can be edited without reallocating the guarded alias in codes. */
  printedPrefix?: string;
  copies?: number;
  prints: { at: string; state: PrintState; printer?: string }[];
  confirmedAt?: string;
  confirmationSynced?: boolean;
};

export type PrintPreferences = {
  owner: string;
  profiles: PrinterProfile[];
  profileId: string;
  systemSelected?: boolean;
  stock: string;
  address?: string | undefined;
};

export type PrintReceipt = {
  owner: string;
  key: string;
  state?: PrintState;
  printer?: string;
  printedAt?: string;
  printedPrefix?: string;
};

export const PRINTED_PREFIX = /^[A-Z0-9]{1,12}$/;

export function printedLabelIdentifier(code: string, prefix: string | undefined): string {
  const original = prefix && parseDeviceLabel(code);
  return original ? `${prefix}${original.code.slice(3)}` : code;
}

class PrintStore extends Dexie {
  declare jobs: Table<PrintManifest, string>;
  declare preferences: Table<PrintPreferences, string>;
  declare receipts: Table<PrintReceipt, [string, string]>;

  constructor(options?: ConstructorParameters<typeof Dexie>[1]) {
    // The offline inventory orphan scanner owns the kept-* database namespace.
    super('sheepkeep-thermal-printing', options);
    this.version(1).stores({
      jobs: 'id, [owner+locationId], &[owner+prefix+series]',
      preferences: 'owner',
    });
    // Leave this index non-unique so upgrading opens even if old profiles reserved the same code.
    this.version(2).stores({
      jobs: 'id, [owner+locationId], &[owner+prefix+series], [origin+prefix+series]',
    });
    // Registered and cached labels already have identities. Only their local output state is new.
    this.version(3).stores({ receipts: '[owner+key]' });
  }
}

export { PrintStore };
export const printStore = new PrintStore();

export async function createPrintManifest(
  store: PrintStore,
  input: Pick<
    PrintManifest,
    'owner' | 'locationId' | 'prefix' | 'origin' | 'stock' | 'spec' | 'printedPrefix' | 'copies'
  >,
  count: number,
): Promise<PrintManifest> {
  return store.transaction('rw', store.jobs, async () => {
    const reserved = new Set<string>();
    const readReserved = (index: string, scope: string) =>
      store.jobs
        .where(index)
        .between([scope, input.prefix, Dexie.minKey], [scope, input.prefix, Dexie.maxKey])
        .eachKey((key) => {
          const series = Array.isArray(key) ? key[2] : undefined;
          if (typeof series === 'string') reserved.add(series);
        });
    await Promise.all([
      readReserved('[origin+prefix+series]', input.origin),
      readReserved('[owner+prefix+series]', input.owner),
    ]);
    const batch = createDeviceLabelBatch(input.prefix, count, (_prefix, series) =>
      reserved.has(series),
    );
    const manifest: PrintManifest = {
      ...input,
      id: batch.id,
      series: batch.batchId,
      codes: batch.labels.map((label) => label.code),
      createdAt: new Date().toISOString(),
      registration: 'pending',
      prints: [],
    };
    await store.jobs.add(manifest);
    return manifest;
  });
}

export function registrationBody(job: PrintManifest): CreateLabelBatchBody {
  return {
    id: job.id,
    locationId: job.locationId,
    kind: 'blank',
    series: { prefix: job.prefix, id: job.series, origin: job.origin },
    blankCount: job.codes.length,
    stock: job.stock,
    thermal: job.spec,
  };
}

export function manifestLabels(job: PrintManifest): ThermalContent[] {
  return job.codes.map((code) => ({
    identifier: printedLabelIdentifier(code, job.printedPrefix),
    url: `${job.origin}/l/${deviceLabelReference(code, job.id)}`,
    name: job.spec.category,
    category: job.spec.category,
    writeIn: job.prefix === 'TMP' && !job.spec.category,
    contents: job.spec.contents,
    drawerContents: job.spec.contents,
  }));
}

export function batchLabels({
  labels,
  category,
  contents,
  printedPrefix,
}: {
  labels: readonly LabelBatch['labels'][number][];
  category?: string | undefined;
  contents?: string | undefined;
  printedPrefix?: string | undefined;
}): ThermalContent[] {
  return labels.map((label) => ({
    identifier: printedLabelIdentifier(label.alias ?? label.code, printedPrefix),
    url: label.url,
    name: label.name || category,
    writeIn: label.kind === 'blank' && label.alias?.startsWith('TMP-') && !category,
    location: label.path,
    barcode: label.barcode,
    contents: contents || label.model,
    category: label.category || category,
    drawerContents: contents || label.drawerContents || label.name,
    drawerPosition: label.drawerPosition,
    nfc: label.nfc,
    uhf: label.uhf,
  }));
}

export function matchedRegistration(job: PrintManifest, batch: LabelBatch): boolean {
  const expected = manifestLabels(job);
  return (
    batch.id === job.id &&
    batch.kind === 'blank' &&
    batch.locationId === job.locationId &&
    batch.stock === job.stock &&
    batch.startCell === 1 &&
    canonicalJson(batch.thermal) === canonicalJson(job.spec) &&
    batch.labels.length === expected.length &&
    batch.labels.every((label, i) => label.alias === job.codes[i] && label.url === expected[i]?.url)
  );
}

export async function recordPrint(
  store: PrintStore,
  id: string,
  state: PrintState,
  wholeBatchCompleted = false,
  printer?: string,
) {
  return store.jobs
    .where('id')
    .equals(id)
    .modify((row) => {
      const at = new Date().toISOString();
      row.prints.push({ at, state, ...(printer ? { printer } : {}) });
      if (state === 'confirmed' || wholeBatchCompleted) row.confirmedAt ??= at;
    });
}

export async function updatePrintReceipt(
  store: PrintStore,
  owner: string,
  key: string,
  changes: Partial<Omit<PrintReceipt, 'owner' | 'key'>>,
) {
  // A concurrent prefix edit and print result each retain the other's fields.
  await store.transaction('rw', store.receipts, async () => {
    const prior = await store.receipts.get([owner, key]);
    await store.receipts.put({ ...prior, owner, key, ...changes });
  });
}
