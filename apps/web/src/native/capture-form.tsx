import {
  AMOUNT_STRING,
  builtinType,
  CONDITIONS,
  type DeviceItemLookup,
  HOME_AUTOMATION_TYPE_KEY,
  newId,
  normalize,
  type SnapType,
  TAG_LIMITS,
} from '@kept/shared';
import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import {
  Camera,
  Check,
  ClipboardPaste,
  FileText,
  FolderOpen,
  Images,
  ListPlus,
  MapPin,
  Package,
  Plus,
  Printer,
  ScanBarcode,
  Trash2,
} from 'lucide-react';
import {
  type ReactNode,
  type Ref,
  useEffect,
  useEffectEvent,
  useId,
  useImperativeHandle,
  useRef,
  useState,
} from 'react';
import {
  TextField as AriaTextField,
  FileTrigger,
  Label,
  Text,
  TextArea,
} from 'react-aria-components';
import { inventoryPaths, qs } from '@/api/inventory/paths';
import type { CreateRegistryResult, Page, Tag, TypeDetail } from '@/api/inventory/types';
import { QueueLabelButton, type QueueTarget } from '@/components/labels/queue-label-button';
import {
  type HomeAutomationDraft,
  HomeAutomationFields,
  homeAutomationCustom,
} from '@/components/things/home-automation-fields';
import { useConditionLabels } from '@/components/things/labels';
import { useTypeName } from '@/components/things/names';
import { Button } from '@/components/ui/button';
import { Combobox } from '@/components/ui/combobox';
import { useConfirm } from '@/components/ui/confirm';
import { inputClass } from '@/components/ui/field';
import { Select, SelectItem } from '@/components/ui/select';
import { TextField } from '@/components/ui/text-field';
import { sep, useBytes } from '@/lib/format';
import { usePlatform } from './adapters';
import { ScreenHeader } from './back-button';
import { parseBoxContents } from './box-contents';
import {
  type CompletionState,
  type Connection,
  type NativePhoto,
  type PhotoInput,
  StorageFullError,
  type TagReading,
} from './bridge';
import { CaptureSuggestion, type PhotoSuggestion } from './capture-ai';
import type { CaptureAIPreferences } from './capture-ai-preferences';
import {
  type DetailRow,
  DetailSuggestions,
  detailRowsFor,
  leadSuggestion,
  lookupRows,
  suggestedPhotoType,
} from './capture-details';
import { CaptureLabelOutput } from './capture-label-output';
import { CategoryPicker, equivalentCategory } from './category-picker';
import { CustomFieldEditor, nativeCustomPatch } from './custom-fields';
import {
  type Destination,
  DestinationPicker,
  defaultDestination,
  PlacePreview,
  resolveDestination,
} from './destination';
import { createBox, type InventoryCache, inventoryPath } from './inventory';
import { type ItemLabel, ItemLabelPicker } from './item-label';
import {
  destinationForNfcDraft,
  findNfcDraft,
  type ItemDetailsDraft,
  type NfcCaptureDraft,
  updateNfcDraft,
} from './nfc-capture-draft';
import {
  mobileFileLimit,
  type PendingCapture,
  type SelectedOriginal,
  saveOnPhone,
  stageOriginal,
} from './outbox';
import { PhotoTrigger, photoPreview, releasePhoto, revokePhotoPreview } from './photo-input';
import { useNativePrintQueue } from './print-queue';
import { readRecentDestinations } from './recent-destinations';
import { UpcCapture } from './upc-capture';
import { rememberUpcTagOffer, UpcTagDialog } from './upc-tag-offer';

type ChosenFile = SelectedOriginal & { key: string; previewUrl?: string };
type FileRole = SelectedOriginal['role'] | ((file: PhotoInput) => SelectedOriginal['role']);
const LOCATION_PHOTO_LIMIT = 3;
const NO_PENDING: readonly PendingCapture[] = [];

/** Files take PDFs and images alike: each file's type says which it is. */
const roleOfFile = (file: PhotoInput): SelectedOriginal['role'] =>
  file.type.startsWith('image/') ? 'photo' : 'document';

/** Return the recorded path, with the location name when the screen has room for it. */
function destinationLabel(cache: InventoryCache, destination: Destination, full = false): string {
  if (full && destination.path) return destination.path;
  const row = [...cache.places, ...cache.things].find((entry) => entry.id === destination.id);
  return row
    ? [...inventoryPath(cache, row).slice(full ? 0 : 1), destination.name].join(' › ')
    : destination.name;
}

function createPreviewUrl(file: File): string | undefined {
  if (typeof URL.createObjectURL !== 'function') return undefined;
  try {
    return URL.createObjectURL(file);
  } catch {
    return undefined;
  }
}

export function CaptureForm({
  connection,
  box,
  location,
  cache,
  initialName = '',
  initialPhoto,
  onInitialPhotoConsumed,
  initialUpc,
  initialNfcDraft,
  blankTag,
  suggested,
  pending = NO_PENDING,
  completions: suppliedCompletions,
  syncing = false,
  online = true,
  aiPreferences,
  photoPreferenceLoaded = true,
  leaveRef,
  onClose,
  onSave,
  onFinish,
  onAdded,
  onReview,
  onOpen,
  onOpenUpc,
  onOpenPrintQueue,
  onAuthError,
  headerExtra,
}: {
  connection: Connection;
  box?: Destination;
  location?: string;
  cache?: InventoryCache;
  /** Description prefilled from a search that found nothing. */
  initialName?: string;
  initialPhoto?: PhotoInput;
  onInitialPhotoConsumed?: (photo: PhotoInput) => void;
  initialUpc?: string;
  initialNfcDraft?: NfcCaptureDraft;
  /** A blank NFC tag scanned on the way here: the label step offers to write it. */
  blankTag?: TagReading;
  /** Where Add starts (the place or box added to last, else Unplaced); the picker changes it. */
  suggested?: Destination;
  pending?: readonly PendingCapture[];
  /** Durable terminal states; only `synced` counts as synchronized. */
  completions?: Readonly<Record<string, CompletionState>>;
  syncing?: boolean;
  online?: boolean;
  aiPreferences: CaptureAIPreferences;
  photoPreferenceLoaded?: boolean;
  leaveRef: Ref<() => Promise<boolean>>;
  onClose: () => void;
  onSave: () => void;
  onFinish: () => void;
  /** An item was saved into this place or box (not photos or documents for a record). */
  onAdded?: (destination: Destination) => void;
  onReview?: (id: string) => void;
  onOpen?: (target: import('./labels').Target) => void;
  onOpenUpc?: (target: import('./labels').Target) => void;
  onOpenPrintQueue: (replaceCapture?: boolean) => void;
  onAuthError?: (reason: 'expired' | 'restored') => void;
  /** Shown right under the header (the Add tab's Item | Box switch). */
  headerExtra?: ReactNode;
}) {
  const { t, i18n } = useLingui();
  const conditions = useConditionLabels();
  const assistReasonId = useId();
  const adapters = usePlatform();
  const printQueue = useNativePrintQueue(connection);
  const confirm = useConfirm();
  const formatBytes = useBytes();
  const [destination, setDestination] = useState(
    () => box ?? suggested ?? (cache && defaultDestination(cache)),
  );
  const [changingDestination, setChangingDestination] = useState(false);
  const [newBinName, setNewBinName] = useState<string>();
  const [newBinTypeId, setNewBinTypeId] = useState('');
  const [newBinDetails, setNewBinDetails] = useState<AutomationContainerDraft>({});
  const newBinIsAutomation = isHomeAutomationType(cache, newBinTypeId);
  const locationPhoto = destination?.kind === 'location-photo';
  const photosOnly = destination?.kind === 'photos' || locationPhoto;
  const documentsOnly = destination?.kind === 'documents';
  const evidenceOnly = photosOnly || documentsOnly;
  const [labelBusy, setLabelBusy] = useState(false);
  // One screen: an item's description, files, destination and collapsed details are all here.
  const isItem = !evidenceOnly;
  const [detailsOpen, setDetailsOpen] = useState(false);
  const descriptionRef = useRef<HTMLDivElement>(null);
  // After saving and continuing, focus returns to the description once it is enabled again.
  const refocusDescription = useRef(false);
  const [tags, setTags] = useState<string[]>(initialNfcDraft?.tags ?? []);
  const [intent, setIntent] = useState<'record' | 'add'>(initialNfcDraft?.intent ?? 'record');
  const draftDefaults = useRef({ intent, tags });
  const [batchId] = useState(newId);
  const [name, setName] = useState(initialNfcDraft?.name ?? initialName);
  const [upc, setUpc] = useState(initialNfcDraft?.scannedUpc ?? initialUpc);
  const [itemDetails, setItemDetails] = useState<ItemDetailsDraft>(
    () => initialNfcDraft?.itemDetails ?? (initialUpc ? { barcode: initialUpc } : {}),
  );
  const [upcTagDecision, setUpcTagDecision] = useState<boolean>();
  const [typeId, setTypeId] = useState(initialNfcDraft?.typeId);
  const [typeDetail, setTypeDetail] = useState<TypeDetail>();
  const [customDraft, setCustomDraft] = useState(initialNfcDraft?.customDraft ?? {});
  const typeName = useTypeName();
  const [scanningUpc, setScanningUpc] = useState(false);
  const [note, setNote] = useState(initialNfcDraft?.note ?? '');
  const [quantity, setQuantity] = useState(initialNfcDraft?.quantity ?? '');
  const [files, setFiles] = useState<ChosenFile[]>([]);
  const [label, setLabel] = useState<ItemLabel | undefined>(() =>
    initialNfcDraft
      ? {
          code: initialNfcDraft.code,
          locationId: initialNfcDraft.locationId,
          source: 'nfc',
        }
      : undefined,
  );
  const [nfcDraft, setNfcDraft] = useState(initialNfcDraft);
  const preparedNfc = useRef<NfcCaptureDraft | undefined>(undefined);
  // Bumped after each save, so the next item starts with a fresh label picker.
  const [labelSession, setLabelSession] = useState(0);
  // The label picker opens for a blank NFC tag scanned on the way here.
  const blankTagWaiting = !!blankTag && labelSession === 0;
  const photos = evidenceOnly ? [] : files.filter((item) => item.role === 'photo');
  const firstPhoto = photos[0];
  const captureLocation = cache?.locations.find(({ id }) => id === destination?.locationId);
  const nfcEntry =
    isItem &&
    !blankTagWaiting &&
    !!captureLocation &&
    captureLocation.role !== 'viewer' &&
    !label &&
    !upcTagDecision;
  const account = captureLocation?.ownerAccountId;

  const [batchEntryIds, setBatchEntryIds] = useState<string[]>([]);
  const [lastSavedItem, setLastSavedItem] = useState<{ id: string; locationId: string }>();
  const [labelOutput, setLabelOutput] = useState<{
    action: 'queue' | 'print';
    target: QueueTarget;
  }>();
  const [loadedCompletions, setLoadedCompletions] = useState<Record<string, CompletionState>>({});
  const completions = suppliedCompletions ?? loadedCompletions;
  useEffect(() => {
    if (suppliedCompletions) return;
    const ids = new Set(batchEntryIds);
    if (lastSavedItem) ids.add(lastSavedItem.id);
    if (labelOutput) ids.add(labelOutput.target.recordId);
    for (const entry of pending) ids.delete(entry.capture.id);
    if (ids.size === 0) return;
    let current = true;
    void adapters.outbox
      .completions(connection, [...ids])
      .then((states) => {
        if (current) setLoadedCompletions(states);
      })
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [
    adapters,
    batchEntryIds,
    connection,
    labelOutput,
    lastSavedItem,
    pending,
    suppliedCompletions,
  ]);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const customRecord = {
    fields: typeDetail?.id === typeId ? (typeDetail?.fields ?? []) : [],
    custom: {},
    moneyHidden: true as const,
  };
  const { custom, invalid: invalidCustom } = nativeCustomPatch(customRecord, customDraft);
  const customWaiting = Object.keys(customDraft).length > 0 && typeDetail?.id !== typeId;
  useEffect(() => {
    if (!typeId) return;
    let active = true;
    const setting = `addTypeFields:${typeId}`;
    void (async () => {
      if (online) {
        try {
          const detail = await adapters.transport.request<TypeDetail>(
            connection,
            inventoryPaths.type(typeId),
          );
          if (active) setTypeDetail(detail);
          await adapters.outbox
            .setValue(connection, setting, JSON.stringify(detail))
            .catch(() => {});
          return;
        } catch {
          // A cached definition can still prepare this draft. The server validates it on save.
        }
      }
      const saved = await adapters.outbox.getValue(connection, setting);
      if (active && saved) setTypeDetail(JSON.parse(saved) as TypeDetail);
    })().catch(() => {});
    return () => {
      active = false;
    };
  }, [adapters, connection, online, typeId]);
  useEffect(() => {
    if (!nfcDraft || label?.code !== nfcDraft.code || !destination || busy) return;
    void updateNfcDraft(connection, adapters, nfcDraft.id, {
      ...nfcDraft,
      verified: true,
      destinationId: destination.id,
      name,
      note,
      itemDetails,
      scannedUpc: upc,
      quantity,
      tags,
      intent,
      typeId,
      customDraft,
    }).catch(() => setStatus(t`SheepKeep could not update the NFC draft on this iPhone.`));
  }, [
    adapters,
    busy,
    connection,
    customDraft,
    destination,
    intent,
    itemDetails,
    label,
    name,
    nfcDraft,
    note,
    quantity,
    t,
    tags,
    typeId,
    upc,
  ]);
  const previewUrlsRef = useRef<string[]>([]);
  const selectedAssets = useRef(new Map<string, NativePhoto>());
  const mounted = useRef(false);
  const choosing = useRef(false);

  function releaseSelection(item: ChosenFile) {
    revokePhotoPreview(item.previewUrl);
    if ('assetId' in item.file) selectedAssets.current.delete(item.file.assetId);
    releasePhoto(adapters.images, connection, item.file);
  }
  // The AI's reading of these photos, itemized by field; it goes stale when the photos change.
  const photoKey = photos.map(({ key }) => key).join(',');
  const lookupKey = JSON.stringify([destination?.locationId, typeId, name.trim(), upc]);
  const [details, setDetails] = useState<{
    id: string;
    photoKey: string;
    items: PhotoSuggestion[];
    lookup?: { key: string; result: DeviceItemLookup };
  }>();
  const shownDetails = details?.photoKey === photoKey ? details.items : undefined;
  const foundOnline =
    shownDetails && details?.lookup?.key === lookupKey ? details.lookup.result : undefined;
  // Categories created from a suggestion, named until the cache has them.
  const [createdTags, setCreatedTags] = useState<(Tag & { accountId: string })[]>([]);
  const categoryOptions = [
    ...(cache?.tags?.filter((tag) => tag.accountId === account) ?? []),
    ...createdTags.filter((tag) => tag.accountId === account),
  ];
  const [recentIds, setRecentIds] = useState<string[]>([]);
  useEffect(() => {
    let current = true;
    void readRecentDestinations(connection, adapters).then((ids) => {
      if (current) setRecentIds(ids);
    });
    return () => {
      current = false;
    };
  }, [adapters, connection]);
  const recentDestinations =
    cache && !evidenceOnly
      ? recentIds
          .filter((id) => id !== destination?.id)
          .flatMap((id) => resolveDestination(cache, id) ?? [])
          .slice(0, 4)
      : [];

  async function canLeave() {
    // A label still being made (a reservation or an NFC write) can be left like any draft: the
    // picker shelves a late reservation for the next item.
    if (busy) return false;
    if (nfcDraft) return true;
    const defaults = draftDefaults.current;
    const categoriesChanged =
      tags.length !== defaults.tags.length || tags.some((tag) => !defaults.tags.includes(tag));
    const edited =
      !!name.trim() ||
      !!note.trim() ||
      !!quantity ||
      files.length > 0 ||
      categoriesChanged ||
      intent !== defaults.intent ||
      !!label ||
      !!upc ||
      hasItemDetails ||
      !!typeId;
    if (!edited) return true;
    return confirm({
      title: t`Discard this draft?`,
      confirmLabel: t`Discard draft`,
      destructive: true,
    });
  }

  useImperativeHandle(leaveRef, () => canLeave);

  useEffect(() => {
    mounted.current = true;
    const assets = selectedAssets.current;
    const previews = previewUrlsRef;
    return () => {
      mounted.current = false;
      for (const url of previews.current) revokePhotoPreview(url);
      previews.current = [];
      for (const photo of assets.values()) releasePhoto(adapters.images, connection, photo);
      assets.clear();
    };
  }, [adapters, connection]);

  // The description is disabled until the save finishes.
  useEffect(() => {
    if (busy || !refocusDescription.current) return;
    refocusDescription.current = false;
    descriptionRef.current?.querySelector('input')?.focus();
  }, [busy]);

  const quantityInvalid =
    quantity !== '' && (!AMOUNT_STRING.test(quantity) || Number(quantity) <= 0);
  const hasItemDetails = Object.values(itemDetails).some((value) => value?.trim());
  const manualUrl = itemDetails.manualUrl?.trim();
  const invalidManualUrl =
    !!manualUrl && (!/^https?:\/\/\S+$/i.test(manualUrl) || !URL.canParse(manualUrl));

  const canSave =
    destination &&
    (evidenceOnly
      ? files.length > 0
      : !!name.trim() &&
        !quantityInvalid &&
        !invalidManualUrl &&
        !invalidCustom.length &&
        !customWaiting);
  // A label is claimed only in the location it was made for.
  const claimCode =
    !evidenceOnly && label && label.locationId === destination?.locationId ? label.code : undefined;
  // A tag written and read back here: the item's verified NFC tag once the label is claimed.
  const nfcVerified =
    claimCode && label?.source === 'nfc' ? ({ claimNfcVerified: true } as const) : {};

  function clearLabel() {
    setLabel(undefined);
    setLabelSession((n) => n + 1);
  }

  function added(to: Destination) {
    setRecentIds((ids) => [to.id, ...ids.filter((id) => id !== to.id)]);
    onAdded?.(to);
  }

  function changeDestination(next: Destination | undefined) {
    if (nfcDraft && label?.code === nfcDraft.code && next?.locationId !== nfcDraft.locationId) {
      setStatus(t`Finish this NFC draft in the inventory location where the tag was written.`);
      return;
    }
    const owner = cache?.locations.find(({ id }) => id === next?.locationId)?.ownerAccountId;
    if (account !== owner) {
      setTags([]);
      setTypeId(undefined);
      setCustomDraft({});
    }
    if (label && label.locationId !== next?.locationId) setLabel(undefined);
    setDestination(next);
  }

  async function createDestinationBin() {
    if (!online || !cache || !destination || !newBinName?.trim() || busy) return;
    setBusy(true);
    try {
      const result = await createBox(
        connection,
        cache,
        destination,
        newBinName.trim(),
        adapters,
        newBinTypeId || undefined,
        newBinIsAutomation ? automationContainerDetails(newBinDetails) : undefined,
      );
      setDestination({
        id: result.id,
        locationId: result.locationId,
        name: result.name ?? newBinName.trim(),
        kind: 'box',
      });
      setNewBinName(undefined);
      setChangingDestination(false);
      onSave();
    } catch {
      setStatus(t`Could not create the container. Check your connection and selected location.`);
    } finally {
      setBusy(false);
    }
  }

  async function prepareNfc(label: ItemLabel, url: string) {
    if (!destination) throw new Error('Missing capture destination');
    const id = newId();
    const originals = await stageNfcFiles(id, files);
    const next: NfcCaptureDraft = {
      id,
      code: label.code,
      url,
      locationId: label.locationId,
      destinationId: destination.id,
      verified: false,
      name,
      note,
      itemDetails,
      scannedUpc: upc,
      quantity,
      tags,
      intent,
      typeId,
      customDraft,
      originals,
    };
    await updateNfcDraft(connection, adapters, next.id, next);
    preparedNfc.current = next;
  }

  async function abortNfc(code: string) {
    if (preparedNfc.current?.code !== code) return;
    await updateNfcDraft(connection, adapters, preparedNfc.current.id);
    await adapters.outbox.abort(connection, preparedNfc.current.id).catch(() => {});
    preparedNfc.current = undefined;
  }

  function acceptNfc(label: ItemLabel | undefined) {
    setLabel(label);
    if (label && preparedNfc.current?.code === label.code) {
      setNfcDraft(preparedNfc.current);
      preparedNfc.current = undefined;
    }
  }

  async function recoverNfc(url: string) {
    const saved = await findNfcDraft(connection, adapters, url);
    if (!saved || !cache) return false;
    const target = destinationForNfcDraft(cache, saved);
    if (!target) return false;
    if (saved.originals.length + files.length > 20) return false;
    const originals = [...saved.originals, ...(await stageNfcFiles(saved.id, files))];
    setDestination(target);
    setName(saved.name);
    setNote(saved.note);
    setItemDetails(saved.itemDetails ?? {});
    setUpc(saved.scannedUpc);
    setQuantity(saved.quantity);
    setTags(saved.tags);
    setIntent(saved.intent);
    setTypeId(saved.typeId);
    setCustomDraft(saved.customDraft ?? {});
    setNfcDraft({ ...saved, originals });
    setLabel({ code: saved.code, locationId: saved.locationId, source: 'nfc' });
    setStatus('');
    return true;
  }

  /** A category the AI named: an existing one by name, else created (online only). */
  async function categoryFor(
    row: Extract<DetailRow, { field: 'category' }>,
  ): Promise<string | undefined> {
    if (row.tag) return row.tag.id;
    if (!account) return;
    const path = inventoryPaths.accountRegistry(account, 'tags');
    const { items } = await adapters.transport.request<Page<Tag>>(
      connection,
      path + qs({ q: row.value, limit: 30 }),
    );
    const found =
      items.find((tag) => equivalentCategory(tag.name, row.value)) ??
      (
        await adapters.transport.request<CreateRegistryResult<'tags'>>(connection, path, {
          method: 'POST',
          idempotencyKey: newId(),
          body: { name: row.value },
        })
      ).item;
    setCreatedTags((current) => [
      ...current.filter(({ id }) => id !== found.id),
      { ...found, accountId: account },
    ]);
    return found.id;
  }

  function changeType(next: string | undefined) {
    if (next === typeId) return;
    setTypeId(next);
    setCustomDraft({});
  }

  async function applyDetails(rows: readonly DetailRow[]) {
    if (busy) return;
    setBusy(true);
    setStatus('');
    let failed = false;
    let notesFull = false;
    let nextNote = note;
    const customUpdates: Record<string, string> = {};
    const addedTags: string[] = [];
    for (const row of rows) {
      if (row.field === 'name') setName(row.value);
      else if (row.field === 'type') {
        changeType(row.typeId);
        setDetailsOpen(true);
      } else if (row.field === 'quantity') setQuantity(row.value);
      else if (row.field === 'custom') customUpdates[row.customKey] = row.value;
      else if (row.field === 'note') {
        const next = nextNote.trim() ? `${nextNote.trimEnd()}\n${row.value}` : row.value;
        if (next.length <= 500) nextNote = next;
        else notesFull = true;
      } else if (row.field === 'category') {
        try {
          const id = await categoryFor(row);
          if (id) addedTags.push(id);
        } catch {
          failed = true;
        }
      }
    }
    if (nextNote !== note) setNote(nextNote);
    if (Object.keys(customUpdates).length)
      setCustomDraft((current) => ({ ...current, ...customUpdates }));
    if (addedTags.length)
      setTags((current) => [...new Set([...current, ...addedTags])].slice(0, TAG_LIMITS.perThing));
    setDetails(undefined);
    setBusy(false);
    setStatus(
      failed
        ? t`Some categories could not be added. Check your connection and try again.`
        : notesFull
          ? t`Some details did not fit in Notes. Check the fields before saving.`
          : t`Filled in. Check the fields, then save.`,
    );
  }

  const pendingById = new Map(pending.map((entry) => [entry.capture.id, entry]));
  const batchPendingCount = batchEntryIds.filter((id) => {
    const entry = pendingById.get(id);
    return Boolean(entry && !entry.failure);
  }).length;
  const batchFailedCount = batchEntryIds.filter((id) =>
    Boolean(pendingById.get(id)?.failure),
  ).length;
  // Truthful sync state: an entry counts as synced only with an explicit durable
  // `synced` completion (server confirmed record + attachments). Disappearing
  // from the pending queue — discard, failure cleanup, refresh races — never does.
  const batchSyncedCount = batchEntryIds.filter(
    (id) => !pendingById.has(id) && completions[id] === 'synced',
  ).length;
  const batchDiscardedCount = batchEntryIds.filter(
    (id) => !pendingById.has(id) && completions[id] === 'discarded',
  ).length;

  function prepareFiles(source: ArrayLike<PhotoInput>, chosenRole: FileRole) {
    const items = Array.from(source);
    if (
      items.some((file) => file.size === 0 || file.size > mobileFileLimit) ||
      (nfcDraft?.originals.length ?? files.length) + items.length >
        (locationPhoto ? LOCATION_PHOTO_LIMIT : 20)
    ) {
      setStatus(
        locationPhoto
          ? t`Choose up to three location photos, each no larger than 25 MB.`
          : t`Choose up to 20 files, each no larger than 25 MB.`,
      );
      return;
    }
    setStatus('');
    return items.map((file): ChosenFile => {
      const role = typeof chosenRole === 'function' ? chosenRole(file) : chosenRole;
      const previewUrl =
        role === 'photo' && !('assetId' in file) ? createPreviewUrl(file) : undefined;
      if (previewUrl) previewUrlsRef.current.push(previewUrl);
      return { file, role, key: newId(), ...(previewUrl ? { previewUrl } : {}) };
    });
  }

  async function stageNfcFiles(id: string, chosen: ChosenFile[]) {
    const originals: NfcCaptureDraft['originals'] = [];
    for (const { key, file, role } of chosen) {
      const { mime, bytes } = await stageOriginal(connection, adapters, id, key, file);
      originals.push({
        id: key,
        name: file.name.slice(0, 120),
        mime: mime || 'application/octet-stream',
        role,
        bytes,
      });
    }
    return originals;
  }

  async function choose(source: ArrayLike<PhotoInput> | null, role: FileRole) {
    if (!source) return;
    const next =
      busy || labelBusy || choosing.current || !mounted.current
        ? undefined
        : prepareFiles(source, role);
    if (!next) {
      for (const file of Array.from(source)) releasePhoto(adapters.images, connection, file);
      return;
    }
    if (!nfcDraft && !next.some(({ file }) => 'assetId' in file)) {
      setFiles((current) => [...current, ...next]);
      return;
    }
    choosing.current = true;
    setBusy(true);
    let adopted = false;
    try {
      for (const item of next) {
        if ('assetId' in item.file) selectedAssets.current.set(item.file.assetId, item.file);
      }
      await Promise.all(
        next.map(async (item) => {
          if ('assetId' in item.file) {
            const url = await photoPreview(adapters.images, connection, item.file, 72).catch(
              () => undefined,
            );
            if (url) item.previewUrl = url;
          }
        }),
      );
      if (!mounted.current) return;
      if (nfcDraft) {
        const originals = [...nfcDraft.originals, ...(await stageNfcFiles(nfcDraft.id, next))];
        const updated = {
          ...nfcDraft,
          originals,
          name,
          note,
          quantity,
          tags,
          intent,
          itemDetails,
          scannedUpc: upc,
        };
        await updateNfcDraft(connection, adapters, nfcDraft.id, updated);
        setNfcDraft(updated);
      }
      if (mounted.current) {
        setFiles((current) => [...current, ...next]);
        adopted = true;
      }
    } catch {
      setStatus(t`SheepKeep could not update the NFC draft on this iPhone.`);
    } finally {
      if (!adopted) for (const item of next) releaseSelection(item);
      choosing.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  function pickError(error: unknown) {
    setStatus(
      error instanceof StorageFullError
        ? t`Your iPhone storage is full. Free up space and try again.`
        : t`Could not read these photos. Try choosing them again.`,
    );
  }

  const attachInitialPhoto = useEffectEvent((photo: PhotoInput) => {
    void choose([photo], 'photo');
    onInitialPhotoConsumed?.(photo);
  });
  useEffect(() => {
    if (initialPhoto) attachInitialPhoto(initialPhoto);
  }, [initialPhoto]);

  function removeFile(key: string) {
    if (nfcDraft) {
      setNfcDraft({ ...nfcDraft, originals: nfcDraft.originals.filter(({ id }) => id !== key) });
    }
    const target = files.find((item) => item.key === key);
    if (target) {
      releaseSelection(target);
      previewUrlsRef.current = previewUrlsRef.current.filter((u) => u !== target.previewUrl);
    }
    setFiles((current) => current.filter((item) => item.key !== key));
  }

  /** Attaches the images on the clipboard; text is pasted into a field the usual way. */
  async function pasteImages() {
    if (busy || labelBusy) return;
    const images: File[] = [];
    try {
      for (const item of await navigator.clipboard.read()) {
        const type = item.types.find((entry) => entry.startsWith('image/'));
        if (!type) continue;
        const blob = await item.getType(type);
        images.push(
          new File([blob], `clipboard-${images.length + 1}.${type.slice(6) || 'png'}`, { type }),
        );
      }
    } catch {
      // Refused or unreadable: same answer as an empty clipboard.
    }
    if (images.length) await choose(images, 'photo');
    else setStatus(t`Copy a photo first, then try again.`);
  }

  async function reviewPhoto(items: PhotoSuggestion[] = []) {
    if (
      busy ||
      !firstPhoto ||
      !destination ||
      evidenceOnly ||
      !onReview ||
      nfcDraft ||
      upc ||
      hasItemDetails ||
      typeId
    )
      return;
    // A label belongs to one item. A review of several items can't know which, so it is never
    // guessed: the label stays on this form, for the next item saved, once that is confirmed.
    if (
      claimCode &&
      items.length > 1 &&
      !(await confirm({
        title: t`Keep the label for another item?`,
        body: t`The label is not added to these items. It stays here for the next item you save.`,
        confirmLabel: t`Review items`,
        cancelLabel: t`Cancel`,
      }))
    )
      return;
    setBusy(true);
    setStatus('');
    try {
      const proposals: PhotoSuggestion[] = items.length ? items : [{ name: name.trim() }];
      const draftName = normalize(name);
      // The label goes with the item when the review is of one item; with several, it stays
      // here for the next item saved (confirmed above).
      const labelled = proposals.length === 1 ? claimCode : undefined;
      const id = await saveOnPhone(
        connection,
        {
          locationId: destination.locationId,
          ...(destination.kind === 'place'
            ? { placeId: destination.id }
            : { boxId: destination.id, binEvidenceId: newId() }),
          ...(cache?.pendingPlaceIds?.includes(destination.id)
            ? { dependsOnPlace: destination.id }
            : {}),
          name: name.trim() || t`Photo review`,
          captureIntent: intent,
          skipServerSuggestions: true,
          batchId: newId(),
          review: {
            accepted: false,
            entries: proposals.map((item) => ({
              id: newId(),
              tagRequestId: newId(),
              name: item.name,
              note: items.length ? (item.description ?? note.trim()) : note.trim(),
              quantity:
                proposals.length === 1 && (!draftName || normalize(item.name) === draftName)
                  ? quantity
                  : '',
              estimatedQuantity: items.length ? (item.quantity ?? undefined) : undefined,
              evidence: item.evidence,
              include: true,
              categories: item.categories ?? [],
              tags,
              ...(labelled ? { claimCode: labelled, ...nfcVerified } : {}),
            })),
          },
        },
        [...photos, ...files.filter((item) => item.role === 'document')],
        adapters,
      );
      for (const item of files) releaseSelection(item);
      previewUrlsRef.current = [];
      setFiles([]);
      setName('');
      setQuantity('');
      setNote('');
      if (labelled) clearLabel();
      added(destination);
      onSave();
      onReview(id);
    } catch {
      setStatus(t`SheepKeep could not save on this iPhone. Check available storage and try again.`);
    } finally {
      setBusy(false);
    }
  }

  async function saveLocationPhotos(target: Destination) {
    const saved: string[] = [];
    try {
      // The server records each picture as its own timestamped location entry.
      for (const photo of files) {
        saved.push(
          await saveOnPhone(
            connection,
            {
              locationId: target.locationId,
              attachToThingId: target.id,
              locationPhoto: true,
              name: target.name,
              batchId,
            },
            [photo],
            adapters,
          ),
        );
      }
    } finally {
      // If staging fails, keep just the unsaved photos on the form for a retry.
      if (saved.length) {
        const queued = files.slice(0, saved.length);
        for (const photo of queued) releaseSelection(photo);
        previewUrlsRef.current = previewUrlsRef.current.filter(
          (url) => !queued.some(({ previewUrl }) => previewUrl === url),
        );
        setFiles(files.slice(saved.length));
        setBatchEntryIds((ids) => [...ids, ...saved]);
        onSave();
      }
    }
    setStatus(t`Saved on device.`);
  }

  async function save(after: 'finish' | 'another' | 'queue' | 'print') {
    if (busy || labelBusy || !canSave || !destination) return;
    const wantsQr = after === 'queue' || after === 'print';
    if (wantsQr && (!isItem || !canLabel || !online)) return;
    setBusy(true);
    setStatus('');
    try {
      if (locationPhoto) {
        await saveLocationPhotos(destination);
        return;
      }
      const savedId = await saveOnPhone(
        connection,
        {
          locationId: destination.locationId,
          ...(evidenceOnly
            ? { attachToThingId: destination.id }
            : destination.kind === 'place'
              ? { placeId: destination.id }
              : { boxId: destination.id }),
          ...(cache?.pendingPlaceIds?.includes(destination.id)
            ? { dependsOnPlace: destination.id }
            : {}),
          name: evidenceOnly ? destination.name : name.trim(),
          ...(!evidenceOnly ? { captureIntent: intent, tags } : {}),
          ...(firstPhoto ? { skipServerSuggestions: true } : {}),
          ...(note.trim() ? { note: note.trim() } : {}),
          ...(quantity ? { quantity } : {}),
          ...(hasItemDetails ? { itemDetails } : {}),
          ...(typeId ? { typeId } : {}),
          ...(Object.keys(custom).length ? { custom } : {}),
          ...(claimCode ? { claimCode, ...nfcVerified } : {}),
          batchId,
        },
        nfcDraft ? [] : files,
        adapters,
        nfcDraft ? { id: nfcDraft.id, originals: nfcDraft.originals } : undefined,
      );
      for (const item of files) releaseSelection(item);
      previewUrlsRef.current = [];
      setBatchEntryIds((ids) => [...ids, savedId]);
      if (!evidenceOnly) setLastSavedItem({ id: savedId, locationId: destination.locationId });
      if (upc && upcTagDecision !== undefined)
        await rememberUpcTagOffer(connection, adapters, savedId).catch(() => {});
      setName('');
      setNote('');
      setQuantity('');
      setUpc(undefined);
      setItemDetails({});
      setUpcTagDecision(undefined);
      setTypeId(undefined);
      setCustomDraft({});
      // Action and categories stay for the next item: a bin is usually filled with similar things.
      draftDefaults.current = { intent, tags };
      setFiles([]);
      if (nfcDraft && claimCode === nfcDraft.code) {
        void updateNfcDraft(connection, adapters, nfcDraft.id).catch(() => {});
        setNfcDraft(undefined);
      }
      clearLabel();
      refocusDescription.current = after === 'another';
      setStatus(t`Saved on device.`);
      if (!evidenceOnly) added(destination);
      if (wantsQr) {
        setLabelOutput({
          action: after,
          target: { kind: 'thing', recordId: savedId, locationId: destination.locationId },
        });
        onSave();
      } else if (isItem && after === 'finish') onFinish();
      else onSave();
    } catch (error) {
      setStatus(
        error instanceof StorageFullError
          ? t`Your iPhone storage is full. Free up space and try again.`
          : t`SheepKeep could not save on this iPhone. Check available storage and try again.`,
      );
    } finally {
      setBusy(false);
    }
  }

  const photoSlots = Math.max(
    0,
    (locationPhoto ? LOCATION_PHOTO_LIMIT : 20) - (nfcDraft?.originals.length ?? files.length),
  );
  const headerTitle = locationPhoto
    ? t`Add location photos`
    : photosOnly
      ? t`Record photos`
      : documentsOnly
        ? t`Add documents`
        : box && box.kind !== 'place'
          ? t`Adding to container`
          : t`Add item`;

  const canPaste =
    isItem && typeof navigator !== 'undefined' && typeof navigator.clipboard?.read === 'function';
  const canLookUp =
    aiPreferences.searchOnline && online && !!destination && !!adapters.captureAI?.lookupItem;
  const showAssist = firstPhoto || (canLookUp && Boolean(name.trim() || upc));
  const photoLead = shownDetails ? leadSuggestion(shownDetails) : undefined;
  const lead = foundOnline?.name ? { ...photoLead, name: foundOnline.name } : photoLead;
  const addTypeName = (type: SnapType) =>
    typeName({ ...type, name: type.name === type.builtinKey ? null : type.name });
  const detailRows = lead
    ? detailRowsFor(
        lead,
        { name, quantity, note, tags },
        categoryOptions,
        online && !!captureLocation && captureLocation.role !== 'viewer',
      )
    : [];
  if (photoLead && !typeId && cache) {
    const suggestion = suggestedPhotoType(photoLead, cache.types);
    if (suggestion) {
      detailRows.push({
        key: 'type',
        field: 'type',
        typeId: suggestion.id,
        value: addTypeName(suggestion),
      });
    }
  }
  if (foundOnline) {
    const nameRow = detailRows.find((row) => row.field === 'name');
    if (nameRow && foundOnline.name) nameRow.source = foundOnline.facts[0]?.source;
    detailRows.push(...lookupRows(foundOnline.facts, customRecord.fields, customDraft, note));
  }
  const canLabel = !!destination && !!captureLocation && captureLocation.role !== 'viewer';
  const offerUpcTag =
    isItem &&
    upc &&
    !label &&
    upcTagDecision === undefined &&
    canLabel &&
    online &&
    connection.origin.startsWith('https://') &&
    captureLocation?.effectiveModules?.includes('labels');
  const labelPicker = canLabel && destination && (
    <ItemLabelPicker
      key={`${labelSession}:${destination.locationId}:${upcTagDecision === true ? 'upc' : 'capture'}`}
      connection={connection}
      cache={cache}
      locationId={destination.locationId}
      itemName={name}
      online={online}
      value={claimCode ? label : undefined}
      blankTag={labelSession === 0 ? blankTag : undefined}
      initiallyOpen={upcTagDecision === true}
      onChange={setLabel}
      onBusyChange={setLabelBusy}
      disabled={busy}
    />
  );
  const upcButton =
    isItem && !label && !upc && onOpen && !scanningUpc ? (
      <Button
        variant="secondary"
        isDisabled={busy || labelBusy}
        onPress={() => setScanningUpc(true)}
      >
        <ScanBarcode size={18} aria-hidden />
        <Trans>Scan UPC</Trans>
      </Button>
    ) : null;

  if (labelOutput) {
    const id = labelOutput.target.recordId;
    return (
      <CaptureLabelOutput
        {...labelOutput}
        connection={connection}
        online={online}
        completion={completions[id]}
        failed={Boolean(pendingById.get(id)?.failure)}
        printQueue={printQueue}
        onOpenQueue={() => onOpenPrintQueue(true)}
        onDone={onClose}
      />
    );
  }

  return (
    <section className="grid gap-4">
      {offerUpcTag && <UpcTagDialog onDecision={setUpcTagDecision} />}
      <ScreenHeader
        title={headerTitle}
        onBack={() => {
          void canLeave().then((ok) => {
            if (ok) onClose();
          });
        }}
        backDisabled={busy}
        icon={
          photosOnly ? (
            <Camera size={18} aria-hidden />
          ) : documentsOnly ? (
            <FileText size={18} aria-hidden />
          ) : (
            <Plus size={18} aria-hidden />
          )
        }
      />
      {headerExtra}
      <p role="status" className="m-0 text-ink-2 empty:sr-only">
        {status}
      </p>
      {online && lastSavedItem && completions[lastSavedItem.id] === 'synced' && (
        <QueueLabelButton
          key={lastSavedItem.id}
          request={printQueue}
          onOpenQueue={() =>
            void canLeave().then((ok) => {
              if (ok) onOpenPrintQueue();
            })
          }
          target={{
            kind: 'thing',
            recordId: lastSavedItem.id,
            locationId: lastSavedItem.locationId,
          }}
        />
      )}
      {box && (evidenceOnly || !cache) && (
        <header className="kept-card">
          <div className="flex items-start gap-3">
            <span className="kept-row-lead" aria-hidden>
              {box.kind === 'place' ? <MapPin size={18} /> : <Package size={18} />}
            </span>
            <div className="grid min-w-0 gap-0.5">
              <h3 className="text-body font-semibold">
                <bdi>{box.name}</bdi>
              </h3>
              {(location || (cache && destinationLabel(cache, box) !== box.name)) && (
                <p className="text-small text-ink-2">
                  <bdi>{cache ? destinationLabel(cache, box, true) : location}</bdi>
                </p>
              )}
            </div>
          </div>
        </header>
      )}
      <form
        className="grid gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (canSave && !labelBusy) void save('finish');
        }}
      >
        {isItem && upc && <p>{t`UPC: ${upc}`}</p>}
        {upcTagDecision && labelPicker}
        {isItem && nfcDraft && (
          <p role="status">
            <Trans>SheepKeep tag verified.</Trans> <bdi>{nfcDraft.code}</bdi>
          </p>
        )}
        {nfcEntry && destination ? (
          <ItemLabelPicker
            key={destination.locationId}
            entry
            trailing={upcButton}
            connection={connection}
            cache={cache}
            locationId={destination.locationId}
            itemName={name}
            online={online}
            value={undefined}
            onChange={acceptNfc}
            onBusyChange={setLabelBusy}
            beforeNfcWrite={prepareNfc}
            nfcWriteAborted={abortNfc}
            recoverNfcDraft={recoverNfc}
            disabled={busy}
          />
        ) : (
          upcButton && <div className="kept-scan-row">{upcButton}</div>
        )}
        {isItem && scanningUpc && onOpen && (
          <UpcCapture
            connection={connection}
            cache={cache}
            online={online}
            onClose={() => setScanningUpc(false)}
            onOpen={(target) => {
              setScanningUpc(false);
              (onOpenUpc ?? onOpen)(target);
            }}
            onNew={(code, suggestedName) => {
              setScanningUpc(false);
              setUpc(code);
              setItemDetails((current) => ({ ...current, barcode: code }));
              if (suggestedName && !name) setName(suggestedName);
            }}
          />
        )}
        <div className="kept-media-bar">
          {isItem ? (
            <>
              <PhotoTrigger
                connection={connection}
                camera
                limit={Math.min(1, photoSlots)}
                onSelect={(list) => choose(list, 'photo')}
                onError={pickError}
                variant="secondary"
                className="kept-media-btn"
                isDisabled={busy || labelBusy}
              >
                <Camera size={20} aria-hidden />
                <Trans>Camera</Trans>
              </PhotoTrigger>
              <PhotoTrigger
                connection={connection}
                limit={photoSlots}
                onSelect={(list) => choose(list, 'photo')}
                onError={pickError}
                variant="secondary"
                className="kept-media-btn"
                isDisabled={busy || labelBusy}
              >
                <Images size={20} aria-hidden />
                <Trans>Photos</Trans>
              </PhotoTrigger>
              <FileTrigger
                acceptedFileTypes={['image/*', 'application/pdf', '.pdf']}
                allowsMultiple
                onSelect={(list) => choose(list, roleOfFile)}
              >
                <Button variant="secondary" className="kept-media-btn" isDisabled={busy}>
                  <FolderOpen size={20} aria-hidden />
                  <Trans>Files</Trans>
                </Button>
              </FileTrigger>
              {canPaste && (
                <Button
                  variant="secondary"
                  className="kept-media-btn"
                  isDisabled={busy}
                  onPress={() => void pasteImages()}
                >
                  <ClipboardPaste size={20} aria-hidden />
                  <Trans>Clipboard</Trans>
                </Button>
              )}
            </>
          ) : documentsOnly ? (
            <FileTrigger
              acceptedFileTypes={['application/pdf', '.pdf']}
              allowsMultiple
              onSelect={(list) => choose(list, 'document')}
            >
              <Button variant="secondary" className="kept-media-btn" isDisabled={busy}>
                <FileText size={20} aria-hidden />
                <Trans>Attach PDF</Trans>
              </Button>
            </FileTrigger>
          ) : (
            <>
              <PhotoTrigger
                connection={connection}
                camera
                limit={Math.min(1, photoSlots)}
                onSelect={(list) => choose(list, 'photo')}
                onError={pickError}
                variant="secondary"
                className="kept-media-btn"
                isDisabled={busy || labelBusy}
              >
                <Camera size={20} aria-hidden />
                <Trans>Take a photo</Trans>
              </PhotoTrigger>
              <PhotoTrigger
                allowFiles
                connection={connection}
                limit={photoSlots}
                onSelect={(list) => choose(list, 'photo')}
                onError={pickError}
                variant="secondary"
                className="kept-media-btn"
                isDisabled={busy || labelBusy}
              >
                <Images size={20} aria-hidden />
                <Trans>Choose photos</Trans>
              </PhotoTrigger>
            </>
          )}
        </div>
        {isItem && (
          <div ref={descriptionRef}>
            <TextField
              label={t`Description`}
              placeholder={t`Holiday decorations`}
              value={name}
              onChange={setName}
              isDisabled={busy}
              inputProps={{
                maxLength: 200,
                name: 'name',
                enterKeyHint: 'done',
              }}
            />
          </div>
        )}
        {nfcDraft?.originals
          .filter(({ id }) => !files.some(({ key }) => key === id))
          .map((original) => (
            <div key={original.id} className="flex items-center gap-2">
              <bdi>{original.name}</bdi>
              <Button
                size="small"
                variant="ghost"
                isDisabled={busy}
                onPress={() => removeFile(original.id)}
              >
                <Trans>Remove</Trans>
              </Button>
            </div>
          ))}
        {files.length > 0 && (
          <ul className="grid gap-2">
            {files.map(({ file, key, role, previewUrl }) => (
              <li
                className="flex items-center justify-between gap-3 rounded-xl border border-line bg-surface p-2"
                key={key}
              >
                <div className="flex min-w-0 items-center gap-3">
                  {previewUrl ? (
                    <img src={previewUrl} alt="" className="kept-thumb" loading="lazy" />
                  ) : (
                    <span className="kept-row-lead" aria-hidden>
                      <FileText size={18} />
                    </span>
                  )}
                  <div className="grid min-w-0 gap-0.5">
                    <bdi className="break-words font-medium">{file.name}</bdi>
                    <span className="text-small text-ink-2">
                      {role === 'photo' ? t`Photo` : t`PDF document`}
                      {sep()}
                      {formatBytes(file.size)}
                    </span>
                  </div>
                </div>
                <Button
                  variant="ghost"
                  size="small"
                  isDisabled={busy}
                  onPress={() => removeFile(key)}
                >
                  <Trash2 size={15} aria-hidden />
                  <Trans>Remove</Trans>
                </Button>
              </li>
            ))}
          </ul>
        )}
        {isItem && !showAssist && (
          <div className="grid gap-1">
            <Button variant="secondary" isDisabled aria-describedby={assistReasonId}>
              <Trans>AI assist</Trans>
            </Button>
            <p id={assistReasonId} className="m-0 text-small text-ink-2">
              {canLookUp
                ? t`Add a photo, enter a name, or scan a UPC to get AI suggestions.`
                : t`Add a photo to get AI suggestions.`}
            </p>
          </div>
        )}
        {isItem && showAssist && (
          <CaptureSuggestion
            key={`${photos.map(({ key }) => key).join(',')}:${destination?.id ?? ''}`}
            connection={connection}
            files={photos.map(({ file }) => file)}
            locationId={destination?.locationId}
            provider={aiPreferences.provider}
            preferredModel={aiPreferences.model}
            onSuggestions={(items, result) =>
              setDetails({
                id: newId(),
                photoKey,
                items,
                ...(result && { lookup: { key: lookupKey, result } }),
              })
            }
            online={online}
            disabled={busy || !photoPreferenceLoaded}
            lookup={canLookUp ? { name, barcode: upc, typeId } : undefined}
          />
        )}
        {isItem && shownDetails && (shownDetails.length > 0 || foundOnline) && (
          <DetailSuggestions
            key={JSON.stringify([details?.id, foundOnline ? lookupKey : null])}
            rows={detailRows}
            others={Math.max(0, shownDetails.length - 1)}
            disabled={busy}
            onApply={(rows) => void applyDetails(rows)}
            onDismiss={() => setDetails(undefined)}
            onReviewItems={
              firstPhoto &&
              shownDetails.length > 0 &&
              destination &&
              onReview &&
              !nfcDraft &&
              !upc &&
              !hasItemDetails &&
              !typeId
                ? () => void reviewPhoto(shownDetails)
                : undefined
            }
          />
        )}
        {isItem && firstPhoto && onReview && !shownDetails && (
          <Button
            variant="secondary"
            isDisabled={busy || !destination || !!nfcDraft || !!upc || hasItemDetails || !!typeId}
            onPress={() => void reviewPhoto()}
          >
            <Trans>Review multiple items</Trans>
          </Button>
        )}
        {cache && isItem && (
          <div className="grid gap-2">
            {destination && !changingDestination ? (
              <div className="kept-card kept-destination">
                <span className="kept-row-lead" aria-hidden>
                  {destination.kind === 'place' ? (
                    <PlacePreview connection={connection} id={destination.id} online={online} />
                  ) : (
                    <Package size={18} />
                  )}
                </span>
                <div className="grid min-w-0 flex-1 gap-0.5">
                  <span className="text-small text-ink-2">
                    <Trans>Destination</Trans>
                  </span>
                  <bdi className="font-semibold">{destinationLabel(cache, destination, true)}</bdi>
                </div>
                <Button
                  variant="secondary"
                  size="small"
                  isDisabled={busy}
                  onPress={() => setChangingDestination(true)}
                >
                  <Trans>Change</Trans>
                </Button>
              </div>
            ) : (
              <div className="grid gap-3">
                {recentDestinations.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1">
                    <span className="text-small text-ink-2">
                      <Trans>Recent</Trans>
                    </span>
                    {recentDestinations.map((recent) => (
                      <Button
                        key={recent.id}
                        variant="secondary"
                        size="small"
                        isDisabled={busy}
                        onPress={() => {
                          changeDestination(recent);
                          setChangingDestination(false);
                        }}
                      >
                        <bdi>{destinationLabel(cache, recent)}</bdi>
                      </Button>
                    ))}
                  </div>
                )}
                <DestinationPicker
                  connection={connection}
                  online={online}
                  cache={cache}
                  value={destination}
                  offerTagWrite
                  showRecent={false}
                  onAuthError={onAuthError}
                  onChange={changeDestination}
                  disabled={busy}
                />
                {destination && (
                  <Button
                    variant="secondary"
                    size="small"
                    className="justify-self-start"
                    onPress={() => setChangingDestination(false)}
                  >
                    <Trans>Done</Trans>
                  </Button>
                )}
                {online && destination && newBinName === undefined && (
                  <Button
                    size="small"
                    variant="secondary"
                    onPress={() => {
                      setNewBinTypeId('');
                      setNewBinDetails({});
                      setNewBinName('');
                    }}
                  >
                    <Trans>New container</Trans>
                  </Button>
                )}
                {newBinName !== undefined && (
                  <div className="grid gap-2">
                    <TextField
                      label={t`Container name`}
                      value={newBinName}
                      onChange={setNewBinName}
                      inputProps={{ maxLength: 200 }}
                      isDisabled={busy}
                    />
                    <ContainerTypePicker
                      cache={cache}
                      value={newBinTypeId}
                      onChange={setNewBinTypeId}
                      disabled={busy}
                    />
                    {newBinIsAutomation && (
                      <AutomationContainerFields
                        draft={newBinDetails}
                        onChange={setNewBinDetails}
                        disabled={busy}
                      />
                    )}
                    <div className="flex gap-2">
                      <Button
                        isPending={busy}
                        isDisabled={!newBinName.trim()}
                        onPress={() => void createDestinationBin()}
                      >
                        <Trans>Create container</Trans>
                      </Button>
                      <Button
                        variant="ghost"
                        isDisabled={busy}
                        onPress={() => setNewBinName(undefined)}
                      >
                        <Trans>Cancel</Trans>
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
        {isItem && canLabel && (
          <section className="grid gap-2" aria-label={t`Item labels`}>
            <div className="grid grid-cols-2 gap-2">
              <Button
                type="button"
                variant="secondary"
                isDisabled={!canSave || busy || labelBusy || !online}
                onPress={() => void save('queue')}
              >
                <ListPlus size={16} className="shrink-0" aria-hidden />
                <span>
                  <Trans>Queue Label Print</Trans>
                </span>
              </Button>
              <Button
                type="button"
                variant="secondary"
                isDisabled={!canSave || busy || labelBusy || !online}
                onPress={() => void save('print')}
              >
                <Printer size={16} className="shrink-0" aria-hidden />
                <span>
                  <Trans>Print Label</Trans>
                </span>
              </Button>
            </div>
            {!online && (
              <p className="m-0 text-small text-ink-2">
                <Trans>Connect to queue or print a QR label.</Trans>
              </p>
            )}
          </section>
        )}
        {isItem && (
          <details
            className="kept-details"
            open={detailsOpen}
            onToggle={(event) => setDetailsOpen(event.currentTarget.open)}
          >
            <summary>
              <span className="grid gap-0.5">
                <span>
                  <Trans>Details</Trans>
                </span>
                <span className="text-small font-normal">
                  <Trans>Type, quantity, notes, and more</Trans>
                </span>
              </span>
            </summary>
            <div className="grid gap-4 pt-3">
              <Select
                label={t`Action`}
                selectedKey={intent}
                isDisabled={busy}
                items={[
                  { id: 'record', label: t`Record existing contents` },
                  { id: 'add', label: t`Add contents` },
                ]}
                onSelectionChange={(key) => setIntent(key === 'add' ? 'add' : 'record')}
              >
                {(option) => <SelectItem id={option.id}>{option.label}</SelectItem>}
              </Select>
              {account && (
                <CategoryPicker
                  key={account}
                  connection={connection}
                  accountId={account}
                  online={online}
                  canCreate={captureLocation.role !== 'viewer'}
                  options={categoryOptions}
                  selected={tags}
                  disabled={busy}
                  onChange={setTags}
                />
              )}
              {!!cache?.types.length && (
                <Combobox
                  label={t`Type`}
                  placeholder={t`Search types`}
                  showsChoice
                  items={[
                    { id: 'none', label: t`None` },
                    ...cache.types
                      .filter((entry) => !entry.isContainer)
                      .map((entry) => ({ id: entry.id, label: addTypeName(entry) }))
                      .sort((a, b) => a.label.localeCompare(b.label, i18n.locale)),
                  ]}
                  selectedKey={typeId ?? 'none'}
                  isDisabled={busy}
                  onSelectionChange={(key) => {
                    if (key !== null) changeType(key === 'none' ? undefined : String(key));
                  }}
                />
              )}
              <CustomFieldEditor
                thing={customRecord}
                drafts={customDraft}
                onChange={(key, value) =>
                  setCustomDraft((current) => ({ ...current, [key]: value }))
                }
              />
              {!!invalidCustom.length && (
                <p role="alert">
                  <Trans>Check the custom fields before saving.</Trans>
                </p>
              )}
              {customWaiting && (
                <p role="status">
                  <Trans>Connect to load the custom fields for this type.</Trans>
                </p>
              )}
              <TextField
                label={t`Quantity (optional)`}
                value={quantity}
                onChange={setQuantity}
                isDisabled={busy}
                isInvalid={quantityInvalid}
                errorMessage={quantityInvalid ? t`Enter a quantity greater than zero.` : undefined}
                inputProps={{ inputMode: 'decimal', maxLength: 17 }}
              />
              <AriaTextField
                className="grid gap-1"
                value={note}
                onChange={setNote}
                isDisabled={busy}
              >
                <Label className="text-small font-semibold">
                  <Trans>Notes</Trans>
                </Label>
                <TextArea className={inputClass} maxLength={500} rows={3} />
              </AriaTextField>
              {(
                [
                  ['model', t`Model`, 120],
                  ['serial', t`Serial number`, 100],
                  ['barcode', t`Barcode`, 64],
                  ['colour', t`Colour`, 60],
                  ['manualUrl', t`Manual URL`, 2000],
                ] as const
              ).map(([key, label, maxLength]) => (
                <TextField
                  key={key}
                  label={label}
                  value={itemDetails[key] ?? ''}
                  isDisabled={busy}
                  isInvalid={key === 'manualUrl' && invalidManualUrl}
                  errorMessage={
                    key === 'manualUrl' && invalidManualUrl
                      ? t`Enter a web address starting with https://.`
                      : undefined
                  }
                  onChange={(value) => {
                    setItemDetails((current) => ({ ...current, [key]: value }));
                    if (key === 'barcode' && upc) {
                      setUpc(undefined);
                      setUpcTagDecision(undefined);
                    }
                  }}
                  inputProps={{ maxLength, inputMode: key === 'manualUrl' ? 'url' : 'text' }}
                />
              ))}
              <Select
                label={t`Condition`}
                selectedKey={itemDetails.condition ?? 'none'}
                isDisabled={busy}
                items={[
                  { id: 'none', name: t`Unspecified` },
                  ...CONDITIONS.map((id) => ({ id, name: conditions[id] })),
                ]}
                onSelectionChange={(key) =>
                  setItemDetails((current) => ({
                    ...current,
                    condition: CONDITIONS.find((condition) => condition === key),
                  }))
                }
              >
                {(option) => (
                  <SelectItem id={option.id} textValue={option.name}>
                    {option.name}
                  </SelectItem>
                )}
              </Select>
            </div>
          </details>
        )}
        {isItem && !upcTagDecision && labelPicker}
        {isItem ? (
          <div className="kept-capture-actions">
            <PhotoTrigger
              connection={connection}
              camera
              limit={Math.min(1, photoSlots)}
              onSelect={(list) => choose(list, 'photo')}
              onError={pickError}
              variant="secondary"
              className="min-h-11"
              isDisabled={busy || labelBusy}
            >
              <Camera size={18} aria-hidden />
              <Trans>Add Picture</Trans>
            </PhotoTrigger>
            <Button
              type="button"
              variant="secondary"
              className="min-h-11"
              isDisabled={!canSave || busy || labelBusy}
              onPress={() => void save('another')}
            >
              <Trans>Save and add another</Trans>
            </Button>
            <Button
              type="submit"
              className="col-span-2 min-h-11"
              aria-label={t`Save item`}
              isPending={busy}
              isDisabled={!canSave || labelBusy}
            >
              <Check size={18} aria-hidden />
              <Trans>Save</Trans>
            </Button>
          </div>
        ) : (
          <Button type="submit" isPending={busy} isDisabled={!canSave || labelBusy}>
            <Check size={18} aria-hidden />
            {locationPhoto && files.length <= 1
              ? t`Save location photo`
              : documentsOnly
                ? t`Save documents`
                : t`Save photos`}
          </Button>
        )}
      </form>
      {batchEntryIds.length > 0 && (
        <div
          className="flex flex-wrap items-center gap-2 rounded-lg bg-sunken px-3 py-2 text-small"
          role="status"
        >
          <span>{t`Entries in this batch: ${batchEntryIds.length}`}</span>
          {batchSyncedCount > 0 && (
            <span className="kept-badge kept-badge-ok">{t`Synced: ${batchSyncedCount}`}</span>
          )}
          {batchPendingCount > 0 && (
            <span className="kept-badge kept-badge-warn">
              {syncing
                ? t`Syncing: ${batchPendingCount}`
                : t`Saved on device: ${batchPendingCount}`}
            </span>
          )}
          {batchFailedCount > 0 && (
            <span className="kept-badge kept-badge-danger">
              {t`Needs attention: ${batchFailedCount}`}
            </span>
          )}
          {batchDiscardedCount > 0 && (
            <span className="kept-badge">{t`Discarded: ${batchDiscardedCount}`}</span>
          )}
        </div>
      )}
    </section>
  );
}

function ContainerTypePicker({
  cache,
  value,
  onChange,
  disabled,
}: {
  cache: InventoryCache;
  value: string;
  onChange: (value: string) => void;
  disabled: boolean;
}) {
  const { t } = useLingui();
  const typeName = useTypeName();
  return (
    <Select
      label={t`Container type`}
      selectedKey={value || 'default'}
      isDisabled={disabled}
      items={[
        { id: 'default', name: t`Box / bin` },
        ...cache.types
          .filter(
            (type) => type.isContainer && builtinType(type.builtinKey ?? '')?.parent === 'box_bin',
          )
          .map((type) => ({
            id: type.id,
            name: typeName({ ...type, name: type.name === type.builtinKey ? null : type.name }),
          })),
      ]}
      onSelectionChange={(key) => onChange(key && key !== 'default' ? String(key) : '')}
    >
      {(item) => <SelectItem id={item.id}>{item.name}</SelectItem>}
    </Select>
  );
}

type AutomationContainerDraft = HomeAutomationDraft & { model?: string };

function isHomeAutomationType(cache: InventoryCache | undefined, id: string): boolean {
  const type = cache?.types.find((entry) => entry.id === id);
  return type?.builtinKey === HOME_AUTOMATION_TYPE_KEY && !type.copiedFromId;
}

function automationContainerDetails(draft: AutomationContainerDraft) {
  const model = draft.model?.trim();
  return {
    ...(model ? { model } : {}),
    custom: homeAutomationCustom(draft),
  };
}

function AutomationContainerFields({
  draft,
  onChange,
  disabled,
}: {
  draft: AutomationContainerDraft;
  onChange: (draft: AutomationContainerDraft) => void;
  disabled: boolean;
}) {
  const { t } = useLingui();
  return (
    <>
      <TextField
        label={t`Model`}
        value={draft.model ?? ''}
        onChange={(model) => onChange({ ...draft, model })}
        inputProps={{ dir: 'auto', maxLength: 120 }}
        isDisabled={disabled}
      />
      <HomeAutomationFields
        draft={draft}
        onChange={(details) => onChange({ ...draft, ...details })}
        disabled={disabled}
      />
    </>
  );
}

export function NewBoxForm({
  connection,
  cache,
  place,
  suggested,
  onClose,
  onCreated,
  onAdded,
  onContentsSaved,
  headerExtra,
}: {
  connection: Connection;
  cache: InventoryCache;
  place?: Destination;
  /** Where Add starts when no place was given (the place or box added to last, else Unplaced). */
  suggested?: Destination;
  onClose: () => void;
  /** `box` is the new box; `addItems` opens Add item with it as the destination. */
  onCreated: (box: Destination, addItems: boolean) => void;
  onAdded?: (destination: Destination) => void;
  /** Items listed as the box's contents were saved on the phone, to sync. */
  onContentsSaved?: () => void;
  headerExtra?: ReactNode;
}) {
  const { t } = useLingui();
  const adapters = usePlatform();
  const [name, setName] = useState('');
  const [boxTypeId, setBoxTypeId] = useState('');
  const [boxDetails, setBoxDetails] = useState<AutomationContainerDraft>({});
  const isAutomation = isHomeAutomationType(cache, boxTypeId);
  const [contents, setContents] = useState('');
  const [target, setTarget] = useState<Destination | undefined>(() =>
    place ? { ...place, kind: place.kind ?? 'place' } : (suggested ?? defaultDestination(cache)),
  );
  // Set once the box exists: a retry then saves only the contents, never a second box.
  const [created, setCreated] = useState<Destination>();
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const lines = parseBoxContents(contents);
  const itemCount = lines.length;

  async function submit(addItems: boolean) {
    if (!target || busy) return;
    setBusy(true);
    setStatus('');
    let box = created;
    try {
      if (!box) {
        const result = await createBox(
          connection,
          cache,
          target,
          name.trim() || t`Container`,
          adapters,
          boxTypeId || undefined,
          isAutomation ? automationContainerDetails(boxDetails) : undefined,
        );
        box = {
          id: result.id,
          locationId: result.locationId,
          name: result.name ?? (name.trim() || t`Container`),
          kind: 'box',
        };
        setCreated(box);
        onAdded?.(target);
      }
    } catch {
      setStatus(t`Could not create the container. Check your connection and selected location.`);
      setBusy(false);
      return;
    }
    let savedLines = 0;
    try {
      if (lines.length) {
        const batchId = newId();
        for (const line of lines) {
          await saveOnPhone(
            connection,
            {
              locationId: box.locationId,
              boxId: box.id,
              name: line.name,
              ...(line.quantity ? { quantity: line.quantity } : {}),
              captureIntent: 'add',
              batchId,
            },
            [],
            adapters,
          );
          savedLines += 1;
        }
        setContents('');
        onContentsSaved?.();
      }
      onCreated(box, addItems);
    } catch {
      if (savedLines) {
        // Keep only unsaved input on retry, including lines beyond the per-batch limit.
        let remaining = savedLines;
        setContents(
          contents
            .split(/\r?\n/)
            .filter((line) => {
              if (remaining && line.trim().replace(/^[-*•]\s*/, '')) {
                remaining -= 1;
                return false;
              }
              return true;
            })
            .join('\n'),
        );
        onContentsSaved?.();
      }
      setStatus(
        t`The container was created, but its contents could not be saved on this iPhone. Try again.`,
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="grid gap-4">
      <ScreenHeader
        title={<Trans>New container</Trans>}
        onBack={onClose}
        backDisabled={busy}
        icon={<Package size={18} aria-hidden />}
      />
      {headerExtra}
      <form
        className="kept-card"
        onSubmit={(event) => {
          event.preventDefault();
          void submit(false);
        }}
      >
        <TextField
          label={t`Container name (optional)`}
          value={name}
          onChange={setName}
          inputProps={{ maxLength: 200 }}
          isDisabled={busy || !!created}
        />
        <ContainerTypePicker
          cache={cache}
          value={boxTypeId}
          onChange={setBoxTypeId}
          disabled={busy || !!created}
        />
        {isAutomation && (
          <AutomationContainerFields
            draft={boxDetails}
            onChange={setBoxDetails}
            disabled={busy || !!created}
          />
        )}
        {!cache.types.some((type) => type.builtinKey === 'tote_27g') && (
          <p className="m-0 text-small text-ink-2">
            <Trans>Update this SheepKeep server to use this action.</Trans>
          </p>
        )}
        {!created && (
          <DestinationPicker
            connection={connection}
            online={true}
            cache={cache}
            value={target}
            onChange={setTarget}
            disabled={busy}
          />
        )}
        <AriaTextField
          className="grid gap-1"
          value={contents}
          onChange={setContents}
          isDisabled={busy}
        >
          <Label className="text-small font-semibold">
            <Trans>Contents (optional)</Trans>
          </Label>
          <TextArea className={inputClass} rows={4} maxLength={10_000} />
          <Text slot="description" className="text-small text-ink-2">
            <Trans>One item per line. For more than one, add the count, like 3 x HDMI cable.</Trans>
          </Text>
        </AriaTextField>
        {lines.length > 0 && (
          <p className="m-0 text-small text-ink-2">
            {plural(itemCount, {
              one: '# item goes in the container.',
              other: '# items go in the container.',
            })}
          </p>
        )}
        <Button type="submit" isPending={busy} isDisabled={!target}>
          <Plus size={18} aria-hidden />
          {created ? <Trans>Save contents</Trans> : <Trans>Create container</Trans>}
        </Button>
        <Button variant="secondary" isDisabled={busy || !target} onPress={() => void submit(true)}>
          <Camera size={18} aria-hidden />
          {created ? <Trans>Add items</Trans> : <Trans>Create container and add items</Trans>}
        </Button>
      </form>
      <p role="status" className="text-ink-2">
        {status}
      </p>
    </section>
  );
}
