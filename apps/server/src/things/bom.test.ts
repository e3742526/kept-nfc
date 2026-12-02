import { BomCheckResult } from '@kept/shared';
import { beforeAll, expect, it } from 'vitest';
import type { TestApp } from '../../test/app.js';
import { type TestDb, testDb } from '../../test/db.js';
import { call, join, type Person, peopleApp, person } from '../../test/people.js';
import {
  createLocation,
  createThing,
  eventsOf,
  type Loc,
  ok,
  own,
  place,
} from '../../test/things.js';

const path = '/api/v1/things/bom-check';
let db: TestDb;
let app: TestApp;
let ibrahim: Person;
let talia: Person;
let home: Loc;
let garage: Loc;

beforeAll(async () => {
  db = await testDb();
  await db.reset();
  app = await peopleApp(db);
  ibrahim = await person(app, db, 'ibrahim');
  talia = await person(app, db, 'talia');
  home = await createLocation(app, db, ibrahim, 'complete', 'Home');
  garage = await createLocation(app, db, ibrahim, 'complete', 'Garage');
  await join(db, home.id, talia.userId, 'viewer');
});

it('checks matching stock in scope as a viewer without reserving it', async () => {
  const drawer = await place(db, home, 'Desk drawer');
  const cable = await createThing(app, ibrahim, home, {
    name: 'Red cable',
    model: 'CB-01',
    quantity: 3,
    placeId: drawer,
  });
  await createThing(app, ibrahim, home, { name: 'Red cable', model: 'CB-01', quantity: 2 });
  const broken = await createThing(app, ibrahim, home, {
    name: 'Red cable',
    model: 'CB-01',
    quantity: 20,
    condition: 'broken',
  });
  const hidden = await createThing(app, ibrahim, garage, {
    name: 'Red cable',
    model: 'CB-01',
    quantity: 30,
  });
  await own(db, 'UPDATE public.things SET location_uncertain = true WHERE id = $1', [broken.id]);

  const body = {
    lines: [
      { partNumber: 'cb-01', quantity: 4 },
      { partNumber: 'CB-01', quantity: 2 },
    ],
  };
  const response = BomCheckResult.parse(ok(await call(app, path, { as: talia, body })));
  expect(response.rows[0]).toMatchObject({
    status: 'covered',
    available: 5,
    shortage: 0,
    matchCount: 3,
    candidates: expect.arrayContaining([
      expect.objectContaining({
        id: cable.id,
        locationId: home.id,
        reason: 'identifier',
        quantity: 3,
        path: ['Desk drawer'],
      }),
      expect.objectContaining({ id: broken.id, quantity: 0 }),
    ]),
  });
  expect(response.rows[0]?.candidates.map(({ id }) => id)).not.toContain(hidden.id);
  expect(response.rows[1]).toMatchObject({ status: 'short', available: 1, shortage: 1 });
  expect(ok(await call(app, path, { as: talia, body }))).toEqual(response);
  expect((await eventsOf(db, home.id, cable.id)).map(({ action }) => action)).toEqual([
    'thing.create',
  ]);

  expect(
    (await call(app, path, { as: talia, body: { ...body, locationId: garage.id } })).statusCode,
  ).toBe(404);
  expect(
    BomCheckResult.parse(
      ok(await call(app, path, { as: ibrahim, body: { ...body, locationId: garage.id } })),
    ).rows[0],
  ).toMatchObject({
    available: 30,
    matchCount: 1,
  });
});

it('requires authentication and a positive quantity and item text', async () => {
  const body = { lines: [{ partNumber: 'B-01', quantity: 1 }] };
  expect((await call(app, path, { body })).statusCode).toBe(401);
  expect(
    (await call(app, path, { as: talia, body: { lines: [{ quantity: 1 }] } })).statusCode,
  ).toBe(400);
  expect(
    (await call(app, path, { as: talia, body: { lines: [{ description: 'cable', quantity: 0 }] } }))
      .statusCode,
  ).toBe(400);
});

it('keeps a large check responsive and reports limited fuzzy rows without a shortage', async () => {
  const room = await place(db, home, 'Workshop');
  await own(
    db,
    `INSERT INTO public.things (location_id, place_id, name, place_path)
     SELECT $1, $2, 'Common red steel screw ' || i, 'Workshop'
       FROM generate_series(1, 1200) i`,
    [home.id, room],
  );
  const body = {
    locationId: home.id,
    lines: Array.from({ length: 50 }, (_, i) => ({
      description: `Common red steel bolt ${i}`,
      quantity: 1,
    })),
  };
  const checking = call(app, path, { as: talia, body });
  const liveness = app.app.inject('/healthz');
  expect(await Promise.race([checking.then(() => 'bom'), liveness.then(() => 'health')])).toBe(
    'health',
  );
  expect((await liveness).statusCode).toBe(200);
  const response = BomCheckResult.parse(ok(await checking));
  expect(response.rows).toHaveLength(50);
  expect(response.rows[0]).toMatchObject({ status: 'missing', shortage: 1 });
  expect(response.rows.at(-1)).toMatchObject({ status: 'review', shortage: null, limited: true });
});
