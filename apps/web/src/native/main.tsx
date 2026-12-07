import { LOST_AND_FOUND_TYPE_KEY, normalize } from '@kept/shared';
import { I18nProvider } from '@lingui/react';
import { Trans, useLingui } from '@lingui/react/macro';
import {
  Camera,
  ChevronRight,
  CornerDownLeft,
  Ellipsis,
  FileText,
  History,
  Home,
  Inbox,
  ListPlus,
  LogOut,
  MapPin,
  MessageSquare,
  Monitor,
  Moon,
  Package,
  Palette,
  Plus,
  Printer,
  QrCode,
  Search,
  Settings,
  Sun,
  Tags,
  Trash2,
} from 'lucide-react';
import {
  type ComponentType,
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createRoot } from 'react-dom/client';
import { capturePaths } from '@/api/capture/paths';
import type { CaptureBatch, InboxPage } from '@/api/capture/types';
import { ApiError } from '@/api/client';
import { inventoryPaths, qs } from '@/api/inventory/paths';
import type { Page, SearchResponse, ThingRow } from '@/api/inventory/types';
import { paths } from '@/api/paths';
import type { Me } from '@/api/types';
import { AppMark, BrandLockup } from '@/components/brand';
import { PhotoImage } from '@/components/photo-image';
import { PlaceEvidenceDetails } from '@/components/places/place-evidence';
import { ProjectNotice } from '@/components/project-notice';
import { Button } from '@/components/ui/button';
import { ConfirmProvider, useConfirm } from '@/components/ui/confirm';
import { Select, SelectItem } from '@/components/ui/select';
import { TextField } from '@/components/ui/text-field';
import { i18n, startLocale } from '@/i18n/i18n';
import { isolate } from '@/lib/bidi';
import { sep, useBytes } from '@/lib/format';
import { setThemePref, type ThemePref, usePrefs, watchSystemTheme } from '@/lib/prefs';
import type { LocalLogEntry } from './activity';
import { NativePlatformProvider, usePlatform } from './adapters';
import { AssistOffer } from './assist-offer';
import { ScreenHeader } from './back-button';
import {
  type CompletionState,
  type Connection,
  nativeErrorCode,
  type PhotoInput,
  type StorageStats,
  type TagReading,
} from './bridge';
import { type BrowseFilters, browseDefaults } from './browse-filters';
import { BrowseNavigationFrame, type BrowsePosition, navigationKey } from './browse-navigation';
import { useBrowsePins } from './browse-pins';
import {
  type CaptureAIPreferences,
  captureAIDefaults,
  readCaptureAIPreferences,
  writeCaptureAIPreferences,
} from './capture-ai-preferences';
import { addDestination, type Destination, writableLocations } from './destination';
import { HomeDashboard } from './home';
import {
  type InventoryCache,
  inventoryPath,
  inventorySearchTerm,
  loadInventory,
  localInventorySearch,
  placesById,
  previewUrl,
  type RecordDetail,
  readInventory,
  sameRecordDetail,
  shownInventory,
  survivingDetails,
  thingsById,
  withoutLocation,
  withPendingPlaces,
} from './inventory';
import type { LabelBox } from './label-panel';
import { FIND_TARGET_KEY, loadLabelAddress, resolveLabel, type Target } from './labels';
import { destinationForNfcDraft, findNfcDraft, type NfcCaptureDraft } from './nfc-capture-draft';
import {
  canRetarget,
  discardCapture,
  discardHeldCapture,
  draftFields,
  getCompletions,
  getOutboxStats,
  heldCaptureExport,
  isAuthRefusal,
  isRestoreEpochMismatch,
  listHeldCaptures,
  type PendingCapture,
  retargetCapture,
  retryCapture,
  retryReviewUpdate,
  syncOutbox,
} from './outbox';
import { applyPalette, type PaletteId, setPalette, usePalette } from './palette';
import { releasePhoto } from './photo-input';
import { PhotoSearchActions, type VisualSearchIntent } from './photo-search-actions';
import {
  readLastAddDestination,
  rememberDestination,
  rememberLastAddDestination,
  rememberRecentBox,
} from './recent-destinations';
import './native.css';

const CaptureAISettings = lazy(() =>
  import('./capture-ai').then((m) => ({ default: m.CaptureAISettings })),
);
const ItemReportForm = lazy(() =>
  import('./item-report').then((m) => ({ default: m.ItemReportForm })),
);
const CaptureForm = lazy(() => import('./capture-form').then((m) => ({ default: m.CaptureForm })));
const NewBoxForm = lazy(() => import('./capture-form').then((m) => ({ default: m.NewBoxForm })));
const Places = lazy(() => import('./rooms').then((m) => ({ default: m.Places })));
const VisualSearchScreen = lazy(() =>
  import('./visual-search').then((m) => ({ default: m.VisualSearchScreen })),
);
const BrowseRoute = lazy(() => import('./browse').then((m) => ({ default: m.BrowseRoute })));
const AssistantScreen = lazy(() =>
  import('./assistant').then((m) => ({ default: m.AssistantScreen })),
);
const HistoryScreen = deferScreen(() => import('./activity').then((m) => m.HistoryScreen));
const LogsScreen = deferScreen(() => import('./activity').then((m) => m.LogsScreen));
const LabelPanel = deferScreen(() => import('./label-panel').then((m) => m.LabelPanel));
const LabelSheets = lazy(() => import('./label-sheets').then((m) => ({ default: m.LabelSheets })));
const LocationSettings = lazy(() =>
  import('./location-settings').then((m) => ({ default: m.LocationSettings })),
);
const LocationMembers = lazy(() =>
  import('./location-members').then((m) => ({ default: m.LocationMembers })),
);
const Trash = lazy(() => import('./trash').then((m) => ({ default: m.Trash })));
const BoxPhotos = lazy(() => import('./box-photos').then((m) => ({ default: m.BoxPhotos })));
const PhotoReview = lazy(() => import('./photo-review').then((m) => ({ default: m.PhotoReview })));
const RecordScreen = lazy(() => import('./record').then((m) => ({ default: m.RecordScreen })));
const PrinterSettingsPanel = lazy(() =>
  import('@/components/labels/thermal/printer-settings').then((m) => ({
    default: m.PrinterSettingsPanel,
  })),
);

type Screen =
  | { kind: 'home' }
  | {
      kind: 'record';
      target: Target;
      backToRooms?: boolean;
      backToBrowse?: boolean;
      backToAssistant?: boolean;
      backToVisual?: boolean;
      openedFromUpc?: boolean;
    }
  | { kind: 'new'; place?: Target; destination?: Destination; backToBrowse?: boolean }
  | { kind: 'rooms' }
  | { kind: 'unplaced' }
  | { kind: 'labelSheets' }
  | { kind: 'printQueue' }
  | { kind: 'lostAndFound' }
  | { kind: 'foundItem' }
  | { kind: 'missingItem' }
  | { kind: 'trash' }
  | {
      kind: 'capture';
      destination?: Destination;
      location?: string;
      fromRecord?: boolean;
      name?: string;
      initialPhoto?: PhotoInput;
      upc?: string;
      /** A blank NFC tag from Scan, ready to be written as the new item's label. */
      blankTag?: TagReading;
      nfcDraft?: NfcCaptureDraft;
    }
  | { kind: 'identify' }
  | { kind: 'nfcTarget' }
  | { kind: 'find' | 'enroll'; box: LabelBox }
  | { kind: 'batches' }
  | { kind: 'assistant' }
  | { kind: 'browse'; landing?: boolean; filters: BrowseFilters }
  | { kind: 'visualSearch'; intent: VisualSearchIntent }
  | { kind: 'photoReview'; id: string }
  | { kind: 'photoLibrary'; target: Target; name: string; location: string }
  | { kind: 'settings' }
  | { kind: 'printerSettings' }
  | { kind: 'locationSettings' }
  | { kind: 'locationMembers'; locationId: string }
  | { kind: 'ai' }
  | { kind: 'history' }
  | { kind: 'logs' }
  | { kind: 'more' };

type TabKey = 'home' | 'search' | 'scan' | 'printer' | 'more';

function tabFor(screen: Screen): TabKey {
  switch (screen.kind) {
    case 'browse':
      return 'search';
    case 'capture':
    case 'new':
    case 'photoReview':
      return 'home';
    case 'identify':
    case 'nfcTarget':
      return 'scan';
    case 'printQueue':
      return 'printer';
    case 'more':
    case 'settings':
    case 'printerSettings':
    case 'locationSettings':
    case 'locationMembers':
    case 'ai':
    case 'history':
    case 'logs':
    case 'trash':
    case 'unplaced':
    case 'labelSheets':
    case 'batches':
      return 'more';
    default:
      return 'home';
  }
}

/** The pending captures badge links back to Home, where the queue is shown. */
function TabBar({
  tab,
  hasInventory,
  pendingCount = 0,
  onTab,
}: {
  tab?: TabKey;
  hasInventory: boolean;
  pendingCount?: number;
  onTab: (tab: TabKey) => void;
}) {
  const { t } = useLingui();
  const tabs = [
    { key: 'home', label: t`Home`, Icon: Home },
    { key: 'search', label: t`Browse`, Icon: Search },
    { key: 'scan', label: t`Scan`, Icon: QrCode },
    { key: 'printer', label: t`Printer`, Icon: Printer },
    { key: 'more', label: t`More`, Icon: Ellipsis },
  ] as const;
  return (
    <nav className="kept-tabbar" aria-label={t`Main`}>
      {tabs.map(({ key, label, Icon }) => (
        <Button
          key={key}
          variant="ghost"
          className={`kept-tabbar-button${key === 'scan' ? ' kept-tabbar-scan' : ''}`}
          aria-current={tab === key ? 'page' : undefined}
          isDisabled={(key === 'search' || key === 'printer') && !hasInventory}
          onPress={() => onTab(key)}
        >
          {key === 'scan' ? (
            <span className="kept-tabbar-scan-icon" aria-hidden>
              <Icon size={26} />
            </span>
          ) : (
            <Icon size={22} aria-hidden />
          )}
          <span className="kept-tabbar-label">{label}</span>
          {key === 'home' && pendingCount > 0 && (
            <span className="kept-tabbar-badge" aria-hidden>
              {pendingCount > 99 ? '99+' : pendingCount}
            </span>
          )}
        </Button>
      ))}
    </nav>
  );
}

/** One row of a More or Settings group: icon, label, chevron. */
function MoreRow({
  label,
  hint,
  Icon,
  isDisabled,
  onPress,
}: {
  label: string;
  hint?: string;
  Icon: typeof Home;
  isDisabled?: boolean;
  onPress: () => void;
}) {
  return (
    <Button
      variant="ghost"
      className="kept-more-row"
      isDisabled={isDisabled}
      aria-label={label}
      onPress={onPress}
    >
      <span className="kept-recent-icon" aria-hidden>
        <Icon size={16} />
      </span>
      <span className="kept-more-row-body">
        <span className="kept-more-row-label">{label}</span>
        {hint && <span className="kept-more-row-hint">{hint}</span>}
      </span>
      <ChevronRight size={18} className="kept-row-chevron rtl:rotate-180" aria-hidden />
    </Button>
  );
}

/** Light / dark / system appearance switch (follows the OS on "system"). */
function ThemeSwitch() {
  const { t } = useLingui();
  const { theme } = usePrefs();
  const options: { id: ThemePref; label: string; Icon: typeof Sun }[] = [
    { id: 'light', label: t`Light`, Icon: Sun },
    { id: 'dark', label: t`Dark`, Icon: Moon },
    { id: 'system', label: t`System`, Icon: Monitor },
  ];
  return (
    <div className="kept-theme-switch">
      {options.map(({ id, label, Icon }) => (
        <Button
          key={id}
          variant="secondary"
          size="small"
          className="kept-theme-option"
          aria-pressed={theme === id}
          onPress={() => setThemePref(id)}
        >
          <Icon size={16} aria-hidden />
          {label}
        </Button>
      ))}
    </div>
  );
}

/** Color palette variations that layer over light, dark, and system modes. */
function PaletteSwitch() {
  const { t } = useLingui();
  const palette = usePalette();
  const options: { id: PaletteId; label: string; swatch: [string, string] }[] = [
    { id: 'default', label: t`Default`, swatch: ['#173E37', '#E2B86B'] },
    { id: 'slate', label: t`Slate`, swatch: ['#1E293B', '#2563EB'] },
    { id: 'meadow', label: t`Meadow`, swatch: ['#163322', '#2E7D4F'] },
    { id: 'contrast', label: t`High contrast`, swatch: ['#000000', '#FFD166'] },
  ];
  return (
    <div className="kept-palette-grid">
      {options.map(({ id, label, swatch }) => (
        <Button
          key={id}
          variant="secondary"
          size="small"
          className="kept-palette-option"
          aria-pressed={palette === id}
          onPress={() => setPalette(id)}
        >
          <span className="kept-swatch" aria-hidden>
            <span className="kept-swatch-a" style={{ background: swatch[0] }} />
            <span className="kept-swatch-b" style={{ background: swatch[1] }} />
          </span>
          <span>{label}</span>
        </Button>
      ))}
    </div>
  );
}

type PersistedFindTarget = LabelBox;

function ThingList({
  items,
  onOpen,
  origin,
}: {
  items: {
    id: string;
    name: string | null;
    locationId: string;
    path: string;
    thumbUrl?: string | null;
    thumbnailRotation?: number;
    placeEvidence?: ThingRow['placeEvidence'];
  }[];
  origin?: string;
  onOpen: (target: Target) => void;
}) {
  const { t } = useLingui();
  return (
    <ul className="grid gap-2">
      {items.map((thing) => {
        const image = origin && previewUrl(thing.thumbUrl, origin);
        return (
          <li key={thing.id}>
            <Button
              variant="secondary"
              className="kept-phone-row"
              onPress={() => onOpen({ id: thing.id, kind: 'thing', locationId: thing.locationId })}
            >
              {image ? (
                <PhotoImage src={image} rotation={thing.thumbnailRotation} className="kept-thumb" />
              ) : (
                <span className="kept-row-lead" aria-hidden>
                  <Package size={18} />
                </span>
              )}
              <span className="kept-row-body">
                <bdi className="text-body font-semibold">{thing.name ?? t`Untitled`}</bdi>
                {thing.path && (
                  <bdi className="font-normal text-small text-ink-2">{thing.path}</bdi>
                )}
                <PlaceEvidenceDetails
                  evidence={thing.placeEvidence}
                  resolveThumbnail={(url) => (origin ? previewUrl(url, origin) : undefined)}
                />
              </span>
              <ChevronRight size={18} className="kept-row-chevron rtl:rotate-180" aria-hidden />
            </Button>
          </li>
        );
      })}
    </ul>
  );
}

function LostAndFound({
  connection,
  cache,
  online,
  pending,
  onBack,
  onAdd,
  onOpen,
  onBrowse,
  onAuthError,
}: {
  connection: Connection;
  cache: InventoryCache;
  online: boolean;
  pending: PendingCapture[];
  onBack: () => void;
  onAdd?: () => void;
  onOpen: (target: Target) => void;
  onBrowse: (types: string[]) => void;
  onAuthError: (reason: 'expired' | 'restored') => void;
}) {
  const { t } = useLingui();
  const { transport } = usePlatform();
  const types = cache.types.filter(({ builtinKey }) => builtinKey === LOST_AND_FOUND_TYPE_KEY);
  const ids = new Set(types.map(({ id }) => id));
  const available = types.some(({ copiedFromId }) => !copiedFromId);
  const query = available
    ? inventoryPaths.things + qs({ typeId: [...ids], limit: 40, sort: 'recorded' })
    : null;
  const [page, setPage] = useState<Page<ThingRow>>();
  const [error, setError] = useState<unknown>();

  // biome-ignore lint/correctness/useExhaustiveDependencies: a new snapshot refreshes the photo list after sync.
  useEffect(() => {
    setPage(undefined);
    setError(undefined);
    if (!online || !query) return;
    let active = true;
    void transport
      .request<Page<ThingRow>>(connection, query)
      .then((result) => {
        if (active) setPage(result);
      })
      .catch((failure: unknown) => {
        if (active) setError(failure);
      });
    return () => {
      active = false;
    };
  }, [online, query, connection, transport, cache.asOf]);
  useEffect(() => {
    if (isAuthRefusal(error)) onAuthError('expired');
    else if (isRestoreEpochMismatch(error)) onAuthError('restored');
  }, [error, onAuthError]);

  const livePage = online ? page : undefined;
  const cached = cache.things.filter(
    ({ typeId, reviewState }) => typeId && ids.has(typeId) && reviewState === 'confirmed',
  );
  const items = livePage
    ? livePage.items.map((thing) => ({
        ...thing,
        path: thing.path.map(({ name }) => name).join(' › '),
      }))
    : cached.slice(0, 40).map((thing) => ({
        ...thing,
        path: inventoryPath(cache, thing).join(' › '),
      }));
  const hasPending = pending.some(({ capture }) => ids.has(draftFields(capture).typeId ?? ''));
  const hasMore = livePage ? !!livePage.next_cursor : cache.truncated || cached.length > 40;

  return (
    <section className="grid gap-4">
      <ScreenHeader title={t`Lost and Found`} onBack={onBack} />
      {available && onAdd && (
        <Button onPress={onAdd}>
          <Plus size={18} aria-hidden />
          <Trans>Add found item</Trans>
        </Button>
      )}
      {!available ? (
        <p className="text-ink-2">
          <Trans>Refresh after updating your SheepKeep server to use Lost and Found.</Trans>
        </p>
      ) : items.length > 0 ? (
        <ThingList items={items} origin={connection.origin} onOpen={onOpen} />
      ) : !hasPending && (!online || livePage || error) ? (
        <p className="text-ink-2">
          <Trans>No found items yet.</Trans>
        </p>
      ) : null}
      {available && hasMore && (
        <Button variant="secondary" onPress={() => onBrowse([...ids])}>
          <Trans>Browse all found items</Trans>
        </Button>
      )}
    </section>
  );
}

const NFC_TARGET_PAGE_SIZE = 40;

function NfcTargetPicker({
  cache,
  onClose,
  onChoose,
}: {
  cache: InventoryCache;
  onClose: () => void;
  onChoose: (target: LabelBox) => void;
}) {
  const { t } = useLingui();
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(NFC_TARGET_PAGE_SIZE);
  const choices = useMemo(() => {
    const writable = new Set(writableLocations(cache).map(({ id }) => id));
    return cache.things
      .filter(
        (thing) =>
          thing.shortCode && thing.reviewState === 'confirmed' && writable.has(thing.locationId),
      )
      .sort((a, b) => (a.name ?? '').localeCompare(b.name ?? ''));
  }, [cache]);
  const term = normalize(query);
  const matches = term
    ? choices.filter((thing) =>
        [thing.name, thing.shortCode].some((value) => value && normalize(value).includes(term)),
      )
    : choices;

  return (
    <section className="grid gap-3">
      <ScreenHeader title={<Trans>Choose an item or bin</Trans>} onBack={onClose} />
      <TextField
        label={t`Search inventory`}
        value={query}
        onChange={(value) => {
          setQuery(value);
          setLimit(NFC_TARGET_PAGE_SIZE);
        }}
      />
      {cache.truncated && (
        <p className="text-small text-ink-2">
          <Trans>Only part of your inventory is cached.</Trans>
        </p>
      )}
      {matches.length ? (
        <ThingList
          items={matches.slice(0, limit).map((thing) => ({
            id: thing.id,
            name: thing.name,
            locationId: thing.locationId,
            path: inventoryPath(cache, thing).join(' › '),
          }))}
          onOpen={({ id, locationId }) => {
            const thing = matches.find((item) => item.id === id && item.locationId === locationId);
            if (!thing?.shortCode) return;
            onChoose({
              id,
              locationId,
              name: thing.name ?? t`Untitled`,
              shortCode: thing.shortCode,
              isContainer: thing.isContainer,
            });
          }}
        />
      ) : (
        <p className="text-small text-ink-2" role="status">
          <Trans>No matching items</Trans>
        </p>
      )}
      {matches.length > limit && (
        <Button variant="secondary" onPress={() => setLimit(limit + NFC_TARGET_PAGE_SIZE)}>
          <Trans>Show more</Trans>
        </Button>
      )}
    </section>
  );
}

function Batches({
  connection,
  onClose,
  onOpen,
  onAuthError,
}: {
  connection: Connection;
  onClose: () => void;
  onOpen: (target: Target) => void;
  onAuthError?: (reason: 'expired' | 'restored') => void;
}) {
  const { t } = useLingui();
  const adapters = usePlatform();
  const [batches, setBatches] = useState<CaptureBatch[]>();
  const [reviews, setReviews] = useState<InboxPage>();
  const [batchId, setBatchId] = useState<string>();
  const [status, setStatus] = useState('');
  useEffect(() => {
    let live = true;
    void adapters.transport
      .request<Page<CaptureBatch>>(
        connection,
        `${capturePaths.captureBatches}${qs({ mine: '1', limit: 30 })}`,
      )
      .then(({ items }) => {
        if (live) setBatches(items);
      })
      .catch((error: unknown) => {
        if (!live) return;
        if (isAuthRefusal(error)) {
          onAuthError?.('expired');
          return;
        }
        if (isRestoreEpochMismatch(error)) {
          onAuthError?.('restored');
          return;
        }
        setStatus(t`Connect to SheepKeep to review recent batches.`);
      });
    return () => {
      live = false;
    };
  }, [adapters, connection, onAuthError, t]);

  async function review(batch: CaptureBatch) {
    setBatchId(batch.batchId);
    setReviews(undefined);
    setStatus('');
    try {
      setReviews(
        await adapters.transport.request(
          connection,
          `${capturePaths.inbox}${qs({ batchId: batch.batchId })}`,
        ),
      );
    } catch (error) {
      if (isAuthRefusal(error)) {
        onAuthError?.('expired');
        return;
      }
      if (isRestoreEpochMismatch(error)) {
        onAuthError?.('restored');
        return;
      }
      setStatus(t`Connect to SheepKeep to review recent batches.`);
    }
  }

  return (
    <section className="grid gap-4">
      <ScreenHeader
        title={<Trans>Recent capture batches</Trans>}
        onBack={onClose}
        icon={<History size={18} aria-hidden />}
      />
      {batches?.length === 0 && (
        <p className="text-ink-2">
          <Trans>No capture batches yet.</Trans>
        </p>
      )}
      {batches?.map((batch) => {
        const path = batch.placePath.map((step) => step.name).join(' › ');
        return (
          <div key={batch.batchId} className="grid gap-2">
            <Button
              variant="secondary"
              className="kept-phone-row"
              onPress={() => void review(batch)}
            >
              <span className="kept-row-lead" aria-hidden>
                <History size={18} />
              </span>
              <span className="kept-row-body">
                <bdi className="font-semibold">{path}</bdi>
                <span className="text-small font-normal text-ink-2">
                  {t`Saved: ${batch.count}`}
                  {sep()}
                  {new Date(batch.capturedAt).toLocaleString()}
                </span>
              </span>
              <ChevronRight size={18} className="kept-row-chevron rtl:rotate-180" aria-hidden />
            </Button>
            {batchId === batch.batchId &&
              reviews &&
              (reviews.items.length ? (
                <ThingList
                  onOpen={onOpen}
                  items={reviews.items.flatMap((review) =>
                    review.thing ? [{ ...review.thing, path }] : [],
                  )}
                />
              ) : (
                <p className="text-ink-2">
                  <Trans>Nothing in this batch needs review.</Trans>
                </p>
              ))}
          </div>
        );
      })}
      {status && <p role="status">{status}</p>}
    </section>
  );
}

function pendingDestination(
  cache: InventoryCache | undefined,
  fields: ReturnType<typeof draftFields>,
) {
  if (!cache) return undefined;
  const thingId = fields.attachToThingId ?? fields.boxId;
  return (
    (thingId ? thingsById(cache.things).get(thingId)?.name : undefined) ??
    (fields.placeId ? placesById(cache.places).get(fields.placeId)?.name : undefined)
  );
}

export function Inventory({
  connection,
  onSignOut,
}: {
  connection: Connection;
  onSignOut: (reason?: 'expired' | 'restored') => void;
}) {
  const { t } = useLingui();
  const adapters = usePlatform();
  const confirm = useConfirm();
  const formatBytes = useBytes();
  const [screen, setScreen] = useState<Screen>({ kind: 'home' });
  const niimbot = adapters.niimbot;
  const printerOutput = useMemo(
    () => (screen.kind === 'printerSettings' ? niimbot?.(connection) : undefined),
    [connection, niimbot, screen.kind],
  );
  const [assistantThreadId, setAssistantThreadId] = useState<string>();
  const [assistantDraft, setAssistantDraft] = useState('');
  /** A question to send as the assistant opens: the words of a search that found nothing. */
  const [assistantAsk, setAssistantAsk] = useState<string>();
  const [preferredLocationId, setPreferredLocationId] = useState<string>();
  const [captureAI, setCaptureAI] = useState(captureAIDefaults);
  const [photoPreferenceLoaded, setPhotoPreferenceLoaded] = useState(false);
  const [preferenceError, setPreferenceError] = useState(false);

  useEffect(() => {
    let active = true;
    void adapters.outbox
      .getValue(connection, 'defaultLocation')
      .then((location) => {
        if (active) setPreferredLocationId(location || undefined);
      })
      .catch(() => {});
    void readCaptureAIPreferences(adapters.outbox, connection)
      .then((preferences) => {
        if (active) setCaptureAI(preferences);
      })
      .catch(() => {})
      .finally(() => {
        if (active) setPhotoPreferenceLoaded(true);
      });
    return () => {
      active = false;
    };
  }, [adapters, connection]);

  async function saveDefaultLocation(value: string) {
    setPreferenceError(false);
    try {
      await adapters.outbox.setValue(connection, 'defaultLocation', value);
      setPreferredLocationId(value || undefined);
    } catch {
      setPreferenceError(true);
    }
  }

  async function saveCaptureAI(preferences: CaptureAIPreferences) {
    await writeCaptureAIPreferences(adapters.outbox, connection, preferences);
    setCaptureAI(preferences);
  }

  const [browseLayout, setBrowseLayout] =
    useState<Pick<BrowseFilters, 'grid' | 'sort'>>(browseDefaults);
  const browsePins = useBrowsePins(adapters.outbox, connection);
  useEffect(() => {
    let active = true;
    void adapters.outbox
      .getValue(connection, 'browseLayout')
      .then((raw) => {
        if (!raw || !active) return;
        const prefs: unknown = JSON.parse(raw);
        if (!prefs || typeof prefs !== 'object') return;
        const { grid, sort } = prefs as Partial<typeof browseDefaults>;
        setBrowseLayout((prior) => ({
          ...prior,
          grid: grid === true,
          sort:
            sort === 'name' ||
            sort === 'recorded' ||
            sort === 'updated' ||
            sort === 'lastSeen' ||
            sort === 'location'
              ? sort
              : prior.sort,
        }));
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [adapters, connection]);

  const backStack = useRef<Screen[]>([]);
  const browseView = useRef<HTMLDivElement | null>(null);
  const browseTrigger = useRef<HTMLElement | null>(null);
  const browsePositions = useRef(new WeakMap<Screen, BrowsePosition>());
  const [authoritativeCache, setCache] = useState<InventoryCache>();
  const cacheRef = useRef<InventoryCache | undefined>(undefined);
  const cacheHydration = useRef<Promise<void>>(Promise.resolve());
  const cacheWrites = useRef(Promise.resolve());
  const cacheWriteRevision = useRef(0);
  const unsavedCache = useRef(false);
  const [pending, setPending] = useState<PendingCapture[]>([]);
  const allInventory = useMemo(
    () => withPendingPlaces(authoritativeCache, pending),
    [authoritativeCache, pending],
  );
  const cache = useMemo(() => shownInventory(allInventory), [allInventory]);
  const hiddenPersonalId = cache !== allInventory ? allInventory?.personal?.id : undefined;
  useEffect(() => {
    if (screen.kind !== 'record' || screen.target.kind !== 'thing') return;
    const target = screen.target;
    if (
      cache?.things.some(
        (thing) =>
          thing.id === target.id &&
          thing.locationId === target.locationId &&
          thing.isContainer &&
          thing.reviewState !== 'draft',
      )
    )
      void rememberRecentBox(connection, adapters, target.id);
  }, [screen, cache, connection, adapters]);
  // Hiding Personal takes it out of lists and search only: a screen opened for something in it
  // (a scanned label, a link) still reads the whole cache.
  const cacheForLocation = (id?: string) => (id && id === hiddenPersonalId ? allInventory : cache);
  const [completions, setCompletions] = useState<Record<string, CompletionState>>({});
  const [held, setHeld] = useState<PendingCapture[]>([]);
  const [stats, setStats] = useState<StorageStats>();
  const [lastAdded, setLastAdded] = useState<Destination>();
  const [savedFindTarget, setSavedFindTarget] = useState<PersistedFindTarget>();
  const [retargetingId, setRetargetingId] = useState<string>();
  const [retargetBoxId, setRetargetBoxId] = useState<string | null>(null);
  const [openingPendingMedia, setOpeningPendingMedia] = useState<string>();
  const [query, setQuery] = useState('');
  const searchTerm = inventorySearchTerm(query);
  const searchingHome = screen.kind === 'home' && !!searchTerm;
  const [unplacedLocationFilter, setUnplacedLocationFilter] = useState<string | null>(null);
  const [found, setFound] = useState<SearchResponse>();
  const [cachedSearch, setCachedSearch] = useState(false);
  const [working, setWorking] = useState(false);
  const [online, setOnline] = useState(false);
  const [inventoryRevision, setInventoryRevision] = useState(0);
  const [status, setStatus] = useState('');
  const running = useRef<Promise<void> | null>(null);
  const queuedRefresh = useRef<{ includeFailed: boolean; done: Promise<void> } | null>(null);
  const mounted = useRef(true);
  const canLeaveCapture = useRef<() => Promise<boolean>>(null);
  const pendingCameraPhoto = useRef<PhotoInput | undefined>(undefined);
  const searchRef = useRef<HTMLDivElement>(null);
  const pushScreen = (next: Screen) => {
    const previous = screen.kind === 'capture' ? { ...screen, initialPhoto: undefined } : screen;
    const focused = document.activeElement;
    const trigger = browseTrigger.current ?? focused;
    browsePositions.current.set(previous, {
      scroll: window.scrollY,
      ...(trigger instanceof HTMLElement && browseView.current?.contains(trigger)
        ? { focus: trigger }
        : {}),
    });
    if (focused instanceof HTMLElement && browseView.current?.contains(focused)) focused.blur();
    backStack.current = [...backStack.current, previous];
    setScreen(next);
  };
  const addToBox = (destination: Destination) =>
    pushScreen({ kind: 'capture', destination, fromRecord: true });
  // A search that found nothing can ask the assistant (assist-offer.tsx): online, with the
  // assistant on in one of the person's locations.
  const assistantOn =
    online && !!cache?.locations.some((l) => l.effectiveModules?.includes('ai_assistant'));
  const askAssistant = (question: string) => {
    if (!question) return;
    setAssistantThreadId(undefined);
    setAssistantDraft('');
    setAssistantAsk(question);
    pushScreen({ kind: 'assistant' });
  };
  const goBack = () => {
    const previous = backStack.current.pop();
    setScreen(previous ?? { kind: 'home' });
  };
  const openPrintQueue = () => pushScreen({ kind: 'printQueue' });
  const goHome = () => {
    backStack.current = [];
    setScreen({ kind: 'home' });
  };
  const consumeCameraPhoto = (photo: PhotoInput) => {
    if (pendingCameraPhoto.current === photo) pendingCameraPhoto.current = undefined;
    setScreen((current) =>
      current.kind === 'capture' && current.initialPhoto === photo
        ? { ...current, initialPhoto: undefined }
        : current,
    );
  };
  useEffect(() => {
    const photo = pendingCameraPhoto.current;
    if (photo && (screen.kind !== 'capture' || screen.initialPhoto !== photo)) {
      pendingCameraPhoto.current = undefined;
      releasePhoto(adapters.images, connection, photo);
    }
  }, [adapters.images, connection, screen]);
  useEffect(
    () => () => {
      const photo = pendingCameraPhoto.current;
      pendingCameraPhoto.current = undefined;
      if (photo) releasePhoto(adapters.images, connection, photo);
    },
    [adapters.images, connection],
  );
  const goTab = async (tab: TabKey | 'assistant') => {
    if (tab === 'assistant' && screen.kind === 'assistant') return;
    if (tab === 'home' && screen.kind === 'home') {
      // Re-tapping Home jumps straight into the search field.
      window.scrollTo?.({ top: 0 });
      searchRef.current?.querySelector('input')?.focus();
      return;
    }
    if (screen.kind === 'capture' || screen.kind === 'foundItem' || screen.kind === 'missingItem') {
      if (!(await canLeaveCapture.current?.())) return;
    }
    const kind = tab === 'scan' ? 'identify' : tab === 'printer' ? 'printQueue' : tab;
    if (
      backStack.current.length === 0 &&
      ((tab === 'search' && screen.kind === 'browse') ||
        (tab === 'printer' && screen.kind === 'printQueue'))
    )
      return;
    const next: Screen =
      kind === 'search'
        ? { kind: 'browse', landing: true, filters: { ...browseDefaults, ...browseLayout } }
        : { kind };
    backStack.current = [];
    setScreen((current) => (current === screen ? next : current));
  };
  const screenTrail = [...backStack.current, screen];
  const browseIndex = screenTrail.findIndex(({ kind }) => kind === 'browse');
  const browseDetail =
    browseIndex >= 0 && (screen.kind === 'record' || screen.kind === 'photoLibrary');
  const showTabs =
    (screen.kind !== 'record' || browseDetail) &&
    screen.kind !== 'find' &&
    screen.kind !== 'enroll';
  const visualScreen =
    screen.kind === 'visualSearch'
      ? screen
      : backStack.current.findLast(
          (entry): entry is Extract<Screen, { kind: 'visualSearch' }> =>
            entry.kind === 'visualSearch',
        );
  const openVisualRecord = (target: Target) =>
    pushScreen({ kind: 'record', target, backToVisual: true });
  const openPhotoSearch = (mode: VisualSearchIntent['mode']) =>
    pushScreen({ kind: 'visualSearch', intent: { mode, text: query.trim() } });
  const openBrowse = (mode: BrowseFilters['mode'], q = '', filters?: Partial<BrowseFilters>) =>
    pushScreen({
      kind: 'browse',
      filters: { ...browseDefaults, ...browseLayout, mode, q, ...filters },
    });
  const rememberAdded = (destination: Destination) => {
    setLastAdded(destination);
    void rememberLastAddDestination(connection, adapters, destination);
    void rememberDestination(connection, adapters, destination.id);
    if (destination.kind === 'box') void rememberRecentBox(connection, adapters, destination.id);
  };
  const open = (target: Target, backToRooms = false) => {
    setScreen({ kind: 'record', target, backToRooms });
  };
  const openUpc = (target: Target) => {
    setScreen({ kind: 'record', target, openedFromUpc: true });
  };

  const display = useCallback((next: InventoryCache | undefined) => {
    cacheRef.current = next;
    if (mounted.current) {
      setCache(next);
      setUnplacedLocationFilter((selected) =>
        next?.locations.some((location) => location.id === selected) ? selected : null,
      );
    }
  }, []);

  const refreshPendingState = useCallback(async () => {
    const [queue, outboxStats, done, heldEntries] = adapters.outbox.status
      ? await adapters.outbox
          .status(connection)
          .then(
            ({ pending, stats, completions, held }) => [pending, stats, completions, held] as const,
          )
      : await Promise.all([
          adapters.outbox.list(connection),
          getOutboxStats(connection, adapters),
          getCompletions(connection, adapters).catch(() => ({}) as Record<string, CompletionState>),
          listHeldCaptures(connection, adapters).catch(() => [] as PendingCapture[]),
        ]);
    if (!mounted.current) return;
    setPending(queue);
    setStats(outboxStats);
    setCompletions(done);
    setHeld(heldEntries);
  }, [adapters, connection]);

  const writeInventoryCache = useCallback(<T,>(write: () => Promise<T>) => {
    const result = cacheWrites.current.then(write);
    cacheWrites.current = result.then(
      () => {},
      () => {},
    );
    return result;
  }, []);

  const persistInventoryCache = useCallback(
    async (next: InventoryCache) => {
      await adapters.outbox.saveCache(connection, JSON.stringify(next));
      unsavedCache.current = false;
      cacheWriteRevision.current++;
    },
    [adapters, connection],
  );

  const displayAndPersistLocationChange = useCallback(
    async (current: InventoryCache, next: InventoryCache) => {
      const visible = new Set(next.locations.map(({ id }) => id));
      const removed = new Set(
        current.locations.filter(({ id }) => !visible.has(id)).map(({ id }) => id),
      );
      if (removed.size) {
        const isRevokedRecord = (entry: Screen) =>
          (entry.kind === 'record' || entry.kind === 'photoLibrary') &&
          removed.has(entry.target.locationId);
        backStack.current = backStack.current.filter((entry) => !isRevokedRecord(entry));
        setScreen((entry) => (isRevokedRecord(entry) ? { kind: 'home' } : entry));
        setFound(undefined);
        setQuery('');
      }
      display(next);
      unsavedCache.current = true;
      try {
        await persistInventoryCache(next);
      } catch (error) {
        if (!removed.size) throw error;
        // Evict an unsafe disk copy if there is no room to replace it. Pending originals are separate.
        await adapters.outbox.clearCache(connection);
      }
    },
    [adapters, connection, display, persistInventoryCache],
  );

  const cacheDetail = useCallback(
    (locationId: string, detail: RecordDetail) => {
      void writeInventoryCache(async () => {
        const current = cacheRef.current;
        if (!mounted.current || !current) return;
        const record = thingsById(current.things).get(detail.id);
        if (!record || record.deleted || record.locationId !== locationId) return;
        if (!current.locations.some(({ id }) => id === locationId)) return;
        const unchanged = sameRecordDetail(current.details[detail.id], detail);
        if (unchanged && !unsavedCache.current) return;
        const next = unchanged
          ? current
          : { ...current, details: { ...current.details, [detail.id]: detail } };
        if (!unchanged) display(next);
        unsavedCache.current = true;
        await persistInventoryCache(next);
      }).catch(() => {});
    },
    [display, persistInventoryCache, writeInventoryCache],
  );

  const refreshInventory = useCallback(
    async (personal?: InventoryCache['personal'] | null) => {
      await cacheHydration.current;
      const initialRevision = cacheWriteRevision.current;
      return loadInventory(
        connection,
        adapters,
        personal,
        (snapshot) =>
          writeInventoryCache(async () => {
            if (!mounted.current) throw new DOMException('Inventory session ended', 'AbortError');
            const next = snapshot;
            const current = cacheRef.current;
            if (
              current &&
              (unsavedCache.current || initialRevision !== cacheWriteRevision.current)
            ) {
              // A detail can be newer than the disk copy even when its write failed.
              next.details = survivingDetails(current.details, next.things);
            }
            await persistInventoryCache(next);
            if (!mounted.current) throw new DOMException('Inventory session ended', 'AbortError');
            display(next);
            return next;
          }),
        async (visible) => {
          if (!cacheRef.current?.locations.some(({ id }) => !visible.has(id))) return;
          await writeInventoryCache(async () => {
            const current = cacheRef.current;
            if (!mounted.current || !current) return;
            const revoked = current.locations.filter(({ id }) => !visible.has(id));
            if (!revoked.length) return;
            const next = revoked.reduce((scoped, { id }) => withoutLocation(scoped, id), current);
            await displayAndPersistLocationChange(current, next);
          });
        },
      );
    },
    [
      adapters,
      connection,
      display,
      displayAndPersistLocationChange,
      persistInventoryCache,
      writeInventoryCache,
    ],
  );

  const failureText = useCallback(
    (reason: string, fields: ReturnType<typeof draftFields>): string => {
      switch (reason) {
        case 'waiting_for_place':
          return t`Waiting to sync`;
        case 'upc_already_exists':
          return t`An item already has this UPC. Your capture is still saved on this iPhone.`;
        case 'target_trashed':
        case 'target_missing':
          return fields.boxId && !fields.review
            ? t`The destination box is missing or in Trash. Move this capture to another box or discard it.`
            : t`Could not sync this capture automatically. Retry or review it.`;
        case 'capture_already_restored':
          return t`This item was already restored from the Inbox. Your pending capture is still saved on this iPhone.`;
        case 'not_permitted':
        case 'location_revoked':
          return t`You no longer have write permission in that box’s location.`;
        case 'precondition_failed':
          if (fields.review?.updateConflicts?.length)
            return t`The record changed before this edit synced. Review the current record to apply your pending changes.`;
          return t`This record changed while you were editing. Close and reopen it to see the latest version.`;
        case 'unsupported_media_type':
          return t`An attached file format is not supported by SheepKeep.`;
        case 'local_request_too_large':
          return t`This change exceeds the server’s sync limit. It is still saved on this iPhone.`;
        case 'payload_too_large':
          return t`An attached file exceeds the server upload limit.`;
        case 'checksum_mismatch':
          return t`An uploaded file did not match its saved checksum. Retry or review the capture.`;
        case 'tag_not_registered':
          return t`The item synced, but its NFC tag was not registered. Retry to register it.`;
        case 'attachments_unconfirmed':
          return fields.attachToThingId
            ? t`Could not sync this capture automatically. Retry or review it.`
            : t`The entry was created, but an attachment could not be verified yet. Retry to confirm.`;
        case 'compatibility_hold':
          return t`This SheepKeep server is older and cannot accept this capture yet. Your entry and originals stay on this iPhone — upgrade SheepKeep, then retry. Nothing was changed or removed.`;
        default:
          return t`Could not sync this capture automatically. Retry or review it.`;
      }
    },
    [t],
  );

  const showingLogs = screen.kind === 'logs';
  const logEntries = useMemo<LocalLogEntry[]>(() => {
    if (!showingLogs || !pending.length) return [];
    return pending.map((entry) => {
      const fields = draftFields(entry.capture);
      return {
        id: entry.capture.id,
        name: fields.name?.trim() || t`Untitled`,
        takenAt: entry.capture.takenAt,
        reason: entry.failure ?? 'waiting',
        message: entry.failure ? failureText(entry.failure, fields) : t`Waiting to sync.`,
        destination: pendingDestination(cache, fields) ?? t`Destination`,
        files: entry.capture.files.length,
      };
    });
  }, [cache, failureText, pending, showingLogs, t]);

  const refresh = useCallback(
    function refresh(trigger: 'passive' | 'changed' | 'retry' = 'changed'): Promise<void> {
      const includeFailed = trigger === 'retry';
      if (queuedRefresh.current) {
        queuedRefresh.current.includeFailed ||= includeFailed;
        return queuedRefresh.current.done;
      }
      if (running.current) {
        if (trigger === 'passive') return running.current;
        // A pass may have already read the queue or started its snapshot before the change.
        const done = running.current.then(() => {
          const retry = queuedRefresh.current?.includeFailed;
          queuedRefresh.current = null;
          if (mounted.current) return refresh(retry ? 'retry' : 'changed');
        });
        queuedRefresh.current = { includeFailed, done };
        return done;
      }
      const work = async () => {
        setWorking(true);
        try {
          await refreshPendingState();
          if (!mounted.current) return;
          const me = await adapters.transport.request<Me>(connection, paths.me);
          if (!mounted.current) return;
          setOnline(true);
          const count = await syncOutbox(connection, adapters, { includeFailed });
          await refreshPendingState();
          if (!mounted.current) return;
          const personal =
            me.personalLocationId && typeof me.profile?.hidePersonal === 'boolean'
              ? { id: me.personalLocationId, hide: me.profile.hidePersonal }
              : null;
          await refreshInventory(personal);
          if (mounted.current) {
            if (trigger !== 'passive' || count > 0)
              setInventoryRevision((revision) => revision + 1);
            setStatus(count ? t`Synced entries: ${count}` : '');
          }
        } catch (error) {
          if (!mounted.current) return;
          if (isAuthRefusal(error) || (error instanceof ApiError && error.status === 403)) {
            mounted.current = false;
            onSignOut('expired');
            return;
          }
          if (isRestoreEpochMismatch(error)) {
            mounted.current = false;
            onSignOut('restored');
            return;
          }
          setOnline(false);
          setStatus(
            error instanceof ApiError && error.status === 0
              ? t`Offline. Changes stay on this iPhone until SheepKeep is reachable.`
              : t`Could not sync. Pending captures are still on this iPhone.`,
          );
        } finally {
          if (mounted.current) setWorking(false);
        }
      };
      running.current = work().finally(() => {
        running.current = null;
      });
      return running.current;
    },
    [adapters, connection, onSignOut, refreshInventory, refreshPendingState, t],
  );

  async function updateLocationCache(update: (current: InventoryCache) => InventoryCache) {
    // A refresh that started before the write might still deliver the previous snapshot.
    await running.current;
    await writeInventoryCache(async () => {
      const current = cacheRef.current;
      if (!mounted.current || !current) return;
      // Best effort: the server already has the change, and the refresh below saves its snapshot.
      try {
        await displayAndPersistLocationChange(current, update(current));
      } catch {
        // Refresh retries the cache publication without reverting the confirmed server change.
      }
    });
    await refresh();
  }

  useEffect(() => {
    mounted.current = true;
    cacheHydration.current = readInventory(connection, adapters)
      .then((stored) => {
        if (stored && mounted.current && !cacheRef.current) display(stored);
      })
      .catch(() => {});
    void adapters.outbox
      .getValue(connection, FIND_TARGET_KEY)
      .then((raw) => {
        if (raw && mounted.current) setSavedFindTarget(JSON.parse(raw) as PersistedFindTarget);
      })
      .catch(() => {});
    void readLastAddDestination(connection, adapters).then((saved) => {
      if (saved && mounted.current) setLastAdded((current) => current ?? saved);
    });
    void refresh('passive');
    let active = true;
    let scheduled: ReturnType<typeof setTimeout> | undefined;
    const now = () => {
      if (!active || document.visibilityState !== 'visible' || scheduled || running.current) return;
      scheduled = setTimeout(() => {
        scheduled = undefined;
        if (active && document.visibilityState === 'visible' && mounted.current)
          void refresh('passive');
      }, 150);
    };
    window.addEventListener('online', now);
    document.addEventListener('visibilitychange', now);
    const appStateListener = adapters.lifecycle.onAppStateChange((state) => {
      active = state.active;
      if (active) now();
    });
    const interval = setInterval(now, 45_000);
    return () => {
      mounted.current = false;
      clearTimeout(scheduled);
      window.removeEventListener('online', now);
      document.removeEventListener('visibilitychange', now);
      void appStateListener.then((remove) => remove()).catch(() => {});
      clearInterval(interval);
    };
  }, [adapters, connection, display, refresh]);

  const recoverNfcScreen = useCallback(
    async (url: string): Promise<Screen | undefined> => {
      const nfcDraft = await findNfcDraft(connection, adapters, url);
      const inventory = cacheRef.current;
      if (!nfcDraft || !inventory) return;
      const destination = destinationForNfcDraft(inventory, nfcDraft);
      if (destination) return { kind: 'capture', destination, nfcDraft };
    },
    [connection, adapters],
  );

  useEffect(() => {
    let current = true;
    // The label address first (labels.ts), so a link or tag under it is this server's.
    void loadLabelAddress(connection, adapters).catch(() => {});
    const readLink = async () => {
      const linkUrl = await adapters.lifecycle.takeLink(connection);
      if (!linkUrl) return;
      const draftScreen = await recoverNfcScreen(linkUrl);
      if (draftScreen && current) {
        if (!canLeaveCapture.current || (await canLeaveCapture.current())) {
          if (current) setScreen(draftScreen);
        }
        return;
      }
      await loadLabelAddress(connection, adapters).catch(() => {});
      const resolved = await resolveLabel(
        connection,
        cacheRef.current,
        linkUrl,
        'nfc',
        undefined,
        false,
        adapters,
      );
      if (!current) return;
      if (resolved.status === 'resolved') {
        const mayLeave = canLeaveCapture.current;
        if (mayLeave && !(await mayLeave())) return;
        if (current) {
          if (resolved.superseded) setStatus(t`Superseded label`);
          setScreen({ kind: 'record', target: resolved.target });
        }
      } else if (resolved.status === 'foreign')
        setStatus(t`This tag belongs to a different SheepKeep server.`);
      // The same answers Scan gives; Scan is where a blank label is claimed or a match chosen.
      else if (resolved.status === 'unassigned')
        setStatus(t`This label has not been assigned. Scan it from the Scan tab to use it.`);
      else if (resolved.status === 'ambiguous')
        setStatus(
          t`That code matches more than one item. Scan it from the Scan tab to choose one.`,
        );
      else if (resolved.status === 'unresolved')
        setStatus(t`This label could not be checked offline.`);
      else if (resolved.status === 'malformed')
        setStatus(t`This tag does not contain a SheepKeep label URL.`);
      else setStatus(t`This label is unavailable in your SheepKeep.`);
    };
    const listen = adapters.lifecycle.onLink(() => {
      void readLink().catch(() => {});
    });
    void readLink().catch(() => {});
    return () => {
      current = false;
      void listen.then((remove) => remove()).catch(() => {});
    };
  }, [adapters, connection, recoverNfcScreen, t]);

  useEffect(() => {
    let current = true;
    setFound(undefined);
    setCachedSearch(false);
    if (!searchingHome) return;
    const timer = setTimeout(() => {
      void adapters.transport
        .request<SearchResponse>(
          connection,
          `${inventoryPaths.search}${qs({ q: searchTerm, limit: 50 })}`,
        )
        .then((result) => {
          if (current) setFound(result);
        })
        .catch((error: unknown) => {
          if (!current) return;
          if (isAuthRefusal(error)) {
            onSignOut('expired');
            return;
          }
          if (isRestoreEpochMismatch(error)) {
            onSignOut('restored');
            return;
          }
          if (error instanceof ApiError && error.status === 0) setCachedSearch(true);
          else setStatus(t`Could not search SheepKeep. Try again.`);
        });
    }, 200);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [adapters, connection, onSignOut, searchTerm, searchingHome, t]);

  const savedLocally = () => {
    void refreshPendingState().catch(() => {});
    void refresh();
  };

  function retryOne(id: string, changeDestination?: () => Promise<boolean>): Promise<void> {
    if (!mounted.current) return Promise.resolve();
    if (running.current) return running.current.then(() => retryOne(id, changeDestination));
    const work = async () => {
      setWorking(true);
      setStatus('');
      try {
        if (changeDestination && !(await changeDestination())) return;
        const ok = await retryCapture(connection, id, adapters);
        await refreshPendingState();
        if (ok) {
          await refreshInventory();
          setStatus(t`Synced entries: ${1}`);
        } else {
          setStatus(t`Could not sync this capture. Review the error below.`);
        }
      } catch (error) {
        if (isAuthRefusal(error)) {
          onSignOut('expired');
          return;
        }
        if (isRestoreEpochMismatch(error)) {
          onSignOut('restored');
          return;
        }
        setStatus(t`Offline. Changes stay on this iPhone until SheepKeep is reachable.`);
      } finally {
        if (mounted.current) setWorking(false);
      }
    };
    running.current = work().finally(() => {
      running.current = null;
    });
    return running.current;
  }

  async function moveAndRetry(entry: PendingCapture) {
    const nextBox = cache?.things.find((item) => item.id === retargetBoxId && item.isContainer);
    if (!nextBox) return;
    await retryOne(entry.capture.id, async () => {
      try {
        await retargetCapture(
          connection,
          entry,
          { id: nextBox.id, locationId: nextBox.locationId },
          adapters,
        );
        setRetargetingId(undefined);
        setRetargetBoxId(null);
        await refreshPendingState();
        return true;
      } catch {
        setStatus(t`Could not update the destination box.`);
        return false;
      }
    });
  }

  function reviewPendingUpdate(id: string) {
    return retryOne(id, async () => {
      const approved = await retryReviewUpdate(
        connection,
        id,
        async (current, proposed) => {
          const approved = await confirm({
            title: t`Review sync conflict`,
            body: (
              <dl className="grid gap-2">
                <dt className="font-semibold">
                  <Trans>Current record</Trans>
                </dt>
                <dd className="m-0">
                  <bdi>{current.name}</bdi>
                  {proposed.note !== null && current.notes && <p>{current.notes}</p>}
                </dd>
                <dt className="font-semibold">
                  <Trans>Pending changes</Trans>
                </dt>
                <dd className="m-0">
                  <bdi>{proposed.name}</bdi>
                  {proposed.note !== null && <p>{proposed.note}</p>}
                </dd>
              </dl>
            ),
            confirmLabel: t`Apply pending changes`,
          });
          return approved && mounted.current;
        },
        adapters,
      );
      if (approved) await refreshPendingState();
      return approved;
    });
  }

  async function confirmDiscardHeld(entry: PendingCapture) {
    const fields = draftFields(entry.capture);
    const ok = await confirm({
      title: t`Discard held ${isolate(fields.name)}?`,
      body: t`This held capture and its originals on this iPhone will be deleted. This cannot be undone.`,
      confirmLabel: t`Discard`,
      destructive: true,
    });
    if (!ok) return;
    await discardHeldCapture(connection, entry, adapters);
    await refreshPendingState();
  }

  async function exportHeld(entry: PendingCapture) {
    const data = heldCaptureExport(entry, cache);
    const metadata = JSON.stringify(data, null, 2);
    try {
      await adapters.media.exportHeld(connection, {
        heldContext: entry.capture.context ?? '',
        id: entry.capture.id,
        metadata,
      });
    } catch {
      setStatus(t`Could not open this held original.`);
    }
  }

  async function confirmDiscard(entry: PendingCapture) {
    const fields = draftFields(entry.capture);
    const ok = await confirm({
      title: t`Discard ${isolate(fields.name)}?`,
      body: t`This unsynced capture and its saved photos or documents on this iPhone will be deleted.`,
      confirmLabel: t`Discard`,
      destructive: true,
    });
    if (!ok) return;
    await discardCapture(connection, entry.capture.id, adapters);
    await refreshPendingState();
  }

  async function openPendingOriginal(id: string, file: string) {
    if (openingPendingMedia !== undefined) return;
    setOpeningPendingMedia(`${id}:${file}`);
    setStatus('');
    try {
      await adapters.media.openPending(connection, { id, file });
    } catch {
      if (mounted.current) setStatus(t`Could not open this pending original.`);
    } finally {
      if (mounted.current) setOpeningPendingMedia(undefined);
    }
  }

  async function handleSignOut() {
    if (pending.length > 0) {
      const ok = await confirm({
        title: t`Sign out with unsynced captures?`,
        body: t`You still have ${pending.length} capture(s) saved on this iPhone. They stay locked to this account and will not sync under another account or server.`,
        confirmLabel: t`Sign out`,
        cancelLabel: t`Stay signed in`,
        destructive: true,
      });
      if (!ok) return;
    }
    onSignOut();
  }

  const availableDefaultLocations = cache ? writableLocations(cache) : [];
  const defaultLocationId = availableDefaultLocations.find(
    ({ id }) => id === preferredLocationId,
  )?.id;
  const currentBoxes = cache?.things.filter((thing) => thing.isContainer) ?? [];
  const editableBoxes = currentBoxes.filter((box) =>
    cache?.locations.some((loc) => loc.id === box.locationId && loc.role !== 'viewer'),
  );
  const canWrite = cache?.locations.some((location) => location.role !== 'viewer') ?? false;
  // Add starts where the last item or box was added (still open and writable), else Unplaced.
  const suggestedDestination = cache && addDestination(cache, lastAdded, defaultLocationId);
  const localResults = useMemo(
    () => (cache && cachedSearch ? localInventorySearch(cache, searchTerm) : []),
    [cache, cachedSearch, searchTerm],
  );
  const things = query.trim()
    ? (found?.things.items.map((thing) => ({
        ...thing,
        path: [
          cache?.locations.find((entry) => entry.id === thing.locationId)?.name,
          ...thing.path.map((part) => part.name),
        ]
          .filter(Boolean)
          .join(' › '),
      })) ??
      localResults.map((thing) => ({
        ...thing,
        path: cache ? inventoryPath(cache, thing).join(' › ') : '',
      })))
    : [];

  // Unsynced and held captures: above the content everywhere except the add form, where they
  // sit below it so the description field stays the first thing on screen.
  const queuePanels = (
    <>
      {pending.length > 0 && (
        <section
          className="grid gap-3 rounded-lg border border-line bg-surface p-3"
          aria-label={t`Pending captures`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="font-semibold">
              {stats
                ? t`Pending captures: ${pending.length} (${formatBytes(stats.pendingBytes)})`
                : t`Pending captures: ${pending.length}`}
            </p>
            <Button
              variant="secondary"
              size="small"
              isPending={working}
              onPress={() => void refresh('retry')}
            >
              <Trans>Retry sync</Trans>
            </Button>
          </div>
          <ul className="grid gap-2">
            {pending.map((entry) => {
              const fields = draftFields(entry.capture);
              const boxName = pendingDestination(cache, fields) ?? t`Destination`;
              return (
                <li
                  key={entry.capture.id}
                  className="grid gap-2 rounded-lg bg-sunken p-3 text-small"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold">
                      <bdi>{fields.name}</bdi>
                    </span>
                    <span
                      className={
                        entry.failure
                          ? 'kept-badge kept-badge-danger'
                          : 'kept-badge kept-badge-warn'
                      }
                    >
                      {fields.review && !fields.review.accepted
                        ? t`Photo review`
                        : entry.failure
                          ? t`Failed`
                          : working
                            ? t`Syncing…`
                            : t`Saved on device`}
                    </span>
                  </div>
                  <p className="text-ink-2">
                    <bdi>{boxName}</bdi>
                    {entry.capture.files.length > 0 && (
                      <>
                        {sep()}
                        {t`Files: ${entry.capture.files.length}`}
                      </>
                    )}
                  </p>
                  {fields.review?.accepted && (
                    <p className="m-0 text-small">
                      <Trans>Synced</Trans> {fields.review.verified?.length ?? 0}/
                      {fields.review.entries.filter((row) => row.include).length +
                        (fields.binEvidenceId ? 1 : 0)}
                    </p>
                  )}
                  {entry.failure && (
                    <p className="text-danger">{failureText(entry.failure, fields)}</p>
                  )}
                  {entry.failure === 'upc_already_exists' && fields.note && <p>{fields.note}</p>}
                  {entry.failure === 'upc_already_exists' && fields.barcode && (
                    <Button
                      size="small"
                      variant="secondary"
                      isDisabled={!online || working}
                      onPress={() => {
                        const code = fields.barcode;
                        if (!code) return;
                        void resolveLabel(connection, cache, code, 'qr', undefined, false, adapters)
                          .then((result) => {
                            if (result.status === 'resolved')
                              pushScreen({ kind: 'record', target: result.target });
                            else
                              setStatus(
                                t`That code matches more than one item. Scan it from the Scan tab to choose one.`,
                              );
                          })
                          .catch(() => setStatus(t`Could not search SheepKeep. Try again.`));
                      }}
                    >
                      <Trans>Open existing item</Trans>
                    </Button>
                  )}
                  {entry.capture.files.length > 0 && (
                    <div className="flex flex-wrap gap-2">
                      {entry.capture.files.map(({ file }) => {
                        const key = `${entry.capture.id}:${file.id}`;
                        return (
                          <Button
                            key={file.id}
                            size="small"
                            variant="secondary"
                            className="max-w-full [overflow-wrap:anywhere]"
                            isPending={openingPendingMedia === key}
                            isDisabled={
                              openingPendingMedia !== undefined && openingPendingMedia !== key
                            }
                            onPress={() => void openPendingOriginal(entry.capture.id, file.id)}
                          >
                            {t`Preview ${isolate(file.name)}`}
                          </Button>
                        );
                      })}
                    </div>
                  )}
                  {retargetingId === entry.capture.id ? (
                    <div className="grid gap-2">
                      <Select
                        label={t`Destination box`}
                        items={editableBoxes}
                        selectedKey={retargetBoxId}
                        onSelectionChange={(key) =>
                          setRetargetBoxId(key === null ? null : String(key))
                        }
                      >
                        {(box) => (
                          <SelectItem id={box.id} textValue={box.name ?? t`Untitled`}>
                            <bdi>{box.name ?? t`Untitled`}</bdi>
                          </SelectItem>
                        )}
                      </Select>
                      <div className="flex flex-wrap gap-2">
                        <Button
                          size="small"
                          isDisabled={!retargetBoxId || working}
                          onPress={() => void moveAndRetry(entry)}
                        >
                          <Trans>Move and retry</Trans>
                        </Button>
                        <Button
                          size="small"
                          variant="ghost"
                          onPress={() => {
                            setRetargetingId(undefined);
                            setRetargetBoxId(null);
                          }}
                        >
                          <Trans>Cancel</Trans>
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex flex-wrap gap-2">
                      <Button
                        size="small"
                        variant="secondary"
                        isDisabled={
                          working || (!!fields.review?.updateConflicts?.length && !online)
                        }
                        onPress={() => {
                          if (fields.review && !fields.review.accepted)
                            pushScreen({ kind: 'photoReview', id: entry.capture.id });
                          else if (fields.review?.updateConflicts?.length)
                            void reviewPendingUpdate(entry.capture.id);
                          else void retryOne(entry.capture.id);
                        }}
                      >
                        {fields.review && !fields.review.accepted
                          ? t`Review`
                          : fields.review?.updateConflicts?.length
                            ? t`Review sync conflict`
                            : t`Retry`}
                      </Button>
                      {canRetarget(entry) && editableBoxes.length > 0 && (
                        <Button
                          size="small"
                          variant="secondary"
                          isDisabled={working}
                          onPress={() => {
                            setRetargetingId(entry.capture.id);
                            setRetargetBoxId(editableBoxes[0]?.id ?? null);
                          }}
                        >
                          <Trans>Change box</Trans>
                        </Button>
                      )}
                      <Button
                        size="small"
                        variant="ghost"
                        isDisabled={working}
                        onPress={() => void confirmDiscard(entry)}
                      >
                        <Trans>Discard</Trans>
                      </Button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      )}
      {held.length > 0 && (
        <section
          className="grid gap-3 rounded-lg border border-line bg-surface p-3"
          aria-label={t`Held captures from before a restore`}
        >
          <p className="font-semibold">{t`Held captures: ${held.length}`}</p>
          <p className="text-small text-ink-2">
            <Trans>
              These captures were saved before this SheepKeep server was restored, so automatic
              replay is paused to avoid creating duplicates. They stay on this iPhone until you
              export or discard them. Saved on device does not mean backed up.
            </Trans>
          </p>
          <ul className="grid gap-2">
            {held.map((entry) => {
              const fields = draftFields(entry.capture);
              const destinationId = fields.attachToThingId ?? fields.boxId ?? fields.placeId;
              const boxName =
                cache?.things.find((item) => item.id === destinationId)?.name ??
                cache?.places.find((item) => item.id === destinationId)?.name ??
                destinationId;
              return (
                <li
                  key={`${entry.capture.context ?? ''}:${entry.capture.id}`}
                  className="grid gap-2 rounded-lg bg-sunken p-3 text-small"
                >
                  <span className="font-semibold">
                    <bdi>{fields.name}</bdi>
                  </span>
                  <p className="text-ink-2">
                    <bdi>{boxName}</bdi>
                    {fields.note && (
                      <>
                        {sep()}
                        <bdi>{fields.note}</bdi>
                      </>
                    )}
                    {entry.capture.files.length > 0 && (
                      <>
                        {sep()}
                        {t`Files: ${entry.capture.files.length}`}
                      </>
                    )}
                  </p>
                  {entry.capture.files.map(({ file, sha256 }) => (
                    <p key={file.id} className="break-all text-ink-2">
                      <bdi>{file.name}</bdi> ({formatBytes(file.bytes)}){sep()}SHA-256{' '}
                      <bdi className="ltr">{sha256}</bdi>
                    </p>
                  ))}
                  <div className="flex flex-wrap gap-2">
                    {entry.capture.files.map(({ file }) => (
                      <Button
                        key={file.id}
                        size="small"
                        variant="secondary"
                        onPress={() =>
                          void adapters.media
                            .openHeld(connection, {
                              heldContext: entry.capture.context ?? '',
                              id: entry.capture.id,
                              file: file.id,
                            })
                            .catch(() => setStatus(t`Could not open this held original.`))
                        }
                      >
                        {t`Preview ${isolate(file.name)}`}
                      </Button>
                    ))}
                    <Button size="small" variant="secondary" onPress={() => void exportHeld(entry)}>
                      <Trans>Export details</Trans>
                    </Button>
                    <Button
                      size="small"
                      variant="ghost"
                      onPress={() => void confirmDiscardHeld(entry)}
                    >
                      <Trans>Discard</Trans>
                    </Button>
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </>
  );

  // The shared Add form switches between items and containers. Direct actions open one form.
  const addTabs =
    (screen.kind === 'capture' && !screen.destination && !screen.fromRecord) ||
    (screen.kind === 'new' && !screen.place && !screen.backToBrowse) ? (
      <div className="kept-add-tabs">
        <Button
          variant="secondary"
          size="small"
          className="kept-add-tab"
          aria-pressed={screen.kind === 'capture'}
          onPress={() => {
            if (screen.kind === 'new') setScreen({ kind: 'capture' });
          }}
        >
          <Plus size={16} aria-hidden />
          <Trans>Add item</Trans>
        </Button>
        <Button
          variant="secondary"
          size="small"
          className="kept-add-tab"
          aria-pressed={screen.kind === 'new'}
          isDisabled={!online || !canWrite}
          onPress={async () => {
            if (screen.kind !== 'capture') return;
            if (!(await canLeaveCapture.current?.())) return;
            setScreen({ kind: 'new' });
          }}
        >
          <Package size={16} aria-hidden />
          <Trans>Add container</Trans>
        </Button>
      </div>
    ) : null;

  return (
    <>
      {(screen.kind === 'home' || screen.kind === 'assistant') && (
        <header className="kept-appbar">
          <div className="kept-appbar-brand">
            <AppMark size={28} />
            <h1 className="kept-appbar-name m-0">SheepKeep</h1>
          </div>
          <Button
            variant="ghost"
            size="small"
            className="kept-appbar-assistant"
            aria-label={t`Assistant`}
            aria-current={screen.kind === 'assistant' ? 'page' : undefined}
            onPress={() => void goTab('assistant')}
          >
            <MessageSquare size={20} aria-hidden />
          </Button>
        </header>
      )}
      {screen.kind === 'home' && (
        <div className="kept-search" ref={searchRef}>
          <TextField
            className="kept-search-field"
            aria-label={t`Search inventory`}
            placeholder={t`Search inventory`}
            value={query}
            onChange={setQuery}
            inputProps={{
              type: 'search',
              maxLength: 200,
              enterKeyHint: 'search',
              autoCapitalize: 'none',
              autoCorrect: 'off',
              onKeyDown: (event) => {
                if (event.key === 'Enter' && !event.nativeEvent.isComposing && cache) {
                  event.preventDefault();
                  openBrowse('all', query.trim());
                }
              },
            }}
          />
          {adapters.visualSearch && (
            <Button
              variant="secondary"
              className="kept-search-action"
              aria-label={t`Search with an image`}
              aria-describedby={online ? undefined : 'kept-home-photo-search-offline'}
              isDisabled={!online}
              onPress={() => openPhotoSearch('photo')}
            >
              <Camera size={18} aria-hidden />
            </Button>
          )}
          {adapters.visualSearch && !online && (
            <span id="kept-home-photo-search-offline" className="sr-only">
              <Trans>Photo search needs a connection.</Trans>
            </span>
          )}
          <Button
            variant="secondary"
            className="kept-search-action"
            aria-label={t`Identify a label`}
            onPress={() => pushScreen({ kind: 'identify' })}
          >
            <QrCode size={18} aria-hidden />
          </Button>
          <Button
            variant="secondary"
            className="kept-search-action"
            aria-label={t`Open in Browse`}
            isDisabled={!cache}
            onPress={() => openBrowse('all', query.trim())}
          >
            <CornerDownLeft size={18} className="rtl:-scale-x-100" aria-hidden />
          </Button>
        </div>
      )}
      <div className="mb-4 grid gap-2">
        {status && (
          <p className="rounded-xl bg-sunken p-3 text-ink-2" role="status">
            {status}
          </p>
        )}
        {screen.kind !== 'capture' && queuePanels}
      </div>
      {screen.kind === 'home' && (
        <section className="grid gap-4">
          {!searchingHome && (
            <HomeDashboard
              connection={connection}
              cache={cache}
              online={online}
              working={working}
              pendingCount={pending.length}
              failedCount={pending.filter((entry) => entry.failure).length}
              canWrite={canWrite}
              onItems={() => openBrowse('all')}
              onBoxes={() => openBrowse('bins')}
              onCategories={() => openBrowse('categories')}
              onLostAndFound={() => pushScreen({ kind: 'lostAndFound' })}
              onMissing={() => openBrowse('all', '', { state: 'uncertain' })}
              onRooms={() => pushScreen({ kind: 'rooms' })}
              onUnplaced={() => {
                setUnplacedLocationFilter(null);
                pushScreen({ kind: 'unplaced' });
              }}
              onAddManually={() => pushScreen({ kind: 'capture' })}
              onAddToBin={() => openBrowse('bins')}
              onAddToBox={addToBox}
              onAddWithCamera={(initialPhoto) => {
                pendingCameraPhoto.current = initialPhoto;
                pushScreen({ kind: 'capture', initialPhoto });
              }}
              onLabels={() => pushScreen({ kind: 'labelSheets' })}
              onReview={() => pushScreen({ kind: 'batches' })}
              onOpen={open}
              onRetry={() => void refresh('retry')}
              onSettings={() => pushScreen({ kind: 'settings' })}
              findName={savedFindTarget?.name}
              onFind={() => savedFindTarget && pushScreen({ kind: 'find', box: savedFindTarget })}
            />
          )}
          {searchingHome && (
            <>
              <PhotoSearchActions online={online} showPhoto={false} onOpen={openPhotoSearch} />
              {canWrite && (
                <Button
                  variant="secondary"
                  className="kept-phone-row kept-add-row"
                  onPress={() => pushScreen({ kind: 'capture', name: query.trim() })}
                >
                  <span className="kept-row-lead kept-row-lead-accent" aria-hidden>
                    <Plus size={18} />
                  </span>
                  <span className="kept-row-body">
                    <bdi className="font-semibold">{t`Add “${isolate(query.trim())}”`}</bdi>
                  </span>
                  <ChevronRight size={18} className="kept-row-chevron rtl:rotate-180" aria-hidden />
                </Button>
              )}
            </>
          )}
          {searchingHome && cache && !online && (
            <p className="text-small text-ink-2">
              {t`Cached inventory from ${new Date(cache.asOf).toLocaleString()}`}
            </p>
          )}
          {cache?.truncated && (
            <p className="text-small text-ink-2">
              <Trans>Only part of your inventory is cached.</Trans>
            </p>
          )}
          {searchingHome && (
            <>
              <h2 className="kept-card-title text-title">
                <Package size={18} aria-hidden />
                <Trans>Search results</Trans>
              </h2>
              <ThingList
                items={things}
                onOpen={open}
                origin={online ? connection.origin : undefined}
              />
              {(
                found?.places ??
                (cachedSearch
                  ? (cache?.places.filter(
                      (place) =>
                        !place.isUnplaced &&
                        place.name.toLocaleLowerCase().includes(searchTerm.toLocaleLowerCase()),
                    ) ?? [])
                  : [])
              ).map((place) => (
                <Button
                  key={place.id}
                  variant="secondary"
                  className="kept-phone-row"
                  onPress={() =>
                    open({ id: place.id, locationId: place.locationId, kind: 'place' })
                  }
                >
                  <span className="kept-row-lead" aria-hidden>
                    <MapPin size={18} />
                  </span>
                  <span className="kept-row-body">
                    <bdi className="font-semibold">{place.name}</bdi>
                  </span>
                  <ChevronRight size={18} className="kept-row-chevron rtl:rotate-180" aria-hidden />
                </Button>
              ))}
              {found?.documents.items
                .filter((entry) => entry.subject.kind === 'thing' || entry.subject.kind === 'place')
                .map((doc) => (
                  <Button
                    key={doc.attachmentId}
                    variant="secondary"
                    className="kept-phone-row"
                    onPress={() =>
                      open({
                        id: doc.subject.id,
                        locationId: doc.locationId,
                        kind: doc.subject.kind === 'place' ? 'place' : 'thing',
                      })
                    }
                  >
                    <span className="kept-row-lead" aria-hidden>
                      <FileText size={18} />
                    </span>
                    <span className="kept-row-body">
                      <bdi className="font-semibold">{doc.subject.name ?? t`Document`}</bdi>
                      {doc.snippet && (
                        <span className="text-small font-normal text-ink-2">
                          <bdi>{doc.snippet}</bdi>
                        </span>
                      )}
                    </span>
                    <ChevronRight
                      size={18}
                      className="kept-row-chevron rtl:rotate-180"
                      aria-hidden
                    />
                  </Button>
                ))}
            </>
          )}
          {query.trim() &&
            (cachedSearch || found) &&
            things.length === 0 &&
            !found?.places.length &&
            !found?.documents.items.length && (
              <>
                <p className="text-ink-2">
                  <Trans>No matching inventory.</Trans>
                </p>
                {assistantOn ? <AssistOffer onAsk={() => askAssistant(query.trim())} /> : null}
              </>
            )}
        </section>
      )}
      {visualScreen && (
        <VisualSearchScreen
          connection={connection}
          visible={screen.kind === 'visualSearch'}
          online={online}
          intent={visualScreen.intent}
          cache={cacheForLocation(visualScreen.intent.locationId)}
          onOpen={openVisualRecord}
          onBack={goBack}
          onAuthError={onSignOut}
        />
      )}
      {screenTrail.map(
        (record, index) =>
          record.kind === 'record' && (
            <BrowseNavigationFrame
              key={navigationKey(record)}
              visible={record === screen}
              position={browsePositions.current.get(record)}
              onView={(view) => {
                browseView.current = view;
                browseTrigger.current = null;
              }}
              onTrigger={(trigger) => {
                browseTrigger.current = trigger;
              }}
            >
              <RecordScreen
                key={record.target.id}
                connection={connection}
                cache={cacheForLocation(record.target.locationId)}
                target={record.target}
                visible={record === screen}
                inventoryRevision={inventoryRevision}
                openedFromUpc={record.openedFromUpc}
                inBrowse={browseIndex >= 0 && index > browseIndex}
                pending={pending}
                syncing={working}
                online={online}
                onClose={
                  record.backToBrowse || record.backToAssistant || record.backToVisual
                    ? goBack
                    : record.backToRooms
                      ? () => setScreen({ kind: 'rooms' })
                      : goHome
                }
                browsePins={browsePins}
                onSearchEverywhere={(query) => openBrowse('all', query)}
                onPhotoSearch={(intent) => pushScreen({ kind: 'visualSearch', intent })}
                onOpen={(target) => {
                  if (record.target.id === target.id && record.target.kind === target.kind) {
                    if (record.target.locationId !== target.locationId)
                      setScreen({ ...record, target });
                    return;
                  }
                  pushScreen({ kind: 'record', target, backToBrowse: true });
                }}
                onCache={cacheDetail}
                onCreateBox={(place) =>
                  pushScreen({
                    kind: 'new',
                    backToBrowse: true,
                    place: { ...place, kind: place.kind === 'box' ? 'thing' : 'place' },
                    destination: place,
                  })
                }
                onCapture={(destination, location) =>
                  pushScreen({ kind: 'capture', destination, location, fromRecord: true })
                }
                onPhotoLibrary={(name, location) =>
                  pushScreen({ kind: 'photoLibrary', target: record.target, name, location })
                }
                onInventoryChanged={() => {
                  void refresh();
                }}
                onPhotoQueued={savedLocally}
                onLabel={(kind, box) => pushScreen({ kind, box })}
                onOpenPrintQueue={openPrintQueue}
                onAuthError={onSignOut}
              />
            </BrowseNavigationFrame>
          ),
      )}
      {screen.kind === 'new' && cache && (
        <NewBoxForm
          headerExtra={addTabs}
          connection={connection}
          cache={cacheForLocation(screen.place?.locationId) ?? cache}
          place={
            screen.destination ??
            authoritativeCache?.places.find((entry) => entry.id === screen.place?.id)
          }
          suggested={suggestedDestination}
          onClose={
            screen.backToBrowse
              ? goBack
              : () => (screen.place ? open(screen.place, true) : goHome())
          }
          onAdded={rememberAdded}
          onContentsSaved={savedLocally}
          onCreated={(box, addItems) => {
            const record: Screen = {
              kind: 'record',
              target: { id: box.id, locationId: box.locationId, kind: 'thing' },
              backToBrowse: screen.backToBrowse,
            };
            // Adding items: Back from Add returns to the new box, not the box form.
            if (addItems) {
              backStack.current = [...backStack.current, record];
              setScreen({ kind: 'capture', destination: box, fromRecord: true });
            } else setScreen(record);
            void refresh();
          }}
        />
      )}
      {screen.kind === 'rooms' && cache && (
        <Places
          connection={connection}
          cache={cache}
          online={online}
          onClose={goBack}
          onOpen={(target) => pushScreen({ kind: 'record', target, backToBrowse: true })}
          onCreated={(target) => {
            pushScreen({ kind: 'record', target, backToBrowse: true });
            void refresh();
          }}
          onAuthError={onSignOut}
        />
      )}
      {screen.kind === 'lostAndFound' && cache && (
        <LostAndFound
          connection={connection}
          cache={cache}
          online={online}
          pending={pending}
          onBack={goBack}
          onAdd={canWrite ? () => pushScreen({ kind: 'foundItem' }) : undefined}
          onOpen={(target) => pushScreen({ kind: 'record', target })}
          onBrowse={(types) => openBrowse('all', '', { types })}
          onAuthError={onSignOut}
        />
      )}
      {(screen.kind === 'foundItem' || screen.kind === 'missingItem') && cache && (
        <ItemReportForm
          kind={screen.kind === 'missingItem' ? 'missing' : 'found'}
          connection={connection}
          cache={cache}
          leaveRef={canLeaveCapture}
          onBack={goBack}
          onSaved={() => {
            goBack();
            setStatus(t`Saved on device.`);
            savedLocally();
          }}
        />
      )}
      {screen.kind === 'capture' && (
        <CaptureForm
          key={screen.nfcDraft?.id ?? 'capture'}
          headerExtra={addTabs}
          connection={connection}
          box={screen.destination}
          cache={cacheForLocation(screen.destination?.locationId)}
          location={screen.location}
          initialName={screen.name}
          initialPhoto={screen.initialPhoto}
          onInitialPhotoConsumed={consumeCameraPhoto}
          initialUpc={screen.upc}
          initialNfcDraft={screen.nfcDraft}
          blankTag={screen.blankTag}
          suggested={suggestedDestination}
          pending={pending}
          completions={completions}
          syncing={working}
          online={online}
          aiPreferences={captureAI}
          photoPreferenceLoaded={photoPreferenceLoaded}
          leaveRef={canLeaveCapture}
          onClose={goBack}
          onSave={savedLocally}
          onFinish={() => {
            goBack();
            setStatus(t`Saved on device.`);
            savedLocally();
          }}
          onAdded={rememberAdded}
          onReview={(id) => pushScreen({ kind: 'photoReview', id })}
          onOpen={open}
          onOpenUpc={openUpc}
          onOpenPrintQueue={(replaceCapture) => {
            if (replaceCapture) setScreen({ kind: 'printQueue' });
            else openPrintQueue();
          }}
          onAuthError={onSignOut}
        />
      )}
      {screen.kind === 'capture' && <div className="mt-4 grid gap-2">{queuePanels}</div>}
      {screen.kind === 'photoReview' && pending.find((item) => item.capture.id === screen.id) && (
        <PhotoReview
          key={screen.id}
          entry={pending.find((item) => item.capture.id === screen.id) as PendingCapture}
          cache={allInventory}
          connection={connection}
          online={online}
          onBack={goBack}
          onSaved={() => {
            goBack();
            savedLocally();
          }}
        />
      )}
      {screen.kind === 'identify' && (
        <LabelPanel
          connection={connection}
          cache={cache}
          action="identify"
          onOpen={(target) => {
            pushScreen({ kind: 'record', target, backToBrowse: true });
            if (online) void refresh('passive');
          }}
          onClose={goBack}
          onProgram={canWrite ? () => pushScreen({ kind: 'nfcTarget' }) : undefined}
          onOpenUpc={openUpc}
          onAddUpc={online && canWrite ? (upc) => pushScreen({ kind: 'capture', upc }) : undefined}
          onSearchInventory={cache ? () => openBrowse('all') : undefined}
          onBlankTag={
            canWrite ? (blankTag) => pushScreen({ kind: 'capture', blankTag }) : undefined
          }
          onNfcDraft={async (url, signal) => {
            const draft = await recoverNfcScreen(url);
            if (!draft || signal?.aborted) return false;
            pushScreen(draft);
            return true;
          }}
          onAuthError={onSignOut}
        />
      )}
      {screen.kind === 'nfcTarget' && cache && (
        <NfcTargetPicker
          cache={cache}
          onClose={goBack}
          onChoose={(box) => pushScreen({ kind: 'enroll', box })}
        />
      )}
      {(screen.kind === 'find' || screen.kind === 'enroll') && (
        <LabelPanel
          connection={connection}
          cache={cacheForLocation(screen.box.locationId)}
          action={screen.kind}
          box={screen.box}
          online={online}
          onOpen={open}
          canEnroll={
            authoritativeCache?.locations.some(
              (location) =>
                location.id === screen.box.locationId &&
                location.role !== 'viewer' &&
                (screen.box.kind !== 'place' ||
                  (online && location.effectiveModules?.includes('labels'))),
            ) === true
          }
          onClearFindTarget={() => setSavedFindTarget(undefined)}
          onOpenPrintQueue={openPrintQueue}
          onClose={() => {
            const back = backStack.current.at(-1);
            if (back?.kind === 'record' || back?.kind === 'nfcTarget') goBack();
            else
              open({
                id: screen.box.id,
                kind: screen.box.kind ?? 'thing',
                locationId: screen.box.locationId,
              });
          }}
          onAuthError={onSignOut}
        />
      )}
      {(screen.kind === 'labelSheets' || screen.kind === 'printQueue') && cache && (
        <LabelSheets
          key={screen.kind}
          connection={connection}
          cache={cache}
          online={online}
          queueOnly={screen.kind === 'printQueue'}
          onOpenPrintQueue={openPrintQueue}
          onClose={goBack}
          onAuthError={onSignOut}
        />
      )}
      {screen.kind === 'unplaced' && cache && (
        <section className="grid gap-4">
          <ScreenHeader
            title={<Trans>Unplaced</Trans>}
            onBack={goBack}
            icon={<Inbox size={18} aria-hidden />}
          />
          {cache.locations.length > 1 && (
            <Select
              label={t`Location`}
              items={[
                { id: 'all', name: t`All locations` },
                ...cache.locations.map((loc) => ({ id: loc.id, name: loc.name })),
              ]}
              selectedKey={unplacedLocationFilter ?? 'all'}
              onSelectionChange={(key) =>
                setUnplacedLocationFilter(key === null || key === 'all' ? null : String(key))
              }
            >
              {(item) => (
                <SelectItem id={item.id} textValue={item.name}>
                  <bdi>{item.name}</bdi>
                </SelectItem>
              )}
            </Select>
          )}
          <ThingList
            onOpen={open}
            origin={online ? connection.origin : undefined}
            items={cache.things
              .filter(
                (thing) =>
                  thing.reviewState !== 'draft' &&
                  (!unplacedLocationFilter || thing.locationId === unplacedLocationFilter) &&
                  thing.placeId ===
                    cache.locations.find((location) => location.id === thing.locationId)
                      ?.unplacedPlaceId,
              )
              .map((thing) => ({ ...thing, path: inventoryPath(cache, thing).join(' › ') }))}
          />
        </section>
      )}
      {screen.kind === 'trash' && (
        <Trash
          connection={connection}
          cache={cache}
          onClose={goBack}
          onAuthError={onSignOut}
          onRestored={(target) => {
            open(target);
            void refresh();
          }}
        />
      )}
      {screen.kind === 'batches' && (
        <Batches connection={connection} onClose={goBack} onOpen={open} onAuthError={onSignOut} />
      )}
      {cache &&
        [...backStack.current, screen].map(
          (browse) =>
            browse.kind === 'browse' && (
              <BrowseNavigationFrame
                key={navigationKey(browse)}
                visible={browse === screen}
                position={browsePositions.current.get(browse)}
                onView={(view) => {
                  browseView.current = view;
                  browseTrigger.current = null;
                }}
                onTrigger={(trigger) => {
                  browseTrigger.current = trigger;
                }}
              >
                <BrowseRoute
                  connection={connection}
                  online={online}
                  cache={cache}
                  initialFilters={browse.filters}
                  inventoryRevision={inventoryRevision}
                  landing={
                    browse.landing
                      ? {
                          locationId: preferredLocationId,
                          pins: browsePins,
                          onAllItems: () => openBrowse('all'),
                        }
                      : undefined
                  }
                  onLayout={(layout) => {
                    setBrowseLayout(layout);
                    void adapters.outbox
                      .setValue(connection, 'browseLayout', JSON.stringify(layout))
                      .catch(() => {});
                  }}
                  onBack={goBack}
                  onOpen={(target) => pushScreen({ kind: 'record', target, backToBrowse: true })}
                  onCreateContainer={
                    canWrite ? () => pushScreen({ kind: 'new', backToBrowse: true }) : undefined
                  }
                  onReportMissing={canWrite ? () => pushScreen({ kind: 'missingItem' }) : undefined}
                  onAddToBox={addToBox}
                  onPhotoSearch={(intent) => pushScreen({ kind: 'visualSearch', intent })}
                  onAssistant={(query) => {
                    setAssistantDraft((draft) => draft || query.trim());
                    pushScreen({ kind: 'assistant' });
                  }}
                  onAskAssistant={assistantOn ? askAssistant : undefined}
                  onCheckInventory={() => refresh('passive')}
                  onInventoryChanged={() => void refresh()}
                  onAuthError={onSignOut}
                />
              </BrowseNavigationFrame>
            ),
        )}
      {screen.kind === 'assistant' && (
        <AssistantScreen
          key={connection.id}
          connection={connection}
          cache={cache}
          online={online}
          defaultLocationId={defaultLocationId}
          threadId={assistantThreadId}
          autoAsk={assistantAsk}
          onAutoAsked={() => setAssistantAsk(undefined)}
          draft={assistantDraft}
          onDraftChange={setAssistantDraft}
          onThreadChange={setAssistantThreadId}
          onOpen={(target) => pushScreen({ kind: 'record', target, backToAssistant: true })}
          onAuthError={onSignOut}
          onInventoryChanged={() => {
            void refresh();
          }}
        />
      )}
      {screen.kind === 'more' && (
        <section className="grid gap-4">
          <h2 className="kept-card-title text-title">
            <Settings size={18} aria-hidden />
            <Trans>More</Trans>
          </h2>
          <div className="kept-rows">
            <MoreRow
              label={t`Settings`}
              Icon={Settings}
              onPress={() => pushScreen({ kind: 'settings' })}
            />
          </div>
          <div className="kept-rows">
            <MoreRow
              label={t`Print queue`}
              Icon={ListPlus}
              isDisabled={!cache || !online}
              onPress={openPrintQueue}
            />
            <MoreRow
              label={t`Print label sheets`}
              Icon={Tags}
              isDisabled={!cache || !online}
              onPress={() => pushScreen({ kind: 'labelSheets' })}
            />
            <MoreRow
              label={t`Recent capture batches`}
              Icon={Inbox}
              isDisabled={!online}
              onPress={() => pushScreen({ kind: 'batches' })}
            />
            <MoreRow
              label={t`History`}
              Icon={History}
              onPress={() => pushScreen({ kind: 'history' })}
            />
            <MoreRow
              label={t`Unplaced`}
              Icon={MapPin}
              isDisabled={!cache}
              onPress={() => pushScreen({ kind: 'unplaced' })}
            />
            <MoreRow
              label={t`Trash`}
              Icon={Trash2}
              isDisabled={!online}
              onPress={() => pushScreen({ kind: 'trash' })}
            />
          </div>
          <footer className="pt-2">
            <ProjectNotice revision={import.meta.env.VITE_SHEEPKEEP_REVISION} />
          </footer>
        </section>
      )}
      {screen.kind === 'photoLibrary' && (
        <BoxPhotos
          key={screen.target.id}
          connection={connection}
          target={screen.target}
          name={screen.name}
          online={online}
          canEdit={
            authoritativeCache?.locations.some(
              (location) => location.id === screen.target.locationId && location.role !== 'viewer',
            ) ?? false
          }
          onBack={goBack}
          onAdd={(kind) =>
            pushScreen({
              kind: 'capture',
              destination: { ...screen.target, name: screen.name, kind },
              location: screen.location,
              fromRecord: true,
            })
          }
          onChanged={() => void refresh()}
          onAuthError={onSignOut}
        />
      )}
      {screen.kind === 'ai' && (
        <section className="grid gap-4">
          <ScreenHeader
            title={<Trans>AI and photo suggestions</Trans>}
            onBack={goBack}
            icon={<MessageSquare size={18} aria-hidden />}
          />
          <CaptureAISettings
            connection={connection}
            preferences={captureAI}
            preferenceLoaded={photoPreferenceLoaded}
            onSave={saveCaptureAI}
          />
          {preferenceError && (
            <p role="alert">
              <Trans>Could not save settings.</Trans>
            </p>
          )}
        </section>
      )}
      {screen.kind === 'history' && (
        <HistoryScreen
          connection={connection}
          online={online}
          onBack={goBack}
          onOpen={(target) => pushScreen({ kind: 'record', target, backToBrowse: true })}
          onAuthError={onSignOut}
        />
      )}
      {screen.kind === 'logs' && (
        <LogsScreen
          connection={connection}
          online={online}
          local={logEntries}
          onBack={goBack}
          onOpen={(target) => pushScreen({ kind: 'record', target, backToBrowse: true })}
          onAuthError={onSignOut}
        />
      )}
      {screen.kind === 'locationSettings' && authoritativeCache && (
        <LocationSettings
          cache={authoritativeCache}
          connection={connection}
          online={online}
          syncing={working}
          onBack={goBack}
          onMembers={(locationId) => pushScreen({ kind: 'locationMembers', locationId })}
          onVisibilityChanged={(hide) =>
            updateLocationCache((current) =>
              current.personal ? { ...current, personal: { ...current.personal, hide } } : current,
            )
          }
          onDeleted={(id) => updateLocationCache((current) => withoutLocation(current, id))}
          onAuthError={onSignOut}
        />
      )}
      {screen.kind === 'locationMembers' && (
        <LocationMembers
          key={JSON.stringify([
            connection.id,
            connection.origin,
            connection.account,
            connection.epoch,
            screen.locationId,
          ])}
          locationId={screen.locationId}
          connection={connection}
          online={online}
          onBack={goBack}
          onAuthError={onSignOut}
        />
      )}
      {screen.kind === 'printerSettings' && printerOutput && (
        <section className="grid gap-4">
          <ScreenHeader
            title={<Trans>Printer settings</Trans>}
            onBack={goBack}
            icon={<Printer size={18} aria-hidden />}
          />
          <div className="kept-card">
            <PrinterSettingsPanel
              key={connection.id}
              owner={connection.id}
              output={printerOutput}
            />
          </div>
        </section>
      )}
      {screen.kind === 'settings' && (
        <section className="grid gap-4">
          <ScreenHeader
            title={<Trans>Settings</Trans>}
            onBack={goBack}
            icon={<Settings size={18} aria-hidden />}
          />
          <section className="kept-card" aria-label={t`Appearance`}>
            <h3 className="kept-card-title text-small text-ink-2">
              <Palette size={15} aria-hidden />
              <Trans>Appearance</Trans>
            </h3>
            <ThemeSwitch />
            <PaletteSwitch />
            {availableDefaultLocations.length > 0 && (
              <Select
                label={t`Default location`}
                items={[{ id: 'automatic', name: t`Automatic` }, ...availableDefaultLocations]}
                selectedKey={defaultLocationId ?? 'automatic'}
                onSelectionChange={(key) => {
                  if (key) void saveDefaultLocation(key === 'automatic' ? '' : String(key));
                }}
              >
                {(item) => (
                  <SelectItem id={item.id}>
                    <bdi>{item.name}</bdi>
                  </SelectItem>
                )}
              </Select>
            )}
          </section>
          {niimbot && (
            <div className="kept-rows">
              <MoreRow
                label={t`Printer settings`}
                hint={t`NIIMBOT B1 Pro Bluetooth`}
                Icon={Printer}
                onPress={() => pushScreen({ kind: 'printerSettings' })}
              />
            </div>
          )}
          <section className="kept-rows" aria-label={t`Advanced`}>
            <MoreRow
              label={t`Locations`}
              Icon={MapPin}
              isDisabled={!authoritativeCache}
              onPress={() => pushScreen({ kind: 'locationSettings' })}
            />
            <MoreRow
              label={t`AI and photo suggestions`}
              Icon={MessageSquare}
              onPress={() => pushScreen({ kind: 'ai' })}
            />
            <MoreRow label={t`Logs`} Icon={FileText} onPress={() => pushScreen({ kind: 'logs' })} />
          </section>
          {preferenceError && (
            <p role="alert">
              <Trans>Could not save settings.</Trans>
            </p>
          )}
          <section className="kept-card" aria-label={t`Account`}>
            <h3 className="kept-card-title text-small text-ink-2">
              <Trans>Account</Trans>
            </h3>
            <p className="break-all text-small text-ink-2">
              <bdi>{connection.origin}</bdi>
            </p>
            {stats && (
              <p className="text-small text-ink-2">
                {t`Saved on this iPhone: ${formatBytes(stats.pendingBytes + stats.cacheBytes)} · ${stats.pendingCount} waiting`}
              </p>
            )}
            <Button
              variant="secondary"
              size="small"
              className="justify-self-start"
              onPress={() => void handleSignOut()}
            >
              <LogOut size={16} aria-hidden />
              <Trans>Sign out</Trans>
            </Button>
          </section>
        </section>
      )}
      {showTabs && (
        <TabBar
          tab={
            browseDetail
              ? 'search'
              : screen.kind === 'assistant'
                ? undefined
                : screen.kind === 'capture' ||
                    (screen.kind === 'new' && !screen.backToBrowse) ||
                    screen.kind === 'photoReview'
                  ? 'home'
                  : tabFor(screenTrail[0] ?? screen)
          }
          hasInventory={!!cache}
          pendingCount={pending.length}
          onTab={goTab}
        />
      )}
    </>
  );
}

// These entry points need an immediate route change and should reveal as soon as
// the packaged chunk resolves. React's Suspense retry can hold a committed fallback.
function deferScreen<Props extends object>(load: () => Promise<ComponentType<Props>>) {
  let loaded: ComponentType<Props> | undefined;
  return function DeferredScreen(props: Props) {
    const [Component, setComponent] = useState(() => loaded);
    const [failure, setFailure] = useState<{ error: unknown }>();
    useEffect(() => {
      if (Component) return;
      if (loaded) {
        setComponent(() => loaded);
        return;
      }
      let active = true;
      void load().then(
        (resolved) => {
          loaded = resolved;
          if (active) setComponent(() => resolved);
        },
        (error: unknown) => {
          if (active) setFailure({ error });
        },
      );
      return () => {
        active = false;
      };
    }, [Component]);
    if (failure) throw failure.error;
    return Component ? <Component {...props} /> : <ScreenLoading />;
  };
}

function ScreenLoading() {
  return (
    <p role="status">
      <Trans>Loading</Trans>
    </p>
  );
}

export function KeptPhone() {
  const { t } = useLingui();
  const adapters = usePlatform();
  const [connection, setConnection] = useState<Connection | null>(null);
  const [address, setAddress] = useState('');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(true);

  useEffect(() => {
    void adapters.credentials
      .connection()
      .then((saved) => {
        if (saved) {
          setConnection(saved);
          setAddress(saved.origin);
        }
      })
      .catch(() => setStatus(t`SheepKeep could not read the saved session.`))
      .finally(() => setBusy(false));
  }, [adapters, t]);

  async function signIn() {
    setBusy(true);
    setStatus('');
    try {
      const next = await adapters.credentials.connect(address);
      setConnection(next);
      setAddress(next.origin);
    } catch (error) {
      switch (nativeErrorCode(error)) {
        case 'sign_in_cancelled':
          setStatus(t`Sign-in cancelled.`);
          break;
        case 'apple_authorization_failed':
          setStatus(
            t`Could not sign in with Apple. Check your Apple Account in Settings and try again.`,
          );
          break;
        case 'apple_sign_in_unsupported':
          setStatus(t`Update this SheepKeep server to sign in with Apple.`);
          break;
        default:
          setStatus(t`Could not connect to SheepKeep. Check the server address and try again.`);
      }
    } finally {
      setBusy(false);
    }
  }

  const signOut = useCallback(
    (reason?: 'expired' | 'restored') => {
      setBusy(true);
      setStatus('');
      setConnection(null);
      void adapters.credentials
        .disconnect()
        .then(({ revoked }) => {
          if (reason === 'restored') {
            setStatus(
              t`This SheepKeep was restored or replaced. Pending captures from the previous server state are held for review.`,
            );
          } else if (reason === 'expired') {
            setStatus(t`Your session ended. Sign in again to see your pending captures.`);
          } else if (!revoked) {
            setStatus(
              t`Signed out on this iPhone. SheepKeep could not revoke the server session while offline.`,
            );
          }
        })
        .catch(() => setStatus(t`Could not sign out.`))
        .finally(() => setBusy(false));
    },
    [adapters, t],
  );

  return (
    <main className="kept-phone">
      {connection ? (
        <Suspense fallback={<ScreenLoading />}>
          <Inventory key={connection.id} connection={connection} onSignOut={signOut} />
        </Suspense>
      ) : (
        <>
          <header className="mb-6 flex flex-col items-center gap-2 pt-6 text-center">
            <h1 className="m-0">
              <BrandLockup width={180} />
            </h1>
          </header>
          <section className="kept-card">
            <h2 className="text-title font-semibold">
              <Trans>Connect to your inventory</Trans>
            </h2>
            <form
              className="grid gap-4"
              onSubmit={(event) => {
                event.preventDefault();
                if (address.trim() && !busy) void signIn();
              }}
            >
              <TextField
                label={t`SheepKeep server address`}
                placeholder="https://kept.example.com"
                value={address}
                onChange={setAddress}
                isDisabled={busy}
                inputProps={{
                  dir: 'ltr',
                  autoCapitalize: 'none',
                  autoCorrect: 'off',
                  inputMode: 'url',
                }}
              />
              <Button type="submit" isPending={busy} isDisabled={!address.trim()}>
                <Trans>Sign in with Apple</Trans>
              </Button>
            </form>
          </section>
          <footer className="mt-6 border-t border-line pt-4">
            <ProjectNotice revision={import.meta.env.VITE_SHEEPKEEP_REVISION} />
          </footer>
        </>
      )}
      {status && (
        <p className="mt-4 rounded-xl bg-sunken p-3 text-ink-2" role="status">
          {status}
        </p>
      )}
    </main>
  );
}

async function start() {
  await startLocale();
  watchSystemTheme();
  applyPalette();
  const root = document.getElementById('root');
  if (!root) throw new Error('Missing SheepKeep app root');
  createRoot(root).render(
    <I18nProvider i18n={i18n}>
      <NativePlatformProvider>
        <ConfirmProvider>
          <KeptPhone />
        </ConfirmProvider>
      </NativePlatformProvider>
    </I18nProvider>,
  );
}

if (typeof document !== 'undefined' && document.getElementById('root')) {
  void start();
}
