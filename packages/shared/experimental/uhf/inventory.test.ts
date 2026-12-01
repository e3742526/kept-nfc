import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { UhfAssociations } from './associations.ts';
import { decodeSgtin } from './epc.ts';
import { normalizeUhfBits } from './identity.ts';
import { UhfObservationWindow } from './observations.ts';
import { openUhfSimulator, type SimulatedTag } from './simulator.ts';

const epc = normalizeUhfBits('0000ab12');
const otherEpc = normalizeUhfBits('0000ff00');
const tid = (raw: string) => ({ ...normalizeUhfBits(raw), serialized: true });
const firstTag = { epc, tid: tid('e2000001') };
const secondTag = { epc, tid: tid('e2000002') };
const fixtureTarget = { kind: 'thing', id: 'fixture-drill', locationId: 'fixture-garage' } as const;
const sighting = (identity: SimulatedTag, at = 1000, readerId = 'reader-1', antenna = 1) => ({
  identity,
  readerId,
  antenna,
  at,
  rssiDbm: -47,
});

function observed() {
  return new UhfObservationWindow({ recentMs: 100, retentionMs: 1000, maxSightings: 500 });
}

function encode198(serial: string): string {
  // Partition 5 with company prefix 0614141 and indicator/item reference 812345.
  const binary = `00110110011101${(614141).toString(2).padStart(24, '0')}${(812345).toString(2).padStart(20, '0')}${Array.from(
    serial,
    (c) => c.charCodeAt(0).toString(2).padStart(7, '0'),
  )
    .join('')
    .padEnd(140, '0')}`;
  return BigInt(`0b${binary}00`).toString(16).padStart(50, '0');
}

describe('experimental UHF identities', () => {
  it('preserves case provenance, leading zeroes and exact bit length', () => {
    expect(normalizeUhfBits('000a', 15)).toEqual({ raw: '000a', hex: '000A', bitLength: 15 });
    expect(() => normalizeUhfBits('A1', 7)).toThrow();
    expect(() => normalizeUhfBits('000a', 8)).toThrow();
    expect(() => normalizeUhfBits('oops')).toThrow();
    expect(() => normalizeUhfBits('0'.repeat(129))).toThrow();
  });

  it('decodes GS1 SGTIN-96 and SGTIN-198 without using them as registration keys', () => {
    expect(decodeSgtin(normalizeUhfBits('3066C4409047E140075BCD15'))).toEqual({
      scheme: 'sgtin-96',
      gtin14: '09506000134352',
      serial: '123456789',
      filter: 3,
    });
    expect(decodeSgtin(normalizeUhfBits(encode198('0032a/b'), 198))).toEqual({
      scheme: 'sgtin-198',
      gtin14: '80614141123458',
      serial: '0032a/b',
      filter: 3,
    });
    expect(decodeSgtin(normalizeUhfBits(encode198('Bad#Serial'), 198))).toBeNull();
    expect(decodeSgtin(normalizeUhfBits(encode198('a\0b'), 198))).toBeNull();
    expect(decodeSgtin(normalizeUhfBits('30FFFFFFFFFFFFFFFFFFFFFF'))).toBeNull();
    expect(decodeSgtin(epc)).toBeNull();
  });
});

describe('experimental UHF inventory', () => {
  it('keeps the checkout CLI off until explicitly invoked in simulation mode', () => {
    const cli = fileURLToPath(new URL('../../../../scripts/uhf-simulator.mjs', import.meta.url));
    const run = (...args: string[]) =>
      spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });
    expect(run()).toMatchObject({
      status: 1,
      stdout: '',
      stderr: expect.stringContaining('disabled'),
    });
    expect(run('--h3000')).toMatchObject({ status: 1, stdout: '' });
    const reply = run('--simulate');
    expect(reply.status, reply.stderr).toBe(0);
    expect(JSON.parse(reply.stdout)).toMatchObject({
      mode: 'experimental-simulation',
      reads: 20,
      tags: [
        { status: 'registered', target: fixtureTarget },
        { status: 'unregistered' },
        { status: 'ambiguous' },
        { status: 'ambiguous' },
      ],
    });
  });

  it('requires explicit opt-in and enforces reader and inventory lifecycle', async () => {
    const options = { readerId: 'reader-1', tags: [firstTag], seed: 17 };
    expect(() => openUhfSimulator(options)).toThrow(expect.objectContaining({ code: 'disabled' }));
    const reader = openUhfSimulator(options, true);
    const batches: unknown[] = [];
    expect(reader.status).toBe('disconnected');
    expect(() => reader.advance(1000)).toThrow();
    await reader.connect();
    const firstSession = await reader.startInventory((batch) => batches.push(batch));
    await expect(reader.startInventory(() => {})).rejects.toMatchObject({ code: 'busy' });
    reader.advance(1000);
    await reader.disconnect();
    expect(reader.status).toBe('disconnected');
    expect(() => reader.advance(1001)).toThrow();
    await reader.connect();
    const secondSession = await reader.startInventory((batch) => batches.push(batch));
    expect(secondSession).not.toBe(firstSession);
    reader.advance(1000);
    expect(batches[0]).toEqual(batches[1]);
    await reader.stopInventory();
    expect(reader.status).toBe('ready');
    expect(() => reader.advance(1002)).toThrow();
  });

  it('coalesces repeats with out-of-order timestamps and keeps reader and antenna attribution', () => {
    const window = observed();
    window.ingest(
      [sighting(firstTag), sighting(firstTag), sighting(firstTag, 1010, 'reader-2')],
      1010,
    );
    window.ingest(
      [{ ...sighting(firstTag, 990), rssiDbm: -80 }, sighting(firstTag, 1010, 'reader-1', 2)],
      1010,
    );
    expect(window.snapshot(1010, new Set(['reader-2']))).toMatchObject([
      {
        readerId: 'reader-1',
        antenna: 1,
        firstSeen: 990,
        lastSeen: 1000,
        rssiDbm: -47,
        presence: 'recent',
        epcAmbiguous: false,
      },
      { readerId: 'reader-2', antenna: 1, presence: 'offline', epcAmbiguous: false },
      { readerId: 'reader-1', antenna: 2, presence: 'recent', epcAmbiguous: false },
    ]);
    expect(window.snapshot(1150).map(({ presence }) => presence)).toEqual([
      'stale',
      'stale',
      'stale',
    ]);
    expect(window.snapshot(2011, new Set(['reader-2']))).toEqual([]);
  });

  it('associates fixture records explicitly and blocks EPC-only resolution for duplicate EPCs', () => {
    const window = observed();
    const associations = new UhfAssociations();
    window.ingest(
      [
        sighting(firstTag),
        sighting({ epc: otherEpc, tid: { ...tid('E2000003'), serialized: false } }),
      ],
      1000,
    );
    const [first, unknown] = window.snapshot(1000);
    expect(first).toBeDefined();
    expect(unknown).toBeDefined();
    if (!first || !unknown) throw new Error('Missing fixture sightings');
    expect(associations.resolve(first)).toEqual({ status: 'unregistered' });
    associations.register(first, 'epc', fixtureTarget);
    expect(associations.resolve(first)).toEqual({ status: 'registered', target: fixtureTarget });
    expect(associations.resolve(unknown)).toEqual({ status: 'unregistered' });
    expect(() => associations.register(first, 'epc', { ...fixtureTarget, id: 'other' })).toThrow();
    expect(() => associations.register(unknown, 'serialized-tid', fixtureTarget)).toThrow();
    const shelf = {
      kind: 'place',
      id: 'fixture-shelf',
      locationId: fixtureTarget.locationId,
    } as const;
    associations.register(unknown, 'epc', shelf);
    expect(associations.resolve(unknown)).toEqual({ status: 'registered', target: shelf });

    window.ingest([sighting(secondTag, 1010), sighting({ epc }, 1010)], 1010);
    const duplicateRows = window.snapshot(1010).filter(({ epcAmbiguous }) => epcAmbiguous);
    expect(duplicateRows).toHaveLength(3);
    for (const row of duplicateRows) {
      expect(associations.resolve(row)).toEqual({ status: 'ambiguous' });
      expect(() => associations.register(row, 'epc', fixtureTarget)).toThrow();
    }
    const identified = duplicateRows.find(({ identity }) => identity.tid?.hex === 'E2000001');
    if (!identified) throw new Error('Missing TID fixture');
    associations.register(identified, 'serialized-tid', fixtureTarget);
    expect(associations.resolve(identified)).toEqual({
      status: 'registered',
      target: fixtureTarget,
    });
  });

  it('fails closed for EPC associations after dropping an observation at capacity', () => {
    const window = new UhfObservationWindow({ maxSightings: 1, retentionMs: 1000, recentMs: 100 });
    const associations = new UhfAssociations();
    expect(
      window.ingest(
        [sighting(firstTag), sighting({ epc: otherEpc }), sighting(firstTag, 900)],
        1000,
      ),
    ).toEqual({ droppedAtCapacity: 1, ignored: 0 });
    const [first] = window.snapshot(1000);
    if (!first) throw new Error('Missing fixture sighting');
    expect(first).toMatchObject({ firstSeen: 900, epcAmbiguous: true });
    expect(() => associations.register(first, 'epc', fixtureTarget)).toThrow();
    expect(
      window.ingest([sighting(firstTag, 2100), sighting(firstTag), sighting(firstTag, 2101)], 2100),
    ).toEqual({ droppedAtCapacity: 0, ignored: 2 });
    expect(window.snapshot(2100)).toMatchObject([{ epcAmbiguous: false }]);
  });

  it('retains collision evidence after sightings expire and fails closed if that evidence fills up', () => {
    const window = new UhfObservationWindow({ maxSightings: 2, retentionMs: 1000, recentMs: 100 });
    const associations = new UhfAssociations();
    window.ingest([sighting(firstTag)], 1000);
    const [first] = window.snapshot(1000);
    if (!first) throw new Error('Missing fixture sighting');
    associations.register(first, 'epc', fixtureTarget);

    // No snapshot is read while the two tags overlap. The surviving tag still cannot claim A's EPC.
    window.ingest([sighting(secondTag, 1010)], 1010);
    window.ingest([sighting(secondTag, 2100)], 2100);
    const [second] = window.snapshot(2100);
    if (!second) throw new Error('Missing fixture sighting');
    expect(associations.resolve(second)).toEqual({ status: 'ambiguous' });

    window.ingest([sighting({ epc: otherEpc, tid: tid('E2000003') }, 3200)], 3200);
    window.ingest(
      [sighting({ epc: normalizeUhfBits('00000003'), tid: tid('E2000004') }, 4300)],
      4300,
    );
    expect(window.snapshot(4300)).toMatchObject([{ epcAmbiguous: true }]);
    window.ingest([sighting({ epc: otherEpc }, 5400)], 5400);
    expect(window.snapshot(5400)).toMatchObject([{ epcAmbiguous: true }]);
  });

  it.each([100, 600, 1000])(
    'processes %i synthetic observations per simulated second',
    async (rate) => {
      const tags = Array.from({ length: 101 }, (_, index) => ({
        epc: normalizeUhfBits(index.toString(16).padStart(8, '0')),
        firstFrame: index === 0 ? 1 : 0,
        endFrame: index === 1 ? 1 : undefined,
      }));
      const reader = openUhfSimulator({ readerId: 'load', tags, seed: 19 }, true);
      const window = observed();
      let reads = 0;
      await reader.connect();
      await reader.startInventory((batch) => {
        reads += batch.length;
        const at = batch[0]?.at;
        if (at !== undefined) window.ingest(batch, at);
      });
      for (let second = 0; second < 5; second++) reader.advance(1000 * second, rate / 100);
      expect(reads).toBe(rate * 5);
      expect(window.snapshot(4000)).toHaveLength(100);
      expect(window.snapshot(4000).every(({ presence }) => presence === 'recent')).toBe(true);
      await reader.disconnect();
    },
  );
});
