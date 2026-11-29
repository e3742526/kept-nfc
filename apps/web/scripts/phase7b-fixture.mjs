export function inventoryFixture(count) {
  const account = '01911111-1111-7111-8111-111111111111';
  const location = '01911111-1111-7111-8111-111111111444';
  const room = '01911111-1111-7111-8111-111111111555';
  const asOf = '2026-11-29T00:00:00Z';
  const types = [{ id: 'fixture-type', name: 'Supplies', isContainer: false }];
  const tags = [{ id: 'fixture-category', name: 'Workshop' }];
  const locations = [
    {
      id: location,
      name: 'Fixture Workshop',
      kind: 'home',
      role: 'owner',
      ownerAccountId: account,
      effectiveModules: [],
      unplacedPlaceId: room,
    },
  ];
  const places = Array.from({ length: 8 }, (_, i) => ({
    id: i ? `01911111-1111-7111-8111-11111111155${i - 1}` : room,
    locationId: location,
    name: i ? `Shelf ${i}` : 'Unplaced',
    parentId: i > 1 ? '01911111-1111-7111-8111-111111111550' : null,
    kindKey: 'room',
    isUnplaced: i === 0,
    deleted: false,
    sort: i,
    icon: null,
  }));
  const things = Array.from({ length: count }, (_, i) => ({
    id: `01911111-1111-7111-8111-${100000000000 + i}`,
    name: `Fixture item ${String(i).padStart(5, '0')}`,
    locationId: location,
    placeId: places[i % places.length].id,
    containerId:
      i > 0 && i % 25 !== 0 ? `01911111-1111-7111-8111-${100000000000 + i - (i % 25)}` : null,
    typeId: types[0].id,
    isContainer: i % 25 === 0,
    reviewState: 'confirmed',
    lifecycle: i % 19 === 18 ? 'archived' : 'in_use',
    shortCode: null,
    aliases: { en: [`Workshop supply ${i}`] },
    labelPrinted: false,
    quantity: '1',
    lastSeenAt: null,
    locationUncertain: false,
    coverFileId: null,
    deleted: false,
    tagIds: i % 4 ? [] : [tags[0].id],
  }));
  const details = Object.fromEntries(
    things
      .filter((_, i) => i % 4 === 0)
      .map(({ id }, i) => [
        id,
        {
          id,
          notes: `Service note ${i}. ${'Check the fittings and return the tool to its marked shelf. '.repeat(18)}`,
          attachments: [{ id, name: `Workshop guide ${i}.pdf`, role: 'document' }],
        },
      ]),
  );
  const cache = {
    asOf,
    truncated: false,
    locations,
    places,
    things,
    types,
    tags,
    codes: [],
    legacyCodes: [],
    details,
    typesHash: 'fixture-types',
    tagsHash: 'fixture-tags',
  };
  return { account, epoch: 'phase7b-fixture', cache };
}
