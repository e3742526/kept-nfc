import { I18nProvider } from '@lingui/react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { type ReactNode, useState } from 'react';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { activateLocale, i18n } from '@/i18n/i18n';
import { KeysSection } from './keys';

const item = (id: string, name: string) => ({ id, name, path: [] });

vi.mock('./context', () => ({
  useThingCtx: () => ({
    thing: {
      id: 'key',
      name: 'Spare key',
      locationId: 'home',
      type: { id: 't-key', builtinKey: 'key' },
      links: [],
    },
    location: { ownerAccountId: 'account' },
    can: () => true,
    refresh: async () => {},
  }),
}));
vi.mock('@/api/inventory/queries', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/inventory/queries')>()),
  useTypes: () => ({
    data: {
      types: [
        { id: 't-key', builtinKey: 'key', parentId: null },
        { id: 't-cabinet', builtinKey: 'cabinet', parentId: null },
      ],
    },
  }),
  // Two pages, as the server answers a location with more candidates than one page holds.
  useThings: () => {
    const [pages, setPages] = useState([{ items: [item('near', 'Near cabinet')] }]);
    return {
      data: { pages },
      isPending: false,
      hasNextPage: pages.length < 2,
      isFetchingNextPage: false,
      isFetchNextPageError: false,
      error: null,
      fetchNextPage: async () =>
        setPages((have) =>
          have.length < 2 ? [...have, { items: [item('far', 'Far cabinet')] }] : have,
        ),
    };
  },
}));
vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: { children: ReactNode }) => <a href="/">{children}</a>,
}));

beforeAll(async () => {
  await activateLocale('en');
});

describe('KeysSection', () => {
  it('offers a lock from beyond the first page of candidates', async () => {
    const user = userEvent.setup();
    render(
      <I18nProvider i18n={i18n}>
        <KeysSection />
      </I18nProvider>,
    );
    await user.click(screen.getByRole('button', { name: 'Choose a lock' }));
    await user.type(await screen.findByRole('combobox', { name: 'Lock' }), 'Far');
    expect(await screen.findByRole('option', { name: /Far cabinet/ })).toBeInTheDocument();
  });
});
