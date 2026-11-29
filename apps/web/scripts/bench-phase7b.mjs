// Compare two packaged iOS web builds with an in-memory Capacitor test double.
import assert from 'node:assert/strict';
import { createReadStream, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, resolve, sep } from 'node:path';
import { webkit } from '@playwright/test';
import { inventoryFixture } from './phase7b-fixture.mjs';

const [before, after] = process.argv.slice(2);
assert(before && after, 'Usage: node apps/web/scripts/bench-phase7b.mjs BEFORE AFTER');
const samples = Number(process.env.KEPT_BENCH_SAMPLES ?? 5);
const pendingCount = Number(process.env.KEPT_BENCH_PENDING ?? 0);
const countLookups = process.env.KEPT_BENCH_COUNT_LOOKUPS === '1';
const sizes = (process.env.KEPT_BENCH_SIZES ?? '100,1000,10000,20000').split(',').map(Number);
const dirs = { before: resolve(before), after: resolve(after) };
const types = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
  '.woff2': 'font/woff2',
};
const server = createServer((req, res) => {
  try {
    const [, lane, ...parts] = new URL(req.url, 'http://127.0.0.1').pathname.split('/');
    const dir = dirs[lane];
    const file = resolve(dir, parts.join('/') || 'index.html');
    if (!file.startsWith(dir + sep) || !statSync(file).isFile()) throw new Error('Missing asset');
    res.writeHead(200, { 'Content-Type': types[extname(file)] ?? 'application/octet-stream' });
    createReadStream(file).pipe(res);
  } catch {
    res.writeHead(404).end();
  }
});
await new Promise((done) => server.listen(0, '127.0.0.1', done));
const base = `http://127.0.0.1:${server.address().port}`;

function installFixture({ account, epoch, cache, pendingCount, countLookups }) {
  const origin = 'https://kept.example.test';
  const connection = { id: `${origin}|${account}|${epoch}`, origin, account, epoch };
  const thing = cache.things[0];
  let raw = JSON.stringify(cache);
  const calls = [];
  window.phase7b = { calls, changed: false, recordReads: false, inventoryLookups: 0 };
  const pending = Array.from({ length: pendingCount }, (_, i) => ({
    capture: {
      id: `pending-${i}`,
      takenAt: cache.asOf,
      payload: JSON.stringify({ name: `Pending item ${i}`, boxId: cache.things.at(-1).id }),
      files: [],
    },
  }));
  if (countLookups) {
    const find = Array.prototype.find;
    Array.prototype.find = function (predicate, thisArg) {
      if (this.length === cache.things.length && this[0]?.id === thing.id) {
        return find.call(this, (row, index, array) => {
          window.phase7b.inventoryLookups++;
          return predicate.call(thisArg, row, index, array);
        });
      }
      return find.call(this, predicate, thisArg);
    };
  }
  const response = (body) => ({ status: 200, body: JSON.stringify(body) });
  const recordWrite = (action, data) => {
    calls.push({ action, payloadBytes: new TextEncoder().encode(data).length });
  };
  window.Capacitor = {
    PluginHeaders: [
      {
        name: 'KeptNative',
        methods: ['connection', 'request', 'outbox', 'imageCapabilities', 'takeLink']
          .map((name) => ({ name, rtype: 'promise' }))
          .concat([
            { name: 'addListener', rtype: 'callback' },
            { name: 'removeListener', rtype: 'promise' },
          ]),
      },
      { name: 'App', methods: [{ name: 'addListener', rtype: 'callback' }] },
    ],
    async nativePromise(_plugin, method, data) {
      if (method === 'connection') return connection;
      if (method === 'request') {
        const path = data.path.split('?')[0];
        if (window.phase7b.recordReads && path === `/api/v1/things/${thing.id}`) {
          const notes = cache.details[thing.id].notes;
          return response({
            ...thing,
            notes: window.phase7b.changed ? `${notes} Phase 7B changed detail.` : notes,
            path: [],
            fields: [],
            photos: [],
            secrets: [],
            custom: {},
            archivedCustom: {},
            derivedState: [],
            meters: [],
            links: [],
            tagIds: [],
          });
        }
        if (window.phase7b.recordReads && path === `/api/v1/things/${thing.id}/attachments`) {
          return response({
            items: cache.details[thing.id].attachments.map((item) => ({
              ...item,
              file: { id: item.id, mime: 'application/pdf', bytes: 12 },
            })),
            next_cursor: null,
          });
        }
        throw { code: 'network' };
      }
      if (method === 'outbox') {
        if (data.action === 'cached') return { data: raw };
        if (data.action === 'status')
          return {
            data: JSON.stringify({
              pending,
              stats: { pendingCount: pending.length, pendingBytes: 0, cacheBytes: raw.length },
              completions: {},
              held: [],
            }),
          };
        if (data.action === 'saveCache') {
          recordWrite(data.action, data.data);
          raw = data.data;
        }
        if (data.action === 'saveInventoryDetail') {
          recordWrite(data.action, data.data);
          return { data: 'true' };
        }
      }
      if (method === 'imageCapabilities') return { camera: false, library: false };
      return {};
    },
    nativeCallback() {
      return 'fixture';
    },
  };
  window.CapacitorCustomPlatform = { name: 'ios' };
}

async function run(browser, lane, fixture) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const errors = [];
  try {
    await context.addInitScript(installFixture, fixture);
    const page = await context.newPage();
    page.setDefaultTimeout(10_000);
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(`${base}/${lane}/`, { waitUntil: 'domcontentloaded' });
    const browse = page
      .getByRole('button', { name: 'Browse', exact: true })
      .and(page.locator('button:enabled'));
    await browse.waitFor();
    const startupMs = await page.evaluate(() => performance.now());
    const startBrowse = await page.evaluate(() => performance.now());
    await browse.click();
    await page
      .locator('[role=status]')
      .filter({ hasText: `Matches ${fixture.cache.things.length}` })
      .waitFor();
    const browseMs = await page.evaluate((start) => performance.now() - start, startBrowse);
    const rows = await page
      .locator('li')
      .filter({
        has: page.getByRole('button', { name: /^Fixture item \d/ }),
      })
      .count();
    assert.equal(rows, Math.min(40, fixture.cache.things.length));
    const name = 'Fixture item 00000';
    const searchStart = await page.evaluate(() => performance.now());
    await page.getByRole('textbox', { name: 'Search', exact: true }).fill(name);
    await page
      .locator('[role=status]')
      .filter({ hasText: /Matches 1$/ })
      .waitFor();
    const searchMs = await page.evaluate((start) => performance.now() - start, searchStart);
    const inventoryLookups = await page.evaluate(() => window.phase7b.inventoryLookups);
    const open = page.getByRole('button', { name: new RegExp(name) });
    await page.evaluate(() => {
      window.phase7b.recordReads = true;
    });
    await open.click();
    await page.getByText(/Service note 0/).waitFor();
    await page.getByRole('heading', { name }).waitFor();
    await page.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
    );
    const unchanged = await page.evaluate(() => window.phase7b.calls.splice(0));
    await page.getByRole('button', { name: 'Back', exact: true }).click();
    await open.waitFor();
    await page.evaluate(() => {
      window.phase7b.changed = true;
    });
    await open.click();
    await page.getByText(/Phase 7B changed detail/).waitFor();
    await page.waitForFunction(() => window.phase7b.calls.length > 0);
    const changed = await page.evaluate(() => window.phase7b.calls);
    assert.deepEqual(errors, []);
    return { lane, startupMs, browseMs, searchMs, rows, inventoryLookups, unchanged, changed };
  } catch (error) {
    const page = context.pages()[0];
    console.error(
      errors,
      await page.locator('body').innerText(),
      await page.evaluate(() => window.phase7b),
    );
    throw error;
  } finally {
    await context.close();
  }
}

let browser;
try {
  browser = await webkit.launch(
    process.env.KEPT_WEBKIT_EXECUTABLE
      ? { executablePath: process.env.KEPT_WEBKIT_EXECUTABLE }
      : {},
  );
  for (const size of sizes) {
    const fixture = { ...inventoryFixture(size), pendingCount, countLookups };
    const cacheBytes = Buffer.byteLength(JSON.stringify(fixture.cache));
    assert(cacheBytes <= 32 * 1024 * 1024);
    const runs = [];
    for (let i = 0; i < samples; i++) {
      for (const lane of i % 2 ? ['after', 'before'] : ['before', 'after']) {
        runs.push(await run(browser, lane, fixture));
      }
    }
    console.log(JSON.stringify({ size, cacheBytes, pendingCount, countLookups, runs }));
  }
} finally {
  await browser?.close();
  server.close();
}
