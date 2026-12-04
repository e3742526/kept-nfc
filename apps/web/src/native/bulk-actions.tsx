import { CONDITIONS, newId, TAG_LIMITS } from '@kept/shared';
import { Plural, Trans, useLingui } from '@lingui/react/macro';
import { useEffect, useRef, useState } from 'react';
import { isApiError } from '@/api/client';
import { inventoryPaths, qs } from '@/api/inventory/paths';
import type {
  BulkEditBody,
  BulkEditResult,
  BulkEditRowResult,
  Condition,
  MoveBody,
  MovePreview,
  MoveResult,
  Page,
  SheetRow,
} from '@/api/inventory/types';
import { useOnLoanConfirm } from '@/components/lending/on-loan';
import { useErrorText } from '@/components/page';
import { type Staged, stage, toEdits } from '@/components/sheet/model';
import { useConditionLabels } from '@/components/things/labels';
import { Button } from '@/components/ui/button';
import { Select, SelectItem } from '@/components/ui/select';
import { TextField } from '@/components/ui/text-field';
import { TickBox } from '@/components/ui/tick-box';
import { sep } from '@/lib/format';
import { usePlatform } from './adapters';
import { ScreenHeader } from './back-button';
import type { Connection } from './bridge';
import { CategoryPicker } from './category-picker';
import { type Destination, DestinationPicker } from './destination';
import type { InventoryCache } from './inventory';
import { isAuthRefusal, isRestoreEpochMismatch } from './outbox';
import { rememberDestination } from './recent-destinations';

/** The most things one move or bulk edit takes (the server's MAX_MOVE and BULK_MAX). */
export const SELECTION_MAX = 200;
/** Ids read per request, to keep the URL short. */
const READ = 50;

export type SelectedThing = { id: string; locationId: string; name: string; path: string };
/** What a bulk action did, for the notice that offers Undo. */
export type BulkDone = { count: number; events: string[]; to?: string | undefined };

type Props = {
  connection: Connection;
  online: boolean;
  cache: InventoryCache;
  selected: readonly SelectedThing[];
  /** The selected things the list behind doesn't show. */
  hidden: ReadonlySet<string>;
  onDeselectHidden: () => void;
  onClose: () => void;
  onAuthError: (reason: 'expired' | 'restored') => void;
};

/** One key per distinct body, kept until it succeeds: resending after a lost answer can't repeat the write. */
function useWriteKey() {
  const sent = useRef<{ body: string; key: string }>(undefined);
  return {
    keyFor(body: unknown) {
      const text = JSON.stringify(body);
      if (sent.current?.body !== text) sent.current = { body: text, key: newId() };
      return sent.current.key;
    },
    settle() {
      sent.current = undefined;
    },
  };
}

/** Runs one request at a time, so a second tap can't send it twice. */
function useRequest(onAuthError: Props['onAuthError']) {
  const errorText = useErrorText();
  const running = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function run(work: () => Promise<void>) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError('');
    try {
      await work();
    } catch (failed) {
      if (isAuthRefusal(failed)) onAuthError('expired');
      else if (isRestoreEpochMismatch(failed)) onAuthError('restored');
      // The server's hint says which rule refused it ("Something can't go inside itself.").
      else
        setError(
          isApiError(failed) && failed.hint && [400, 403, 409].includes(failed.status)
            ? failed.hint
            : errorText(failed),
        );
    } finally {
      running.current = false;
      setBusy(false);
    }
  }
  return { busy, error, setError, run };
}

function SelectedThings({
  selected,
  hidden,
  disabled,
  onDeselectHidden,
}: Pick<Props, 'selected' | 'hidden' | 'onDeselectHidden'> & { disabled: boolean }) {
  const { t } = useLingui();
  return (
    <div className="kept-card">
      {hidden.size > 0 && (
        <div className="grid justify-items-start gap-2">
          <p className="m-0">
            <Plural
              value={hidden.size}
              one="# selected item isn't shown in the list. It will be changed too."
              other="# selected items aren't shown in the list. They will be changed too."
            />
          </p>
          <Button variant="secondary" size="small" isDisabled={disabled} onPress={onDeselectHidden}>
            <Trans>Deselect items not shown</Trans>
          </Button>
        </div>
      )}
      <ul aria-label={t`Selected items`} className="grid max-h-56 gap-2 overflow-y-auto">
        {selected.map((thing) => (
          <li key={thing.id} className="grid [overflow-wrap:anywhere]">
            <bdi>{thing.name}</bdi>
            <span className="text-small text-ink-2">
              <bdi>{thing.path}</bdi>
              {hidden.has(thing.id) && (
                <>
                  {sep()}
                  <Trans>Not shown in the list</Trans>
                </>
              )}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

const Offline = () => (
  <p role="status" className="m-0">
    <Trans>Moving and editing several items needs a connection.</Trans>
  </p>
);

export function BulkMove({
  connection,
  online,
  cache,
  selected,
  hidden,
  onDeselectHidden,
  onClose,
  onAuthError,
  onMoved,
}: Props & { onMoved: (done: BulkDone) => void }) {
  const { t } = useLingui();
  const adapters = usePlatform();
  const withLoanConfirm = useOnLoanConfirm();
  const writeKey = useWriteKey();
  const { busy, error, setError, run } = useRequest(onAuthError);
  const [to, setTo] = useState<Destination>();
  // A preview answers for one selection and destination.
  const [preview, setPreview] = useState<{ for: string; result: MovePreview }>();
  const count = selected.length;
  const thingIds = selected.map(({ id }) => id);
  const body: MoveBody | undefined = to && {
    thingIds,
    to: to.kind === 'box' ? { containerId: to.id } : { placeId: to.id },
  };
  const reviewing = preview && preview.for === JSON.stringify(body) ? preview.result : undefined;
  const people = reviewing?.losesSight.map(({ displayName }) => displayName).join(', ');
  const copies = reviewing && Object.values(reviewing.copies).some((n) => n > 0);

  const review = () =>
    run(async () => {
      const result = await adapters.transport.request<MovePreview>(
        connection,
        inventoryPaths.movePreview,
        { method: 'POST', body },
      );
      setPreview({ for: JSON.stringify(body), result });
    });

  const move = () =>
    run(async () => {
      if (!to || !body) return;
      let events: string[] = [];
      const moved = await withLoanConfirm((onLoan) => {
        const sent: MoveBody = onLoan ? { ...body, onLoan: 'confirm' } : body;
        return adapters.transport.request<MoveResult>(connection, inventoryPaths.move, {
          method: 'POST',
          body: sent,
          idempotencyKey: writeKey.keyFor(sent),
          onAuditEvents: (ids) => {
            events = ids;
          },
        });
      }, t`Move anyway`);
      if (!moved) return;
      writeKey.settle();
      void rememberDestination(connection, adapters, to.id);
      onMoved({ count: moved.moved.length, events, to: to.path ?? to.name });
    });

  return (
    <section className="grid gap-3">
      <ScreenHeader
        title={<Plural value={count} one="Move # item" other="Move # items" />}
        onBack={onClose}
        backDisabled={busy}
      />
      <SelectedThings
        selected={selected}
        hidden={hidden}
        disabled={busy}
        onDeselectHidden={onDeselectHidden}
      />
      {!online && <Offline />}
      {/* Kept mounted behind the review, so Change destination returns to the same branch. */}
      <div hidden={!!reviewing} className={reviewing ? undefined : 'grid gap-3'}>
        <DestinationPicker
          cache={cache}
          connection={connection}
          online={online}
          value={to}
          initialLocationId={selected[0]?.locationId}
          onChange={(next) => {
            setTo(next);
            setError('');
          }}
          disabled={busy}
          onAuthError={onAuthError}
        />
        <Button isDisabled={!to || !online} isPending={busy} onPress={() => void review()}>
          <Trans>Review move</Trans>
        </Button>
      </div>
      {reviewing && to && (
        <div className="kept-card">
          <p className="m-0 [overflow-wrap:anywhere]">
            <Plural value={count} one="Move # item to" other="Move # items to" />{' '}
            <bdi className="font-semibold">{to.path ?? to.name}</bdi>
          </p>
          {reviewing.crossLocation && (
            <p className="m-0">
              <Trans>
                This moves items to another location, <bdi>{reviewing.targetLocation.name}</bdi>.
                People with access there will see them.
              </Trans>
            </p>
          )}
          {people && (
            <p className="m-0">
              <Trans>
                These people will lose access: <bdi>{people}</bdi>
              </Trans>
            </p>
          )}
          {copies && (
            <p className="m-0">
              <Trans>
                Details such as types, categories and purchases will be copied to that account.
              </Trans>
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <Button isDisabled={!online} isPending={busy} onPress={() => void move()}>
              <Plural value={count} one="Move # item" other="Move # items" />
            </Button>
            <Button
              variant="secondary"
              isDisabled={busy}
              onPress={() => {
                setPreview(undefined);
                setError('');
              }}
            >
              <Trans>Change destination</Trans>
            </Button>
          </div>
        </div>
      )}
      {error && <p role="alert">{error}</p>}
      <Button variant="ghost" isDisabled={busy} onPress={onClose}>
        <Trans>Cancel</Trans>
      </Button>
    </section>
  );
}

type Problem = Pick<BulkEditRowResult, 'status' | 'hint' | 'changedBy'>;

export function BulkEdit({
  connection,
  online,
  cache,
  accountId,
  selected,
  hidden,
  onDeselectHidden,
  onClose,
  onAuthError,
  onSaved,
}: Props & {
  accountId: string;
  /** `doneIds` need nothing more; whatever else is selected wasn't saved. `total` counts every save made here. */
  onSaved: (doneIds: string[], total: BulkDone) => void;
}) {
  const { t } = useLingui();
  const { transport } = usePlatform();
  const errorText = useErrorText();
  const conditions = useConditionLabels();
  const writeKey = useWriteKey();
  const { busy, error, run } = useRequest(onAuthError);
  const [rows, setRows] = useState<SheetRow[]>();
  const [loadError, setLoadError] = useState<unknown>();
  const [reload, setReload] = useState(0);
  const [problems, setProblems] = useState<ReadonlyMap<string, Problem>>(new Map());
  const [condition, setCondition] = useState<Condition | 'keep' | 'none'>('keep');
  const [colour, setColour] = useState('');
  const [clearColour, setClearColour] = useState(false);
  const [add, setAdd] = useState<string[]>([]);
  const [remove, setRemove] = useState<string[]>([]);
  const total = useRef<BulkDone>({ count: 0, events: [] });
  const ids = selected.map(({ id }) => id);
  const key = ids.join();

  // biome-ignore lint/correctness/useExhaustiveDependencies: reload reads the same rows again after a save that left them unsaved.
  useEffect(() => {
    if (!online) return;
    let active = true;
    setRows(undefined);
    setLoadError(undefined);
    const wanted = key ? key.split(',') : [];
    const chunks = Array.from({ length: Math.ceil(wanted.length / READ) }, (_, i) =>
      wanted.slice(i * READ, (i + 1) * READ),
    );
    Promise.all(
      chunks.map((chunk) =>
        transport.request<Page<SheetRow>>(
          connection,
          inventoryPaths.thingsSheet + qs({ ids: chunk, limit: chunk.length }),
        ),
      ),
    )
      .then((pages) => {
        if (active) setRows(pages.flatMap(({ items }) => items));
      })
      .catch((failed: unknown) => {
        if (!active) return;
        if (isAuthRefusal(failed)) onAuthError('expired');
        else if (isRestoreEpochMismatch(failed)) onAuthError('restored');
        else setLoadError(failed);
      });
    return () => {
      active = false;
    };
  }, [connection, key, online, reload, transport]);

  const byId = new Map(rows?.map((row) => [row.id, row]));
  const tags = [
    ...new Map(rows?.flatMap((row) => row.tags).map((tag) => [tag.id, tag])).values(),
  ].filter(({ id }) => !add.includes(id));
  const newColour = colour.trim();
  let staged: Staged = new Map();
  const full = new Set<string>();
  for (const row of rows ?? []) {
    if (condition !== 'keep')
      staged = stage(staged, row, 'condition', condition === 'none' ? null : condition);
    if (clearColour || newColour)
      staged = stage(staged, row, 'colour', clearColour ? '' : newColour);
    if (add.length || remove.length) {
      const tagIds = [
        ...new Set([...row.tags.map(({ id }) => id).filter((id) => !remove.includes(id)), ...add]),
      ];
      if (tagIds.length > TAG_LIMITS.perThing) full.add(row.id);
      staged = stage(staged, row, 'tagIds', tagIds);
    }
  }
  const chosen =
    condition !== 'keep' || clearColour || !!newColour || add.length > 0 || remove.length > 0;

  const save = () =>
    run(async () => {
      // One row over the category limit would make the server refuse the whole request.
      const edits = (toEdits(staged, ids, SELECTION_MAX)[0] ?? []).filter(
        ({ id }) => !full.has(id),
      );
      const failed = new Map<string, Problem>();
      const max = TAG_LIMITS.perThing;
      for (const id of full) failed.set(id, { hint: t`An item can have up to ${max} categories.` });
      const saved = new Set<string>();
      if (edits.length) {
        const body: BulkEditBody = { edits };
        const result = await transport.request<BulkEditResult>(
          connection,
          inventoryPaths.thingsBulkEdit,
          { method: 'POST', body, idempotencyKey: writeKey.keyFor(body) },
        );
        writeKey.settle();
        for (const row of result.results) {
          if (row.ok) saved.add(row.id);
          else failed.set(row.id, row);
        }
        total.current = {
          count: total.current.count + saved.size,
          events: [...total.current.events, ...result.events],
        };
      }
      setProblems(failed);
      setReload((n) => n + 1);
      // A row that already had these values is done too. One the server didn't return stays.
      const done = ids.filter((id) => byId.has(id) && !failed.has(id));
      onSaved(done, total.current);
    });

  const why = (problem: Problem | undefined) => {
    const who = problem?.changedBy?.displayName;
    if (problem?.status === 412)
      return who
        ? t`${who} changed this since you opened it.`
        : t`Someone changed this since you opened it.`;
    if (problem?.status === 403) return t`You can view this location but not change it.`;
    if (!problem || problem.status === 404) return t`It's no longer here.`;
    return problem.hint ?? t`Something went wrong. Try again.`;
  };
  const failures = selected.filter(({ id }) => problems.has(id) || (rows && !byId.has(id)));

  return (
    <section className="grid gap-3">
      <ScreenHeader
        title={<Plural value={selected.length} one="Edit # item" other="Edit # items" />}
        onBack={onClose}
        backDisabled={busy}
      />
      <SelectedThings
        selected={selected}
        hidden={hidden}
        disabled={busy}
        onDeselectHidden={onDeselectHidden}
      />
      {!online && <Offline />}
      <form
        className="grid gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (online && staged.size) void save();
        }}
      >
        <Select
          label={t`Condition`}
          selectedKey={condition}
          isDisabled={busy}
          items={[
            { id: 'keep', name: t`Leave unchanged` },
            { id: 'none', name: t`Unspecified` },
            ...CONDITIONS.map((id) => ({ id, name: conditions[id] })),
          ]}
          onSelectionChange={(next) => {
            if (next !== null) setCondition(next as typeof condition);
          }}
        >
          {(option) => <SelectItem id={option.id}>{option.name}</SelectItem>}
        </Select>
        <TextField
          label={t`Colour`}
          description={t`Leave blank to keep each item's colour.`}
          value={clearColour ? '' : colour}
          isDisabled={busy || clearColour}
          onChange={setColour}
          inputProps={{ maxLength: 60 }}
        />
        <TickBox isSelected={clearColour} isDisabled={busy} onChange={setClearColour}>
          <Trans>Clear the colour</Trans>
        </TickBox>
        <fieldset className="grid min-w-0 gap-2">
          <legend className="text-small font-semibold">
            <Trans>Add categories</Trans>
          </legend>
          <CategoryPicker
            connection={connection}
            accountId={accountId}
            online={online}
            canCreate={false}
            options={cache.tags?.filter((tag) => tag.accountId === accountId) ?? []}
            selected={add}
            disabled={busy}
            onChange={(next) => {
              setAdd(next);
              setRemove((prior) => prior.filter((id) => !next.includes(id)));
            }}
          />
        </fieldset>
        {tags.length > 0 && (
          <Select
            label={t`Remove categories`}
            selectionMode="multiple"
            items={tags}
            value={remove}
            isDisabled={busy}
            onChange={(keys) => setRemove(keys.map(String))}
          >
            {(tag) => (
              <SelectItem id={tag.id} textValue={tag.name}>
                <bdi>{tag.name}</bdi>
              </SelectItem>
            )}
          </Select>
        )}
        {online && !rows && !loadError && (
          <p role="status" className="m-0">
            <Trans>Loading current values…</Trans>
          </p>
        )}
        {loadError ? (
          <div role="alert" className="grid justify-items-start gap-2">
            <p className="m-0">{errorText(loadError)}</p>
            <Button variant="secondary" onPress={() => setReload((n) => n + 1)}>
              <Trans>Try again</Trans>
            </Button>
          </div>
        ) : null}
        {rows && rows.length > 0 && chosen && staged.size === 0 && (
          <p role="status" className="m-0">
            <Trans>These items already have those values.</Trans>
          </p>
        )}
        {/* Beside the retry, so the reasons are read first. */}
        {failures.length > 0 && (
          <div className="kept-card">
            <p role="alert" className="m-0 font-semibold">
              {total.current.count > 0 && (
                <>
                  <Plural
                    value={total.current.count}
                    one="# item saved."
                    other="# items saved."
                  />{' '}
                </>
              )}
              {problems.size > 0 || total.current.count > 0 ? (
                <Plural
                  value={failures.length}
                  one="# item wasn't saved."
                  other="# items weren't saved."
                />
              ) : (
                <Plural
                  value={failures.length}
                  one="# item can't be edited."
                  other="# items can't be edited."
                />
              )}
            </p>
            <ul aria-label={t`Not saved`} className="grid gap-3">
              {failures.map(({ id, name }) => {
                const row = byId.get(id);
                return (
                  <li key={id} className="grid gap-1 [overflow-wrap:anywhere]">
                    <bdi className="font-semibold">{name}</bdi>
                    <span>{why(rows && !row ? undefined : problems.get(id))}</span>
                    {row && (
                      <span className="text-small text-ink-2">
                        <Trans>Current values</Trans>
                        {sep()}
                        {t`Condition`}: {row.condition ? conditions[row.condition] : t`Unspecified`}
                        {sep()}
                        {t`Colour`}: <bdi>{row.colour || t`Unspecified`}</bdi>
                        {sep()}
                        {t`Categories`}:{' '}
                        <bdi>{row.tags.map((tag) => tag.name).join(', ') || t`Uncategorized`}</bdi>
                      </span>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        )}
        <Button type="submit" isDisabled={!online || staged.size === 0} isPending={busy}>
          {staged.size === 0 ? (
            <Trans>Save</Trans>
          ) : problems.size > 0 ? (
            <Plural value={staged.size} one="Try # item again" other="Try # items again" />
          ) : (
            <Plural value={staged.size} one="Save # item" other="Save # items" />
          )}
        </Button>
      </form>
      {error && <p role="alert">{error}</p>}
      <Button variant="ghost" isDisabled={busy} onPress={onClose}>
        <Trans>Cancel</Trans>
      </Button>
    </section>
  );
}
