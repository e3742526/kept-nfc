import 'fake-indexeddb/auto';
import { I18nProvider } from '@lingui/react';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { ConfirmProvider } from '@/components/ui/confirm';
import { activateLocale, i18n } from '@/i18n/i18n';
import type { PrintApi } from './api';
import type { NiimbotOutput, NiimbotProgress } from './niimbot';
import { printStore } from './store';
import { ThermalStudio } from './studio';

beforeAll(async () => {
  await activateLocale('en');
});

afterEach(() => {
  vi.restoreAllMocks();
});

it('verifies the selected model, then retries an interrupted offline job with the same labels', async () => {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  // B1 Pro pages are rasterized natively: the WebView draws nothing.
  const canvas = vi.spyOn(HTMLCanvasElement.prototype, 'getContext');
  let release = () => {};
  const device = { id: '075A6BA9-D3C0-4D44-B28D-466C4DB21040', name: 'B1-1234' };
  const identify = vi.fn().mockResolvedValueOnce({ modelId: 4096 }).mockResolvedValue({
    modelId: 4097,
    protocolGeneration: 5,
  });
  const print = vi
    .fn()
    .mockResolvedValueOnce({ state: 'uncertain', completed: 0 })
    .mockImplementationOnce(
      async (_id: string, _job: unknown, onProgress?: (progress: NiimbotProgress) => void) => {
        onProgress?.({ completed: 1, total: 1 });
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        return { state: 'completed', completed: 1 };
      },
    )
    .mockResolvedValue({
      state: 'completed',
      completed: 1,
    });
  const bluetooth = {
    discover: vi.fn(async () => [device]),
    identify,
    print,
    cancel: vi.fn().mockResolvedValue(undefined),
  } satisfies NiimbotOutput;
  const api = {
    address: vi.fn(async () => 'https://labels.example.org'),
    preview: vi.fn(),
    create: vi.fn(),
    replace: vi.fn(),
    registerTag: vi.fn(),
    confirm: vi.fn(),
  } satisfies PrintApi;
  const owner = 'niimbot-transport-fixture';
  const source = { kind: 'blank', locationId: '4f12b285-9dcf-4e3c-b6b4-5e545278f26a' } as const;
  render(
    <I18nProvider i18n={i18n}>
      <ConfirmProvider>
        <ThermalStudio owner={owner} source={source} api={api} bluetooth={bluetooth} />
      </ConfirmProvider>
    </I18nProvider>,
  );
  const user = userEvent.setup();
  const quantity = screen.getByRole('spinbutton', { name: 'Quantity' });
  await user.clear(quantity);
  await user.type(quantity, '2');
  const settings = screen.getByRole('button', { name: 'Printer settings' });
  expect(screen.queryByText('Save printer profile')).not.toBeInTheDocument();
  expect(screen.queryByText('Layout and printer calibration')).not.toBeInTheDocument();
  await user.click(settings);
  const setup = await screen.findByRole('dialog', { name: 'Printer settings' });
  expect(within(setup).getByText('Save printer profile')).toBeInTheDocument();
  expect(within(setup).getByText('Layout and printer calibration')).toBeInTheDocument();
  await user.click(within(setup).getByRole('button', { name: 'Find nearby printers' }));
  await user.click(await screen.findByRole('button', { name: device.name }));
  expect(
    await screen.findByText('This printer did not identify as a NIIMBOT B1 Pro.'),
  ).toBeVisible();
  expect(await printStore.preferences.get(owner)).not.toMatchObject({
    profileId: `niimbot:${device.id}`,
  });
  await user.click(screen.getByRole('button', { name: device.name }));
  expect(await screen.findByText(/B1 Pro verified at 300 DPI/)).toBeVisible();
  expect(await printStore.preferences.get(owner)).toMatchObject({
    profileId: `niimbot:${device.id}`,
  });

  await user.click(within(setup).getByRole('button', { name: 'Close' }));
  await waitFor(() => expect(settings).toHaveFocus());
  expect(quantity).toHaveValue(2);
  expect(screen.queryByRole('button', { name: /Label layout$/ })).not.toBeInTheDocument();
  await user.clear(quantity);
  await user.type(quantity, '1');
  await user.click(screen.getByRole('button', { name: 'Prepare labels' }));
  const send = await screen.findByRole('button', { name: 'Print on B1 Pro' });
  expect(screen.queryByRole('spinbutton', { name: 'First page' })).not.toBeInTheDocument();
  expect(screen.queryByRole('spinbutton', { name: 'Last page' })).not.toBeInTheDocument();
  expect(screen.getByRole('spinbutton', { name: 'Copies per label' })).toHaveValue(1);
  await user.click(send);
  expect(await screen.findByText(/Print completion is uncertain/)).toBeVisible();
  expect(print).toHaveBeenCalledExactlyOnceWith(
    device.id,
    expect.objectContaining({ width: 567, height: 236, copies: 1, density: 3 }),
    expect.any(Function),
  );
  const before = (
    await printStore.jobs.where('[owner+locationId]').equals([owner, source.locationId]).toArray()
  )[0];
  expect(before?.prints.map(({ state }) => state)).toEqual(['connecting', 'uncertain']);
  await user.click(send);
  const dialog = await screen.findByRole('alertdialog', { name: 'Print these labels again?' });
  await user.click(within(dialog).getByRole('button', { name: 'Print' }));
  // The printer's page counter shows while the job runs.
  expect(await screen.findByText('Labels reported complete: 1')).toBeVisible();
  expect(screen.getByText('Connecting to the printer or sending labels…')).toBeVisible();
  release();
  expect(await screen.findByText(/The printer reports completion/)).toBeVisible();
  expect(print.mock.calls[1]?.slice(0, 2)).toEqual(print.mock.calls[0]?.slice(0, 2));
  await waitFor(async () => {
    const after = before && (await printStore.jobs.get(before.id));
    expect(after?.codes).toEqual(before?.codes);
    expect(after?.prints.at(-1)?.state).toBe('printer-completed');
  });
  expect(api.create).not.toHaveBeenCalled();
  expect(api.confirm).not.toHaveBeenCalled();

  await user.clear(quantity);
  await user.type(quantity, '3');
  await user.click(screen.getByRole('button', { name: 'Prepare labels' }));
  const first = await screen.findByRole('spinbutton', { name: 'First page' });
  const last = screen.getByRole('spinbutton', { name: 'Last page' });
  expect(first).toHaveValue(1);
  expect(last).toHaveValue(3);
  await user.clear(first);
  await user.type(first, '2');
  await user.clear(last);
  await user.type(last, '2');
  await user.click(screen.getByRole('button', { name: 'Print on B1 Pro' }));
  await waitFor(() =>
    expect(print).toHaveBeenNthCalledWith(
      3,
      device.id,
      expect.objectContaining({
        pages: [expect.objectContaining({ ink: expect.any(Array), text: expect.any(Array) })],
      }),
      expect.any(Function),
    ),
  );

  print.mockImplementationOnce(async () => {
    vi.spyOn(printStore.jobs, 'where').mockImplementationOnce(() => {
      throw new Error('IndexedDB write failed');
    });
    return { state: 'completed', completed: 1 };
  });
  const reprintButton = screen.getByRole('button', { name: 'Print on B1 Pro' });
  await waitFor(() => expect(reprintButton).toBeEnabled());
  await user.click(reprintButton);
  expect(
    await screen.findByText('Could not save the print result. Check the output before reprinting.'),
  ).toBeVisible();
  expect(screen.queryByText(/Print completion is uncertain/)).not.toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Print on B1 Pro' }));
  const reprint = await screen.findByRole('alertdialog', { name: 'Print these labels again?' });
  await user.click(within(reprint).getByRole('button', { name: 'Cancel' }));
  expect(print).toHaveBeenCalledTimes(4);

  const calibration = screen.getByRole('button', { name: 'Prepare calibration print' });
  await waitFor(() => expect(calibration).toBeEnabled());
  await user.click(calibration);
  await waitFor(() => expect(first).not.toBeInTheDocument());
  expect(last).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Print on B1 Pro' })).toBeEnabled();

  await user.click(settings);
  const reopened = await screen.findByRole('dialog', { name: 'Printer settings' });
  await user.click(within(reopened).getByRole('button', { name: 'Forget printer' }));
  expect(await within(reopened).findByText('No remembered printers.')).toBeVisible();
  await user.click(within(reopened).getByRole('button', { name: 'Close' }));
  expect(screen.queryByRole('button', { name: 'Print on B1 Pro' })).not.toBeInTheDocument();
  expect(await printStore.jobs.get(before?.id ?? '')).toMatchObject({ codes: before?.codes });
  expect(canvas).not.toHaveBeenCalled();
}, 10_000);

it('lets a user choose between remembered Bluetooth printers', async () => {
  const { niimbotProfile } = await import('./niimbot');
  const { NiimbotSettings } = await import('./niimbot-settings');
  const owner = 'niimbot-multiple-printers';
  const first = niimbotProfile({ id: 'device-a', name: 'Workshop printer' }, 'thermal_50x20');
  const second = niimbotProfile({ id: 'device-b', name: 'Office printer' }, 'thermal_50x20');
  await printStore.preferences.put({
    owner,
    profiles: [first, second],
    profileId: first.id,
    stock: first.stock,
  });
  const onChange = vi.fn();
  const output = {
    discover: vi.fn(),
    identify: vi.fn(),
    print: vi.fn(),
    cancel: vi.fn(),
  } as unknown as NiimbotOutput;
  const user = userEvent.setup();
  render(
    <I18nProvider i18n={i18n}>
      <NiimbotSettings owner={owner} output={output} onChange={onChange} />
    </I18nProvider>,
  );
  const other = await screen.findByRole('region', { name: 'Office printer' });
  await user.click(within(other).getByRole('button', { name: 'Use for thermal printing' }));
  expect(await printStore.preferences.get(owner)).toMatchObject({ profileId: second.id });
  expect(onChange).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({ bluetoothId: 'device-b' }),
  );
});

it('saves a printer profile and calibration from printer settings', async () => {
  const { PrinterSettingsPanel } = await import('./printer-settings');
  const owner = 'printer-settings-profile-test';
  const user = userEvent.setup();
  render(
    <I18nProvider i18n={i18n}>
      <PrinterSettingsPanel owner={owner} />
    </I18nProvider>,
  );
  await user.click(await screen.findByText('Layout and printer calibration'));
  const offset = screen.getByRole('spinbutton', { name: 'Horizontal offset (mm)' });
  await user.clear(offset);
  await user.type(offset, '2');
  await user.click(screen.getByText('Save printer profile'));
  await user.type(screen.getByRole('textbox', { name: 'Printer name' }), 'Label printer');
  await user.click(screen.getByRole('button', { name: 'Save profile and stock calibration' }));
  await waitFor(async () =>
    expect((await printStore.preferences.get(owner))?.profiles).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'Label printer',
          calibration: expect.objectContaining({
            thermal_50x20: expect.objectContaining({ offsetX: 2 }),
          }),
        }),
      ]),
    ),
  );
});
