// Experimental diagnostics for a checkout. Requires explicit opt-in and uses synthetic tags only.
if (process.argv.length !== 3 || process.argv[2] !== '--simulate') {
  console.error(
    'Experimental UHF simulator is disabled. Run node scripts/uhf-simulator.mjs --simulate.',
  );
  process.exitCode = 1;
} else {
  const { UhfAssociations } = await import('../packages/shared/experimental/uhf/associations.ts');
  const { normalizeUhfBits } = await import('../packages/shared/experimental/uhf/identity.ts');
  const { UhfObservationWindow } = await import(
    '../packages/shared/experimental/uhf/observations.ts'
  );
  const { openUhfSimulator } = await import('../packages/shared/experimental/uhf/simulator.ts');
  const reader = openUhfSimulator(
    {
      readerId: 'simulated-reader',
      seed: 17,
      tags: [
        { epc: normalizeUhfBits('00000001') },
        { epc: normalizeUhfBits('00000002') },
        {
          epc: normalizeUhfBits('00000003'),
          tid: { ...normalizeUhfBits('E2000001'), serialized: true },
        },
        {
          epc: normalizeUhfBits('00000003'),
          tid: { ...normalizeUhfBits('E2000002'), serialized: true },
        },
      ],
    },
    true,
  );
  const window = new UhfObservationWindow({ recentMs: 1000, retentionMs: 5000, maxSightings: 100 });
  const associations = new UhfAssociations();
  const at = 1000;
  let reads = 0;
  await reader.connect();
  const session = await reader.startInventory((batch) => {
    reads += batch.length;
    window.ingest(batch, at);
  });
  reader.advance(at, 5);
  const sightings = window.snapshot(at);
  const drill = sightings.find(({ identity }) => identity.epc.hex === '00000001');
  if (!drill) throw new Error('Missing demo tag.');
  associations.register(drill, 'epc', {
    kind: 'thing',
    id: 'fixture-drill',
    locationId: 'fixture-garage',
  });
  console.log(
    JSON.stringify(
      {
        mode: 'experimental-simulation',
        reader: reader.id,
        status: reader.status,
        capabilities: reader.capabilities,
        session,
        reads,
        tags: sightings.map((row) => ({
          epc: row.identity.epc.hex,
          tid: row.identity.tid?.hex,
          ...associations.resolve(row),
        })),
      },
      null,
      2,
    ),
  );
  await reader.disconnect();
}
