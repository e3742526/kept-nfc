import { KEPT_VERSION, newId, type QueueItem, type SyncOpsRequest } from '@kept/shared';
import { describe, expect, it, vi } from 'vitest';
import { capturePaths } from '@/api/capture/paths';
import { ApiError } from '@/api/client';
import { memorySyncQueue } from '@/test/memory-sync-queue';
import { capacitorAdapters, type PlatformAdapters } from './adapters';
import type { Connection } from './bridge';
import { isCompatibilityFailure } from './outbox';
import { NativeSyncQueue, sendNativeQueue } from './sync-queue';

const connection: Connection = {
  id: 'https://kept.example.com|user-1|epoch-1',
  origin: 'https://kept.example.com',
  account: 'user-1',
  epoch: 'epoch-1',
};

function item(key: string, name = 'Drill'): QueueItem {
  const id = newId();
  return {
    clientVersion: KEPT_VERSION,
    payloadVersion: 1,
    clientId: id,
    idempotencyKey: key,
    op: 'tag_things',
    takenAt: '2026-11-27T12:00:00.000Z',
    locationId: newId(),
    payload: { thingIds: [id], add: [newId()], name },
  };
}

function setup(send: (body: SyncOpsRequest) => unknown) {
  const memory = memorySyncQueue();
  const request = vi.fn(async (_conn: Connection, path: string, options?: { body?: unknown }) => {
    if (path !== capturePaths.syncOps) throw new Error(`unexpected ${path}`);
    return send(options?.body as SyncOpsRequest);
  });
  const adapters: PlatformAdapters = {
    ...capacitorAdapters,
    transport: { ...capacitorAdapters.transport, request: request as never },
    outbox: { ...capacitorAdapters.outbox, syncQueue: memory.queue },
  };
  const queue = new NativeSyncQueue(connection, adapters);
  const run = () => sendNativeQueue(queue, connection, adapters, isCompatibilityFailure);
  return { queue, request, run, memory, adapters };
}

const applied = (body: SyncOpsRequest) => ({
  results: body.ops.map((op) => ({
    clientId: op.clientId,
    idempotencyKey: op.idempotencyKey,
    outcome: 'applied',
  })),
});

describe('the iPhone sync queue', () => {
  it('shrinks a refused request, retains an oversized op, and replays a lost reply unchanged', async () => {
    let loseReply = true;
    const { queue, request, run } = setup((body) => {
      if (body.ops.length > 1 || body.ops[0]?.idempotencyKey === 'too-large') {
        throw new ApiError(413, 'payload_too_large', 'Request too large');
      }
      if (loseReply) {
        loseReply = false;
        throw new ApiError(0, 'offline', 'No connection');
      }
      return applied(body);
    });
    const first = item('first');
    const big = item('too-large');
    const last = item('last');
    const capture = newId();
    await queue.enqueue(capture, [first, big, last]);
    await expect(run()).rejects.toMatchObject({ status: 0 });
    const attemptedBody = request.mock.calls.at(-1)?.[2]?.body;
    expect((await queue.entries())[0]).toMatchObject({ ...first, state: 'sent' });
    await expect(run()).resolves.toBeNull();
    expect(request.mock.calls.map((call) => call[2]?.body)).toContainEqual(attemptedBody);
    expect(await queue.entries()).toMatchObject([
      { ...first, state: 'applied' },
      { ...big, state: 'dropped', result: { reason: 'local_request_too_large' } },
      { ...last, state: 'applied' },
    ]);
    await queue.retryLocalRefusals(capture);
    expect((await queue.entries())[1]).toMatchObject({ ...big, state: 'pending' });
  });

  it('keeps the first item queued under a key, whatever a replay builds', async () => {
    const { queue } = setup(applied);
    const capture = newId();
    const first = item('tags:one', 'Drill');
    await queue.enqueue(capture, [first]);
    const [again] = await queue.enqueue(capture, [{ ...item('tags:one', 'Changed') }]);
    expect(again).toMatchObject({ ...first, state: 'pending' });
  });

  it('sends in queue order and never sends an answered op again', async () => {
    const { queue, request, run } = setup(applied);
    await queue.enqueue(newId(), [item('k-one-1'), item('k-two-2')]);
    await queue.enqueue(newId(), [item('k-three')]);
    expect(await run()).toBeNull();
    expect(request).toHaveBeenCalledTimes(1);
    const body = request.mock.calls[0]?.[2]?.body as SyncOpsRequest;
    expect(body.ops.map((op) => op.idempotencyKey)).toEqual(['k-one-1', 'k-two-2', 'k-three']);
    expect((await queue.entries()).map((e) => e.state)).toEqual(['applied', 'applied', 'applied']);
    expect(await run()).toBeNull();
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('lists a native backlog once and marks each of its selected rows once', async () => {
    const { queue, request, memory, adapters } = setup(applied);
    const items = Array.from({ length: 1_000 }, (_, i) => item(`backlog:${i}`));
    await queue.enqueue(newId(), items);
    const list = vi.spyOn(memory.queue, 'list');
    const markSent = vi.spyOn(memory.queue, 'markSent');
    const sender = new NativeSyncQueue(connection, adapters);
    await expect(
      sendNativeQueue(sender, connection, adapters, isCompatibilityFailure),
    ).resolves.toBeNull();
    expect(list).toHaveBeenCalledOnce();
    expect(request).toHaveBeenCalledTimes(20);
    expect(
      request.mock.calls.flatMap(([, , options]) => {
        const body = options?.body as SyncOpsRequest | undefined;
        return body?.ops.map((op) => op.idempotencyKey) ?? [];
      }),
    ).toEqual(items.map((op) => op.idempotencyKey));
    expect(memory.rowsOf(connection.id).filter((row) => row.state === 'applied')).toHaveLength(
      1_000,
    );
    expect(markSent.mock.calls.flatMap(([, seqs]) => seqs)).toHaveLength(1_000);
    expect(new Set(markSent.mock.calls.flatMap(([, seqs]) => seqs)).size).toBe(1_000);
  });

  it('sends the surviving native selection without re-reading the whole queue', async () => {
    const { queue, memory, adapters, request } = setup(applied);
    const capture = newId();
    const [removed, remaining] = await queue.enqueue(capture, [item('removed'), item('remaining')]);
    if (!removed || !remaining) throw new Error('Expected two queued rows');
    const list = vi.spyOn(memory.queue, 'list');
    memory.queue.markSent = vi.fn(async (conn, seqs) => {
      await memory.queue.unqueue(conn, [removed.idempotencyKey]);
      await memory.queue.setState(conn, seqs, 'sent');
      return memory.rowsOf(conn.id).filter((row) => seqs.includes(row.seq) && row.state === 'sent');
    });
    const nativeQueue = new NativeSyncQueue(connection, adapters);
    await expect(
      sendNativeQueue(nativeQueue, connection, adapters, isCompatibilityFailure),
    ).resolves.toBeNull();
    expect(memory.queue.markSent).toHaveBeenCalledWith(connection, [removed.seq, remaining.seq]);
    expect(list).toHaveBeenCalledOnce();
    expect(request.mock.calls[0]?.[2]?.body).toMatchObject({
      ops: [{ idempotencyKey: remaining.idempotencyKey }],
    });
  });

  it('resends a sent op unchanged when no answer came, and it stays sent meanwhile', async () => {
    let online = false;
    const { queue, request, run } = setup((body) => {
      if (!online) throw new ApiError(0, 'offline', 'No connection');
      return applied(body);
    });
    const capture = newId();
    await queue.enqueue(capture, [item('lost-answer')]);
    await expect(run()).rejects.toMatchObject({ status: 0 });
    expect((await queue.entries())[0]?.state).toBe('sent');
    // A sent op may have been applied: it can't be taken back or released for a retarget.
    expect(await queue.unqueue(['lost-answer'])).toEqual([]);
    expect(await queue.release(capture)).toBe(false);
    online = true;
    expect(await run()).toBeNull();
    const [lost, resent] = request.mock.calls.map(
      ([, , options]) => (options?.body as SyncOpsRequest | undefined)?.ops[0],
    );
    expect(resent).toEqual(lost);
  });

  it('blocks and keeps the queue on an outdated refusal, then sends it on a later run', async () => {
    let refuse = true;
    const { queue, run } = setup((body) => {
      if (refuse) throw new ApiError(409, 'client_outdated', 'Update the app');
      return applied(body);
    });
    await queue.enqueue(newId(), [item('held-op-1')]);
    expect(await run()).toBe('client_outdated');
    expect((await queue.entries())[0]?.state).toBe('blocked');
    refuse = false;
    // Still blocked until a new run unblocks it.
    expect(await run()).toBe('client_outdated');
    await queue.unblock();
    expect(await run()).toBeNull();
    expect((await queue.entries())[0]?.state).toBe('applied');
  });

  it('holds, never drops, an op an older server rejects for its newer shape', async () => {
    const { queue, run } = setup(() => {
      throw new ApiError(400, 'validation', 'Unrecognized key: "reviewSuggestions"');
    });
    await queue.enqueue(newId(), [item('newer-shape')]);
    expect(await run()).toBe('server_outdated');
    expect((await queue.entries())[0]).toMatchObject({ state: 'blocked' });
  });

  it('drops only the op the server cannot parse, and sends the rest', async () => {
    let bad = true;
    const { queue, run } = setup((body) => {
      if (bad && body.ops.some((op) => op.idempotencyKey === 'broken-op'))
        throw new ApiError(400, 'validation', 'Bad op', { hint: 'Check body.ops.0.' });
      return applied(body);
    });
    const capture = newId();
    await queue.enqueue(capture, [item('good-op-1'), item('broken-op'), item('good-op-2')]);
    expect(await run()).toBeNull();
    const states = Object.fromEntries((await queue.entries()).map((e) => [e.idempotencyKey, e]));
    expect(states['good-op-1']?.state).toBe('applied');
    expect(states['broken-op']).toMatchObject({
      state: 'dropped',
      result: { outcome: 'dropped', reason: 'local_invalid_request' },
    });
    expect(states['good-op-2']?.state).toBe('applied');
    bad = false;
    await queue.retryLocalRefusals(capture);
    expect((await queue.entries()).map(({ state }) => state)).toEqual([
      'applied',
      'pending',
      'applied',
    ]);
    await expect(run()).resolves.toBeNull();
    expect((await queue.entries()).every(({ state }) => state === 'applied')).toBe(true);
  });

  it('puts unanswered ops back after a partial answer and sends them again', async () => {
    let partial = true;
    const { queue, run } = setup((body) => {
      if (partial) {
        partial = false;
        return { results: applied(body).results.slice(0, 1) };
      }
      return applied(body);
    });
    await queue.enqueue(newId(), [item('part-one'), item('part-two')]);
    await expect(run()).rejects.toMatchObject({ status: 500 });
    expect((await queue.entries()).map((e) => e.state)).toEqual(['applied', 'pending']);
    expect(await run()).toBeNull();
    expect((await queue.entries()).map((e) => e.state)).toEqual(['applied', 'applied']);
  });

  it('drops a child whose parent was dropped on this phone without sending it', async () => {
    const { queue, request, run } = setup((body) => ({
      results: body.ops.map((op) => ({
        clientId: op.clientId,
        idempotencyKey: op.idempotencyKey,
        outcome: 'dropped',
        reason: 'target_trashed',
      })),
    }));
    await queue.enqueue(newId(), [item('parent-op')]);
    expect(await run()).toBeNull();
    await queue.enqueue(newId(), [{ ...item('child-op'), dependsOn: ['parent-op'] }]);
    expect(await run()).toBeNull();
    expect(request).toHaveBeenCalledTimes(1);
    expect((await queue.entries())[1]).toMatchObject({
      state: 'dropped',
      result: { reason: 'parent_dropped' },
    });
  });
});
