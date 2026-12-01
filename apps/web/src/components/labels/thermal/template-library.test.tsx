import { I18nProvider } from '@lingui/react';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, expect, it, vi } from 'vitest';
import { activateLocale, i18n } from '@/i18n/i18n';
import { DEFAULT_THERMAL_OPTIONS } from './document';
import { TemplateLibrary } from './template-library';

beforeAll(async () => {
  await activateLocale('en');
});
it('shows only compatible layouts and applies a selected layout', async () => {
  const change = vi.fn();
  const user = userEvent.setup();
  const view = render(
    <I18nProvider i18n={i18n}>
      <TemplateLibrary stock="thermal_50x20" options={DEFAULT_THERMAL_OPTIONS} onSelect={change} />
    </I18nProvider>,
  );
  await user.click(screen.getByRole('button', { name: 'View templates' }));
  const dialog = screen.getByRole('dialog', { name: 'Label templates' });
  expect(within(dialog).getByText('Small-parts drawer')).toBeVisible();
  await user.click(within(dialog).getByRole('button', { name: 'Use template' }));
  expect(change).toHaveBeenCalledWith(expect.objectContaining({ template: 'drawer' }));
  view.unmount();
  render(
    <I18nProvider i18n={i18n}>
      <TemplateLibrary stock="thermal_40x20" options={DEFAULT_THERMAL_OPTIONS} />
    </I18nProvider>,
  );
  await user.click(screen.getByRole('button', { name: 'View templates' }));
  expect(screen.queryByText('Small-parts drawer')).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Use template' })).not.toBeInTheDocument();
});

it('previews the current record in three sizes and exports the selected printed checklist', async () => {
  const user = userEvent.setup();
  const output = vi.fn(async () => 'shared' as const);
  render(
    <I18nProvider i18n={i18n}>
      <TemplateLibrary
        stock="thermal_2x1in"
        options={DEFAULT_THERMAL_OPTIONS}
        record={{
          kind: 'thing',
          label: {
            identifier: 'B0X3QF',
            url: 'https://labels.example.org/l/B0X3QF',
            name: 'Cordless drill',
            location: 'Garage',
          },
        }}
        nativeOutput={output}
      />
    </I18nProvider>,
  );
  await user.click(screen.getByRole('button', { name: 'View templates' }));
  const dialog = within(screen.getByRole('dialog', { name: 'Label templates' }));
  expect(await dialog.findByText('Cordless drill')).toBeVisible();
  expect(dialog.getByText('Garage')).toBeVisible();
  const nfc = dialog.getByRole('checkbox', { name: 'NFC' });
  const uhf = dialog.getByRole('checkbox', { name: 'UHF' });
  expect(nfc).not.toBeChecked();
  expect(uhf).not.toBeChecked();
  await user.click(dialog.getByRole('button', { name: /Label size/ }));
  expect(screen.getByRole('option', { name: '2 × 1 in' })).toBeVisible();
  expect(screen.getByRole('option', { name: '50 × 20 mm' })).toBeVisible();
  await user.click(screen.getByRole('option', { name: '4 × 6 in' }));
  await user.click(dialog.getByRole('button', { name: /Label use/ }));
  await user.click(screen.getByRole('option', { name: 'Permanent fixture' }));
  await user.click(nfc);
  expect(uhf).not.toBeChecked();
  await user.click(dialog.getByRole('button', { name: 'Export PDF' }));
  expect(output).toHaveBeenCalledWith(
    expect.objectContaining({ mm: { w: 101.6, h: 152.4 } }),
    true,
  );
  expect(dialog.getByText('Standard inventory label')).toBeVisible();
});
