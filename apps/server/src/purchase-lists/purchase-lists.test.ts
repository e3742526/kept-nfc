import { beforeAll, expect, it } from 'vitest';
import type { TestApp } from '../../test/app.js';
import { type TestDb, testDb } from '../../test/db.js';
import { call, join, type Person, peopleApp, person } from '../../test/people.js';
import { createLocation, createThing, eventsOf, type Loc, ok, own } from '../../test/things.js';

let app: TestApp;
let db: TestDb;
let ibrahim: Person;
let louis: Person;
let talia: Person;
let alfred: Person;
let home: Loc;
let garage: Loc;

beforeAll(async () => {
  db = await testDb();
  await db.reset();
  app = await peopleApp(db);
  ibrahim = await person(app, db, 'ibrahim');
  louis = await person(app, db, 'louis');
  talia = await person(app, db, 'talia');
  alfred = await person(app, db, 'alfred');
  home = await createLocation(app, db, ibrahim, 'complete', 'Home');
  garage = await createLocation(app, db, alfred, 'complete', 'Garage');
  await join(db, home.id, louis.userId, 'member');
  await join(db, home.id, talia.userId, 'viewer');
});

const base = (loc: Loc) => `/api/v1/locations/${loc.id}`;
const project = async (name: string, loc = home, as = louis) =>
  ok(await call(app, `${base(loc)}/purchase-projects`, { as, body: { name } }), 201);
const wish = async (name: string, projectIds: string[]) =>
  ok(
    await call(app, `${base(home)}/purchase-wishes`, {
      as: louis,
      body: { name, quantity: 2, partNumber: 'CL-2', projectIds },
    }),
    201,
  );
const update = (id: string, version: unknown, body: object, as = louis) =>
  call(app, `${base(home)}/purchase-wishes/${id}`, {
    as,
    method: 'PATCH',
    headers: { 'if-match': String(version) },
    body,
  });

// catalogue: POST /api/v1/locations/:locationId/purchase-projects
it('creates named projects in the location and audits each project', async () => {
  const entry = await project('Optics bench');
  expect(entry.name).toBe('Optics bench');
  expect((await eventsOf(db, home.id, entry.id)).map(({ action }) => action)).toEqual([
    'purchase_project.create',
  ]);
  expect(
    (await call(app, `${base(home)}/purchase-projects`, { as: talia, body: { name: 'Viewer' } }))
      .statusCode,
  ).toBe(403);
});

// catalogue: POST /api/v1/locations/:locationId/purchase-wishes
it('audits one shared wish and rejects memberships outside its location', async () => {
  const a = await project('Bench wiring');
  const b = await project('Tool wall');
  const elsewhere = await project('Remote shelf', garage, alfred);
  const shared = await wish('Wire clips', [a.id, b.id]);
  expect(shared).toMatchObject({
    projectIds: expect.arrayContaining([a.id, b.id]),
    purchasedOn: null,
  });
  expect((await eventsOf(db, home.id, shared.id)).map(({ action }) => action)).toEqual([
    'purchase_wish.create',
  ]);
  const wrong = await call(app, `${base(home)}/purchase-wishes`, {
    as: louis,
    body: { name: 'Cross-location', quantity: 1, projectIds: [a.id, elsewhere.id] },
  });
  expect(wrong.statusCode).toBe(404);
  expect((await call(app, `${base(home)}/purchase-lists`, { as: alfred })).statusCode).toBe(404);
});

// catalogue: PATCH /api/v1/locations/:locationId/purchase-wishes/:id
it('records a shared purchase once, even with simultaneous requests, and audits it', async () => {
  const a = await project('Workbench');
  const b = await project('Bike stand');
  const item = await wish('Spare clamp set', [a.id]);
  const shared = ok(
    await update(item.id, item.rowVersion, {
      action: 'edit',
      name: item.name,
      quantity: 2,
      partNumber: 'CL-2',
      projectIds: [a.id, b.id],
    }),
  );
  expect(
    (
      await update(
        item.id,
        shared.rowVersion,
        { action: 'record', purchasedOn: '2026-01-01' },
        talia,
      )
    ).statusCode,
  ).toBe(403);
  const attempts = await Promise.all([
    update(item.id, shared.rowVersion, { action: 'record', purchasedOn: '2026-01-01' }),
    update(item.id, shared.rowVersion, { action: 'record', purchasedOn: '2026-01-01' }),
  ]);
  expect(attempts.map((response) => response.statusCode).sort()).toEqual([200, 412]);
  const result = ok(attempts[0].statusCode === 200 ? attempts[0] : attempts[1]);
  expect(result).toMatchObject({
    purchasedOn: '2026-01-01',
    projectIds: expect.arrayContaining([a.id, b.id]),
    thing: { id: expect.any(String), name: item.name },
  });
  const list = ok(await call(app, `${base(home)}/purchase-lists`, { as: talia }));
  expect(list).toMatchObject({ canEdit: false, wishes: expect.arrayContaining([result]) });
  const rows = await own(
    db,
    `SELECT t.quantity::text, t.model, p.purchased_on::text
    FROM public.things t JOIN public.purchase_lines pl ON pl.id = t.purchase_line_id
    JOIN public.purchases p ON p.id = pl.purchase_id WHERE t.location_id = $1 AND t.name = $2`,
    [home.id, item.name],
  );
  expect(rows).toEqual([{ quantity: '2.000', model: 'CL-2', purchased_on: '2026-01-01' }]);
  expect((await eventsOf(db, home.id, item.id)).map(({ action }) => action)).toEqual([
    'purchase_wish.create',
    'purchase_wish.update',
    'purchase_wish.update',
  ]);
});

it('links an existing purchase and can put the wish back on both lists', async () => {
  const a = await project('Cabinet');
  const b = await project('Storage');
  const item = await wish('Brackets', [a.id, b.id]);
  const acquired = await createThing(app, ibrahim, home, {
    name: 'Brackets',
    purchase: { purchasedOn: '2026-01-02' },
  });
  const link = ok(await update(item.id, item.rowVersion, { action: 'link', thingId: acquired.id }));
  expect(link).toMatchObject({ purchasedOn: '2026-01-02', thing: { id: acquired.id } });
  const reopened = ok(await update(item.id, link.rowVersion, { action: 'reopen' }));
  expect(reopened).toMatchObject({ purchasedOn: null, thing: null, projectIds: link.projectIds });
  expect(
    ok(await call(app, `/api/v1/things/${acquired.id}`, { as: louis })).purchase,
  ).toMatchObject({ purchasedOn: '2026-01-02' });
});

it('retains completion while a trashed inventory item is hidden from the list', async () => {
  const a = await project('Plant shelf');
  const item = await wish('Brackets for shelf', [a.id]);
  const acquired = await createThing(app, ibrahim, home, {
    name: 'Brackets for shelf',
    purchase: { purchasedOn: '2026-01-02' },
  });
  ok(await update(item.id, item.rowVersion, { action: 'link', thingId: acquired.id }));
  ok(await call(app, `/api/v1/things/${acquired.id}/trash`, { as: ibrahim, body: {} }));
  const list = ok(await call(app, `${base(home)}/purchase-lists`, { as: talia }));
  expect(list).toMatchObject({
    wishes: expect.arrayContaining([
      expect.objectContaining({
        id: item.id,
        purchasedOn: '2026-01-02',
        thing: null,
      }),
    ]),
  });
});
