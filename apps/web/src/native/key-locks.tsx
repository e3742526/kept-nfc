/**
 * Keys on the phone: a key shows what it unlocks and where that is; a lock, cabinet, safe or
 * vehicle shows its keys and where each is kept. Reading and changing the links needs a
 * connection: they come with the item's live record, not the offline copy.
 */
import { isKeyTypeKey, isLockableTypeKey, type SnapThing, typeReachesBuiltin } from '@kept/shared';
import { Trans, useLingui } from '@lingui/react/macro';
import { KeyRound, X } from 'lucide-react';
import { useState } from 'react';
import { inventoryPaths } from '@/api/inventory/paths';
import type { CreateLinkBody, ThingView } from '@/api/inventory/types';
import { useErrorText } from '@/components/page';
import { Button } from '@/components/ui/button';
import { TextField } from '@/components/ui/text-field';
import { usePlatform } from './adapters';
import type { Connection } from './bridge';
import { type InventoryCache, inventoryPath, localInventorySearch } from './inventory';
import type { Target } from './labels';
import { isAuthRefusal, isRestoreEpochMismatch } from './outbox';

const SHOWN = 20;

/** Which end of a key link is being chosen: the lock for this key, or a key for this lock. */
type Choosing = 'lock' | 'key';

export function KeyLocks({
  connection,
  cache,
  thing,
  canEdit,
  onOpen,
  onChanged,
  onAuthError,
}: {
  connection: Connection;
  cache: InventoryCache;
  thing: ThingView;
  canEdit: boolean;
  onOpen: (target: Target) => void;
  onChanged: () => void;
  onAuthError?: (reason: 'expired' | 'restored') => void;
}) {
  const { t } = useLingui();
  const adapters = usePlatform();
  const errorText = useErrorText();
  const [choosing, setChoosing] = useState<Choosing>();
  const [term, setTerm] = useState('');
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');

  const links = (thing.links ?? []).filter((link) => link.kind === 'unlocks');
  const unlocks = links.filter((link) => link.direction === 'from');
  const keys = links.filter((link) => link.direction === 'to');
  const byId = new Map(cache.types.map((type) => [type.id, type]));
  const is = (matches: typeof isKeyTypeKey) =>
    matches(thing.type?.builtinKey) || typeReachesBuiltin(thing.type?.id, byId, matches);
  const isKey = is(isKeyTypeKey);
  const isLock = is(isLockableTypeKey);
  const showUnlocks = unlocks.length > 0 || isKey;
  const showKeys = keys.length > 0 || isLock;

  if (!showUnlocks && !showKeys) return null;

  const locationName = cache.locations.find(({ id }) => id === thing.locationId)?.name;

  async function send(path: string, method: 'POST' | 'DELETE', body?: CreateLinkBody) {
    setBusy(true);
    setStatus('');
    try {
      await adapters.transport.request(connection, path, { method, ...(body ? { body } : {}) });
      setChoosing(undefined);
      onChanged();
    } catch (error) {
      if (isAuthRefusal(error)) onAuthError?.('expired');
      else if (isRestoreEpochMismatch(error)) onAuthError?.('restored');
      else setStatus(errorText(error));
    } finally {
      setBusy(false);
    }
  }

  function link(other: string) {
    const [key, lock] = choosing === 'lock' ? [thing.id, other] : [other, thing.id];
    void send(inventoryPaths.thingLinks(key), 'POST', { toThingId: lock, kind: 'unlocks' });
  }

  /** The likely ends first. Search can also find custom items without a predefined role. */
  function candidates(end: Choosing): SnapThing[] {
    const [fits, opposite] =
      end === 'lock' ? [isLockableTypeKey, isKeyTypeKey] : [isKeyTypeKey, isLockableTypeKey];
    const likelyTypes = new Set<string>();
    const oppositeTypes = new Set<string>();
    for (const { id } of cache.types) {
      if (typeReachesBuiltin(id, byId, fits)) likelyTypes.add(id);
      if (typeReachesBuiltin(id, byId, opposite)) oppositeTypes.add(id);
    }
    const linked = new Set((end === 'lock' ? unlocks : keys).map((entry) => entry.thing.id));
    const open = (item: SnapThing) =>
      item.locationId === thing.locationId &&
      item.id !== thing.id &&
      !!item.name &&
      (!item.typeId || !oppositeTypes.has(item.typeId)) &&
      !linked.has(item.id);
    const likely = (item: SnapThing) => !!item.typeId && likelyTypes.has(item.typeId);
    if (!term.trim()) return cache.things.filter((item) => open(item) && likely(item));
    const found = localInventorySearch(cache, term, cache.things.length).filter(open);
    return [...found.filter(likely), ...found.filter((item) => !likely(item))];
  }

  function picker(end: Choosing) {
    const found = candidates(end);
    return (
      <div className="grid gap-2">
        <TextField
          label={end === 'lock' ? t`Find the lock` : t`Find the key`}
          value={term}
          onChange={setTerm}
          isDisabled={busy}
        />
        {found.length === 0 && (
          <p className="text-small text-ink-2">
            {end === 'lock' ? (
              <Trans>
                Nothing found in this location. For a door or a padlock, first add an item of type
                Lock.
              </Trans>
            ) : (
              <Trans>No keys found in this location. Search by name to use another item.</Trans>
            )}
          </p>
        )}
        <ul className="grid gap-2">
          {found.slice(0, SHOWN).map((item) => (
            <li key={item.id}>
              <Button
                variant="secondary"
                className="grid w-full justify-items-start text-start"
                isDisabled={busy}
                onPress={() => link(item.id)}
              >
                <bdi>{item.name}</bdi>
                <bdi className="text-small text-ink-2">
                  {inventoryPath(cache, item).join(' › ')}
                </bdi>
              </Button>
            </li>
          ))}
        </ul>
        {found.length > SHOWN && (
          <p className="text-small text-ink-2">
            <Trans>Search to see more.</Trans>
          </p>
        )}
        <Button variant="ghost" isDisabled={busy} onPress={() => setChoosing(undefined)}>
          <Trans>Cancel</Trans>
        </Button>
      </div>
    );
  }

  function rows(entries: ThingView['links']) {
    return (
      <ul className="grid gap-2">
        {entries.map((entry) => {
          const path = [locationName, ...entry.thing.path.map((step) => step.name)]
            .filter(Boolean)
            .join(' › ');
          const name = entry.thing.name ?? t`Untitled`;
          return (
            <li key={entry.id} className="flex items-start gap-2">
              <Button
                variant="secondary"
                className="grid flex-1 justify-items-start text-start"
                onPress={() =>
                  onOpen({ kind: 'thing', id: entry.thing.id, locationId: entry.thing.locationId })
                }
              >
                <bdi>{name}</bdi>
                <span className="text-small text-ink-2">
                  {entry.thing.derivedState.includes('uncertain') && (
                    <>
                      <Trans>Last known location</Trans>{' '}
                    </>
                  )}
                  <bdi>{path}</bdi>
                </span>
              </Button>
              {canEdit && (
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={t`Remove the link to ${name}`}
                  isDisabled={busy}
                  onPress={() => void send(inventoryPaths.thingLink(entry.id), 'DELETE')}
                >
                  <X size={16} aria-hidden />
                </Button>
              )}
            </li>
          );
        })}
      </ul>
    );
  }

  function card(end: Choosing, entries: ThingView['links']) {
    return (
      <section className="kept-card">
        <h3 className="kept-card-title">
          <KeyRound size={16} aria-hidden />
          {end === 'lock' ? <Trans>Unlocks</Trans> : <Trans>Keys</Trans>}
        </h3>
        {entries.length > 0 ? (
          rows(entries)
        ) : (
          <p className="text-ink-2">
            {end === 'lock' ? (
              <Trans>This key isn't linked to a lock yet.</Trans>
            ) : (
              <Trans>No keys linked yet.</Trans>
            )}
          </p>
        )}
        {canEdit &&
          !(end === 'lock' ? isLock : isKey) &&
          (choosing === end ? (
            picker(end)
          ) : (
            <Button
              variant="secondary"
              onPress={() => {
                setTerm('');
                setStatus('');
                setChoosing(end);
              }}
            >
              {end === 'lock' ? <Trans>Choose a lock</Trans> : <Trans>Link a key</Trans>}
            </Button>
          ))}
      </section>
    );
  }

  return (
    <>
      {showUnlocks && card('lock', unlocks)}
      {showKeys && card('key', keys)}
      {status && (
        <p className="text-danger" role="status">
          {status}
        </p>
      )}
    </>
  );
}
