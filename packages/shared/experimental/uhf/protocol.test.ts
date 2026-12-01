import { afterEach, describe, expect, it, vi } from 'vitest';
import { H3000Reader } from './h3000.ts';
import { JsonRpcClient } from './json-rpc.ts';
import type { UhfReader } from './reader.ts';

function harness() {
  const sent: { frame: string; signal: AbortSignal }[] = [];
  const rpc = new JsonRpcClient(async (frame, signal) => {
    sent.push({ frame, signal });
  });
  const id = (index: number) => JSON.parse(sent[index]?.frame ?? '{}').id as string;
  const reply = (index: number, body: object) =>
    rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: id(index), ...body }));
  return { rpc, sent, id, reply };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('experimental JSON-RPC helper', () => {
  it('correlates out-of-order results and separates notifications', async () => {
    const { rpc, id, sent, reply } = harness();
    const first = rpc.request('fixture.first', [1]);
    const second = rpc.request('fixture.second');
    expect(JSON.parse(sent[0]?.frame ?? '{}')).toEqual({
      jsonrpc: '2.0',
      id: id(0),
      method: 'fixture.first',
      params: [1],
    });
    expect(id(0)).not.toBe(id(1));
    expect(rpc.receive('{"jsonrpc":"2.0","method":"fixture.event","params":{"count":5}}')).toEqual({
      method: 'fixture.event',
      params: { count: 5 },
    });
    reply(1, { result: [2] });
    reply(0, { result: null });
    reply(0, { result: 'duplicate' });
    await expect(first).resolves.toBeNull();
    await expect(second).resolves.toEqual([2]);
  });

  it('ignores malformed or oversized messages and sanitizes remote errors', async () => {
    const { rpc, id, reply } = harness();
    const waiting = rpc.request('fixture.error');
    const error = expect(waiting).rejects.toMatchObject({
      code: 'remote-error',
      rpcCode: -32001,
      message: 'The JSON-RPC peer returned an error.',
    });
    expect(rpc.receive('not JSON')).toBeNull();
    expect(
      rpc.receive(
        JSON.stringify({ jsonrpc: '2.0', method: 'fixture.event', params: 'unstructured' }),
      ),
    ).toBeNull();
    expect(
      rpc.receive(JSON.stringify({ jsonrpc: '2.0', method: 'fixture.event', id: id(0) })),
    ).toBeNull();
    expect(rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: 'unknown', result: 0 }))).toBeNull();
    reply(0, { result: 'é'.repeat(33_000) });
    reply(0, { result: 0, error: { code: -1, message: 'Mixed' } });
    reply(0, { error: { code: -1.5, message: 'Invalid' } });
    reply(0, { error: { code: -32001, message: 'Untrusted peer text', data: 'Sensitive data' } });
    await error;
  });

  it('cancels sends on timeout, caller cancellation and close, and ignores late responses', async () => {
    vi.useFakeTimers();
    const { rpc, sent, reply } = harness();
    const timedOut = expect(
      rpc.request('fixture.slow', undefined, { timeoutMs: 15 }),
    ).rejects.toMatchObject({ code: 'timeout' });
    await vi.advanceTimersByTimeAsync(15);
    await timedOut;
    expect(sent[0]?.signal.aborted).toBe(true);
    reply(0, { result: 'late' });

    const controller = new AbortController();
    const aborted = expect(
      rpc.request('fixture.abort', undefined, { signal: controller.signal }),
    ).rejects.toMatchObject({ code: 'aborted' });
    controller.abort();
    await aborted;
    await expect(
      rpc.request('fixture.preabort', undefined, { signal: controller.signal }),
    ).rejects.toMatchObject({ code: 'aborted' });
    expect(sent[1]?.signal.aborted).toBe(true);
    expect(sent).toHaveLength(2);
    reply(1, { result: 'also late' });

    const healthy = rpc.request('fixture.after-abort');
    reply(2, { result: 'ok' });
    await expect(healthy).resolves.toBe('ok');
    const closed = expect(rpc.request('fixture.closed')).rejects.toMatchObject({ code: 'closed' });
    rpc.close();
    await closed;
    expect(sent[3]?.signal.aborted).toBe(true);
    await expect(rpc.request('fixture.not-sent')).rejects.toMatchObject({ code: 'closed' });
  });

  it('bounds pending work and releases slots after transport failure', async () => {
    const { rpc, sent, reply } = harness();
    const waiting = Array.from({ length: 32 }, () => rpc.request('fixture.pending'));
    await expect(rpc.request('fixture.overflow')).rejects.toMatchObject({ code: 'busy' });
    expect(sent).toHaveLength(32);
    waiting.forEach((_, index) => {
      reply(index, { result: index });
    });
    await expect(Promise.all(waiting)).resolves.toHaveLength(32);
    const failure = new JsonRpcClient(() => {
      throw new Error('Transport detail');
    });
    await expect(failure.request('fixture.transport')).rejects.toMatchObject({
      code: 'transport-error',
    });
    await expect(failure.request('fixture.transport')).rejects.toMatchObject({
      code: 'transport-error',
    });
    await expect(failure.request('fixture.oversized', ['é'.repeat(33_000)])).rejects.toMatchObject({
      code: 'invalid-request',
    });
  });
});

it('keeps H3000 unavailable before any transport can be used', async () => {
  const reader: UhfReader = new H3000Reader('fixture-h3000');
  const sink = vi.fn();
  expect(reader.status).toBe('unavailable');
  expect(Object.values(reader.capabilities)).not.toContain(true);
  await expect(reader.connect()).rejects.toMatchObject({ code: 'unavailable' });
  await expect(reader.startInventory(sink)).rejects.toMatchObject({ code: 'unavailable' });
  await reader.stopInventory();
  await reader.disconnect();
  expect(reader.status).toBe('unavailable');
  expect(sink).not.toHaveBeenCalled();
  expect('write' in reader).toBe(false);
});
