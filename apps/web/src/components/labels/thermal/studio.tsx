import {
  COMPACT_THERMAL_STOCK,
  defaultPrinterProfile,
  deviceLabelReference,
  isThermalLabelStock,
  MICRO_THERMAL_STOCK,
  type PrinterProfile,
  profileForBatch,
  savePrinterStock,
  supportsDrawerTemplate,
  ThermalBatchSpecSchema,
  type ThermalLayout,
  type WorkshopIcon,
} from '@kept/shared';
import { Trans, useLingui } from '@lingui/react/macro';
import { liveQuery } from 'dexie';
import { type ReactNode, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { CreateLabelBatchBody, LabelBatch, LabelCellContent } from '@/api/capture/types';
import { isApiError } from '@/api/client';
import { ErrorState, Notice, useErrorText } from '@/components/page';
import { Button } from '@/components/ui/button';
import { useConfirm } from '@/components/ui/confirm';
import { Dialog, DialogTrigger, Modal } from '@/components/ui/dialog';
import { TextField } from '@/components/ui/text-field';
import { sep } from '@/lib/format';
import { useOnline } from '@/lib/online';
import { useQrEncoder } from '../qr';
import type { PrintApi } from './api';
import {
  calibrationDocument,
  DEFAULT_THERMAL_OPTIONS,
  type ThermalDocument,
  ThermalFitError,
  type ThermalOptions,
  thermalDocument,
} from './document';
import { knownLabelAddress, printSpec, syncPrintConfirmation, syncPrintManifest } from './jobs';
import { LabelTools } from './label-tools';
import { nativeThermalDocument } from './native';
import {
  fitsNiimbotStock,
  isNiimbotStock,
  NIIMBOT_COPY_LIMIT,
  NIIMBOT_PAGE_LIMIT,
  type NiimbotOutput,
  niimbotJob,
  thermalPrinterOnStock,
} from './niimbot';
import { isNiimbotError, NiimbotSettings, useNiimbotErrorText } from './niimbot-settings';
import {
  BrowserPrintPages,
  canBrowserPrint,
  type NativeThermalOutput,
  PdfButton,
  saveThermalPdf,
  ThermalPreview,
} from './output';
import { thermalPdf } from './pdf';
import { Choices, HandwritingLines, PrintNumber, ThermalSettings } from './settings';
import {
  batchLabels,
  createPrintManifest,
  manifestLabels,
  type PrintManifest,
  type PrintState,
  printStore,
  recordPrint,
} from './store';

export type ThermalSource = Omit<CreateLabelBatchBody, 'stock' | 'thermal' | 'dryRun'>;
const initialStock = COMPACT_THERMAL_STOCK;
const stocksMatch = (stock: string, layout: ThermalLayout) =>
  stock === 'thermal_4x6in' ? layout : 'single';

type RenderLabel = (
  stock: string,
  layout: ThermalLayout,
  profile: PrinterProfile,
) => ThermalDocument;

type Prepared =
  | { kind: 'calibration'; doc: ThermalDocument }
  | { kind: 'cached'; doc: ThermalDocument; label: LabelCellContent }
  | { kind: 'local'; job: PrintManifest; doc: ThermalDocument }
  | { kind: 'server'; batch: LabelBatch; doc: ThermalDocument };
type PreparedJob = Prepared & {
  stock: string;
  queue?: string | undefined;
  render: RenderLabel;
  printerId: string;
  layoutError?: string | undefined;
};

function receiptKey(prepared: Prepared) {
  if (prepared.kind === 'server') return `batch:${prepared.batch.id}`;
  if (prepared.kind === 'cached') return `label:${prepared.label.url}`;
}

function observedAttempt(state: PrintState | undefined): PrintState | null {
  return state === 'connecting' ? 'uncertain' : (state ?? null);
}

export function ThermalStudio({
  owner,
  source,
  api,
  nativeOutput,
  bluetooth,
  simplifyBluetooth = false,
  sheetSettings,
  canManageLabels,
  cachedLabel,
  batch,
  reprintStock,
  suggestIcon,
  onSaved,
}: {
  owner: string;
  source: ThermalSource;
  api: PrintApi;
  nativeOutput?: NativeThermalOutput | undefined;
  bluetooth?: NiimbotOutput | undefined;
  simplifyBluetooth?: boolean;
  sheetSettings?: ReactNode;
  canManageLabels?: boolean | undefined;
  cachedLabel?: LabelCellContent | undefined;
  batch?: LabelBatch | undefined;
  reprintStock?: string | undefined;
  suggestIcon?: ((photo: File) => Promise<WorkshopIcon | undefined>) | undefined;
  onSaved?: (batch: LabelBatch) => void;
}) {
  const { t } = useLingui();
  const errorText = useErrorText();
  const bluetoothErrorText = useNiimbotErrorText();
  const confirmDialog = useConfirm();
  const encode = useQrEncoder();
  const online = useOnline();
  const hasNativeOutput = !!nativeOutput;
  const usesNativePrinter = !!bluetooth || hasNativeOutput;
  const [address, setAddress] = useState('');
  const [profile, setProfile] = useState(defaultPrinterProfile);
  const [profiles, setProfiles] = useState<PrinterProfile[]>([]);
  const [systemSelected, setSystemSelected] = useState(false);
  const [printerReady, setPrinterReady] = useState(!usesNativePrinter);
  const [stock, setStock] = useState(reprintStock ?? batch?.stock ?? initialStock);
  const [layout, setLayout] = useState(() =>
    stocksMatch(stock, batch?.thermal?.layout ?? 'single'),
  );
  const [editorOptions, setEditorOptions] = useState(
    batch?.thermal?.options ?? DEFAULT_THERMAL_OPTIONS,
  );
  const [temporaryHandwriting, setTemporaryHandwriting] = useState(4);
  const [mode, setMode] = useState<'temporary' | 'category'>('temporary');
  const [prefix, setPrefix] = useState('GEN');
  const [count, setCount] = useState(source.blankCount ?? 1);
  const [category, setCategory] = useState(batch?.thermal?.category ?? '');
  const [contents, setContents] = useState(batch?.thermal?.contents ?? '');
  const [loaded, setLoaded] = useState<{ labels: LabelCellContent[] } | { error: unknown } | null>(
    null,
  );
  const [previewRetry, setPreviewRetry] = useState(0);
  const [jobs, setJobs] = useState<PrintManifest[]>([]);
  const [selected, setSelected] = useState<PreparedJob | null>(null);
  const historyGroup = useId();
  const preparedRegion = useRef<HTMLElement>(null);
  const focusReprint = useRef(false);
  const [pdf, setPdf] = useState<Uint8Array<ArrayBuffer> | null>(null);
  const [attempt, setAttempt] = useState<PrintState | null>(null);
  const [outputNotRecorded, setOutputNotRecorded] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const inFlight = useRef(false);
  const bluetoothActive = useRef(false);
  const [firstPage, setFirstPage] = useState(1);
  const [lastPage, setLastPage] = useState(1);
  const [copies, setCopies] = useState(1);
  const [reported, setReported] = useState<number>();
  const destinationChosen = !bluetooth || !!profile.id || systemSelected;
  const bluetoothSelected = profile.adapter === 'niimbot-b1-pro';
  const bluetoothId = bluetoothSelected ? profile.bluetoothId : undefined;
  const simple = simplifyBluetooth && !!bluetooth && !!bluetoothId;
  const compactSheet = !!sheetSettings;
  const selectedDocument = selected?.layoutError ? undefined : selected?.doc;
  const bluetoothReady = !!(
    bluetooth &&
    bluetoothId &&
    selected &&
    selected.printerId === profile.id &&
    selectedDocument &&
    fitsNiimbotStock(selected.stock, selectedDocument)
  );
  const pageCount = selectedDocument?.pages.length ?? 0;
  const validPageRange =
    Number.isInteger(firstPage) &&
    Number.isInteger(lastPage) &&
    firstPage >= 1 &&
    lastPage >= firstPage &&
    lastPage <= pageCount &&
    lastPage - firstPage + 1 <= NIIMBOT_PAGE_LIMIT;
  const validCopies = Number.isInteger(copies) && copies >= 1 && copies <= NIIMBOT_COPY_LIMIT;

  const selectedJobId = selected?.kind === 'local' ? selected.job.id : undefined;
  const locationId = source.locationId;
  const newNumbered = source.kind === 'blank' && !batch;
  const temporary = newNumbered && mode === 'temporary';
  const options = useMemo(
    () => (temporary ? { ...editorOptions, handwriting: temporaryHandwriting } : editorOptions),
    [editorOptions, temporary, temporaryHandwriting],
  );
  const seriesPrefix = mode === 'temporary' ? 'TMP' : prefix;
  const draftCategory = mode === 'category' || batch ? category.trim() : '';
  const draftContents = contents.trim();
  const spec = printSpec(stock, layout, profile, options, draftCategory, draftContents);

  function setOptions(next: ThermalOptions) {
    if (temporary) setTemporaryHandwriting(next.handwriting);
    setEditorOptions(temporary ? { ...next, handwriting: editorOptions.handwriting } : next);
  }

  useEffect(
    () => () => {
      if (bluetoothActive.current) void bluetooth?.cancel().catch(() => {});
    },
    [bluetooth],
  );

  // biome-ignore lint/correctness/useExhaustiveDependencies: language changes must preserve the current destination.
  useEffect(() => {
    let active = true;
    void printStore.preferences
      .get(owner)
      .then((row) => {
        if (!active) return;
        if (row) {
          setProfiles(row.profiles);
          if (row.address) setAddress((current) => current || row.address || '');
        }
        setPrinterReady(true);
        setSystemSelected(row?.systemSelected === true);
        const saved = row?.profiles.find(
          (item) =>
            item.id === row.profileId && (item.adapter !== 'niimbot-b1-pro' || usesNativePrinter),
        );
        if (saved?.adapter === 'niimbot-b1-pro') {
          const requestedStock = reprintStock ?? batch?.stock ?? row?.stock;
          const nextStock =
            requestedStock && isNiimbotStock(requestedStock) ? requestedStock : saved.stock;
          setProfile(thermalPrinterOnStock(saved, nextStock));
          setStock(nextStock);
          setLayout('single');
        } else if (reprintStock) {
          if (saved) setProfile(thermalPrinterOnStock(saved, reprintStock));
        } else if (batch?.thermal) {
          const rendering = profileForBatch(batch.stock, batch.thermal);
          setProfile(
            saved
              ? { ...saved, ...rendering, id: saved.id, name: saved.name, media: saved.media }
              : rendering,
          );
        } else if (batch && saved && isNiimbotStock(batch.stock)) {
          setProfile(thermalPrinterOnStock(saved, batch.stock));
        } else if (row && isThermalLabelStock(row.stock)) {
          const printer = saved && thermalPrinterOnStock(saved, row.stock);
          if (printer) setProfile(printer);
          if (!batch) {
            setStock(row.stock);
            setLayout(stocksMatch(row.stock, printer?.layout ?? 'single'));
          }
        }
      })
      .catch(() => {
        if (active) setProblem(t`Could not load printer settings.`);
      });
    void api
      .address()
      .then(knownLabelAddress)
      .then(async (value) => {
        if (active) setAddress(value);
        await printStore.transaction('rw', printStore.preferences, async () => {
          const row = await printStore.preferences.get(owner);
          await printStore.preferences.put({
            owner,
            profiles: [],
            profileId: '',
            stock: initialStock,
            ...row,
            address: value,
          });
        });
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [api, owner, batch, reprintStock, usesNativePrinter]);

  useEffect(() => {
    let active = true;
    const refresh = async () => {
      const local = await printStore.jobs
        .where('[owner+locationId]')
        .equals([owner, locationId])
        .toArray();
      if (active) setJobs(local.sort((a, b) => b.createdAt.localeCompare(a.createdAt)));
      if (!online) return;
      for (const job of local) {
        if (!active) return;
        if (
          job.registration !== 'pending' &&
          !(job.registration === 'registered' && job.confirmedAt && !job.confirmationSynced)
        )
          continue;
        const synced = await syncPrintManifest(job, api);
        if (active) {
          setJobs((old) => old.map((row) => (row.id === synced.id ? synced : row)));
          setSelected((old) =>
            old?.kind === 'local' && old.job.id === synced.id ? { ...old, job: synced } : old,
          );
        }
      }
    };
    void refresh().catch(() => {});
    return () => {
      active = false;
    };
  }, [api, owner, locationId, online]);

  useEffect(() => {
    if (!selectedJobId) return;
    const subscription = liveQuery(() => printStore.jobs.get(selectedJobId)).subscribe({
      next(job) {
        setSelected((old) => {
          if (old?.kind !== 'local' || old.job.id !== selectedJobId) return old;
          const registration = job?.registration ?? 'blocked';
          return old.job.registration === registration
            ? old
            : { ...old, job: job ?? { ...old.job, registration } };
        });
      },
      error() {
        setSelected((old) =>
          old?.kind === 'local' && old.job.id === selectedJobId
            ? { ...old, job: { ...old.job, registration: 'blocked' } }
            : old,
        );
      },
    });
    return () => subscription.unsubscribe();
  }, [selectedJobId]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: reconnecting or requesting a retry reloads the draft.
  useEffect(() => {
    if (newNumbered || batch) return;
    let active = true;
    setLoaded(null);
    void api
      .preview({ ...source, stock: initialStock })
      .then((out) => {
        if (active) setLoaded({ labels: out.labels });
      })
      .catch((error: unknown) => {
        if (active) setLoaded({ error });
      });
    return () => {
      active = false;
    };
  }, [api, source, newNumbered, batch, online, previewRetry]);

  const offlineLabel =
    !batch &&
    cachedLabel &&
    (!online ||
      (loaded && 'error' in loaded && isApiError(loaded.error) && loaded.error.code === 'offline'))
      ? cachedLabel
      : undefined;
  const labels =
    batch?.labels ??
    (offlineLabel ? [offlineLabel] : loaded && 'labels' in loaded ? loaded.labels : undefined);
  const currentLabels = selected?.kind === 'server' ? selected.batch.labels : labels;
  const currentLabel = currentLabels
    ? currentLabels.length === 1 && currentLabels[0]?.targetId
      ? currentLabels[0].code
      : undefined
    : cachedLabel?.code;
  const templateCell = currentLabels
    ? currentLabels.length === 1
      ? currentLabels[0]
      : undefined
    : cachedLabel;
  const templateRecord =
    templateCell?.targetId && templateCell.kind !== 'blank'
      ? { kind: templateCell.kind, label: batchLabels({ labels: [templateCell] })[0] }
      : undefined;

  const preview = useMemo(() => {
    if (!encode) return null;
    const example = `${seriesPrefix}-A09Z-0001`;
    const exampleUrl = address
      ? `${address}/l/${deviceLabelReference(example, '00000000-0000-4000-8000-010203040506')}`
      : 'https://labels.example.org/l/TMP-A09Z-0001-010203040506';
    const previewLabels = newNumbered
      ? Array.from({ length: Math.max(1, Math.min(12, count)) }, () => ({
          identifier: example,
          url: exampleUrl,
          name: draftCategory || undefined,
          category: draftCategory || undefined,
          writeIn: mode === 'temporary',
          contents: draftContents,
        }))
      : batchLabels({
          labels: labels?.slice(0, 12) ?? [],
          category: draftCategory,
          contents: draftContents,
        });
    if (previewLabels.length === 0) return null;
    try {
      return { doc: thermalDocument(stock, layout, profile, options, previewLabels, encode) };
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) };
    }
  }, [
    address,
    draftCategory,
    draftContents,
    count,
    encode,
    labels,
    layout,
    mode,
    newNumbered,
    options,
    profile,
    seriesPrefix,
    stock,
  ]);

  // The iPhone app draws its own PDF from the document, so only the web renders one here.
  const nativePdf = hasNativeOutput;
  useEffect(() => {
    const controller = new AbortController();
    setPdf(null);
    if (selectedDocument && !nativePdf) {
      void thermalPdf(selectedDocument, controller.signal)
        .then((bytes) => {
          if (!controller.signal.aborted) setPdf(bytes);
        })
        .catch(() => {
          if (!controller.signal.aborted) setProblem(t`Couldn’t prepare the PDF.`);
        });
    }
    return () => controller.abort();
  }, [selectedDocument, nativePdf, t]);

  const show = async (prepared: Prepared, render: RenderLabel, physicalStock = stock) => {
    const key = receiptKey(prepared);
    const latest = bluetooth && key ? await printStore.receipts.get([owner, key]) : undefined;
    setPdf(null);
    const target: PreparedJob = {
      ...prepared,
      stock: physicalStock,
      queue: profile.queue?.trim(),
      render,
      printerId: profile.id,
    };
    const previousAttempt = observedAttempt(latest?.state);
    setSelected(target);
    setAttempt(previousAttempt);
    setOutputNotRecorded(false);
    setConfirmed(false);
    setReported(undefined);
    setFirstPage(1);
    setLastPage(Math.min(prepared.doc.pages.length, NIIMBOT_PAGE_LIMIT));
    return { target, previousAttempt };
  };

  useEffect(() => {
    if (!selected || !focusReprint.current) return;
    focusReprint.current = false;
    preparedRegion.current?.focus();
  }, [selected]);

  async function run(task: () => Promise<void>) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setProblem('');
    try {
      await task();
    } catch (error) {
      setProblem(
        error instanceof ThermalFitError
          ? t`The QR and complete identifier need more printable space.`
          : errorText(error),
      );
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  async function remember(saved?: PrinterProfile, physicalStock = stock, chosenId?: string) {
    const profilesAfterSave = await printStore.transaction(
      'rw',
      printStore.preferences,
      async () => {
        const prior = await printStore.preferences.get(owner);
        const list = prior?.profiles ?? [];
        // Preparing a job with a different output should not replace the saved Bluetooth default.
        if (
          !saved &&
          chosenId === undefined &&
          prior?.profileId !== profile.id &&
          list.some((item) => item.id === prior?.profileId && item.adapter === 'niimbot-b1-pro')
        )
          return;
        const next = saved ? [...list.filter((item) => item.id !== saved.id), saved] : list;
        await printStore.preferences.put({
          owner,
          stock: physicalStock,
          profileId: chosenId ?? saved?.id ?? profile.id,
          systemSelected:
            chosenId === '' || (chosenId === undefined && !saved && prior?.systemSelected === true),
          profiles: next,
          address: address || prior?.address,
        });
        return next;
      },
    );
    if (saved && profilesAfterSave) {
      setProfiles(profilesAfterSave);
      applyDestination(saved, physicalStock);
    }
  }

  function applyDestination(printer: PrinterProfile, nextStock: string) {
    const next = thermalPrinterOnStock(printer, nextStock);
    const nextLayout = stocksMatch(nextStock, next.layout);
    setProfile(next);
    setSystemSelected(!next.id);
    setStock(nextStock);
    setLayout(nextLayout);
    setPrinterReady(true);
    if (!selected) return;
    setPdf(null);
    try {
      // A prepared batch retains the labels and layout options it was created with.
      const doc = selected.render(nextStock, nextLayout, next);
      setSelected({
        ...selected,
        doc,
        stock: nextStock,
        // Keep a prepared job's system queue unless the printer selection changes.
        queue: selected.printerId === next.id ? selected.queue : next.queue?.trim(),
        printerId: next.id,
        layoutError: undefined,
      });
      if (selected.printerId !== next.id || selected.doc.pages.length !== doc.pages.length) {
        setFirstPage(1);
        setLastPage(Math.min(doc.pages.length, NIIMBOT_PAGE_LIMIT));
      }
    } catch {
      setSelected({
        ...selected,
        layoutError: t`The QR and complete identifier need more printable space.`,
      });
    }
  }

  function destinationStock(printer: PrinterProfile) {
    if (printer.adapter === 'niimbot-b1-pro') {
      const requestedStock = selected?.stock ?? stock;
      return isNiimbotStock(requestedStock) ? requestedStock : printer.stock;
    }
    return printer.id ? printer.stock : (selected?.stock ?? stock);
  }

  function restore(id: string) {
    const printer = profiles.find((entry) => entry.id === id) ?? defaultPrinterProfile();
    const nextStock = destinationStock(printer);
    void run(async () => {
      await remember(undefined, nextStock, printer.id);
      applyDestination(printer, nextStock);
    });
  }

  function applyPrinterSettings(next: PrinterProfile[], selectedPrinter?: PrinterProfile) {
    setProfiles(next);
    if (selectedPrinter) {
      applyDestination(selectedPrinter, destinationStock(selectedPrinter));
    } else if (bluetoothSelected && !next.some((item) => item.id === profile.id)) {
      applyDestination(defaultPrinterProfile(), stock);
      setSystemSelected(false);
    }
  }

  function labelRenderer(
    labels: ReturnType<typeof batchLabels>,
    qr: NonNullable<typeof encode>,
    settings = options,
  ): RenderLabel {
    return (stock, layout, profile) =>
      thermalDocument(stock, layout, profile, settings, labels, qr);
  }

  async function prepare() {
    if (!encode) return;
    const settings = ThermalBatchSpecSchema.parse(spec);
    // Existing server labels can still print when local browser storage is unavailable.
    await remember().catch(() => {});
    if (newNumbered) {
      // Persist first so even an unexpected render or network failure keeps the reservation.
      let job = await createPrintManifest(
        printStore,
        {
          owner,
          locationId,
          prefix: seriesPrefix,
          origin: knownLabelAddress(address),
          stock,
          spec: settings,
        },
        count,
      );
      setJobs((old) => [job, ...old]);
      const render = labelRenderer(manifestLabels(job), encode);
      const doc = render(stock, layout, profile);
      if (online) job = await syncPrintManifest(job, api);
      setJobs((old) => old.map((row) => (row.id === job.id ? job : row)));
      return show({ kind: 'local', doc, job }, render);
    }
    if (offlineLabel) {
      const render = labelRenderer(batchLabels({ labels: [offlineLabel] }), encode);
      return show(
        { kind: 'cached', doc: render(stock, layout, profile), label: offlineLabel },
        render,
      );
    }
    const ready = batch ?? (await api.create({ ...source, stock, thermal: settings })).batch;
    const contents = batchLabels({
      labels: ready.labels,
      category: settings.category,
      contents: settings.contents,
    });
    const render = labelRenderer(contents, encode);
    const prepared = await show(
      { kind: 'server', doc: render(stock, layout, profile), batch: ready },
      render,
    );
    onSaved?.(ready);
    return prepared;
  }

  async function openJob(job: PrintManifest, useSelectedStock = false) {
    if (!encode) return;
    job = (await printStore.jobs.get(job.id)) ?? { ...job, registration: 'blocked' };
    const render = labelRenderer(manifestLabels(job), encode, job.spec.options);
    const physicalStock =
      useSelectedStock || (bluetoothSelected && !isNiimbotStock(job.stock)) ? stock : job.stock;
    const printer =
      useSelectedStock || bluetoothSelected
        ? thermalPrinterOnStock(profile, physicalStock)
        : profileForBatch(job.stock, job.spec);
    const doc = render(
      physicalStock,
      useSelectedStock ? layout : stocksMatch(physicalStock, printer.layout),
      printer,
    );
    focusReprint.current = true;
    await show({ kind: 'local', doc, job }, render, physicalStock);
    setAttempt(observedAttempt(job.prints.at(-1)?.state));
  }

  async function sync(job: PrintManifest) {
    const next = await syncPrintManifest(job, api);
    setJobs((old) => old.map((row) => (row.id === next.id ? next : row)));
    setSelected((old) =>
      old?.kind === 'local' && old.job.id === next.id ? { ...old, job: next } : old,
    );
  }

  async function mark(state: PrintState, target = selected, wholeBatchCompleted = false) {
    const key = target && receiptKey(target);
    if (bluetoothId && key) await printStore.receipts.put({ owner, key, state });
    if (target?.kind === 'local') {
      const count = await recordPrint(printStore, target.job.id, state, wholeBatchCompleted);
      if (!count) throw new Error('Print job is missing');
      const row = await printStore.jobs.get(target.job.id).catch(() => undefined);
      if (row) setJobs((old) => old.map((job) => (job.id === row.id ? row : job)));
    }
    setAttempt(state);
    setOutputNotRecorded(false);
  }

  async function recordOutput(state: PrintState, target: PreparedJob, wholeBatchCompleted = false) {
    try {
      await mark(state, target, wholeBatchCompleted);
      return true;
    } catch {
      setAttempt(null);
      setOutputNotRecorded(true);
      return false;
    }
  }

  async function outputAllowed(target = selected) {
    if (!target) return false;
    if (target.kind !== 'local') return true;
    const cached = await printStore.jobs.get(target.job.id);
    if (cached?.registration === 'pending' || cached?.registration === 'registered') return true;
    const job = cached ?? { ...target.job, registration: 'blocked' as const };
    setSelected({ ...target, job });
    setJobs((rows) => rows.map((row) => (row.id === job.id ? job : row)));
    return false;
  }

  async function print(fresh?: { target: PreparedJob; previousAttempt: PrintState | null }) {
    const target = fresh?.target ?? selected;
    const previous = fresh ? fresh.previousAttempt : attempt;
    const from = fresh ? 1 : firstPage;
    const to = fresh && target ? target.doc.pages.length : lastPage;
    if (
      !target ||
      target.layoutError ||
      !printerReady ||
      !destinationChosen ||
      target.printerId !== profile.id
    )
      return;
    if (!(await outputAllowed(target))) return;
    if (
      ((!fresh && outputNotRecorded) || previous === 'uncertain' || previous === 'partial') &&
      !(await confirmDialog({
        title: t`Print these labels again?`,
        body: t`Check the printer output first. Printing again can produce duplicate labels.`,
        confirmLabel: t`Print`,
      }))
    )
      return;

    if (bluetoothSelected) {
      if (
        !bluetooth ||
        !bluetoothId ||
        !fitsNiimbotStock(target.stock, target.doc) ||
        (fresh ? to > NIIMBOT_PAGE_LIMIT : !validPageRange) ||
        !validCopies
      )
        return;
      const job = niimbotJob(target.stock, target.doc, from, to, copies, profile.darkness ?? 3);
      await mark('connecting', target);
      bluetoothActive.current = true;
      setReported(undefined);
      let state: PrintState;
      let printerError = '';
      try {
        // The printer's own page counter, as it advances: labels printed, not data sent.
        const result = await bluetooth.print(bluetoothId, job, ({ completed }) =>
          setReported(completed),
        );
        setReported(result.completed);
        state =
          result.state === 'completed'
            ? result.completed >= job.pages.length * job.copies
              ? 'printer-completed'
              : 'uncertain'
            : result.state;
      } catch (error) {
        // A response lost after dispatch cannot distinguish a print from a dropped connection.
        // Native NIIMBOT errors only escape before a print job has been started.
        state = isNiimbotError(error) ? 'failed' : 'uncertain';
        printerError = bluetoothErrorText(error);
      } finally {
        bluetoothActive.current = false;
      }
      const wholeBatchCompleted =
        state === 'printer-completed' && from === 1 && to === target.doc.pages.length;
      const recorded = await recordOutput(state, target, wholeBatchCompleted);
      setProblem(printerError);
      if (recorded && wholeBatchCompleted) {
        if (target.kind === 'server') {
          await api.confirm(target.batch.id);
          window.dispatchEvent(new Event('kept-print-queue'));
        }
        if (target.kind === 'local') {
          const latest = await printStore.jobs.get(target.job.id);
          if (latest?.registration === 'registered' && !latest.confirmationSynced)
            await syncPrintConfirmation(latest, api);
        }
      }
      return;
    }

    let state: PrintState;
    try {
      if (nativeOutput) {
        const result = await nativeOutput(nativeThermalDocument(target.doc), false);
        state = result === 'cancelled' ? 'cancelled' : 'submitted';
      } else {
        window.print();
        state = 'opened';
      }
    } catch (error) {
      await recordOutput('failed', target);
      throw error;
    }
    await recordOutput(state, target);
  }

  async function confirm() {
    if (!selected || selected.kind === 'calibration' || selected.kind === 'cached') return;
    if (!(await outputAllowed())) return;
    if (selected.kind === 'server') {
      await api.confirm(selected.batch.id);
      window.dispatchEvent(new Event('kept-print-queue'));
    }
    await mark('confirmed');
    if (selected.kind === 'local') {
      const latest = await printStore.jobs.get(selected.job.id);
      if (latest?.registration === 'registered') await syncPrintConfirmation(latest, api);
    }
    setConfirmed(true);
  }

  const canPrepare =
    !!preview?.doc &&
    (!newNumbered ||
      (!!address &&
        /^[A-Z]{3}$/.test(seriesPrefix) &&
        Number.isInteger(count) &&
        count >= 1 &&
        count <= 500 &&
        (mode === 'temporary' || !!category.trim())));
  const directPrint = simple && (newNumbered ? count : (labels?.length ?? 0)) <= NIIMBOT_PAGE_LIMIT;
  const canOutput =
    !!selected &&
    (selected.kind !== 'local' || ['registered', 'pending'].includes(selected.job.registration));
  const queue = selected?.queue;

  const labelMode = newNumbered && (
    <Choices
      label={t`Label mode`}
      value={mode}
      items={[
        { id: 'temporary', name: t`Temporary write-in (TMP)` },
        { id: 'category', name: t`Preprinted category` },
      ]}
      change={setMode}
    />
  );
  const quantity = newNumbered && (
    <PrintNumber
      label={t`Quantity`}
      value={count}
      min={1}
      max={500}
      change={(value) => setCount(value ?? 0)}
    />
  );
  const categoryFields = newNumbered && mode === 'category' && (
    <>
      <TextField
        label={t`Category prefix`}
        value={prefix}
        onChange={(value) => setPrefix(value.toUpperCase())}
        inputProps={{ maxLength: 3, autoCapitalize: 'characters' }}
      />
      <TextField
        label={t`Category name`}
        value={category}
        onChange={setCategory}
        inputProps={{ maxLength: 100 }}
      />
    </>
  );
  const thermalSettings = {
    unselectedPrinter: !destinationChosen,
    stock,
    setStock: (value: string) => {
      const printer = thermalPrinterOnStock(profile, value);
      setProfile(printer);
      setStock(value);
      setLayout(stocksMatch(value, printer.layout));
    },
    layout,
    setLayout,
    profile,
    setProfile,
    profiles: profiles.filter((entry) => usesNativePrinter || entry.adapter !== 'niimbot-b1-pro'),
    selectProfile: restore,
    saveProfile: () =>
      void run(async () => {
        ThermalBatchSpecSchema.parse(spec);
        await remember(
          savePrinterStock(
            { ...profile, id: profile.id || crypto.randomUUID(), name: profile.name.trim() },
            stock,
            layout,
          ),
        );
      }),
    options,
    setOptions,
  };
  const printerSettings = (label: ReactNode) => (
    <DialogTrigger>
      <Button variant="secondary" isDisabled={busy} className="justify-self-start">
        {label}
      </Button>
      <Modal>
        <Dialog
          title={compactSheet ? <Trans>Select printer</Trans> : <Trans>Printer settings</Trans>}
        >
          {({ close }) => (
            <div className="grid gap-4">
              {bluetooth && (
                <NiimbotSettings
                  owner={owner}
                  output={bluetooth}
                  selectedProfileId={profile.id}
                  stock={stock}
                  onChange={applyPrinterSettings}
                />
              )}
              <ThermalSettings
                {...thermalSettings}
                mode="printer"
                simple={compactSheet}
                temporary={temporary}
                labelMode={compactSheet ? labelMode : undefined}
                suggestIcon={compactSheet ? suggestIcon : undefined}
                advanced={
                  compactSheet && (
                    <>
                      {!drawerContents && contentsField}
                      {calibrationButton(close)}
                    </>
                  )
                }
              />
              {sheetSettings}
            </div>
          )}
        </Dialog>
      </Modal>
    </DialogTrigger>
  );

  const collapsedHistory = simple || compactSheet;
  const History = collapsedHistory ? 'details' : 'section';

  const printRangeControls = (
    <div className="grid gap-2 sm:grid-cols-3">
      {pageCount > 1 && (
        <>
          <PrintNumber
            label={t`First page`}
            value={firstPage}
            min={1}
            max={pageCount}
            change={(value) => setFirstPage(value ?? 0)}
          />
          <PrintNumber
            label={t`Last page`}
            value={lastPage}
            min={1}
            max={pageCount}
            change={(value) => setLastPage(value ?? 0)}
          />
        </>
      )}
      <PrintNumber
        label={t`Copies per label`}
        value={copies}
        min={1}
        max={NIIMBOT_COPY_LIMIT}
        change={(value) => setCopies(value ?? 0)}
      />
    </div>
  );

  const exportPdfButton = (
    <PdfButton
      isDisabled={busy || !selectedDocument || (!nativeOutput && !pdf)}
      onPress={() =>
        void run(async () => {
          if (!selectedDocument || !(await outputAllowed())) return;
          if (nativeOutput) await nativeOutput(nativeThermalDocument(selectedDocument), true);
          else if (pdf) await saveThermalPdf(pdf);
        })
      }
    />
  );

  const drawerContents = options.template === 'drawer' && supportsDrawerTemplate(stock);
  const contentsField = (
    <TextField
      label={
        drawerContents
          ? t`Drawer contents`
          : stock === MICRO_THERMAL_STOCK || stock === COMPACT_THERMAL_STOCK
            ? t`Size or model (optional)`
            : t`Contents summary (optional)`
      }
      value={contents}
      onChange={setContents}
      inputProps={{ maxLength: 400 }}
    />
  );

  const calibrationButton = (close?: () => void) => (
    <Button
      variant="secondary"
      className="justify-self-start"
      isDisabled={!printerReady || !encode || busy}
      onPress={() => {
        close?.();
        void run(async () => {
          if (!encode) return;
          const render: RenderLabel = (stock, _layout, profile) =>
            calibrationDocument(stock, profile, 'https://example.org/calibration', encode);
          await show({ kind: 'calibration', doc: render(stock, layout, profile) }, render);
        });
      }}
    >
      <Trans>Prepare calibration print</Trans>
    </Button>
  );

  const previewView = preview?.doc && <ThermalPreview doc={preview.doc} />;

  return (
    <div className="grid min-w-0 gap-4">
      {(!simple || !selected) && (
        <div
          className={
            compactSheet ? 'grid gap-4' : 'grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,300px)]'
          }
        >
          <div className="grid content-start gap-4">
            {compactSheet ? (
              <>
                <div className="flex flex-wrap items-center gap-2">
                  {destinationChosen && profile.name && (
                    <bdi className="font-semibold">{profile.name}</bdi>
                  )}
                  {printerSettings(<Trans>Select printer</Trans>)}
                </div>
                {categoryFields}
              </>
            ) : newNumbered ? (
              <div className="grid gap-3 sm:grid-cols-2">
                {labelMode}
                {quantity}
                {categoryFields}
              </div>
            ) : !simple ? (
              <p className="m-0 font-semibold">
                <Trans>Preprinted inventory or batch reprint</Trans>
              </p>
            ) : null}
            {!compactSheet && (
              <ThermalSettings
                {...thermalSettings}
                simple={simple}
                temporary={temporary}
                advanced={
                  simple && (
                    <>
                      {!drawerContents && contentsField}
                      {calibrationButton()}
                    </>
                  )
                }
                printerSettings={printerSettings(<Trans>Printer settings</Trans>)}
                suggestIcon={suggestIcon}
                templateRecord={
                  templateRecord?.label
                    ? { kind: templateRecord.kind, label: templateRecord.label }
                    : undefined
                }
                nativeOutput={nativeOutput}
              />
            )}
            {(drawerContents || (!compactSheet && !simple)) && contentsField}
            {newNumbered && !address && (
              <Notice>
                <Trans>
                  Connect once to load this server’s permanent label address before creating an
                  offline batch.
                </Trans>
              </Notice>
            )}
            {!batch && !offlineLabel && loaded && 'error' in loaded && (
              <ErrorState
                error={loaded.error}
                onRetry={() => setPreviewRetry((attempt) => attempt + 1)}
              />
            )}
            {!batch && labels?.length === 0 && (
              <Notice>
                <Trans>Nothing here can be labelled now</Trans>
              </Notice>
            )}
            <DocumentWarnings doc={preview?.doc} />
            {preview?.error && (
              <Notice tone="warn">
                <Trans>
                  The QR and complete identifier need more printable space. Check the stock,
                  margins, resolution, and label address.
                </Trans>
              </Notice>
            )}
            {compactSheet && (
              <>
                {previewView}
                {previewView && (
                  <HandwritingLines
                    stock={stock}
                    temporary={temporary}
                    value={options.handwriting}
                    change={(handwriting) => setOptions({ ...options, handwriting })}
                  />
                )}
                {quantity}
              </>
            )}
            <div className="flex flex-wrap gap-2">
              <Button
                isPending={busy}
                isDisabled={!printerReady || !canPrepare}
                onPress={() =>
                  void run(async () => {
                    const prepared = await prepare();
                    if (directPrint && prepared) await print(prepared);
                  })
                }
              >
                {directPrint ? <Trans>Print on B1 Pro</Trans> : <Trans>Prepare labels</Trans>}
              </Button>
              {!simple && !compactSheet && calibrationButton()}
            </div>
          </div>
          {!compactSheet && previewView}
        </div>
      )}
      {selected && (
        <section
          ref={preparedRegion}
          tabIndex={-1}
          className="grid gap-3 rounded-lg border border-line p-3"
          aria-label={t`Prepared print job`}
        >
          {selectedDocument && <ThermalPreview doc={selectedDocument} />}
          {selected.kind === 'local' && <RegistrationStatus job={selected.job} />}
          <DocumentWarnings doc={selectedDocument} />
          {selected.layoutError && (
            <Notice tone="warn">
              <span role="alert">{selected.layoutError}</span>
            </Notice>
          )}
          {usesNativePrinter && (compactSheet ? simple : !simple) && (
            <div className="flex flex-wrap items-center gap-2">
              {destinationChosen && (
                <span>
                  {profile.name ? <bdi>{profile.name}</bdi> : <Trans>System print dialog</Trans>}
                </span>
              )}
              {printerSettings(<Trans>Select printer</Trans>)}
            </div>
          )}
          {queue && !bluetoothSelected && (
            <p className="m-0">
              <Trans>Choose {queue} in the print dialog.</Trans>
            </p>
          )}
          {bluetoothSelected ? (
            bluetoothReady ? (
              <div className="grid gap-2">
                <p className="m-0 text-small text-ink-2">
                  <Trans>Load the matching NIIMBOT gap stock before printing.</Trans>
                </p>
                {pageCount > NIIMBOT_PAGE_LIMIT && (
                  <p className="m-0 text-small">{t`Pages in this job: ${selected.doc.pages.length}`}</p>
                )}
                {simple ? (
                  <details className="text-small">
                    <summary className="cursor-pointer">
                      <Trans>Pages and copies</Trans>
                    </summary>
                    {printRangeControls}
                  </details>
                ) : (
                  printRangeControls
                )}
                {pageCount > 1 && !validPageRange && (
                  <Notice tone="warn">{t`Select a valid range of up to ${NIIMBOT_PAGE_LIMIT} pages.`}</Notice>
                )}
                {!validCopies && (
                  <Notice tone="warn">{t`Enter 1 to ${NIIMBOT_COPY_LIMIT} copies per label.`}</Notice>
                )}
              </div>
            ) : (
              !selected.layoutError && (
                <Notice tone="warn">
                  {!bluetooth ? (
                    <Trans>Bluetooth printing is unavailable.</Trans>
                  ) : (
                    <Trans>Prepare this job on a supported B1 Pro stock.</Trans>
                  )}
                </Notice>
              )
            )
          ) : (
            destinationChosen && (
              <p className="m-0 text-small text-ink-2">
                <Trans>
                  Use the matching paper size, actual size (100%), and no headers or footers.
                </Trans>
              </p>
            )
          )}
          <div className="flex flex-wrap gap-2">
            {canOutput &&
              destinationChosen &&
              (bluetoothSelected || nativeOutput || canBrowserPrint()) && (
                <Button
                  isDisabled={
                    busy ||
                    !printerReady ||
                    !selectedDocument ||
                    selected.printerId !== profile.id ||
                    (bluetoothSelected && (!bluetoothReady || !validPageRange || !validCopies))
                  }
                  onPress={() => void run(() => print())}
                >
                  {bluetoothSelected ? <Trans>Print on B1 Pro</Trans> : <Trans>Print</Trans>}
                </Button>
              )}
            {attempt === 'connecting' && busy && bluetooth && (
              <Button variant="secondary" onPress={() => void bluetooth.cancel().catch(() => {})}>
                <Trans>Cancel print</Trans>
              </Button>
            )}
            {simple && (
              <Button
                variant="secondary"
                isDisabled={busy}
                onPress={() => {
                  setSelected(null);
                  setCopies(1);
                }}
              >
                <Trans>New print job</Trans>
              </Button>
            )}
            {canOutput && !simple && exportPdfButton}
          </div>
          {simple && canOutput && (
            <details className="text-small">
              <summary className="cursor-pointer">
                <Trans>More print options</Trans>
              </summary>
              <div className="mt-2 flex flex-wrap gap-2">
                {!compactSheet && printerSettings(<Trans>Select printer</Trans>)}
                {exportPdfButton}
              </div>
            </details>
          )}
          {confirmed || attempt === 'confirmed' ? (
            <Notice tone="ok">
              <Trans>Print confirmed.</Trans>
            </Notice>
          ) : null}
          {outputNotRecorded && (
            <Notice tone="warn">
              <Trans>Could not save the print result. Check the output before reprinting.</Trans>
              {reported !== undefined && <p>{t`Labels reported complete: ${reported}`}</p>}
            </Notice>
          )}
          {attempt === 'connecting' && !outputNotRecorded && (
            <Notice>
              <Trans>Connecting to the printer or sending labels…</Trans>
              {reported !== undefined && <p>{t`Labels reported complete: ${reported}`}</p>}
            </Notice>
          )}
          {attempt === 'printer-completed' && (
            <Notice tone="ok">
              <span role="status">
                <Trans>The printer reports completion.</Trans>
              </span>
            </Notice>
          )}
          {attempt === 'uncertain' && (
            <Notice tone="warn">
              <Trans>
                Print completion is uncertain. Check the output before reprinting the same
                identifiers.
              </Trans>
              {reported !== undefined && <p>{t`Labels reported complete: ${reported}`}</p>}
            </Notice>
          )}
          {attempt === 'cancelled' && (
            <Notice>
              <Trans>Print cancelled. The same job is ready to retry.</Trans>
            </Notice>
          )}
          {attempt === 'failed' && (
            <Notice tone="warn">
              <Trans>No output recorded. Reprint the same identifiers from this job.</Trans>
            </Notice>
          )}
          {attempt === 'partial' && (
            <Notice tone="warn">
              <Trans>Partial print recorded. Reprint the missing pages using the page range.</Trans>
            </Notice>
          )}
          {selected.kind !== 'calibration' &&
            selected.kind !== 'cached' &&
            (outputNotRecorded ||
              attempt === 'opened' ||
              attempt === 'submitted' ||
              attempt === 'uncertain' ||
              (!bluetoothSelected && !attempt && canOutput)) && (
              <div className="flex flex-wrap gap-2">
                {!bluetoothSelected && (
                  <Button variant="secondary" isDisabled={busy} onPress={() => void run(confirm)}>
                    <Trans>Confirm printed</Trans>
                  </Button>
                )}
                {(outputNotRecorded ||
                  attempt === 'opened' ||
                  attempt === 'submitted' ||
                  attempt === 'uncertain') && (
                  <>
                    <Button
                      variant="secondary"
                      isDisabled={busy}
                      onPress={() => void run(() => mark('partial'))}
                    >
                      <Trans>Record partial print</Trans>
                    </Button>
                    <Button
                      variant="secondary"
                      isDisabled={busy}
                      onPress={() => void run(() => mark('failed'))}
                    >
                      <Trans>No labels printed</Trans>
                    </Button>
                  </>
                )}
              </div>
            )}
          {canOutput &&
            selectedDocument &&
            !bluetoothSelected &&
            !nativeOutput &&
            canBrowserPrint() && <BrowserPrintPages doc={selectedDocument} />}
        </section>
      )}
      {jobs.length > 0 && !batch && (
        <History
          className={collapsedHistory ? 'rounded-lg border border-line p-3' : 'grid gap-2'}
          aria-label={t`Device batch history`}
        >
          {collapsedHistory ? (
            <summary className="min-h-11 cursor-pointer py-3 font-semibold">
              <Trans>Device batch history</Trans>
            </summary>
          ) : (
            <h2 className="m-0 font-semibold">
              <Trans>Device batch history</Trans>
            </h2>
          )}
          <ul className="m-0 list-none divide-y divide-line rounded-lg border border-line p-0">
            {jobs.map((job) => (
              <li key={job.id}>
                <details name={historyGroup}>
                  <summary className="min-h-11 cursor-pointer px-3 py-3 text-small">
                    <bdi className="font-mono">
                      {job.codes[0]}
                      {sep()}
                      {job.codes.length}
                    </bdi>
                  </summary>
                  <div className="grid gap-2 px-3 pb-3">
                    <RegistrationStatus job={job} />
                    {job.confirmedAt && (
                      <p className="m-0 text-small">
                        <Trans>Print confirmed.</Trans>
                      </p>
                    )}
                    <div className="flex flex-wrap gap-2">
                      {job.registration !== 'collision' && (
                        <Button
                          variant="secondary"
                          isDisabled={!printerReady || !encode || busy}
                          onPress={() => void run(async () => openJob(job))}
                        >
                          <Trans>Open batch for reprint</Trans>
                        </Button>
                      )}
                      {(job.stock !== stock ||
                        (bluetoothId && job.spec.profile.dpi !== profile.dpi)) &&
                        job.registration !== 'collision' && (
                          <Button
                            variant="secondary"
                            isDisabled={!printerReady || !encode || busy}
                            onPress={() => void run(async () => openJob(job, true))}
                          >
                            <Trans>Reprint on selected stock</Trans>
                          </Button>
                        )}
                      {job.registration !== 'registered' && job.registration !== 'collision' && (
                        <Button
                          variant="secondary"
                          isDisabled={busy || !online}
                          onPress={() => void run(() => sync(job))}
                        >
                          <Trans>Retry registration</Trans>
                        </Button>
                      )}
                    </div>
                  </div>
                </details>
              </li>
            ))}
          </ul>
        </History>
      )}
      {online && (canManageLabels ?? newNumbered) && (
        <LabelTools
          key={JSON.stringify([locationId, currentLabel])}
          locationId={locationId}
          currentLabel={currentLabel}
          api={api}
        />
      )}
      {problem && (
        <Notice tone="danger">
          <span role="alert">{problem}</span>
        </Notice>
      )}
    </div>
  );
}

function DocumentWarnings({ doc }: { doc?: ThermalDocument | undefined }) {
  const warnings = doc?.warnings;
  if (!warnings) return null;
  return (
    <>
      {warnings.threeDotQr && (
        <Notice tone="warn">
          <Trans>
            This QR prints at three dots per module. Scan a test label before printing the batch.
          </Trans>
        </Notice>
      )}
      {(warnings.omittedText || warnings.omittedIcon) && (
        <Notice>
          <Trans>
            Some optional text or icons do not fit. The QR and full identifier are preserved.
          </Trans>
        </Notice>
      )}
      {warnings.separateIcon && (
        <Notice tone="warn">
          <Trans>
            The category icon moved beside the QR because there is not enough room to embed it.
          </Trans>
        </Notice>
      )}
      {warnings.standardTemplate && (
        <Notice>
          <Trans>This stock uses the standard inventory label for this reprint.</Trans>
        </Notice>
      )}
    </>
  );
}

function RegistrationStatus({ job }: { job: PrintManifest }) {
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
