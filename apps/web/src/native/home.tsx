import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import {
  ArrowRightLeft,
  Boxes,
  Camera,
  CircleQuestionMark,
  Eye,
  Image,
  Inbox,
  MapPin,
  MapPinOff,
  Minus,
  Package,
  Pencil,
  Plus,
  Printer,
  Radar,
  RefreshCw,
  Settings,
  Tag,
  WifiOff,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { useFormat } from '@/lib/format';
import { usePlatform } from './adapters';
import { type Connection, type PhotoInput, StorageFullError } from './bridge';
import type { Destination } from './destination';
import { type InventoryCache, inventoryPath } from './inventory';
import type { Target } from './labels';
import { PhotoTrigger } from './photo-input';
import { readRecentBoxes } from './recent-destinations';

/** What the four Home tiles count. Items and boxes match what Browse lists (drafts excluded). */
function homeStats(cache: InventoryCache | undefined) {
  const unplacedPlaces = new Map(cache?.locations.map((loc) => [loc.id, loc.unplacedPlaceId]));
  let items = 0;
  let boxes = 0;
  let unplaced = 0;
  let drafts = 0;
  for (const thing of cache?.things ?? []) {
    if (thing.reviewState === 'draft') {
      drafts += 1;
      continue;
    }
    items += 1;
    if (thing.isContainer) boxes += 1;
    if (thing.placeId && thing.placeId === unplacedPlaces.get(thing.locationId)) unplaced += 1;
  }
  const places = cache?.places.filter((p) => !p.isUnplaced).length ?? 0;
  return { items, boxes, places, unplaced, drafts };
}

function StatTile({
  value,
  label,
  Icon,
  isDisabled,
  onPress,
}: {
  value: number | undefined;
  label: string;
  Icon: typeof Package;
  isDisabled?: boolean;
  onPress: () => void;
}) {
  const fmt = useFormat();
  const number = value === undefined ? '—' : fmt.num(value);
  return (
    <Button
      variant="secondary"
      className="kept-stat"
      isDisabled={isDisabled}
      aria-label={value === undefined ? label : `${number} ${label}`}
      onPress={onPress}
    >
      <span className="kept-stat-top">
        <Icon size={15} className="kept-stat-icon" aria-hidden />
        <span className="kept-stat-value">{number}</span>
      </span>
      <span className="kept-stat-label">{label}</span>
    </Button>
  );
}

export function eventIcon(action: string) {
  if (action.includes('create') || action.includes('capture')) return Plus;
  if (action.includes('move')) return ArrowRightLeft;
  if (action.includes('check') || action.includes('seen')) return Eye;
  if (action.includes('remove') || action.includes('delete') || action.includes('trash'))
    return Minus;
  return Pencil;
}

function RecentBoxes({
  connection,
  cache,
  onOpen,
  onAddToBox,
}: {
  connection: Connection;
  cache: InventoryCache | undefined;
  onOpen: (target: Target) => void;
  onAddToBox: (destination: Destination) => void;
}) {
  const { t } = useLingui();
  const adapters = usePlatform();
  const [ids, setIds] = useState<string[]>([]);
  useEffect(() => {
    let active = true;
    const load = () =>
      void readRecentBoxes(connection, adapters).then((next) => {
        if (active) setIds(next);
      });
    load();
    window.addEventListener('kept-recent-boxes', load);
    return () => {
      active = false;
      window.removeEventListener('kept-recent-boxes', load);
    };
  }, [connection, adapters]);
  const boxes = ids
    .flatMap((id) => {
      const box = cache?.things.find(
        (thing) => thing.id === id && thing.isContainer && thing.reviewState !== 'draft',
      );
      return box ? [box] : [];
    })
    .slice(0, 4);
  return (
    <section className="kept-recent" aria-label={t`Recently used containers`}>
      <div className="kept-recent-head">
        <h2 className="kept-recent-title">
          <Trans>Recently used containers</Trans>
        </h2>
      </div>
      {boxes.length ? (
        <ul className="kept-recent-list">
          {boxes.map((box) => {
            const name = box.name ?? t`Untitled`;
            const path = cache ? inventoryPath(cache, box) : [];
            const canAdd = cache?.locations.some(
              (location) => location.id === box.locationId && location.role !== 'viewer',
            );
            return (
              <li key={box.id} className="flex items-center">
                <Button
                  variant="ghost"
                  className="kept-recent-row min-w-0 flex-1"
                  onPress={() => onOpen({ id: box.id, locationId: box.locationId, kind: 'thing' })}
                >
                  <span className="kept-recent-icon" aria-hidden>
                    <Boxes size={15} />
                  </span>
                  <span className="kept-recent-text kept-wrap">
                    <bdi>{name}</bdi>
                    <span className="block text-small text-ink-2">
                      <bdi>{path.join(' › ')}</bdi>
                    </span>
                  </span>
                </Button>
                {canAdd && (
                  <Button
                    variant="ghost"
                    size="icon"
                    className="me-1 shrink-0"
                    aria-label={t`Add to ${name}`}
                    onPress={() =>
                      onAddToBox({
                        id: box.id,
                        locationId: box.locationId,
                        name,
                        kind: 'box',
                        path: [...path, name].join(' › '),
                      })
                    }
                  >
                    <Plus aria-hidden />
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="text-small text-ink-2">
          <Trans>Containers you open or add items to will appear here.</Trans>
        </p>
      )}
    </section>
  );
}

/**
 * The command center: counts that open their lists, capture actions, shortcuts, the
 * review bar, recent boxes, and the sync status line with a way to Settings.
 */
export function HomeDashboard({
  connection,
  cache,
  online,
  working,
  pendingCount,
  failedCount,
  canWrite,
  onItems,
  onBoxes,
  onRooms,
  onUnplaced,
  onMissing,
  onLostAndFound,
  onAddManually,
  onAddToBin,
  onAddToBox,
  onAddWithCamera,
  onCategories,
  onLabels,
  onReview,
  onOpen,
  onRetry,
  onSettings,
  findName,
  onFind,
}: {
  connection: Connection;
  cache: InventoryCache | undefined;
  online: boolean;
  working: boolean;
  pendingCount: number;
  failedCount: number;
  canWrite: boolean;
  onItems: () => void;
  onBoxes: () => void;
  onRooms: () => void;
  onUnplaced: () => void;
  onMissing: () => void;
  onLostAndFound: () => void;
  onAddManually: () => void;
  onAddToBin: () => void;
  onAddToBox: (destination: Destination) => void;
  onAddWithCamera: (photo: PhotoInput) => void;
  onCategories: () => void;
  onLabels: () => void;
  onReview: () => void;
  onOpen: (target: Target) => void;
  onRetry: () => void;
  onSettings: () => void;
  /** The saved Find target's name; the Find action shows only while one is saved. */
  findName?: string;
  onFind: () => void;
}) {
  const { t } = useLingui();
  const fmt = useFormat();
  const [cameraError, setCameraError] = useState('');
  const cameraErrorText = (error: unknown) =>
    error instanceof StorageFullError
      ? t`Your iPhone storage is full. Free up space and try again.`
      : t`Could not read these photos. Try choosing them again.`;
  const stats = useMemo(() => homeStats(cache), [cache]);
  const { drafts } = stats;
  const ready = !!cache;
  const syncAge = cache ? fmt.relative(cache.asOf) : '';
  const waiting = fmt.num(pendingCount);
  return (
    <div className="kept-home">
      <div className="kept-stats">
        <StatTile
          value={stats.items}
          label={t`Items`}
          Icon={Package}
          isDisabled={!ready}
          onPress={onItems}
        />
        <StatTile
          value={stats.boxes}
          label={t`Containers`}
          Icon={Boxes}
          isDisabled={!ready}
          onPress={onBoxes}
        />
        <StatTile
          value={cache?.truncated ? undefined : stats.places}
          label={t`Places`}
          Icon={MapPin}
          isDisabled={!ready}
          onPress={onRooms}
        />
        <StatTile
          value={stats.unplaced}
          label={t`Unplaced`}
          Icon={Inbox}
          isDisabled={!ready}
          onPress={onUnplaced}
        />
      </div>
      <div className={`kept-home-actions${findName ? ' kept-home-actions-4' : ''}`}>
        <Button className="kept-action" isDisabled={!canWrite} onPress={onAddManually}>
          <span className="kept-action-well kept-action-well-accent" aria-hidden>
            <Plus size={20} />
          </span>
          <Trans>Add manually</Trans>
        </Button>
        <PhotoTrigger
          connection={connection}
          camera
          variant="secondary"
          className="kept-action"
          isDisabled={!canWrite}
          onSelect={([photo]) => {
            setCameraError('');
            if (photo) onAddWithCamera(photo);
          }}
          onError={(error) => setCameraError(cameraErrorText(error))}
        >
          <span className="kept-action-well" aria-hidden>
            <Camera size={20} />
          </span>
          <Trans>Add with camera</Trans>
        </PhotoTrigger>
        <Button
          variant="secondary"
          className="kept-action"
          isDisabled={!canWrite}
          onPress={onAddToBin}
        >
          <span className="kept-action-well" aria-hidden>
            <Boxes size={20} />
          </span>
          <Trans>Add to container</Trans>
        </Button>
        {findName && (
          <Button
            variant="secondary"
            className="kept-action"
            aria-label={t`Continue finding ${findName}`}
            onPress={onFind}
          >
            <span className="kept-action-well" aria-hidden>
              <Radar size={20} />
            </span>
            <Trans>Find</Trans>
          </Button>
        )}
      </div>
      {cameraError && <p role="alert">{cameraError}</p>}
      <div className="kept-shortcuts">
        <Button variant="ghost" className="kept-shortcut" isDisabled={!ready} onPress={onMissing}>
          <span className="kept-shortcut-well" aria-hidden>
            <MapPinOff size={18} />
          </span>
          <Trans>Missing items</Trans>
        </Button>
        <Button
          variant="ghost"
          className="kept-shortcut"
          isDisabled={!ready}
          onPress={onCategories}
        >
          <span className="kept-shortcut-well" aria-hidden>
            <Tag size={18} />
          </span>
          <Trans>Categories</Trans>
        </Button>
        <Button
          variant="ghost"
          className="kept-shortcut"
          isDisabled={!ready || !online}
          onPress={onLabels}
        >
          <span className="kept-shortcut-well" aria-hidden>
            <Printer size={18} />
          </span>
          <Trans>Labels</Trans>
        </Button>
        <Button
          variant="ghost"
          className="kept-shortcut"
          isDisabled={!ready}
          onPress={onLostAndFound}
        >
          <span className="kept-shortcut-well" aria-hidden>
            <CircleQuestionMark size={18} />
          </span>
          <Trans>Lost and Found</Trans>
        </Button>
      </div>
      {drafts > 0 && (
        <section className="kept-review-bar" aria-label={t`Needs attention`}>
          <Image size={18} className="kept-review-icon" aria-hidden />
          <p className="kept-review-text">
            {plural(drafts, { one: '# item to review', other: '# items to review' })}
          </p>
          <Button variant="secondary" size="small" isDisabled={!online} onPress={onReview}>
            <Trans>Review</Trans>
          </Button>
        </section>
      )}
      <RecentBoxes connection={connection} cache={cache} onOpen={onOpen} onAddToBox={onAddToBox} />
      <div className="kept-statusline">
        <Button
          variant="ghost"
          size="small"
          className="kept-sync-pill"
          isDisabled={working}
          onPress={onRetry}
        >
          <span className="sr-only">
            <Trans>Refresh</Trans>{' '}
          </span>
          {!online ? (
            <>
              <span className="kept-sync-dot kept-sync-dot-warn" aria-hidden />
              <WifiOff size={14} aria-hidden />
              <span>{pendingCount > 0 ? t`Offline · ${waiting} waiting` : t`Offline`}</span>
            </>
          ) : failedCount > 0 ? (
            <>
              <span className="kept-sync-dot kept-sync-dot-warn" aria-hidden />
              <RefreshCw size={14} className={working ? 'kept-spin' : undefined} aria-hidden />
              <span>{t`Sync failed · ${waiting} waiting · Retry`}</span>
            </>
          ) : (
            <>
              <span className="kept-sync-dot kept-sync-dot-ok" aria-hidden />
              <RefreshCw size={14} className={working ? 'kept-spin' : undefined} aria-hidden />
              <span>{cache ? t`Synced ${syncAge}` : t`Syncing…`}</span>
            </>
          )}
        </Button>
        <Button
          variant="ghost"
          size="small"
          className="kept-gear"
          aria-label={t`Settings`}
          onPress={onSettings}
        >
          <Settings size={20} aria-hidden />
        </Button>
      </div>
    </div>
  );
}
