import { I18nProvider } from '@lingui/react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { type ReactNode, useState } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { activateLocale, i18n } from '@/i18n/i18n';
import { KeysSection } from './keys';

const fixture = vi.hoisted(() => ({ manyTypes: false }));
const item = (id: string, name: string, typeId = 't-cabinet') => ({
  id,
  name,
  path: [],
  type: { id: typeId },
});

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
        ...(fixture.manyTypes
          ? Array.from({ length: 50 }, (_, index) => ({
              id: `cabinet-${index + 1}`,
              builtinKey: null,
              parentId: 't-cabinet',
            }))
          : []),
      ],
    },
  }),
  // Two pages, as the server answers a location with more candidates than one page holds.
  useThings: ({ typeId }: { typeId?: string[] }) => {
    const [pageCount, setPageCount] = useState(1);
    const pages = [
      [item('near', 'Near cabinet'), item('key-other', 'Far key', 't-key')],
      [item('far', 'Far cabinet', fixture.manyTypes ? 'cabinet-50' : 't-cabinet')],
    ].slice(0, pageCount);
    return {
      data: {
        pages: pages.map((items) => ({
          items: items.filter((row) => !typeId || typeId.includes(row.type.id)),
        })),
      },
      isPending: false,
      hasNextPage: pageCount < 2,
      isFetchingNextPage: false,
      isFetchNextPageError: false,
      error: null,
      fetchNextPage: async () => setPageCount(2),
    };
  },
}));
vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: { children: ReactNode }) => <a href="/">{children}</a>,
}));

beforeAll(async () => {
  await activateLocale('en');
});

afterEach(() => {
  fixture.manyTypes = false;
});

describe('KeysSection', () => {
  it.each([false, true])(
    'offers a later-page lock with over 50 types set to %s',
    async (manyTypes) => {
      fixture.manyTypes = manyTypes;
      const user = userEvent.setup();
      render(
        <I18nProvider i18n={i18n}>
          <KeysSection />
        </I18nProvider>,
      );
      await user.click(screen.getByRole('button', { name: 'Choose a lock' }));
      await user.type(await screen.findByRole('combobox', { name: 'Lock' }), 'Far');
      expect(await screen.findByRole('option', { name: /Far cabinet/ })).toBeInTheDocument();
      expect(screen.queryByRole('option', { name: /Far key/ })).toBeNull();
    },
  );
});
