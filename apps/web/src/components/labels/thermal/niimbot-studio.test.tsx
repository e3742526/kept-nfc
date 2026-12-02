import 'fake-indexeddb/auto';
import { I18nProvider } from '@lingui/react';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import type { LabelBatch } from '@/api/capture/types';
import { ConfirmProvider } from '@/components/ui/confirm';
import { activateLocale, i18n } from '@/i18n/i18n';
import type { PrintApi } from './api';
import {
  type NiimbotJob,
  type NiimbotOutput,
  type NiimbotProgress,
  niimbotProfile,
} from './niimbot';
import { manifestLabels, printStore } from './store';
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
  const quantity = screen.getByRole('spinbutton', { name: 'Labels in series' });
  await user.clear(quantity);
  await user.type(quantity, '2');
  const settings = screen.getByRole('button', { name: 'Printer settings' });
  expect(screen.queryByText('Save printer profile')).not.toBeInTheDocument();
  expect(screen.queryByText('Layout and printer calibration')).not.toBeInTheDocument();
  await user.click(settings);
  const setup = await screen.findByRole('dialog', { name: 'Printer settings' });
  expect(within(setup).getByText('Save printer profile')).toBeInTheDocument();
  expect(within(setup).getByText('Layout and printer calibration')).toBeInTheDocument();
  await user.click(await within(setup).findByRole('button', { name: 'Find nearby printers' }));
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
  expect(screen.queryByRole('button', { name: 'Confirm printed' })).not.toBeInTheDocument();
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
  expect(screen.queryByRole('button', { name: 'Confirm printed' })).not.toBeInTheDocument();
  expect(print.mock.calls[1]?.slice(0, 2)).toEqual(print.mock.calls[0]?.slice(0, 2));
  await waitFor(async () => {
    const after = before && (await printStore.jobs.get(before.id));
    expect(after?.codes).toEqual(before?.codes);
    expect(after?.spec.options.handwriting).toBe(4);
    expect(after?.prints.at(-1)?.state).toBe('printer-completed');
    expect(after?.confirmedAt).toBeTruthy();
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
  await waitFor(async () => {
    const jobs = await printStore.jobs
      .where('[owner+locationId]')
      .equals([owner, source.locationId])
      .toArray();
    const ranged = jobs.find((job) => job.codes.length === 3);
    expect(ranged?.prints.at(-1)?.state).toBe('printer-completed');
    expect(ranged?.confirmedAt).toBeUndefined();
  });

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

it('selects a discovered printer from a prepared job and sends the same labels only over BLE', async () => {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  const owner = 'niimbot-select-after-prepare';
  const device = { id: '075A6BA9-D3C0-4D44-B28D-466C4DB21040', name: 'B1-5678' };
  const bluetooth = {
    discover: vi.fn(async () => [device]),
    identify: vi.fn(async () => ({ modelId: 4097, dpi: 300 })),
    print: vi.fn().mockRejectedValue({ code: 'niimbot_disconnected' }),
    cancel: vi.fn(),
  } satisfies NiimbotOutput;
  const nativeOutput = vi.fn().mockResolvedValue('submitted');
  const api = {
    address: vi.fn(async () => 'https://labels.example.org'),
    preview: vi.fn(),
    create: vi.fn(),
    replace: vi.fn(),
    registerTag: vi.fn(),
    confirm: vi.fn(),
  } satisfies PrintApi;
  const source = { kind: 'blank', locationId: '4f12b285-9dcf-4e3c-b6b4-5e545278f26a' } as const;
  let serverBatches: LabelBatch[] = [];
  const editor = (output?: NiimbotOutput) => (
    <I18nProvider i18n={i18n}>
      <ConfirmProvider>
        <ThermalStudio
          owner={owner}
          source={source}
          api={api}
          bluetooth={output}
          nativeOutput={nativeOutput}
          serverHistory={{ batches: serverBatches, open: vi.fn(), newBatch: vi.fn() }}
        />
      </ConfirmProvider>
    </I18nProvider>
  );
  const view = render(editor(bluetooth));
  const user = userEvent.setup();
  const prepare = screen.getByRole('button', { name: 'Prepare labels' });
  await waitFor(() => expect(prepare).toBeEnabled());
  await user.click(prepare);
  const job = await screen.findByRole('region', { name: 'Prepared print job' });
  expect(within(job).queryByRole('button', { name: 'Print' })).not.toBeInTheDocument();
  await user.click(within(job).getByRole('button', { name: 'Select printer' }));
  const selector = await screen.findByRole('dialog', { name: 'Printer settings' });

  await user.click(within(selector).getByRole('button', { name: 'Find nearby printers' }));
  const nearby = await within(selector).findByRole('button', { name: device.name });
  expect(bluetooth.discover).toHaveBeenCalledExactlyOnceWith(false);
  expect(bluetooth.identify).not.toHaveBeenCalled();
  expect(bluetooth.print).not.toHaveBeenCalled();

  await user.click(nearby);
  expect(await within(selector).findByText(/B1 Pro verified at 300 DPI/)).toBeVisible();
  expect(bluetooth.identify).toHaveBeenCalledExactlyOnceWith(device.id);
  expect(bluetooth.print).not.toHaveBeenCalled();
  expect(await printStore.preferences.get(owner)).toMatchObject({
    profileId: `niimbot:${device.id}`,
  });

  await user.click(within(selector).getByRole('button', { name: 'Close' }));
  await user.click(within(job).getByRole('button', { name: 'Print on B1 Pro' }));
  expect(await screen.findByText(/Could not communicate with the printer/)).toBeVisible();
  expect(bluetooth.print).toHaveBeenCalledExactlyOnceWith(
    device.id,
    expect.objectContaining({ width: 567, height: 236, pages: [expect.any(Object)] }),
    expect.any(Function),
  );
  expect(nativeOutput).not.toHaveBeenCalled();
  const manifests = await printStore.jobs
    .where('[owner+locationId]')
    .equals([owner, source.locationId])
    .toArray();
  expect(manifests).toHaveLength(1);
  const manifest = manifests[0];
  if (!manifest) throw new Error('Missing local batch');
  expect(manifest.prints.at(-1)?.state).toBe('failed');
  const duplicate: LabelBatch = {
    id: manifest.id,
    locationId: manifest.locationId,
    kind: 'blank',
    stock: manifest.stock,
    thermal: manifest.spec,
    startCell: 1,
    labels: manifestLabels(manifest).map(({ url }, i) => ({
      kind: 'blank',
      code: 'CDEF12',
      alias: manifest.codes[i],
      url,
    })),
    createdAt: manifest.createdAt,
    printedConfirmedAt: null,
    dismissedAt: null,
  };
  serverBatches = [
    duplicate,
    {
      ...duplicate,
      id: 'bbb25b36-6f67-44ec-a0f6-a2389158ceec',
      labels: [{ kind: 'blank', code: 'AB4512', url: 'https://labels.example.org/l/AB4512' }],
    },
  ];

  view.unmount();
  const reopenedView = render(editor(bluetooth));
  const history = within(await screen.findByRole('region', { name: 'Print history' }));
  expect(await history.findByText(device.name)).toBeVisible();
  expect(history.getAllByRole('listitem')).toHaveLength(2);
  expect(history.getByRole('button', { name: /Reprint label sheet.*AB4512/ })).toBeVisible();
  const batchRow = history.getByText(/^TMP-/);
  expect(batchRow.closest('details')).not.toHaveAttribute('open');
  await user.click(batchRow);
  expect(batchRow.closest('details')).toHaveAttribute('open');
  expect(screen.queryByRole('region', { name: 'Prepared print job' })).not.toBeInTheDocument();
  await user.click(await screen.findByRole('button', { name: 'Open batch for reprint' }));
  expect(await screen.findByRole('region', { name: 'Prepared print job' })).toHaveFocus();
  expect(bluetooth.print).toHaveBeenCalledTimes(1);
  const reopened = await screen.findByRole('button', { name: 'Print on B1 Pro' });
  await waitFor(() => expect(reopened).toBeEnabled());
  expect(bluetooth.discover).toHaveBeenCalledTimes(1);

  reopenedView.rerender(editor());
  expect(await screen.findByText('Bluetooth printing is unavailable.')).toBeVisible();
  expect(reopened).toBeDisabled();
  expect(screen.queryByRole('button', { name: 'Print' })).not.toBeInTheDocument();
  expect(nativeOutput).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: 'Export PDF' }));
  await waitFor(() =>
    expect(nativeOutput).toHaveBeenCalledExactlyOnceWith(expect.any(Object), true),
  );
  reopenedView.rerender(editor(bluetooth));
  await user.click(screen.getByRole('button', { name: 'Select printer' }));
  const reopenedSelector = await screen.findByRole('dialog', { name: 'Printer settings' });
  await user.click(within(reopenedSelector).getByRole('button', { name: /Printer profile$/ }));
  await user.click(await screen.findByRole('option', { name: 'System print dialog' }));
  await waitFor(async () =>
    expect(await printStore.preferences.get(owner)).toMatchObject({ profileId: '' }),
  );
  await user.click(within(reopenedSelector).getByRole('button', { name: 'Close' }));
  const copies = screen.getByRole('spinbutton', { name: 'Copies per label' });
  await user.clear(copies);
  await user.type(copies, '2');
  await user.click(screen.getByRole('button', { name: 'Print' }));
  await waitFor(() =>
    expect(nativeOutput).toHaveBeenLastCalledWith(
      expect.objectContaining({ pages: [expect.any(Object), expect.any(Object)] }),
      false,
    ),
  );
  const duplicatePages = nativeOutput.mock.calls.at(-1)?.[0].pages;
  expect(duplicatePages?.[0]).toEqual(duplicatePages?.[1]);
  expect(bluetooth.print).toHaveBeenCalledTimes(1);
});

it('rebuilds an existing job after saving stock and calibration, and blocks output until a failed layout is corrected', async () => {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  const owner = 'niimbot-refresh-prepared';
  const profile = niimbotProfile(
    { id: 'device-refresh', name: 'Workshop printer' },
    'thermal_50x20',
  );
  await printStore.preferences.put({
    owner,
    profiles: [profile],
    profileId: profile.id,
    stock: profile.stock,
  });
  const bluetooth = {
    discover: vi.fn(),
    identify: vi.fn(),
    print: vi.fn(
      async (_device: string, _job: NiimbotJob) => ({ state: 'completed', completed: 1 }) as const,
    ),
    cancel: vi.fn(),
  } satisfies NiimbotOutput;
  const nativeOutput = vi.fn().mockResolvedValue('shared');
  const api = {
    address: vi.fn(async () => 'https://labels.example.org'),
    preview: vi.fn(),
    create: vi.fn(),
    replace: vi.fn(),
    registerTag: vi.fn(),
    confirm: vi.fn(),
  } satisfies PrintApi;
  const source = { kind: 'blank', locationId: '4f12b285-9dcf-4e3c-b6b4-5e545278f26a' } as const;
  render(
    <I18nProvider i18n={i18n}>
      <ConfirmProvider>
        <ThermalStudio
          owner={owner}
          source={source}
          api={api}
          bluetooth={bluetooth}
          nativeOutput={nativeOutput}
        />
      </ConfirmProvider>
    </I18nProvider>,
  );
  const user = userEvent.setup();
  const prepare = screen.getByRole('button', { name: 'Prepare labels' });
  await waitFor(() => expect(prepare).toBeEnabled());
  await user.click(prepare);
  const job = within(await screen.findByRole('region', { name: 'Prepared print job' }));
  const manifests = () =>
    printStore.jobs.where('[owner+locationId]').equals([owner, source.locationId]).toArray();
  const [original] = await manifests();
  expect(original?.codes).toHaveLength(1);

  async function editSettings(change: (settings: ReturnType<typeof within>) => Promise<void>) {
    await user.click(job.getByRole('button', { name: 'Select printer' }));
    const settings = within(await screen.findByRole('dialog', { name: 'Printer settings' }));
    await change(settings);
    await user.click(settings.getByText('Save printer profile'));
    const save = settings.getByRole('button', { name: 'Save profile and stock calibration' });
    await user.click(save);
    const close = settings.getByRole('button', { name: 'Close' });
    await waitFor(() => expect(save).toBeEnabled());
    await user.click(close);
  }

  async function setMargin(settings: ReturnType<typeof within>, label: string, value: string) {
    await user.click(settings.getByText('Layout and printer calibration'));
    const margin = settings.getByRole('spinbutton', { name: label });
    await user.type(margin, value, { initialSelectionStart: 0, initialSelectionEnd: 10 });
    expect(margin).toHaveValue(Number(value));
  }

  const send = () => job.getByRole('button', { name: 'Print on B1 Pro' });
  const pdf = () => job.getByRole('button', { name: 'Export PDF' });
  await editSettings(async (settings) => {
    await user.click(settings.getByRole('button', { name: /Physical stock$/ }));
    await user.click(await screen.findByRole('option', { name: /40 × 30 mm/ }));
  });
  await user.click(send());
  await waitFor(() => expect(bluetooth.print).toHaveBeenCalledTimes(1));
  const resized = bluetooth.print.mock.calls[0]?.[1];
  expect(resized).toMatchObject({ width: 472, height: 354 });
  expect(resized?.pages[0]?.text.map(({ value }) => value)).toContain(original?.codes[0]);

  await waitFor(() => expect(send()).toBeEnabled());
  await editSettings((settings) => setMargin(settings, 'Vertical offset (mm)', '1'));
  expect(job.queryByRole('alert')).not.toBeInTheDocument();
  expect(send()).toBeEnabled();
  await user.click(send());
  await waitFor(() => expect(bluetooth.print).toHaveBeenCalledTimes(2));
  const recalibrated = bluetooth.print.mock.calls[1]?.[1];
  expect(recalibrated).toMatchObject({ width: 472, height: 354 });
  expect(recalibrated?.pages).not.toEqual(resized?.pages);
  expect(recalibrated?.pages[0]?.text.map(({ value }) => value)).toContain(original?.codes[0]);

  await waitFor(() => expect(send()).toBeEnabled());
  await editSettings((settings) => setMargin(settings, 'Top margin (mm)', '25'));
  expect(job.getByRole('alert')).toHaveTextContent(
    'The QR and complete identifier need more printable space.',
  );
  expect(send()).toBeDisabled();
  expect(pdf()).toBeDisabled();
  await user.click(send());
  await user.click(pdf());
  expect(bluetooth.print).toHaveBeenCalledTimes(2);
  expect(nativeOutput).not.toHaveBeenCalled();

  await editSettings((settings) => setMargin(settings, 'Top margin (mm)', '1'));
  expect(job.queryByRole('alert')).not.toBeInTheDocument();
  expect(send()).toBeEnabled();
  expect(pdf()).toBeEnabled();
  const updated = await manifests();
  expect(updated).toHaveLength(1);
  expect(updated[0]).toMatchObject({ id: original?.id, codes: original?.codes });
});

it('prints one 2 × 1 inch calibration label with a previously saved 50 mm printer profile', async () => {
  const owner = 'niimbot-existing-profile-inch-stock';
  const saved = {
    ...niimbotProfile({ id: 'device-inch', name: 'Workshop printer' }, 'thermal_50x20'),
    maxMediaWidth: 50,
    printableWidth: (567 * 25.4) / 300,
  };
  await printStore.preferences.put({
    owner,
    profileId: saved.id,
    profiles: [saved],
    stock: saved.stock,
  });
  const bluetooth = {
    discover: vi.fn(),
    identify: vi.fn(),
    print: vi.fn().mockResolvedValue({ state: 'completed', completed: 1 }),
    cancel: vi.fn(),
  } satisfies NiimbotOutput;
  const nativeOutput = vi.fn();
  const api = {
    address: vi.fn(async () => 'https://labels.example.org'),
    preview: vi.fn(),
    create: vi.fn(),
    replace: vi.fn(),
    registerTag: vi.fn(),
    confirm: vi.fn(),
  } satisfies PrintApi;
  render(
    <I18nProvider i18n={i18n}>
      <ConfirmProvider>
        <ThermalStudio
          owner={owner}
          source={{ kind: 'blank', locationId: '4f12b285-9dcf-4e3c-b6b4-5e545278f26a' }}
          api={api}
          bluetooth={bluetooth}
          nativeOutput={nativeOutput}
          canManageLabels={false}
        />
      </ConfirmProvider>
    </I18nProvider>,
  );
  const user = userEvent.setup();
  await waitFor(() =>
    expect(screen.getByRole('button', { name: /Printer profile$/ })).toHaveTextContent(saved.name),
  );
  await user.click(screen.getByRole('button', { name: /Physical stock$/ }));
  await user.click(await screen.findByRole('option', { name: /50\.8 × 25\.4 mm/ }));
  await user.click(screen.getByRole('button', { name: 'Prepare calibration print' }));
  await user.click(await screen.findByRole('button', { name: 'Print on B1 Pro' }));
  await waitFor(() =>
    expect(bluetooth.print).toHaveBeenCalledExactlyOnceWith(
      saved.bluetoothId,
      expect.objectContaining({ width: 576, height: 300, copies: 1, pages: [expect.any(Object)] }),
      expect.any(Function),
    ),
  );
  expect(bluetooth.identify).not.toHaveBeenCalled();
  expect(nativeOutput).not.toHaveBeenCalled();
});

it.each(['local', 'server'])(
  'confirms a 41-page %s batch after both successful ranges',
  async (kind) => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    const owner = `niimbot-range-coverage-${kind}`;
    const profile = niimbotProfile(
      { id: 'audit-device', name: 'Workshop printer' },
      'thermal_50x20',
    );
    await printStore.preferences.put({
      owner,
      profiles: [profile],
      profileId: profile.id,
      stock: profile.stock,
    });
    const bluetooth = {
      discover: vi.fn(),
      identify: vi.fn(),
      print: vi.fn(async (_id: string, job: NiimbotJob) => ({
        state: 'completed' as const,
        completed: job.pages.length * job.copies,
      })),
      cancel: vi.fn(),
    } satisfies NiimbotOutput;
    const api = {
      address: vi.fn(async () => 'https://labels.example.org'),
      preview: vi.fn(),
      create: vi.fn(),
      replace: vi.fn(),
      registerTag: vi.fn(),
      confirm: vi.fn(),
    } satisfies PrintApi;
    const source = {
      kind: 'blank',
      locationId: '4f12b285-9dcf-4e3c-b6b4-5e545278f26a',
      blankCount: 41,
    } as const;
    const batch: LabelBatch | undefined =
      kind === 'server'
        ? {
            id: crypto.randomUUID(),
            locationId: source.locationId,
            kind: 'blank',
            stock: profile.stock,
            createdAt: new Date().toISOString(),
            startCell: 1,
            printedConfirmedAt: null,
            dismissedAt: null,
            labels: Array.from({ length: 41 }, (_, index) => {
              const alias = `TMP-A09Z-${String(index + 1).padStart(4, '0')}`;
              return {
                code: alias,
                alias,
                kind: 'blank',
                url: `https://labels.example.org/l/${alias}`,
              };
            }),
          }
        : undefined;
    render(
      <I18nProvider i18n={i18n}>
        <ConfirmProvider>
          <ThermalStudio
            owner={owner}
            source={source}
            api={api}
            bluetooth={bluetooth}
            batch={batch}
          />
        </ConfirmProvider>
      </I18nProvider>,
    );
    const user = userEvent.setup();
    const prepare = screen.getByRole('button', { name: 'Prepare labels' });
    await waitFor(() => expect(prepare).toBeEnabled());
    await user.click(prepare);
    const first = await screen.findByRole('spinbutton', { name: 'First page' });
    const last = screen.getByRole('spinbutton', { name: 'Last page' });
    const send = await screen.findByRole('button', { name: 'Print on B1 Pro' });
    expect(first).toHaveValue(1);
    expect(last).toHaveValue(40);
    await user.click(send);
    await screen.findByText('The printer reports completion.');
    const [partial] = await printStore.jobs
      .where('[owner+locationId]')
      .equals([owner, source.locationId])
      .toArray();
    expect(partial?.confirmedAt).toBeUndefined();
    expect(api.confirm).not.toHaveBeenCalled();
    await user.clear(first);
    await user.type(first, '41');
    await user.clear(last);
    await user.type(last, '41');
    await waitFor(() => expect(send).toBeEnabled());
    await user.click(send);
    await waitFor(async () => {
      if (batch) {
        expect(api.confirm).toHaveBeenCalledExactlyOnceWith(batch.id);
        expect(
          (await printStore.receipts.get([owner, `batch:${batch.id}`]))?.completedAt,
        ).toBeTruthy();
      } else {
        const [job] = await printStore.jobs
          .where('[owner+locationId]')
          .equals([owner, source.locationId])
          .toArray();
        expect(job?.prints.filter((attempt) => attempt.state === 'printer-completed')).toHaveLength(
          2,
        );
        expect(job?.confirmedAt).toBeTruthy();
      }
    });
    expect(bluetooth.print.mock.calls.map(([, job]) => job.pages.length)).toEqual([40, 1]);
    expect(screen.queryByRole('button', { name: 'Confirm printed' })).not.toBeInTheDocument();
  },
  25_000,
);
