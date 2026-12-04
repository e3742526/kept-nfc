import { I18nProvider } from '@lingui/react';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/api/client';
import { inventoryPaths } from '@/api/inventory/paths';
import type { BulkEditBody, MoveBody, SheetRow } from '@/api/inventory/types';
import { ConfirmProvider } from '@/components/ui/confirm';
import { activateLocale, i18n } from '@/i18n/i18n';
import { capacitorAdapters, NativePlatformProvider } from './adapters';
import type { Connection, NativeRequestOptions } from './bridge';
import { Browse, browseDefaults } from './browse';
import type { InventoryCache } from './inventory';

beforeAll(async () => {
  await activateLocale('en');
});

const connection: Connection = {
  id: 'native-1',
  origin: 'https://sheepkeep.example',
  epoch: 'generation-1',
  account: 'ibrahim',
};
const tag = (id: string, name: string) => ({ id, name, colour: null, accountId: 'acc-1' });
const tools = tag('tools', 'Tools');
const seasonal = tag('seasonal', 'Seasonal');
const location = (id: string, name: string, ownerAccountId: string, role = 'owner') => ({
  id,
  name,
  ownerAccountId,
  role,
  unplacedPlaceId: `${id}-unplaced`,
});
const box = (id: string, name: string, at: Record<string, string | null>) => ({
  id,
  name,
  locationId: 'home',
  placeId: null,
  containerId: null,
  isContainer: true,
  lifecycle: 'in_use',
  reviewState: 'confirmed',
  aliases: {},
  ...at,
});
const cache = {
  asOf: '2026-12-03T00:00:00Z',
  truncated: false,
  locations: [location('home', 'Home', 'acc-1'), location('cabin', 'Cabin', 'acc-2')],
  places: [{ id: 'garage', locationId: 'home', parentId: null, name: 'Garage', kindKey: 'room' }],
  types: [],
  tags: [tools, seasonal],
  things: [
    box('tote', 'Tote', { placeId: 'garage' }),
    box('bin', 'Small bin', { containerId: 'tote' }),
  ],
  codes: [],
  legacyCodes: [],
  details: {},
} as unknown as InventoryCache;

const row = (id: string, name: string, extra: Partial<SheetRow> = {}) =>
  ({
    id,
    name,
    locationId: 'home',
    path: [{ id: 'garage', name: 'Garage' }],
    tags: [],
    condition: null,
    colour: null,
    rowVersion: 1,
    ...extra,
  }) as unknown as SheetRow;

/** Browse over a small inventory served two rows a page, as the phone's transport reaches it. */
function setup({
  answer,
}: {
  answer?: (path: string, options: NativeRequestOptions) => unknown;
} = {}) {
  const things = [
    row('drill', 'Drill', { tags: [tools], colour: 'Blue' }),
    row('saw', 'Saw', { tags: [tools, seasonal], condition: 'good' }),
    row('rope', 'Rope'),
  ];
  const request = vi.fn(
    async (_connection: Connection, path: string, options: NativeRequestOptions = {}) => {
      const custom = answer?.(path, options);
      if (custom !== undefined) return custom;
      const url = new URL(path, connection.origin);
      if (url.pathname === inventoryPaths.things) {
        const q = url.searchParams.get('q')?.toLowerCase() ?? '';
        const found = things.filter(({ name }) => name?.toLowerCase().includes(q));
        const start = Number(url.searchParams.get('cursor') ?? 0);
        return {
          items: found.slice(start, start + 2),
          next_cursor: found.length > start + 2 ? String(start + 2) : null,
          total: found.length,
        };
      }
      if (url.pathname === inventoryPaths.thingsSheet) {
        const ids = url.searchParams.getAll('ids');
        return { items: things.filter(({ id }) => ids.includes(id)), next_cursor: null };
      }
      if (path === inventoryPaths.movePreview)
        return {
          crossLocation: false,
          crossAccount: false,
          targetLocation: { id: 'home', name: 'Home' },
          losesSight: [],
          copies: { types: 0, tags: 0, people: 0, vendors: 0, brands: 0, purchases: 0 },
        };
      if (path === inventoryPaths.move) {
        const { thingIds } = options.body as MoveBody;
        for (const thing of things)
          if (thingIds.includes(thing.id))
            thing.path = ['Garage', 'Tote', 'Small bin'].map((name) => ({
              id: name,
              name,
              kind: 'place',
              isUnplaced: false,
            }));
        options.onAuditEvents?.(thingIds.map((id) => `moved-${id}`));
        return { moved: thingIds };
      }
      if (path === inventoryPaths.thingsBulkEdit) {
        const results = (options.body as BulkEditBody).edits.map(({ id, rowVersion, set }) => {
          const thing = things.find((entry) => entry.id === id);
          if (!thing) return { id, ok: false, status: 404 };
          if (thing.rowVersion !== rowVersion)
            return { id, ok: false, status: 412, changedBy: { displayName: 'Bruce' } };
          const { tagIds, ...fields } = set;
          Object.assign(thing, fields, { rowVersion: rowVersion + 1 });
          if (tagIds) thing.tags = [tools, seasonal].filter((entry) => tagIds.includes(entry.id));
          return { id, ok: true };
        });
        const saved = results.filter(({ ok }) => ok);
        return { results, rows: [], events: saved.map(({ id }) => `edited-${id}`) };
      }
      return { items: [], next_cursor: null };
    },
  );
  const adapters = {
    ...capacitorAdapters,
    transport: { ...capacitorAdapters.transport, request: request as never },
    outbox: {
      ...capacitorAdapters.outbox,
      getValue: async () => undefined,
      setValue: async () => {},
    },
  };
  const onInventoryChanged = vi.fn();
  function App({
    online = true,
    shown = cache,
    account = connection,
  }: {
    online?: boolean;
    shown?: InventoryCache;
    account?: Connection;
  }) {
    const [filters, setFilters] = useState(browseDefaults);
    return (
      <I18nProvider i18n={i18n}>
        <NativePlatformProvider adapters={adapters}>
          <ConfirmProvider>
            <Browse
              connection={account}
              online={online}
              cache={shown}
              filters={filters}
              cachedPage={1}
              onCachedPage={vi.fn()}
              onFilters={setFilters}
              onBack={vi.fn()}
              onOpen={vi.fn()}
              onAddToBox={vi.fn()}
              onPhotoSearch={vi.fn()}
              onAssistant={vi.fn()}
              onAuthError={vi.fn()}
              onInventoryChanged={onInventoryChanged}
            />
          </ConfirmProvider>
        </NativePlatformProvider>
      </I18nProvider>
    );
  }
  const view = render(<App />);
  const sent = (path: string) =>
    request.mock.calls.filter(([, called]) => called === path).map(([, , options]) => options);
  return { App, things, request, sent, view, user: userEvent.setup(), onInventoryChanged };
}

type User = ReturnType<typeof userEvent.setup>;
const press = async (user: User, name: string | RegExp) =>
  user.click(await screen.findByRole('button', { name }));
const tick = async (user: User, name: string) =>
  user.click(await screen.findByRole('checkbox', { name: `Select ${name}` }));
async function pick(user: User, label: RegExp, option: string | RegExp) {
  await press(user, label);
  await user.click(await screen.findByRole('option', { name: option }));
}
/** Home › Garage › Tote › Small bin. */
async function chooseBin(user: User) {
  await pick(user, /Room or box/, 'Garage');
  await pick(user, /Room or box/, 'Tote');
  await pick(user, /Room or box/, 'Small bin');
}

describe('Browse bulk move', () => {
  it('moves a selection spanning loaded pages to a nested bin once, then undoes it', async () => {
    const { user, sent, onInventoryChanged } = setup();
    expect(await screen.findByRole('button', { name: /^Drill/ })).toBeVisible();
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    await press(user, 'Select');
    await tick(user, 'Drill');
    expect(screen.getByRole('checkbox', { name: 'Select Drill' })).toHaveAccessibleDescription(
      'Home › Garage',
    );
    await press(user, 'Load more');
    await tick(user, 'Rope');
    await press(user, 'Grid');
    expect(screen.getByRole('checkbox', { name: 'Select Drill' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Select Rope' })).toBeChecked();
    expect(screen.getByText('2 selected')).toBeVisible();

    await user.type(screen.getByRole('textbox', { name: 'Search' }), 'rope');
    expect(await screen.findByText(/1 not shown/)).toBeVisible();
    await press(user, 'Move');
    expect(screen.getByText(/1 selected item isn't shown in the list/)).toBeVisible();
    await chooseBin(user);
    await press(user, 'Review move');
    expect(await screen.findByText(/Move 2 items to/)).toHaveTextContent(
      'Move 2 items to Home › Garage › Tote › Small bin',
    );
    expect(sent(inventoryPaths.move)).toHaveLength(0);
    await user.dblClick(screen.getByRole('button', { name: 'Move 2 items' }));
    expect(await screen.findByText(/Moved 2 items to/)).toBeVisible();
    expect(sent(inventoryPaths.move)).toEqual([
      expect.objectContaining({
        body: { thingIds: ['drill', 'rope'], to: { containerId: 'bin' } },
        idempotencyKey: expect.any(String),
      }),
    ]);
    expect(onInventoryChanged).toHaveBeenCalled();
    expect(await screen.findByRole('button', { name: /^Rope/ })).toHaveTextContent(
      'Home › Garage › Tote › Small bin',
    );
    await press(user, 'Undo');
    await waitFor(() => expect(screen.queryByText(/Moved 2 items/)).not.toBeInTheDocument());
    expect(sent(inventoryPaths.undoTogether)[0]?.body).toEqual({
      eventIds: ['moved-drill', 'moved-rope'],
    });
  });

  it('changes nothing when cancelled, and keeps the selection', async () => {
    const { user, sent } = setup();
    await press(user, 'Select');
    await tick(user, 'Saw');
    await press(user, 'Move');
    await chooseBin(user);
    await press(user, 'Review move');
    await screen.findByText(/Move 1 item to/);
    await press(user, 'Cancel');
    expect(await screen.findByRole('checkbox', { name: 'Select Saw' })).toBeChecked();
    expect(sent(inventoryPaths.move)).toHaveLength(0);
  });

  it.each([
    ['conflict', 409, "Something can't go inside itself."],
    ['forbidden', 403, 'You can only view this location.'],
  ] as const)('shows why the server refused a destination (%s)', async (code, status, hint) => {
    const { user, sent } = setup({
      answer: (path) => {
        if (path === inventoryPaths.movePreview) throw new ApiError(status, code, code, { hint });
      },
    });
    await press(user, 'Select');
    await tick(user, 'Saw');
    await press(user, 'Move');
    await chooseBin(user);
    await press(user, 'Review move');
    expect(await screen.findByRole('alert')).toHaveTextContent(hint);
    expect(screen.queryByRole('button', { name: 'Move 1 item' })).not.toBeInTheDocument();
    expect(sent(inventoryPaths.move)).toHaveLength(0);
  });

  it('shows who loses access, and asks before moving something on loan', async () => {
    const { user, sent } = setup({
      answer: (path, options) => {
        if (path === inventoryPaths.movePreview)
          return {
            crossLocation: true,
            crossAccount: true,
            targetLocation: { id: 'cabin', name: 'Cabin' },
            losesSight: [{ displayName: 'Talia' }, { displayName: 'Louis' }],
            copies: { types: 1, tags: 0, people: 0, vendors: 0, brands: 0, purchases: 0 },
          };
        if (path === inventoryPaths.move && !(options.body as MoveBody).onLoan)
          throw new ApiError(409, 'conflict', 'On loan', {
            serverCode: 'on_loan',
            details: { with: { person: 'Murdock', name: 'Saw' } },
          });
      },
    });
    await press(user, 'Select');
    await tick(user, 'Saw');
    await press(user, 'Move');
    await chooseBin(user);
    await press(user, 'Review move');
    expect(await screen.findByText(/These people will lose access/)).toHaveTextContent(
      'Talia, Louis',
    );
    expect(screen.getByText(/This moves items to another location/)).toHaveTextContent('Cabin');
    await press(user, 'Move 1 item');
    const asked = await screen.findByRole('alertdialog', { name: /This is with .*Murdock/ });
    await user.click(within(asked).getByRole('button', { name: 'Move anyway' }));
    expect(await screen.findByText(/Moved 1 item to/)).toBeVisible();
    const [first, second] = sent(inventoryPaths.move);
    expect(second?.body).toMatchObject({ onLoan: 'confirm' });
    expect(second?.idempotencyKey).not.toBe(first?.idempotencyKey);
  });
});

describe('Browse bulk edit', () => {
  it('saves the chosen fields, keeps a stale row with its reason, then retries only that row', async () => {
    const { user, things, sent } = setup();
    await press(user, 'Select');
    await tick(user, 'Drill');
    await tick(user, 'Saw');
    await press(user, 'Edit');
    await pick(user, /Condition/, 'Poor');
    await pick(user, /Remove categories/, 'Tools');
    await user.keyboard('{Escape}');
    await screen.findByRole('button', { name: 'Save 2 items' });
    // Bruce changes the saw after its values were read.
    Object.assign(things[1] as SheetRow, { rowVersion: 5, colour: 'Red' });
    await user.dblClick(screen.getByRole('button', { name: 'Save 2 items' }));

    expect(await screen.findByText('Bruce changed this since you opened it.')).toBeVisible();
    expect(screen.getByRole('alert')).toHaveTextContent("1 item saved. 1 item wasn't saved.");
    expect(sent(inventoryPaths.thingsBulkEdit)).toHaveLength(1);
    expect(sent(inventoryPaths.thingsBulkEdit)[0]?.body).toEqual({
      edits: [
        { id: 'drill', rowVersion: 1, set: { condition: 'poor', tagIds: [] } },
        { id: 'saw', rowVersion: 1, set: { condition: 'poor', tagIds: ['seasonal'] } },
      ],
    });
    const failed = screen.getByRole('list', { name: 'Not saved' });
    expect(within(failed).queryByText('Drill')).not.toBeInTheDocument();
    await waitFor(() => expect(failed).toHaveTextContent(/Colour: Red/));

    await press(user, 'Try 1 item again');
    expect(await screen.findByText('2 items saved.')).toBeVisible();
    expect(sent(inventoryPaths.thingsBulkEdit)[1]?.body).toEqual({
      edits: [{ id: 'saw', rowVersion: 5, set: { condition: 'poor', tagIds: ['seasonal'] } }],
    });
    expect(things[0]).toMatchObject({ colour: 'Blue', condition: 'poor', tags: [] });
    expect(things[1]).toMatchObject({ colour: 'Red', condition: 'poor', tags: [seasonal] });
    await press(user, 'Undo');
    await waitFor(() =>
      expect(sent(inventoryPaths.undoTogether)[0]?.body).toEqual({
        eventIds: ['edited-drill', 'edited-saw'],
      }),
    );
  });

  it('resends a save whose answer was lost under the same key', async () => {
    let lost = true;
    const { user, sent } = setup({
      answer: (path) => {
        if (path === inventoryPaths.thingsBulkEdit && lost) {
          lost = false;
          throw new ApiError(0, 'offline', 'Needs a connection');
        }
      },
    });
    await press(user, 'Select');
    await tick(user, 'Drill');
    await press(user, 'Edit');
    await user.type(screen.getByRole('textbox', { name: /Colour/ }), 'Green');
    await press(user, 'Save 1 item');
    expect(await screen.findByRole('alert')).toHaveTextContent('Needs a connection');
    await press(user, 'Save 1 item');
    expect(await screen.findByText('1 item saved.')).toBeVisible();
    const [first, second] = sent(inventoryPaths.thingsBulkEdit);
    expect(second).toEqual(first);
    expect(second?.body).toEqual({
      edits: [{ id: 'drill', rowVersion: 1, set: { colour: 'Green' } }],
    });
  });
});

describe('Browse selection', () => {
  it('needs a connection, and says so', async () => {
    const { App, view, user } = setup();
    await press(user, 'Select');
    await tick(user, 'Drill');
    view.rerender(<App online={false} />);
    expect(screen.getByRole('button', { name: 'Move' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Edit' })).toBeDisabled();
    expect(
      screen.getAllByText('Moving and editing several items needs a connection.')[0],
    ).toBeVisible();
    await press(user, 'Cancel');
    expect(screen.getByRole('button', { name: 'Select' })).toBeDisabled();
  });

  it('clears when the account, the server sign-in or the locations change', async () => {
    const { App, view, user } = setup();
    await press(user, 'Select');
    await tick(user, 'Drill');
    await pick(user, /Account/, 'Cabin');
    expect(await screen.findByText('0 selected')).toBeVisible();
    expect(await screen.findByRole('checkbox', { name: 'Select Drill' })).toBeDisabled();
    await pick(user, /Account/, 'Home');

    await tick(user, 'Drill');
    view.rerender(<App account={{ ...connection, id: 'native-2' }} />);
    expect(screen.getByText('0 selected')).toBeVisible();

    await tick(user, 'Drill');
    view.rerender(
      <App
        account={{ ...connection, id: 'native-2' }}
        shown={{ ...cache, locations: cache.locations.slice(0, 1) }}
      />,
    );
    expect(screen.getByText('0 selected')).toBeVisible();
  });
});
