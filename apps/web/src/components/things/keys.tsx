/**
 * Keys and what they open: `unlocks` links, from the key to a lock, cabinet, safe or vehicle. A
 * key shows what it unlocks and where that is; the other side shows its keys and where each is
 * kept. Both ends stay in one location, as every link does.
 */
import { isKeyTypeKey, isLockableTypeKey, MAX_FILTER_VALUES } from '@kept/shared';
import { Trans, useLingui } from '@lingui/react/macro';
import { Link } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { useThings, useTypes } from '@/api/inventory/queries';
import { thingApi } from '@/api/inventory/thing-api';
import type { ThingView, TypeNode } from '@/api/inventory/types';
import { KeyIcon, XIcon } from '@/components/icons';
import { List, Row, Section, useErrorText } from '@/components/page';
import { usePlaceName } from '@/components/places/labels';
import { TypeIcon } from '@/components/type-icon';
import { Button } from '@/components/ui/button';
import { Combobox } from '@/components/ui/combobox';
import { DialogFooter } from '@/components/ui/dialog';
import { toast } from '@/components/ui/toast';
import { addressOf } from '@/lib/address';
import { useThingCtx } from './context';
import { Sheet } from './sheet';

/** Whether `typeId`, or a type it descends from or copies, passes `test`. */
function typeReaches(
  typeId: string | undefined,
  byId: ReadonlyMap<string, TypeNode>,
  test: (builtinKey: string) => boolean,
) {
  let cur = typeId ? byId.get(typeId) : undefined;
  for (let depth = 0; cur && depth < 64; depth++) {
    if (cur.builtinKey && test(cur.builtinKey)) return true;
    const next = cur.parentId ?? cur.copiedFromId;
    cur = next ? byId.get(next) : undefined;
  }
  return false;
}

/** Which end of a key link is being chosen: the lock for this key, or a key for this lock. */
type Choosing = 'lock' | 'key';

export function KeysSection() {
  const { thing, location, can, refresh } = useThingCtx();
  const { t } = useLingui();
  const placeName = usePlaceName();
  const errorText = useErrorText();
  const types = useTypes(location.ownerAccountId).data?.types ?? [];
  const byId = new Map(types.map((type) => [type.id, type]));
  const [choosing, setChoosing] = useState<Choosing>();

  const is = (test: (key: string) => boolean) =>
    (!!thing.type?.builtinKey && test(thing.type.builtinKey)) ||
    typeReaches(thing.type?.id, byId, test);
  const unlocks = thing.links.filter((l) => l.kind === 'unlocks' && l.direction === 'from');
  const keys = thing.links.filter((l) => l.kind === 'unlocks' && l.direction === 'to');
  const showUnlocks = unlocks.length > 0 || is(isKeyTypeKey);
  const showKeys = keys.length > 0 || is(isLockableTypeKey);
  const editable = can('things.edit');

  const remove = async (linkId: string) => {
    try {
      await thingApi.removeLink(linkId);
      toast({ title: t`Link removed`, tone: 'ok' });
      await refresh();
    } catch (e) {
      toast({ title: t`Couldn't remove the link`, description: errorText(e), tone: 'danger' });
    }
  };

  const rows = (links: ThingView['links'], label: string) => (
    <List aria-label={label}>
      {links.map((l) => {
        const path = l.thing.path.map((s) => placeName(s)).join(' › ');
        return (
          <li key={l.id}>
            <Row
              leading={<TypeIcon icon={l.thing.type?.icon} className="text-ink-2" />}
              title={
                <Link to="/t/$id" params={{ id: addressOf(l.thing) }} className="hover:underline">
                  <bdi>{l.thing.name ?? t`Untitled`}</bdi>
                </Link>
              }
              subtitle={
                l.thing.derivedState.includes('uncertain') ? (
                  <>
                    <Trans>Last known location</Trans> <bdi>{path}</bdi>
                  </>
                ) : (
                  <bdi>{path}</bdi>
                )
              }
              trailing={
                editable ? (
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={t`Remove the link to ${l.thing.name ?? ''}`}
                    onPress={() => void remove(l.id)}
                  >
                    <XIcon />
                  </Button>
                ) : undefined
              }
            />
          </li>
        );
      })}
    </List>
  );
  const add = (end: Choosing, label: React.ReactNode) =>
    editable ? (
      <Button variant="secondary" size="small" onPress={() => setChoosing(end)}>
        <KeyIcon className="size-4" />
        {label}
      </Button>
    ) : undefined;

  return (
    <>
      {showUnlocks && (
        <Section title={<Trans>Unlocks</Trans>} action={add('lock', <Trans>Choose a lock</Trans>)}>
          {unlocks.length > 0 ? (
            rows(unlocks, t`Unlocks`)
          ) : (
            <p className="text-ink-2">
              <Trans>This key isn't linked to a lock yet.</Trans>
            </p>
          )}
        </Section>
      )}
      {showKeys && (
        <Section title={<Trans>Keys</Trans>} action={add('key', <Trans>Link a key</Trans>)}>
          {keys.length > 0 ? (
            rows(keys, t`Keys`)
          ) : (
            <p className="text-ink-2">
              <Trans>No keys linked yet.</Trans>
            </p>
          )}
        </Section>
      )}
      {choosing && types.length > 0 && (
        <ChooseSheet
          choosing={choosing}
          typeIds={types
            .filter((type) =>
              typeReaches(type.id, byId, choosing === 'key' ? isKeyTypeKey : isLockableTypeKey),
            )
            .map((type) => type.id)
            .slice(0, MAX_FILTER_VALUES)}
          linked={(choosing === 'key' ? keys : unlocks).map((l) => l.thing.id)}
          onClose={() => setChoosing(undefined)}
        />
      )}
    </>
  );
}

function ChooseSheet({
  choosing,
  typeIds,
  linked,
  onClose,
}: {
  choosing: Choosing;
  typeIds: string[];
  linked: string[];
  onClose: () => void;
}) {
  const { thing, refresh } = useThingCtx();
  const { t } = useLingui();
  const placeName = usePlaceName();
  const errorText = useErrorText();
  const things = useThings({ locationId: thing.locationId, typeId: typeIds, limit: 200 });
  const [other, setOther] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // The Combobox filters only what it's given, so it needs every page.
  const { hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage } = things;
  useEffect(() => {
    if (hasNextPage && !isFetchingNextPage && !isFetchNextPageError) void fetchNextPage();
  }, [hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage]);
  const loading = things.isPending || (hasNextPage && !isFetchNextPageError);
  const options = (things.data?.pages.flatMap((p) => p.items) ?? [])
    .filter((x) => x.id !== thing.id && x.name && !linked.includes(x.id))
    .map((x) => ({
      id: x.id,
      label: x.name ?? '',
      description: x.path.map((s) => placeName(s)).join(' › '),
    }));
  const save = async () => {
    if (!other) return;
    setBusy(true);
    try {
      const [key, lock] = choosing === 'lock' ? [thing.id, other] : [other, thing.id];
      await thingApi.addLink(key, { toThingId: lock, kind: 'unlocks' });
      toast({ title: t`Linked`, tone: 'ok' });
      await refresh();
      onClose();
    } catch (e) {
      toast({ title: t`Couldn't link them`, description: errorText(e), tone: 'danger' });
    } finally {
      setBusy(false);
    }
  };
  const name = thing.name ?? '';
  return (
    <Sheet
      isOpen
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      title={choosing === 'lock' ? t`What does ${name} unlock?` : t`Link a key to ${name}`}
    >
      <div className="grid gap-3.5">
        <Combobox
          // The list fills in once every page has loaded.
          key={loading ? 'loading' : options.length}
          isDisabled={loading}
          label={choosing === 'lock' ? t`Lock` : t`Key`}
          items={loading ? [] : options}
          selectedKey={other}
          onSelectionChange={(k) => setOther(k ? String(k) : null)}
          placeholder={t`Search things here`}
          description={
            choosing === 'lock'
              ? t`Locks, cabinets, safes, toolboxes and vehicles in this location. For a door or a padlock, first add an item of type Lock. For anything else, use Links.`
              : t`Keys in this location. To use another item, open it and use Links.`
          }
        />
        {things.error && <p role="alert">{errorText(things.error)}</p>}
        <DialogFooter>
          <Button variant="secondary" onPress={onClose}>
            <Trans>Cancel</Trans>
          </Button>
          <Button isDisabled={!other} isPending={busy} onPress={() => void save()}>
            <Trans>Link</Trans>
          </Button>
        </DialogFooter>
      </div>
    </Sheet>
  );
}
