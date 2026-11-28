import { I18nProvider } from '@lingui/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { expect, it, vi } from 'vitest';
import { activateLocale, i18n } from '@/i18n/i18n';
import { useOriginalFile } from './original-file';

vi.mock('@/lib/files', () => ({
  canShareType: () => true,
  downloadsWork: () => false,
}));

it.each(['signed URL', 'file body'] as const)(
  'cancels a pending %s when leaving the file',
  async (stage) => {
    await activateLocale('en');
    const url = '/f/test-file';
    using fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, options) => {
      if (stage === 'file body' && input !== url) return Response.json({ url });
      return new Promise((_resolve, reject) => {
        const signal = options?.signal;
        signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
    });
    const client = new QueryClient();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <I18nProvider i18n={i18n}>
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      </I18nProvider>
    );
    const { unmount } = renderHook(
      () => useOriginalFile({ fileId: 'document', mime: 'application/pdf', variant: 'original' }),
      { wrapper },
    );
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(stage === 'file body' ? 2 : 1));
    const signal = fetch.mock.lastCall?.[1]?.signal;
    expect(signal?.aborted).toBe(false);
    unmount();
    expect(signal?.aborted).toBe(true);
  },
);
