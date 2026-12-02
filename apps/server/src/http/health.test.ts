import { setTimeout } from 'node:timers/promises';
import Fastify from 'fastify';
import { expect, it, vi } from 'vitest';
import type { Pools } from '../db/pools.js';
import { healthRoutes } from './health.js';

it('requires the auth database and, when configured, a recently polling worker', async () => {
  const app = Fastify();
  const query = vi.fn(async () => {});
  const authQuery = vi.fn(async () => {});
  const release = vi.fn();
  const authRelease = vi.fn();
  const connect = vi.fn(async () => ({ query, release }));
  const authConnect = vi.fn(async () => ({ query: authQuery, release: authRelease }));
  const workerReady = vi.fn(() => true);
  await app.register(healthRoutes, {
    pools: {
      app: { query, connect },
      system: { query, connect },
      auth: { query: authQuery, connect: authConnect },
    } as unknown as Pools,
    workerReady,
    build: { version: 'test', revision: null },
    sourceUrl: null,
  });
  try {
    expect((await app.inject('/readyz')).statusCode).toBe(200);
    authQuery.mockRejectedValueOnce(new Error('unavailable'));
    const authDown = await app.inject('/readyz');
    expect(authDown.statusCode).toBe(503);
    expect(authDown.json()).toMatchObject({ auth: false, worker: true });
    workerReady.mockReturnValue(false);
    const workerDown = await app.inject('/readyz');
    expect(workerDown.statusCode).toBe(503);
    expect(workerDown.json()).toMatchObject({ auth: true, worker: false });
    expect((await app.inject('/healthz')).statusCode).toBe(200);

    authQuery.mockReturnValueOnce(new Promise<void>(() => {}));
    const priorCalls = authQuery.mock.calls.length;
    const [first, second] = await Promise.all([app.inject('/readyz'), app.inject('/readyz')]);
    expect(first.json()).toMatchObject({ ok: false, auth: false });
    expect(second.statusCode).toBe(503);
    expect(authQuery.mock.calls).toHaveLength(priorCalls + 1);
    expect(authRelease).toHaveBeenLastCalledWith(true);
    expect((await app.inject('/healthz')).statusCode).toBe(200);
    expect((await app.inject('/readyz')).statusCode).toBe(503);
    expect(authQuery.mock.calls).toHaveLength(priorCalls + 1);
    await setTimeout(300);
    workerReady.mockReturnValue(true);
    expect((await app.inject('/readyz')).statusCode).toBe(200);
  } finally {
    await app.close();
  }
});
