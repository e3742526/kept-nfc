import { expect, it, vi } from 'vitest';
import type { NiimbotProgress } from '@/components/labels/thermal/niimbot';
import { capacitorAdapters } from './adapters';
import { type Connection, native } from './bridge';

vi.mock('./bridge', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./bridge')>()),
  native: {
    outbox: vi.fn(),
    photoServerAI: vi.fn(),
    cancelAIRequest: vi.fn(),
    assistantPhotoTurn: vi.fn(),
    uploadVisualQuery: vi.fn(),
    addListener: vi.fn(),
    discoverNiimbot: vi.fn(),
    identifyNiimbot: vi.fn(),
    cancelNiimbot: vi.fn(),
    printNiimbot: vi.fn(),
  },
}));

const connection: Connection = {
  id: 'test-session',
  origin: 'https://kept.example.com',
  account: 'ibrahim',
  epoch: 'test',
};
const photo = { assetId: 'picked-photo', name: 'photo.jpg', size: 10, type: 'image/jpeg' };

it('requests the inventory projection only for refresh reads', async () => {
  const projected = '{"details":{}}';
  const full = '{"things":[],"details":{}}';
  vi.mocked(native.outbox)
    .mockResolvedValueOnce({ data: projected })
    .mockResolvedValueOnce({ data: full });
  await expect(capacitorAdapters.outbox.cached(connection, 'inventoryRefresh')).resolves.toBe(
    projected,
  );
  await expect(capacitorAdapters.outbox.cached(connection)).resolves.toBe(full);
  expect(native.outbox).toHaveBeenNthCalledWith(1, {
    context: connection.id,
    action: 'cached',
    projection: 'inventoryRefresh',
  });
  expect(native.outbox).toHaveBeenNthCalledWith(2, { context: connection.id, action: 'cached' });
});

it('reads pending state and marks outgoing rows through one bridge call each', async () => {
  const status = {
    pending: [],
    stats: { pendingCount: 0, pendingBytes: 0, cacheBytes: 42 },
    completions: { 'capture-1': 'synced' },
    held: [],
  };
  const row = { seq: 2, capture: 'capture-2', idempotencyKey: 'key', state: 'sent', item: '{}' };
  vi.mocked(native.outbox).mockClear();
  vi.mocked(native.outbox)
    .mockResolvedValueOnce({ data: JSON.stringify(status) })
    .mockResolvedValueOnce({ rows: [row] })
    .mockResolvedValueOnce({});
  await expect(capacitorAdapters.outbox.status?.(connection)).resolves.toEqual(status);
  await expect(capacitorAdapters.outbox.syncQueue.markSent?.(connection, [2])).resolves.toEqual([
    row,
  ]);
  await capacitorAdapters.outbox.syncQueue.unblock?.(connection);
  expect(vi.mocked(native.outbox).mock.calls).toEqual([
    [{ context: connection.id, action: 'status' }],
    [{ context: connection.id, action: 'queueMarkSent', seqs: '[2]' }],
    [{ context: connection.id, action: 'queueUnblock' }],
  ]);
});

it('parses the body of native photo details and propagates HTTP errors', async () => {
  const details = { name: { value: 'Winter Box', confidence: 0.9 } };
  vi.mocked(native.photoServerAI)
    .mockResolvedValueOnce({ status: 200, body: JSON.stringify(details) })
    .mockResolvedValueOnce({ status: 403, body: '' });
  const input = { attachmentIds: [], photo };
  await expect(
    capacitorAdapters.captureAI?.photoDetails?.(connection, 'thing', input),
  ).resolves.toEqual(details);
  await expect(
    capacitorAdapters.captureAI?.photoDetails?.(connection, 'thing', input),
  ).rejects.toMatchObject({ status: 403 });
});

it('discovers nearby printers through the scoped native scan', async () => {
  const devices = [{ id: 'printer-id', name: 'B1-5678' }];
  vi.mocked(native.discoverNiimbot).mockResolvedValue({ devices });
  await expect(capacitorAdapters.niimbot?.(connection).discover(false)).resolves.toEqual(devices);
  expect(native.discoverNiimbot).toHaveBeenCalledExactlyOnceWith({
    context: connection.id,
    showOtherDevices: false,
  });
});

it('connects and reads the hardware identity through the native bridge', async () => {
  const identity = { modelId: 4097, dpi: 300, protocolGeneration: 5 };
  vi.mocked(native.identifyNiimbot).mockResolvedValue(identity);
  await expect(capacitorAdapters.niimbot?.(connection).identify('printer-id')).resolves.toEqual(
    identity,
  );
  expect(native.identifyNiimbot).toHaveBeenCalledExactlyOnceWith({
    context: connection.id,
    deviceId: 'printer-id',
  });
});

it('cancels a print before dispatch when its progress listener is still being installed', async () => {
  const output = capacitorAdapters.niimbot?.(connection);
  const listener = Promise.withResolvers<Awaited<ReturnType<typeof native.addListener>>>();
  const remove = vi.fn(async () => {});
  vi.mocked(native.addListener).mockReturnValueOnce(listener.promise);
  await expect(output).toBeDefined();
  const result = output?.print(
    'printer',
    { width: 10, height: 10, pages: [], copies: 1, density: 3 },
    vi.fn(),
  );
  await output?.cancel();
  listener.resolve({ remove });
  await expect(result).resolves.toEqual({ state: 'cancelled', completed: 0 });
  expect(native.printNiimbot).not.toHaveBeenCalled();
  expect(remove).toHaveBeenCalledOnce();
});

it('submits dot pages to the BLE bridge and reports progress from that job', async () => {
  const job = {
    width: 567,
    height: 236,
    pages: [{ ink: [1, 2, 3, 4], text: [] }],
    copies: 2,
    density: 3,
  };
  const progress = vi.fn();
  const remove = vi.fn(async () => {});
  let notify: ((event: NiimbotProgress & { jobId?: string }) => void) | undefined;
  vi.mocked(native.addListener).mockImplementationOnce(async (_event, listener) => {
    notify = listener;
    return { remove };
  });
  vi.mocked(native.printNiimbot).mockImplementationOnce(async ({ jobId }) => {
    notify?.({ jobId: 'other-job', completed: 1, total: 2 });
    notify?.({ jobId, completed: 2, total: 2 });
    return { state: 'completed', completed: 2 };
  });
  await expect(
    capacitorAdapters.niimbot?.(connection).print('printer-id', job, progress),
  ).resolves.toEqual({
    state: 'completed',
    completed: 2,
  });
  expect(native.printNiimbot).toHaveBeenCalledWith({
    ...job,
    context: connection.id,
    deviceId: 'printer-id',
    jobId: expect.any(String),
  });
  expect(progress).toHaveBeenCalledExactlyOnceWith({ completed: 2, total: 2 });
  expect(remove).toHaveBeenCalledOnce();
});

it('sends an assistant asset reference and keeps the existing turn replay key', async () => {
  const body = { text: 'What is this?', locale: 'en', model: 'vision-model' };
  const input = { threadId: 'thread', assetId: photo.assetId, body, idempotencyKey: 'turn-key' };
  vi.mocked(native.assistantPhotoTurn)
    .mockResolvedValueOnce({ status: 502, body: '' })
    .mockResolvedValueOnce({ status: 202, body: '{"turnId":"accepted"}' });
  const turns = capacitorAdapters.transport.assistantPhotoTurn;
  await expect(turns?.(connection, input)).rejects.toMatchObject({ status: 502 });
  await expect(turns?.(connection, input)).resolves.toEqual({ turnId: 'accepted' });
  for (const [payload] of vi.mocked(native.assistantPhotoTurn).mock.calls) {
    expect(payload).toEqual({
      requestId: expect.any(String),
      context: connection.id,
      threadId: input.threadId,
      assetId: photo.assetId,
      idempotencyKey: input.idempotencyKey,
      body: JSON.stringify(body),
    });
  }
  const [first, retry] = vi.mocked(native.assistantPhotoTurn).mock.calls;
  expect(first?.[0].requestId).not.toBe(retry?.[0].requestId);
});

it('cancels only the matching native AI work and discards late responses', async () => {
  const abort = new AbortController();
  const reply = Promise.withResolvers<{ status: number; body: string }>();
  vi.mocked(native.cancelAIRequest).mockResolvedValue(undefined);
  vi.mocked(native.photoServerAI).mockReturnValueOnce(reply.promise);
  const pending = capacitorAdapters.captureAI?.serverProposals?.(
    connection,
    'home',
    photo,
    abort.signal,
  );
  const call = vi.mocked(native.photoServerAI).mock.lastCall?.[0];
  expect(call).toMatchObject({ context: connection.id, requestId: expect.any(String) });
  abort.abort();
  expect(native.cancelAIRequest).toHaveBeenCalledExactlyOnceWith({
    context: connection.id,
    requestId: call?.requestId,
  });
  reply.resolve({ status: 200, body: '{"items":[]}' });
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
});

it('cancels a legacy visual-search photo while reading it, before native upload', async () => {
  const readerAbort = vi.spyOn(FileReader.prototype, 'abort');
  try {
    const abort = new AbortController();
    const pending = capacitorAdapters.visualSearch?.upload(
      connection,
      new File(['fixture'], 'photo.jpg', { type: 'image/jpeg' }),
      undefined,
      abort.signal,
    );
    abort.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(readerAbort).toHaveBeenCalledOnce();
    expect(native.uploadVisualQuery).not.toHaveBeenCalled();
  } finally {
    readerAbort.mockRestore();
  }
});
