/** Tape titles stay in English across formatting locales. */
import { i18n } from '@lingui/core';
import { t } from '@lingui/core/macro';
import { afterEach, describe, expect, it } from 'vitest';
import { activateLocale } from '@/i18n/i18n';

afterEach(async () => {
  await activateLocale('en');
});

const titles = () => {
  const width = '12';
  return [t(i18n)`${width} mm tape`, t(i18n)`${width} in tape`];
};

describe('a tape’s title', () => {
  it.each(['es', 'uk', 'de', 'en'] as const)(
    'uses the English catalogue with %s formats',
    async (locale) => {
      await activateLocale(locale);
      expect(titles()).toEqual(['12 mm tape', '12 in tape']);
    },
  );
});
