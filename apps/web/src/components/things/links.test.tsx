import { I18nProvider } from '@lingui/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { activateLocale, i18n } from '@/i18n/i18n';
import { LinksSection } from './links';

const thing = {
  id: 'a',
  locationId: 'home',
  links: [
    {
      id: 'link-b',
      // A kind written by a newer server, seen after rolling back to this version.
      kind: 'from_a_newer_version',
      direction: 'from',
      thing: { id: 'b', name: 'Gun cabinet', type: null, path: [], shortCode: null },
    },
  ],
};

vi.mock('./context', () => ({
  useThingCtx: () => ({ thing, can: () => false, refresh: async () => {} }),
}));
vi.mock('@/api/inventory/queries', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/inventory/queries')>()),
  useThings: () => ({ data: undefined }),
}));
vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: { children: ReactNode }) => <a href="/">{children}</a>,
  useNavigate: () => vi.fn(),
}));

beforeAll(async () => {
  await activateLocale('en');
});

describe('LinksSection', () => {
  it('lists a link of a kind this version does not know as related', () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <I18nProvider i18n={i18n}>
          <LinksSection />
        </I18nProvider>
      </QueryClientProvider>,
    );
    expect(screen.getByText('Gun cabinet')).toBeInTheDocument();
    expect(screen.getByText('Related to')).toBeInTheDocument();
  });
});
