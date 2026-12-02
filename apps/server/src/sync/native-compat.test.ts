import { pathToFileURL } from 'node:url';
import {
  CreateThingPayload,
  NATIVE_ADD_ITEM_PAYLOAD_VERSION,
  NATIVE_CAPTURE_PAYLOAD_VERSION,
  NATIVE_CREATE_AREA_PAYLOAD_VERSION,
  NATIVE_DEVICE_SUGGESTIONS_PAYLOAD_VERSION,
  NATIVE_INVENTORY_PAYLOAD_VERSION,
  NATIVE_MISSING_ITEM_PAYLOAD_VERSION,
  NativeCaptureCapabilitiesSchema,
  newId,
  PAYLOAD_VERSION,
  type SyncOpsResponse,
} from '@kept/shared';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { TestApp } from '../../test/app.js';
import { type TestDb, testDb } from '../../test/db.js';
import {
  fixture,
  sha256,
  type TestFiles,
  testFiles,
  uniqueJpeg,
  upload,
} from '../../test/files.js';
import { connectNativeApple, nativeAppleKeys } from '../../test/native-apple.js';
import { freshIp, type Person, peopleApp, person } from '../../test/people.js';
import { CLIENT_VERSION, captureOp, op } from '../../test/sync-ops.js';
import { builtinType, createLocation, createThing, type Loc, own } from '../../test/things.js';

const capabilityUrl = '/api/v1/native/capture-capabilities';
const syncUrl = '/api/v1/sync/ops';

let db: TestDb;
let t: TestApp;
let files: TestFiles;
let owner: Person;
let home: Loc;

beforeAll(async () => {
  db = await testDb();
  await db.reset();
  files = await testFiles();
  t = await peopleApp(db, { files, nativeAppleKeys });
  owner = await person(t, db, 'native-owner');
  home = await createLocation(t, db, owner, 'household');
});

afterAll(async () => {
  await t?.app.close();
  await files?.cleanup();
});

async function nativeSession() {
  const { account, epoch, cookie } = await connectNativeApple(t, owner);
  return { cookie, 'x-kept-native-account': account, 'x-kept-native-epoch': epoch };
}

const placeRollbackBuild = process.env.KEPT_TEST_PLACE_ROLLBACK_SERVER;
it.skipIf(!placeRollbackBuild)(
  'preserves place descriptions through a real server rollback',
  async () => {
    if (!placeRollbackBuild) throw new Error('The pre-Places build is required for this check.');
    const headers = { ...(await nativeSession()), origin: t.publicUrl };
    const placeId = newId();
    const created = await t.app.inject({
      method: 'POST',
      url: `/api/v1/locations/${home.id}/places`,
      headers,
      payload: {
        id: placeId,
        name: 'Rollback garage',
        kindKey: 'room',
        description: 'Next to the door',
      },
    });
    expect(created.statusCode, created.body).toBe(201);
    const placeUrl = `/api/v1/places/${placeId}`;
    const shelfId = newId();
    const queued = op(
      'create_area',
      home.id,
      {
        id: shelfId,
        name: 'Queued shelf',
        kindKey: 'zone',
        parentId: placeId,
        description: 'Upper level',
      },
      { clientId: shelfId, payloadVersion: NATIVE_CREATE_AREA_PAYLOAD_VERSION },
    );
    const send = (app: FastifyInstance) =>
      app.inject({
        method: 'POST',
        url: syncUrl,
        headers,
        remoteAddress: freshIp(),
        payload: { clientVersion: CLIENT_VERSION, ops: [queued] },
      });

    const old = await loadPreviousServer(placeRollbackBuild);
    try {
      const capability = await old.inject({ url: capabilityUrl, headers });
      expect(capability.statusCode, capability.body).toBe(200);
      expect(capability.json()).not.toHaveProperty('placeDescriptions');
      expect(capability.json()).not.toHaveProperty('placeCreationPayloadVersion');
      const read = await old.inject({ url: placeUrl, headers });
      expect(read.statusCode, read.body).toBe(200);
      expect(read.json()).toMatchObject({ id: placeId, name: 'Rollback garage' });
      expect(read.json()).not.toHaveProperty('description');
      const renamed = await old.inject({
        method: 'PATCH',
        url: placeUrl,
        headers: { ...headers, 'if-match': String(read.json().rowVersion) },
        payload: { name: 'Rollback garage renamed' },
      });
      expect(renamed.statusCode, renamed.body).toBe(200);
      const refusal = await send(old);
      expect(refusal.statusCode, refusal.body).toBe(409);
      expect(refusal.json()).toMatchObject({ code: 'server_outdated' });
      expect(
        await own(db, 'SELECT outcome FROM public.sync_ops WHERE idempotency_key = $1', [
          queued.idempotencyKey,
        ]),
      ).toEqual([]);
    } finally {
      await old.close();
    }

    const current = await t.app.inject({ url: placeUrl, headers });
    expect(current.statusCode, current.body).toBe(200);
    expect(current.json()).toMatchObject({
      id: placeId,
      name: 'Rollback garage renamed',
      description: 'Next to the door',
    });
    const replay = await send(t.app);
    expect(replay.statusCode, replay.body).toBe(200);
    expect(replay.json().results).toMatchObject([{ outcome: 'applied', entity: { id: shelfId } }]);
    expect(
      await own(db, 'SELECT parent_id, description FROM public.places WHERE id = $1', [shelfId]),
    ).toEqual([{ parent_id: placeId, description: 'Upper level' }]);
  },
);

it('negotiates place creation and replays a described parent before its child or item', async () => {
  const headers = { ...(await nativeSession()), origin: t.publicUrl };
  const capability = await t.app.inject({ url: capabilityUrl, headers });
  expect(capability.statusCode, capability.body).toBe(200);
  expect(NativeCaptureCapabilitiesSchema.parse(capability.json()).placeCreationPayloadVersion).toBe(
    NATIVE_CREATE_AREA_PAYLOAD_VERSION,
  );
  const parentId = newId();
  const shelfId = newId();
  const parent = op(
    'create_area',
    home.id,
    {
      id: parentId,
      name: 'Offline garage',
      kindKey: 'room',
      parentId: null,
      description: ' Beside the house ',
    },
    { clientId: parentId, payloadVersion: NATIVE_CREATE_AREA_PAYLOAD_VERSION },
  );
  const child = op(
    'create_area',
    home.id,
    {
      id: shelfId,
      name: 'Offline shelf',
      kindKey: 'zone',
      parentId,
      description: 'Left wall',
    },
    {
      clientId: shelfId,
      payloadVersion: NATIVE_CREATE_AREA_PAYLOAD_VERSION,
      dependsOn: [parent.idempotencyKey],
    },
  );
  const cable = captureOp(
    home.id,
    { placeId: shelfId },
    { name: 'Offline cable' },
    { dependsOn: [child.idempotencyKey] },
  );
  const send = (ops: (typeof parent)[], requestHeaders: Record<string, string> = headers) =>
    t.app.inject({
      method: 'POST',
      url: syncUrl,
      headers: requestHeaders,
      remoteAddress: freshIp(),
      payload: { clientVersion: CLIENT_VERSION, ops },
    });
  const noNativeContext = await send([parent], { cookie: headers.cookie, origin: t.publicUrl });
  expect(noNativeContext.statusCode).toBe(400);
  const oldPayload = await send([
    { ...parent, payloadVersion: PAYLOAD_VERSION, idempotencyKey: `old:${parentId}` },
  ]);
  expect(oldPayload.json().results).toMatchObject([{ outcome: 'dropped', reason: 'invalid' }]);
  const result = await send([parent, child, cable]);
  expect(result.statusCode, result.body).toBe(200);
  expect(result.json().results).toMatchObject(
    [parentId, shelfId, cable.payload.id].map((id) => ({ outcome: 'applied', entity: { id } })),
  );
  expect((await send([parent, child, cable])).json()).toEqual(result.json());
  expect(
    await own(
      db,
      'SELECT id, parent_id, description FROM public.places WHERE id = ANY($1::uuid[]) ORDER BY id',
      [[parentId, shelfId]],
    ),
  ).toEqual([
    { id: parentId, parent_id: null, description: 'Beside the house' },
    { id: shelfId, parent_id: parentId, description: 'Left wall' },
  ]);

  const removedId = newId();
  const removed = op(
    'create_area',
    home.id,
    {
      id: removedId,
      name: 'Temporary place',
      kindKey: 'room',
      parentId: null,
      description: '  ',
    },
    { clientId: removedId, payloadVersion: NATIVE_CREATE_AREA_PAYLOAD_VERSION },
  );
  expect((await send([removed])).json().results).toMatchObject([{ outcome: 'applied' }]);
  expect(await own(db, 'SELECT description FROM public.places WHERE id = $1', [removedId])).toEqual(
    [{ description: null }],
  );
  const trashed = await t.app.inject({
    method: 'POST',
    url: `/api/v1/places/${removedId}/trash`,
    headers,
    payload: {},
  });
  expect(trashed.statusCode, trashed.body).toBe(200);
  const heldId = newId();
  const held = op(
    'create_area',
    home.id,
    {
      id: heldId,
      name: 'Late shelf',
      kindKey: 'zone',
      parentId: removedId,
    },
    {
      clientId: heldId,
      payloadVersion: NATIVE_CREATE_AREA_PAYLOAD_VERSION,
      dependsOn: [removed.idempotencyKey],
    },
  );
  expect((await send([held])).json().results).toMatchObject([
    { outcome: 'dropped', reason: 'target_trashed' },
  ]);
  expect(await own(db, 'SELECT id FROM public.places WHERE id = $1', [heldId])).toEqual([]);
});

it('syncs Add item custom fields and holds an equivalent UPC from another capture', async () => {
  const headers = { ...(await nativeSession()), origin: t.publicUrl };
  const typeId = await builtinType(db, 'power_tool');
  const input = (barcode: string) =>
    captureOp(
      home.id,
      { placeId: home.unplacedId },
      {
        name: 'Fixture drill',
        typeId,
        custom: { battery_platform: 'Fixture 18V' },
        barcode,
        captureIntent: 'record',
        reviewSuggestions: true,
      },
      { payloadVersion: NATIVE_ADD_ITEM_PAYLOAD_VERSION },
    );
  const first = input('042100005264');
  const second = input('04252614');
  const send = (item: ReturnType<typeof input>) =>
    t.app.inject({
      method: 'POST',
      url: syncUrl,
      headers,
      remoteAddress: freshIp(),
      payload: { clientVersion: CLIENT_VERSION, ops: [item] },
    });
  const saved = await send(first);
  expect(saved.statusCode, saved.body).toBe(200);
  expect(saved.json().results[0]).toMatchObject({ outcome: 'applied' });
  const duplicate = await send(second);
  expect(duplicate.statusCode, duplicate.body).toBe(200);
  expect(duplicate.json().results[0]).toMatchObject({
    outcome: 'needs_review',
    reason: 'upc_already_exists',
  });
  const view = await t.app.inject({
    method: 'GET',
    url: `/api/v1/things/${first.payload.id}`,
    headers,
  });
  expect(view.json()).toMatchObject({ custom: { battery_platform: 'Fixture 18V' } });
});

it('creates a missing item from text alone and records its missing status once', async () => {
  const headers = { ...(await nativeSession()), origin: t.publicUrl };
  const capability = await t.app.inject({ url: capabilityUrl, headers });
  expect(capability.statusCode, capability.body).toBe(200);
  expect(NativeCaptureCapabilitiesSchema.parse(capability.json()).capturePayloadVersions).toContain(
    NATIVE_MISSING_ITEM_PAYLOAD_VERSION,
  );

  const fields = {
    name: 'Blue socket wrench',
    note: 'Blue handle with a worn logo. Last seen near the toolbox.',
    reviewSuggestions: true,
    captureIntent: 'report_missing',
    skipServerSuggestions: true,
  };
  const unplaced = { unplaced: true };
  const version = { payloadVersion: NATIVE_MISSING_ITEM_PAYLOAD_VERSION };
  const report = captureOp(home.id, unplaced, fields, version);
  const send = (...ops: ReturnType<typeof captureOp>[]) =>
    t.app.inject({
      method: 'POST',
      url: syncUrl,
      headers,
      remoteAddress: freshIp(),
      payload: { clientVersion: CLIENT_VERSION, ops },
    });
  const incompatible = [
    captureOp(home.id, unplaced, fields, { payloadVersion: PAYLOAD_VERSION }),
    captureOp(home.id, unplaced, fields, {
      payloadVersion: NATIVE_DEVICE_SUGGESTIONS_PAYLOAD_VERSION,
    }),
    captureOp(home.id, unplaced, { ...fields, name: undefined }, version),
    captureOp(home.id, { placeId: home.unplacedId }, fields, version),
  ];
  const rejected = await send(...incompatible);
  expect(rejected.statusCode, rejected.body).toBe(200);
  expect(rejected.json().results).toMatchObject(
    incompatible.map(() => ({ outcome: 'dropped', reason: 'invalid' })),
  );

  const first = await send(report);
  expect(first.statusCode, first.body).toBe(200);
  expect(first.json().results).toMatchObject([
    { outcome: 'applied', entity: { id: report.payload.id } },
  ]);
  expect((await send(report)).json()).toEqual(first.json());
  const view = await t.app.inject({ url: `/api/v1/things/${report.payload.id}`, headers });
  expect(view.statusCode, view.body).toBe(200);
  expect(view.json()).toMatchObject({
    name: fields.name,
    notes: fields.note,
    placeId: home.unplacedId,
    locationUncertain: true,
    reviewState: 'confirmed',
  });
  const list = await t.app.inject({ url: '/api/v1/things?state=uncertain&q=socket', headers });
  expect(list.statusCode, list.body).toBe(200);
  expect(list.json().items).toContainEqual(expect.objectContaining({ id: report.payload.id }));
  const history = await t.app.inject({
    url: `/api/v1/things/${report.payload.id}/history`,
    headers,
  });
  expect(history.statusCode, history.body).toBe(200);
  expect(history.json().items).toEqual([
    expect.objectContaining({
      summaryKey: 'thing.capture.missing',
      diff: expect.objectContaining({
        location_uncertain: expect.objectContaining({ after: true }),
      }),
    }),
  ]);
});

it('replays versioned recording intent once and keeps the device capture time in history', async () => {
  const headers = { ...(await nativeSession()), origin: t.publicUrl };
  const takenAt = new Date(Date.now() - 3_600_000).toISOString();
  const item = captureOp(
    home.id,
    { placeId: home.unplacedId },
    {
      name: 'Assorted cables',
      reviewSuggestions: true,
      captureIntent: 'record',
    },
    { payloadVersion: NATIVE_INVENTORY_PAYLOAD_VERSION, takenAt },
  );
  const send = (ops = [item]) =>
    t.app.inject({
      method: 'POST',
      url: syncUrl,
      headers,
      remoteAddress: freshIp(),
      payload: { clientVersion: CLIENT_VERSION, ops },
    });
  const first = await send();
  expect(first.statusCode, first.body).toBe(200);
  expect(first.json().results[0]).toMatchObject({
    outcome: 'applied',
    entity: { id: item.payload.id },
  });
  expect((await send()).json()).toEqual(first.json());
  const view = await t.app.inject({
    method: 'GET',
    url: `/api/v1/things/${item.payload.id}`,
    headers,
  });
  expect(view.json()).toMatchObject({ lastSeenAt: takenAt });
  const history = await t.app.inject({
    method: 'GET',
    url: `/api/v1/things/${item.payload.id}/history`,
    headers,
  });
  expect(history.statusCode, history.body).toBe(200);
  expect(history.json().items).toEqual([
    expect.objectContaining({
      summaryKey: 'thing.capture.recorded',
      diff: expect.objectContaining({ captured_at: expect.objectContaining({ after: takenAt }) }),
    }),
  ]);
});

it('keeps a device-suggested capture and its photo without queuing server extraction', async () => {
  const headers = { ...(await nativeSession()), origin: t.publicUrl };
  const { cookie, origin: _origin, ...context } = headers;
  const image = await uniqueJpeg();
  const fileId = newId();
  const uploaded = await upload(t, { cookie }, home.id, image, {
    id: fileId,
    cls: 'evidence',
    contentType: 'image/jpeg',
    headers: context,
  });
  expect(uploaded.statusCode, uploaded.body).toBe(201);
  const item = captureOp(
    home.id,
    { placeId: home.unplacedId },
    {
      name: 'Assorted cables',
      reviewSuggestions: true,
      captureIntent: 'record',
      skipServerSuggestions: true,
      files: [{ fileId, role: 'photo' }],
    },
    { payloadVersion: NATIVE_DEVICE_SUGGESTIONS_PAYLOAD_VERSION },
  );

  const response = await t.app.inject({
    method: 'POST',
    url: syncUrl,
    headers,
    remoteAddress: freshIp(),
    payload: { clientVersion: CLIENT_VERSION, ops: [item] },
  });
  expect(response.statusCode, response.body).toBe(200);
  expect(response.json().results[0]).toMatchObject({
    outcome: 'applied',
    entity: { id: item.payload.id },
  });
  expect(
    await own(db, 'SELECT id FROM public.extractions WHERE thing_id = $1', [item.payload.id]),
  ).toEqual([]);
  const history = await t.app.inject({ url: `/api/v1/things/${item.payload.id}/history`, headers });
  expect(history.json().items[0]).toMatchObject({
    diff: { server_suggestions_skipped: { after: true } },
  });

  const serverAI = captureOp(
    home.id,
    { placeId: home.unplacedId },
    {
      name: 'HDMI cable',
      reviewSuggestions: true,
      captureIntent: 'record',
      files: [{ fileId, role: 'photo' }],
    },
    { payloadVersion: NATIVE_INVENTORY_PAYLOAD_VERSION },
  );
  const legacy = await t.app.inject({
    method: 'POST',
    url: syncUrl,
    headers,
    remoteAddress: freshIp(),
    payload: { clientVersion: CLIENT_VERSION, ops: [serverAI] },
  });
  expect(legacy.json().results[0]).toMatchObject({ outcome: 'applied' });
  expect(
    await own(db, 'SELECT id FROM public.extractions WHERE thing_id = $1', [serverAI.payload.id]),
  ).toHaveLength(1);
});

it('replays reviewed entries with one shared original and keeps the other entry’s evidence after trash', async () => {
  const headers = { ...(await nativeSession()), origin: t.publicUrl };
  const image = await uniqueJpeg();
  const fileId = newId();
  const batchId = newId();
  const result = await upload(t, { cookie: headers.cookie }, home.id, image, {
    id: fileId,
    cls: 'evidence',
    contentType: 'image/jpeg',
    headers,
  });
  expect(result.statusCode, result.body).toBe(201);
  const ops = ['Socket set', 'Tape measure'].map((name) =>
    captureOp(
      home.id,
      { placeId: home.unplacedId },
      {
        name,
        batchId,
        reviewSuggestions: true,
        captureIntent: 'record',
        skipServerSuggestions: true,
        files: [{ fileId, role: 'photo' }],
      },
      { payloadVersion: NATIVE_DEVICE_SUGGESTIONS_PAYLOAD_VERSION },
    ),
  );
  const sync = () =>
    t.app.inject({
      method: 'POST',
      url: syncUrl,
      headers,
      payload: { clientVersion: CLIENT_VERSION, ops },
    });
  const first = await sync();
  expect(first.statusCode, first.body).toBe(200);
  expect(first.json().results.map((row: { outcome: string }) => row.outcome)).toEqual([
    'applied',
    'applied',
  ]);
  expect((await sync()).json()).toEqual(first.json());
  const [left, right] = ops;
  const trashed = await t.app.inject({
    method: 'POST',
    url: `/api/v1/things/${left?.payload.id}/trash`,
    headers,
    payload: {},
  });
  expect(trashed.statusCode, trashed.body).toBe(200);
  const attachments = await t.app.inject({
    url: `/api/v1/things/${right?.payload.id}/attachments`,
    headers,
  });
  expect(attachments.json().items).toEqual([
    expect.objectContaining({
      role: 'photo',
      file: expect.objectContaining({ id: fileId, sha256: sha256(image) }),
    }),
  ]);
});

const oldCreateThing = CreateThingPayload.omit({
  reviewSuggestions: true,
  captureIntent: true,
  skipServerSuggestions: true,
});

async function loadPreviousServer(build: string): Promise<FastifyInstance> {
  const { buildApp } = (await import(pathToFileURL(build).href)) as typeof import('../http/app.js');
  return buildApp({ env: t.app.env, pools: t.app.pools, auth: t.auth, files });
}

async function rollbackServer(): Promise<FastifyInstance> {
  const build = process.env.KEPT_TEST_ROLLBACK_SERVER;
  // The opt-in points at a compiled pre-native build in a separate worktree, with its own deps.
  if (build) return loadPreviousServer(build);
  // Focused fixture of the 8d890f96 boundaries: absent endpoint and v1-only batch guard.
  // The fixture never runs the previous revision's capture service or writes its ledger.
  const previous = Fastify();
  previous.post(syncUrl, (req, reply) => {
    const { ops } = req.body as { ops: { payloadVersion: number }[] };
    if (ops.some(({ payloadVersion }) => payloadVersion > 1)) {
      return reply.code(409).send({ code: 'server_outdated', payloadVersion: 1 });
    }
    throw new Error('The compatibility guard must reject this batch');
  });
  return previous;
}

it('keeps a native capture out of a rolled-back ledger and replays it with all originals on upgrade', async () => {
  const headers = { ...(await nativeSession()), origin: t.publicUrl };
  const original = [
    { bytes: await uniqueJpeg(), id: newId(), role: 'photo', cls: 'evidence', mime: 'image/jpeg' },
    { bytes: await uniqueJpeg(), id: newId(), role: 'photo', cls: 'evidence', mime: 'image/jpeg' },
    {
      bytes: await fixture('doc.pdf'),
      id: newId(),
      role: 'document',
      cls: 'document',
      mime: 'application/pdf',
    },
  ];
  const box = await createThing(t, owner, home, {
    name: 'Holiday box',
    typeId: await builtinType(db, 'box_bin'),
  });
  const item = captureOp(
    home.id,
    { containerId: box.id },
    {
      reviewSuggestions: true,
      files: original.map(({ id, role, bytes }) => ({ fileId: id, role, sha256: sha256(bytes) })),
    },
    { payloadVersion: NATIVE_CAPTURE_PAYLOAD_VERSION },
  );
  const send = (app: FastifyInstance, op = item) =>
    app.inject({
      method: 'POST',
      url: syncUrl,
      headers,
      remoteAddress: freshIp(),
      payload: { clientVersion: CLIENT_VERSION, ops: [op] },
    });
  const rows = () =>
    own(db, 'SELECT outcome FROM public.sync_ops WHERE idempotency_key = $1', [
      item.idempotencyKey,
    ]);

  // Before the rollback the phone already acquired its session and saved this operation locally.
  expect((await t.app.inject({ url: capabilityUrl, headers })).statusCode).toBe(200);
  const old = await rollbackServer();
  try {
    if (process.env.KEPT_TEST_ROLLBACK_SERVER) {
      expect((await old.inject({ url: '/api/v1/me', headers })).statusCode).toBe(200);
    }
    const incompatible = await old.inject({ url: capabilityUrl, headers });
    // Pre-native builds return 404. Builds with the old context hook can mask the route as 401
    // even though /me verifies that the original session and context are still valid.
    const hasNativeAuth = old.hasRoute({ method: 'POST', url: '/api/v1/native/exchange' });
    expect(incompatible.statusCode, incompatible.body).toBe(hasNativeAuth ? 401 : 404);
    expect(NativeCaptureCapabilitiesSchema.safeParse(incompatible.json()).success).toBe(false);

    // The prior strict schema accepts an ordinary v1 capture and rejects the added flag.
    const { reviewSuggestions: _flag, ...ordinary } = {
      ...item.payload,
      reviewSuggestions: true,
      files: [],
    };
    expect(oldCreateThing.safeParse(ordinary).success).toBe(true);
    expect(oldCreateThing.safeParse({ ...ordinary, reviewSuggestions: true }).success).toBe(false);

    // If rollover happens after negotiation, the old server's version guard is the second line
    // of defense. Exercise it without sending originals or changing the queued operation.
    const refusal = await send(old);
    expect(refusal.statusCode, refusal.body).toBe(409);
    expect(refusal.json()).toMatchObject({ code: 'server_outdated', payloadVersion: 1 });
    expect(await rows()).toEqual([]);
    expect(await own(db, 'SELECT id FROM public.things WHERE id = $1', [item.clientId])).toEqual(
      [],
    );
    expect(
      await own(db, 'SELECT id FROM public.files WHERE id = ANY($1::uuid[])', [
        original.map(({ id }) => id),
      ]),
    ).toEqual([]);
  } finally {
    await old.close();
  }

  const current = await t.app.inject({ url: capabilityUrl, headers });
  expect(current.statusCode, current.body).toBe(200);
  expect(NativeCaptureCapabilitiesSchema.parse(current.json()).capturePayloadVersions).toContain(
    item.payloadVersion,
  );
  const { cookie, origin: _origin, ...context } = headers;
  for (const { id, cls, mime, bytes } of original) {
    const res = await upload(t, { cookie }, home.id, bytes, {
      id,
      cls,
      contentType: mime,
      headers: context,
    });
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json()).toMatchObject({ id, sha256: sha256(bytes), bytes: bytes.length });
  }

  const first = await send(t.app);
  expect(first.statusCode, first.body).toBe(200);
  expect(first.json<SyncOpsResponse>()).toMatchObject({
    results: [
      {
        clientId: item.clientId,
        idempotencyKey: item.idempotencyKey,
        outcome: 'applied',
        entity: { type: 'thing', id: item.clientId },
      },
    ],
  });
  expect((await send(t.app)).json()).toEqual(first.json());
  expect(await rows()).toEqual([{ outcome: 'applied' }]);
  expect(
    await own(db, 'SELECT container_id FROM public.things WHERE id = $1', [item.clientId]),
  ).toEqual([{ container_id: box.id }]);
  const attachments = await t.app.inject({
    url: `/api/v1/things/${item.clientId}/attachments?limit=100`,
    headers,
  });
  expect(attachments.statusCode, attachments.body).toBe(200);
  expect(attachments.json().items).toEqual(
    original.map(({ id, role, bytes }) =>
      expect.objectContaining({
        role,
        file: expect.objectContaining({ id, bytes: bytes.length, sha256: sha256(bytes) }),
      }),
    ),
  );

  // Pending work already acknowledged by the pre-negotiation server can still recover the exact
  // old result after the phone updates. A different body carrying that key remains a conflict.
  const legacy = captureOp(home.id, { containerId: box.id }, { reviewSuggestions: true });
  expect(legacy.payloadVersion).toBe(PAYLOAD_VERSION);
  const prior = await send(t.app, legacy);
  expect(prior.json()).toMatchObject({ results: [{ outcome: 'applied' }] });
  const legacyV2 = { ...legacy, payloadVersion: NATIVE_CAPTURE_PAYLOAD_VERSION };
  expect((await send(t.app, legacyV2)).json()).toEqual(prior.json());
  const altered = { ...legacyV2, payload: { ...legacyV2.payload, name: 'Different' } };
  expect((await send(t.app, altered)).json()).toMatchObject({
    results: [{ outcome: 'dropped', reason: 'idempotency_mismatch' }],
  });
});
