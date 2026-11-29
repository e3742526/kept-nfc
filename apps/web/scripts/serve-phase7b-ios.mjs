// Loopback-only fixture for the real Swift bridge and simulator outbox.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { inventoryFixture } from './phase7b-fixture.mjs';

const { account, cache, epoch } = inventoryFixture(Number(process.env.KEPT_BENCH_SIZE ?? 1000));
const origin = 'http://127.0.0.1:43471';
const capture = '01911111-1111-7111-8111-111111111222';
const file = '01911111-1111-7111-8111-111111111333';
const location = cache.locations[0].id;
const records = new Map(cache.things.map((thing) => [thing.id, thing]));
let uploaded;
let frozenOperation;
let notesRevision = 0;

function send(response, body, status = 200) {
  response.writeHead(status, { 'Content-Type': 'application/json' });
  response.end(JSON.stringify(body));
}

createServer(async (request, response) => {
  const url = new URL(request.url, origin);
  try {
    if (url.pathname === '/fixture/change-detail' && request.method === 'POST') {
      notesRevision++;
      return send(response, { notesRevision });
    }
    assert.equal(request.headers.cookie, 'session=synthetic-phase7b');
    assert.equal(request.headers['x-kept-native-account'], account);
    assert.equal(request.headers['x-kept-native-epoch'], epoch);
    assert.equal(request.headers.origin, origin);
    console.log(request.method, url.pathname);
    if (url.pathname === '/api/v1/me') return send(response, { id: account });
    if (url.pathname === '/api/v1/native/capture-capabilities') {
      return send(response, { contractVersion: 1, capturePayloadVersions: [2], account, epoch });
    }
    if (url.pathname === `/api/v1/files/${file}` && request.method === 'PUT') {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const bytes = Buffer.concat(chunks);
      assert.equal(bytes.toString(), '%PDF-1.7\nSynthetic Phase 7B document\n');
      const sha256 = createHash('sha256').update(bytes).digest('hex');
      assert.equal(request.headers['x-kept-sha256'], sha256);
      uploaded = {
        id: file,
        bytes: bytes.length,
        sha256,
        mime: 'application/pdf',
        derivativeState: 'not_applicable',
      };
      console.log('verified original bytes', bytes.length);
      return send(response, uploaded, 201);
    }
    if (url.pathname === '/api/v1/sync/ops') {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const { ops } = JSON.parse(Buffer.concat(chunks).toString());
      assert.equal(ops.length, 1);
      const [operation] = ops;
      assert.equal(operation.idempotencyKey, capture);
      assert.equal(operation.locationId, location);
      assert.equal(operation.payload.files[0].fileId, file);
      assert.ok(uploaded);
      if (frozenOperation) assert.deepEqual(operation, frozenOperation);
      else {
        frozenOperation = operation;
        console.log('accepted one capture operation');
      }
      return send(response, {
        results: [
          {
            clientId: capture,
            idempotencyKey: capture,
            outcome: 'applied',
            entity: { type: 'thing', id: capture },
          },
        ],
      });
    }
    if (url.pathname === `/api/v1/things/${capture}/attachments`) {
      return send(response, {
        items: [{ id: file, name: 'fixture.pdf', role: 'document', file: uploaded }],
        next_cursor: null,
      });
    }
    if (url.pathname === '/api/v1/sync/snapshot') {
      const cursor = Number(url.searchParams.get('cursor') ?? 0);
      const next = cursor + 1000;
      const things = cache.things.slice(cursor, next);
      const types = url.searchParams.get('typesHash') === cache.typesHash ? undefined : cache.types;
      const tags = url.searchParams.get('tagsHash') === cache.tagsHash ? undefined : cache.tags;
      return send(response, {
        asOf: cache.asOf,
        complete: next >= cache.things.length,
        nextCursor: String(next),
        locations: cache.locations,
        types: { hash: cache.typesHash, items: types },
        tags: { hash: cache.tagsHash, items: tags },
        changes: { places: cursor === 0 ? cache.places : [], things, codes: [], legacyCodes: [] },
        removed: [],
        revokedLocationIds: [],
      });
    }
    if (url.pathname === '/api/v1/things') {
      const things = cache.things.slice(0, 40).map((thing) => ({
        ...thing,
        path: [],
        derivedState: [],
      }));
      return send(response, { items: things, total: cache.things.length, next_cursor: null });
    }
    const [, , , resource, id, suffix] = url.pathname.split('/');
    const record = resource === 'things' ? records.get(id) : undefined;
    if (record && suffix === 'attachments') return send(response, { items: [], next_cursor: null });
    if (record && !suffix) {
      return send(response, {
        ...record,
        path: [],
        fields: [],
        photos: [],
        secrets: [],
        custom: {},
        archivedCustom: {},
        derivedState: [],
        meters: [],
        links: [],
        tags: [],
        notes: `Verified fixture note ${notesRevision}`,
      });
    }
    return send(response, { code: 'not_found' }, 404);
  } catch (error) {
    console.error('Fixture assertion failed', error.message);
    send(response, { code: 'internal' }, 500);
  }
}).listen(43471, '127.0.0.1', () => console.log('Phase 7B loopback fixture listening'));
