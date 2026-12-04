import { NATIVE_BROWSE_SURFACE, NativeBrowseViewQuerySchema, newId } from '@kept/shared';
import { Trans, useLingui } from '@lingui/react/macro';
import { Bookmark } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { isApiError } from '@/api/client';
import { inventoryPaths, qs } from '@/api/inventory/paths';
import type { SavedView, SavedViewsResponse } from '@/api/inventory/types';
import { useErrorText } from '@/components/page';
import { Button } from '@/components/ui/button';
import { useConfirm } from '@/components/ui/confirm';
import { Select, SelectItem } from '@/components/ui/select';
import { TextField } from '@/components/ui/text-field';
import { sep } from '@/lib/format';
import { usePlatform } from './adapters';
import type { Connection } from './bridge';
import type { BrowseFilters } from './browse-filters';
import {
  BROWSE_VIEWS_CACHE_KEY,
  browseViewAvailability,
  browseViewQuery,
  hasSnapshotFilters,
  isPersonalBrowseView,
  restoreBrowseView,
} from './browse-views';
import type { InventoryCache } from './inventory';
import { isAuthRefusal, isRestoreEpochMismatch } from './outbox';

export function SavedBrowseViews({
  connection,
  online,
  cache,
  filters,
  active,
  onActivate,
  onActiveChange,
  onCheckInventory,
  onAuthError,
}: {
  connection: Connection;
  online: boolean;
  cache: InventoryCache;
  filters: BrowseFilters;
  active?: SavedView;
  onActivate: (view: SavedView, filters: BrowseFilters) => void;
  onActiveChange: (view: SavedView | undefined) => void;
  onCheckInventory?: () => Promise<void>;
  onAuthError: (reason: 'expired' | 'restored') => void;
}) {
  const { t } = useLingui();
  const { outbox, transport } = usePlatform();
  const describeError = useErrorText();
  const confirm = useConfirm();
  const [open, setOpen] = useState(false);
  const [list, setList] = useState<SavedView[]>([]);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [cacheFailed, setCacheFailed] = useState(false);
  const [reload, setReload] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState<'create' | 'rename'>();
  const [name, setName] = useState('');
  const operation = useRef(false);
  const pickerButton = useRef<HTMLButtonElement>(null);
  const createAttempt = useRef<{ key: string; body: string } | undefined>(undefined);
  const authError = useRef(onAuthError);
  authError.current = onAuthError;

  const query = browseViewQuery(filters);
  const modified =
    !!active &&
    JSON.stringify(query) !==
      JSON.stringify(browseViewQuery(restoreBrowseView(active.query, filters.grid)));
  const latest = active && list.find(({ id }) => id === active.id);
  const canSave =
    NativeBrowseViewQuerySchema.safeParse(query).success &&
    browseViewAvailability(cache, filters, online) !== 'unavailable';

  useEffect(() => {
    let current = true;
    setLoading(true);
    setFailed(false);
    void (async () => {
      if (!reload || !online) {
        try {
          const raw = await outbox.getValue(connection, BROWSE_VIEWS_CACHE_KEY);
          const value: unknown = raw && JSON.parse(raw);
          if (current && Array.isArray(value)) setList(value.filter(isPersonalBrowseView));
        } catch {
          if (current && !online) setFailed(true);
        }
      }
      if (!online || !current) return;
      try {
        const result = await transport.request<SavedViewsResponse>(
          connection,
          inventoryPaths.savedViews + qs({ surface: NATIVE_BROWSE_SURFACE }),
        );
        if (!current) return;
        const views = result.views.filter(isPersonalBrowseView);
        setList(views);
        setCacheFailed(false);
        await outbox
          .setValue(connection, BROWSE_VIEWS_CACHE_KEY, JSON.stringify(views))
          .catch(() => {
            if (current) setCacheFailed(true);
          });
      } catch (err) {
        if (!current) return;
        if (isAuthRefusal(err)) authError.current('expired');
        else if (isRestoreEpochMismatch(err)) authError.current('restored');
        else setFailed(true);
      }
    })().finally(() => {
      if (current) setLoading(false);
    });
    return () => {
      current = false;
    };
  }, [connection, online, outbox, reload, transport]);

  async function run(work: () => Promise<void>, write = false) {
    if (operation.current || (write && (!online || loading || failed))) return;
    operation.current = true;
    setBusy(true);
    setError('');
    try {
      await work();
    } catch (err) {
      if (isAuthRefusal(err)) onAuthError('expired');
      else if (isRestoreEpochMismatch(err)) onAuthError('restored');
      else if (isApiError(err) && err.status === 412 && write && active) {
        setError(t`This saved view changed elsewhere. Reopen it to use the latest version.`);
        setReload((current) => current + 1);
      } else if (isApiError(err) && err.status === 404 && write && active) {
        setError(t`This saved view is no longer available.`);
        onActiveChange(undefined);
        setEditing(undefined);
        setReload((current) => current + 1);
      } else setError(describeError(err));
    } finally {
      operation.current = false;
      setBusy(false);
    }
  }

  async function keep(views: SavedView[]) {
    setList(views);
    setCacheFailed(false);
    try {
      await outbox.setValue(connection, BROWSE_VIEWS_CACHE_KEY, JSON.stringify(views));
    } catch {
      setCacheFailed(true);
    }
  }

  function choose(view: SavedView) {
    void run(async () => {
      const next = restoreBrowseView(view.query, filters.grid);
      // Re-read the current access-scoped inventory before running saved place and category filters.
      if (online && hasSnapshotFilters(next)) await onCheckInventory?.();
      onActivate(view, next);
      setEditing(undefined);
    });
  }

  function saveName() {
    void run(async () => {
      if (!name.trim()) return;
      let saved: SavedView;
      if (editing === 'rename' && active) {
        saved = await transport.request(connection, inventoryPaths.savedView(active.id), {
          method: 'PATCH',
          ifMatch: active.rowVersion,
          body: { name: name.trim() },
        });
      } else {
        if (!canSave) return;
        const body = { name: name.trim(), surface: NATIVE_BROWSE_SURFACE, query };
        const serialized = JSON.stringify(body);
        if (createAttempt.current?.body !== serialized)
          createAttempt.current = { key: newId(), body: serialized };
        saved = await transport.request(connection, inventoryPaths.savedViews, {
          method: 'POST',
          idempotencyKey: createAttempt.current.key,
          body,
        });
        createAttempt.current = undefined;
      }
      if (!isPersonalBrowseView(saved)) throw new Error('Invalid saved view response');
      onActiveChange(saved);
      setEditing(undefined);
      pickerButton.current?.focus();
      await keep([...list.filter(({ id }) => id !== saved.id), saved]);
    }, true);
  }

  function update() {
    if (!active || !canSave) return;
    void run(async () => {
      const saved = await transport.request<SavedView>(
        connection,
        inventoryPaths.savedView(active.id),
        {
          method: 'PATCH',
          ifMatch: active.rowVersion,
          body: { query },
        },
      );
      if (!isPersonalBrowseView(saved)) throw new Error('Invalid saved view response');
      onActiveChange(saved);
      await keep(list.map((view) => (view.id === saved.id ? saved : view)));
    }, true);
  }

  function remove() {
    if (!active) return;
    void run(async () => {
      const yes = await confirm({
        title: t`Remove saved view ${active.name}?`,
        body: t`The items in your inventory will stay.`,
        confirmLabel: t`Remove`,
        destructive: true,
      });
      if (!yes) return;
      await transport.request(connection, inventoryPaths.savedView(active.id), {
        method: 'DELETE',
        ifMatch: active.rowVersion,
      });
      onActiveChange(undefined);
      setEditing(undefined);
      await keep(list.filter(({ id }) => id !== active.id));
    }, true);
  }

  const disabled = !online || busy || loading || failed;
  const sorted = [...list].sort((a, b) => a.name.localeCompare(b.name));
  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="secondary"
          size="small"
          ref={pickerButton}
          aria-expanded={open}
          onPress={() => setOpen(!open)}
        >
          <Bookmark size={16} aria-hidden />
          <Trans>Saved views</Trans>
        </Button>
        {active && (
          <span className="min-w-0 text-small text-ink-2 wrap-anywhere">
            <bdi>{active.name}</bdi>
            {modified && (
              <>
                {sep()}
                <Trans>Unsaved changes</Trans>
              </>
            )}
          </span>
        )}
      </div>
      {open && (
        <section className="kept-card" aria-label={t`Saved views`}>
          {sorted.length > 0 && (
            <Select
              label={t`Open a saved view`}
              selectedKey={latest?.id ?? null}
              isDisabled={busy}
              items={sorted}
              onSelectionChange={(key) => {
                const view = sorted.find(({ id }) => id === key);
                if (view) choose(view);
              }}
            >
              {(view) => {
                const availability = browseViewAvailability(
                  cache,
                  restoreBrowseView(view.query, filters.grid),
                  online,
                );
                const hint =
                  availability === 'connection'
                    ? t`Needs a connection`
                    : availability === 'unavailable'
                      ? t`Unavailable filters`
                      : '';
                return (
                  <SelectItem
                    id={view.id}
                    textValue={hint ? `${view.name}${sep()}${hint}` : view.name}
                  >
                    <bdi>{view.name}</bdi>
                    {hint && <span className="block text-small text-ink-2">{hint}</span>}
                  </SelectItem>
                );
              }}
            </Select>
          )}
          {(loading || busy) && (
            <p role="status" className="m-0 text-small">
              <Trans>Loading saved views…</Trans>
            </p>
          )}
          {!online && (
            <p className="m-0 text-small">
              <Trans>Connect to save or change views.</Trans>
            </p>
          )}
          {failed && (
            <p role="status" className="m-0 text-small">
              <Trans>Could not load saved views.</Trans>{' '}
              {online && (
                <Button
                  variant="ghost"
                  size="small"
                  onPress={() => setReload((current) => current + 1)}
                >
                  <Trans>Try again</Trans>
                </Button>
              )}
            </p>
          )}
          {cacheFailed && (
            <p role="status" className="m-0 text-small">
              <Trans>Could not cache saved views for offline use.</Trans>
            </p>
          )}
          {error && (
            <p role="alert" className="m-0 text-small">
              {error}
            </p>
          )}
          {editing ? (
            <form
              className="grid gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                saveName();
              }}
            >
              <TextField
                label={t`View name`}
                value={name}
                onChange={setName}
                inputProps={{ maxLength: 80, autoFocus: true }}
                isDisabled={busy}
              />
              <div className="flex flex-wrap gap-2">
                <Button
                  type="submit"
                  isDisabled={disabled || !name.trim() || (editing === 'create' && !canSave)}
                >
                  <Trans>Save view</Trans>
                </Button>
                <Button
                  variant="ghost"
                  isDisabled={busy}
                  onPress={() => {
                    setEditing(undefined);
                    pickerButton.current?.focus();
                  }}
                >
                  <Trans>Cancel</Trans>
                </Button>
              </div>
            </form>
          ) : (
            <>
              {!canSave && online && (
                <p className="m-0 text-small">
                  <Trans>
                    These filters cannot be saved. Check for unavailable filters and keep each
                    filter to 50 values.
                  </Trans>
                </p>
              )}
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="secondary"
                  size="small"
                  isDisabled={disabled || !canSave}
                  onPress={() => {
                    setEditing('create');
                    setName('');
                    setError('');
                  }}
                >
                  <Trans>Save as new view</Trans>
                </Button>
                {active && (
                  <>
                    <Button
                      variant="secondary"
                      size="small"
                      isDisabled={disabled}
                      onPress={() => {
                        setEditing('rename');
                        setName(active.name);
                        setError('');
                      }}
                    >
                      <Trans>Rename view</Trans>
                    </Button>
                    <Button
                      variant="secondary"
                      size="small"
                      isDisabled={disabled || !modified || !canSave}
                      onPress={update}
                    >
                      <Trans>Update saved view</Trans>
                    </Button>
                    {(modified || latest?.rowVersion !== active.rowVersion) && latest && (
                      <Button
                        variant="secondary"
                        size="small"
                        isDisabled={busy}
                        onPress={() => choose(latest)}
                      >
                        <Trans>Restore saved filters</Trans>
                      </Button>
                    )}
                    <Button variant="ghost" size="small" isDisabled={disabled} onPress={remove}>
                      <Trans>Remove view</Trans>
                    </Button>
                  </>
                )}
              </div>
            </>
          )}
        </section>
      )}
    </div>
  );
}
