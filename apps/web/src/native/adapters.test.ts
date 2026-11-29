import { expect, it, vi } from 'vitest';
import { capacitorAdapters } from './adapters';
import { type Connection, native } from './bridge';

vi.mock('./bridge', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./bridge')>()),
  native: {
    outbox: vi.fn(),
    photoServerAI: vi.fn(),
    addListener: vi.fn(),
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
