import { InstructionPlanResult, newId } from '@kept/shared';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { TestApp } from '../../test/app.js';
import { type TestDb, testDb } from '../../test/db.js';
import { scannedPdf, textPdf } from '../../test/pdf.js';
import { call, join, type Person, peopleApp, person } from '../../test/people.js';
import { createLocation, type Loc, own } from '../../test/things.js';
import { providerKeyAad } from '../ai/db-keys.js';
import { aiRuntime } from '../ai/runtime.js';
import { seal } from '../crypto/envelope.js';

const toolEvidence = 'Use a marking knife or pencil to lay out the board.';
const stockEvidence = 'Use three long cedar boards or four shorter cedar boards.';
const master = { key: Buffer.alloc(32, 7), keyVersion: 1 };
const answer = {
  requirements: [
    {
      name: 'Marking knife',
      partNumber: null,
      category: 'tool',
      quantity: 1,
      measure: null,
      optional: false,
      critical: false,
      evidence: toolEvidence,
      alternatives: [
        { name: 'Pencil', quantity: 1, reason: 'Verify a visible line.', evidence: toolEvidence },
      ],
    },
    {
      name: 'Long cedar boards',
      partNumber: null,
      category: 'material',
      quantity: 3,
      measure: null,
      optional: false,
      critical: true,
      evidence: stockEvidence,
      alternatives: [
        {
          name: 'Shorter cedar boards',
          quantity: 4,
          reason: 'Use the alternate cut layout.',
          evidence: stockEvidence,
        },
        {
          name: 'Salvaged lumber',
          quantity: null,
          reason: 'Unspecified same task.',
          evidence: null,
        },
        {
          name: 'Steel strips',
          quantity: 3,
          reason: 'Unverified statement.',
          evidence: 'No text matches this suggestion.',
        },
      ],
    },
    {
      name: 'Unfounded item',
      partNumber: null,
      category: 'material',
      quantity: 1,
      measure: null,
      optional: false,
      critical: false,
      evidence: 'This passage is not present.',
      alternatives: [],
    },
  ],
};

let db: TestDb;
let app: TestApp;
let owner: Person;
let viewer: Person;
let home: Loc;

beforeAll(async () => {
  db = await testDb();
  await db.reset();
  app = await peopleApp(db, {
    ai: {
      mock: true,
      runtime: (scope) =>
        aiRuntime(
          {
            pools: db.pools,
            keyring: () => new Map([[1, master.key]]),
            mock: { instruction_plan: { output: answer } },
            log: { warn: () => {}, info: () => {} },
          },
          scope,
        ),
    },
  });
  owner = await person(app, db, 'instructions-owner');
  viewer = await person(app, db, 'instructions-viewer');
  home = await createLocation(app, db, owner, 'household');
  await join(db, home.id, viewer.userId, 'viewer');
  const providerId = newId();
  await own(
    db,
    `INSERT INTO public.ai_providers
       (id, scope, owner_account_id, kind, key_ciphertext, key_version, models, created_by)
       VALUES ($1, 'account', $2, 'openai', $3, 1, '{"vision":"gpt-5.4-mini"}', $4)`,
    [
      providerId,
      home.accountId,
      JSON.stringify(seal(master, 'sk-fixture-instruction-plan', providerKeyAad(providerId))),
      owner.userId,
    ],
  );
});

afterAll(async () => {
  await app?.app.close();
});

const endpoint = () => `/api/v1/locations/${home.id}/instruction-plan`;

function uploadPdf(bytes: Buffer, pages = '') {
  return call(app, `${endpoint()}/pdf${pages ? `?pages=${pages}` : ''}`, {
    as: owner,
    body: bytes,
    headers: { 'content-type': 'application/pdf', 'content-length': String(bytes.length) },
  });
}

it('grounds requirements in the source and keeps documented alternatives with their own count', async () => {
  const response = await call(app, endpoint(), {
    as: owner,
    body: { text: `${toolEvidence}\n${stockEvidence}` },
  });
  expect(response.statusCode, response.body).toBe(200);
  const plan = InstructionPlanResult.parse(response.json());
  expect(plan).toMatchObject({ omitted: 1, truncated: false });
  expect(plan.requirements.map(({ name, page }) => [name, page])).toEqual([
    ['Marking knife', null],
    ['Long cedar boards', null],
  ]);
  expect(plan.requirements[1]?.alternatives).toMatchObject([
    { name: 'Shorter cedar boards', quantity: 4 },
  ]);
  expect(await own(db, 'SELECT task, budget_task FROM public.llm_calls')).toContainEqual({
    task: 'extract_instruction_plan',
    budget_task: 'extraction',
  });
});

it('retains original PDF page numbers after a page selection and stores no PDF or inventory item', async () => {
  const response = await uploadPdf(textPdf([[toolEvidence], [stockEvidence]]), '2');
  expect(response.statusCode, response.body).toBe(200);
  const plan = InstructionPlanResult.parse(response.json());
  expect(plan).toMatchObject({
    omitted: 2,
    truncated: false,
    requirements: [{ name: 'Long cedar boards', page: 2 }],
  });
  expect(await own(db, 'SELECT id FROM public.files WHERE location_id = $1', [home.id])).toEqual(
    [],
  );
  expect(await own(db, 'SELECT id FROM public.things WHERE location_id = $1', [home.id])).toEqual(
    [],
  );
});

it('refuses viewers and handles out-of-range and image-only PDFs with readable errors', async () => {
  expect(
    (await call(app, endpoint(), { as: viewer, body: { text: toolEvidence } })).statusCode,
  ).toBe(403);
  expect((await call(app, endpoint(), { body: { text: toolEvidence } })).statusCode).toBe(401);
  const outside = await uploadPdf(textPdf([[toolEvidence]]), '2');
  expect(outside.statusCode).toBe(400);
  expect(outside.body).toContain('outside the PDF');
  const scan = await uploadPdf(scannedPdf());
  expect(scan.statusCode).toBe(400);
  expect(scan.body).toContain('No selectable text');
});
