import { I18nProvider } from '@lingui/react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { ThingView } from '@/api/inventory/types';
import { activateLocale, i18n } from '@/i18n/i18n';
import { capacitorAdapters, NativePlatformProvider } from './adapters';
import type { Connection } from './bridge';
import type { InventoryCache } from './inventory';
import { KeyLocks } from './key-locks';

beforeAll(async () => {
  await activateLocale('en');
});

const connection: Connection = {
  id: 'native-1',
  origin: 'https://sheepkeep.example',
  epoch: 'generation-1',
  account: 'account-1',
};

const item = (id: string, name: string, typeId: string, locationId = 'home') => ({
  id,
  locationId,
  name,
  typeId,
  placeId: 'garage',
  containerId: null,
  aliases: {},
});

const cache = {
  locations: [{ id: 'home', name: 'McKinney' }],
  places: [{ id: 'garage', locationId: 'home', parentId: null, name: 'Garage' }],
  types: [
    { id: 't-key', builtinKey: 'key' },
    { id: 't-car', builtinKey: 'car' },
    { id: 't-cabinet', builtinKey: 'cabinet' },
    { id: 't-own', builtinKey: null },
    { id: 't-child-key', builtinKey: null, parentId: 't-key' },
    { id: 't-child-cabinet', builtinKey: null, parentId: 't-cabinet' },
  ],
  things: [
    item('key', 'Spare key', 't-key'),
    item('car', 'Corolla', 't-car'),
    item('cabinet', 'Tool cabinet', 't-cabinet'),
    item('away', 'Beach cabinet', 't-cabinet', 'beach'),
    item('diary', 'Cabinet diary', 't-own'),
    item('child-key', 'Mailbox spare', 't-child-key'),
    item('child-cabinet', 'Mailbox case', 't-child-cabinet'),
  ],
  codes: [],
  legacyCodes: [],
  details: {},
} as unknown as InventoryCache;

const linked = (id: string, name: string, direction: 'from' | 'to', uncertain = false) => ({
  id: `link-${id}`,
  kind: 'unlocks' as const,
  direction,
  thing: {
    id,
    locationId: 'home',
    name,
    derivedState: uncertain ? ['uncertain'] : [],
    path: [{ id: 'hall', name: 'Hall', kind: 'place', isUnplaced: false }],
  } as unknown as ThingView['links'][number]['thing'],
});

function setup(
  builtinKey: string | null,
  links: ThingView['links'] = [],
  { id = 'key', canEdit = true, typeId = `t-${builtinKey}` } = {},
) {
  const request = vi.fn().mockResolvedValue(undefined);
  const onChanged = vi.fn();
  const onOpen = vi.fn();
  const thing = {
    id,
    locationId: 'home',
    type: { id: typeId, builtinKey },
    links,
  } as unknown as ThingView;
  const adapters = {
    ...capacitorAdapters,
    transport: { ...capacitorAdapters.transport, request },
  };
  const ui = render(
    <I18nProvider i18n={i18n}>
      <NativePlatformProvider adapters={adapters}>
        <KeyLocks
          connection={connection}
          cache={cache}
          thing={thing}
          canEdit={canEdit}
          onOpen={onOpen}
          onChanged={onChanged}
        />
      </NativePlatformProvider>
    </I18nProvider>,
  );
  return { request, onChanged, onOpen, ...ui };
}

describe('native keys and locks', () => {
  it('prompts an unlinked key, and links it to a lockable item in its location', async () => {
    const user = userEvent.setup();
    const { request, onChanged } = setup('key');
    expect(screen.getByText("This key isn't linked to a lock yet.")).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Keys' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Choose a lock' }));
    expect(screen.getByRole('button', { name: /Corolla/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Beach cabinet|diary/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Tool cabinet.*McKinney › Garage/ }));
    expect(request).toHaveBeenCalledWith(connection, '/api/v1/things/key/links', {
      method: 'POST',
      body: { toThingId: 'cabinet', kind: 'unlocks' },
    });
    expect(onChanged).toHaveBeenCalled();
  });

  it('finds any other item by searching, after the lockable ones', async () => {
    const user = userEvent.setup();
    setup('key');
    await user.click(screen.getByRole('button', { name: 'Choose a lock' }));
    await user.type(screen.getByRole('textbox', { name: 'Find the lock' }), 'cabinet');
    const names = screen
      .getAllByRole('button', { name: /McKinney/ })
      .map((button) => button.textContent);
    expect(names).toHaveLength(2);
    expect(names[0]).toContain('Tool cabinet');
    expect(names[1]).toContain('Cabinet diary');
  });

  it('links a key from the lock side, from the key to the lock', async () => {
    const user = userEvent.setup();
    const { request } = setup('car', [], { id: 'car' });
    await user.click(screen.getByRole('button', { name: 'Link a key' }));
    await user.click(screen.getByRole('button', { name: /Spare key/ }));
    expect(request).toHaveBeenCalledWith(connection, '/api/v1/things/key/links', {
      method: 'POST',
      body: { toThingId: 'car', kind: 'unlocks' },
    });
  });

  it('offers first-link controls and suggestions for custom Key and Lock subtypes', async () => {
    const user = userEvent.setup();
    const key = setup(null, [], { id: 'child-key', typeId: 't-child-key' });
    await user.click(screen.getByRole('button', { name: 'Choose a lock' }));
    expect(screen.getByRole('button', { name: /Mailbox case/ })).toBeVisible();
    await user.type(screen.getByRole('textbox', { name: 'Find the lock' }), 'Spare');
    expect(screen.queryByRole('button', { name: /Spare key/ })).toBeNull();
    key.unmount();

    setup(null, [], { id: 'child-cabinet', typeId: 't-child-cabinet' });
    await user.click(screen.getByRole('button', { name: 'Link a key' }));
    expect(screen.getByRole('button', { name: /Mailbox spare/ })).toBeVisible();
    await user.type(screen.getByRole('textbox', { name: 'Find the key' }), 'Corolla');
    expect(screen.queryByRole('button', { name: /Corolla/ })).toBeNull();
  });

  it('shows where each linked key is kept, opens it, and removes the link', async () => {
    const user = userEvent.setup();
    const { request, onOpen } = setup('car', [linked('key', 'Spare key', 'to', true)], {
      id: 'car',
    });
    const row = screen.getByRole('button', {
      name: /Spare key.*Last known location.*McKinney › Hall/,
    });
    await user.click(row);
    expect(onOpen).toHaveBeenCalledWith({ kind: 'thing', id: 'key', locationId: 'home' });
    await user.click(screen.getByRole('button', { name: 'Remove the link to Spare key' }));
    expect(request).toHaveBeenCalledWith(connection, '/api/v1/thing-links/link-key', {
      method: 'DELETE',
    });
  });

  it('gives a viewer the links without controls', () => {
    setup('key', [linked('cabinet', 'Tool cabinet', 'from')], { canEdit: false });
    expect(screen.getByRole('button', { name: /Tool cabinet/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Remove|Choose/ })).not.toBeInTheDocument();
  });

  it('stays out of the way of an item that is neither a key nor lockable', () => {
    const { container } = setup('phone');
    expect(container).toBeEmptyDOMElement();
  });
});
