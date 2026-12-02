import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FREEZEGUARD_ALERTS_URL,
  FREEZEGUARD_EVENTS,
  MAX_RING_POINTS,
  colorKeyOf,
  freezeAlertRow,
  freezeSnapshot,
  isHardFreeze,
  polygonsOfGeometry,
  usTimeZoneOfOffset,
  validTimeZone,
  zoneOfUrl,
  zonesToFetch,
} from './records.js';

const square = [
  [-100, 40],
  [-99, 40],
  [-99, 41],
  [-100, 41],
  [-100, 40],
];

test('asks NWS for exactly the five current cold-weather events', () => {
  assert.deepEqual(FREEZEGUARD_EVENTS, [
    'Freeze Warning',
    'Freeze Watch',
    'Extreme Cold Warning',
    'Extreme Cold Watch',
    'Cold Weather Advisory',
  ]);
  const url = new URL(FREEZEGUARD_ALERTS_URL);
  assert.equal(url.origin, 'https://api.weather.gov');
  assert.equal(url.pathname, '/alerts/active');
  assert.deepEqual(
    url.searchParams.get('event').split(','),
    FREEZEGUARD_EVENTS,
  );
  // Retired or non-NWS names would silently match nothing.
  assert.doesNotMatch(
    FREEZEGUARD_ALERTS_URL,
    /Wind%20Chill|Hard%20Freeze|Frost/,
  );
});

test('a Freeze Warning mentioning a hard freeze is a hard freeze, wherever it says so', () => {
  const warning = (fields) => ({ event: 'Freeze Warning', ...fields });
  assert.equal(
    isHardFreeze(warning({ headline: 'Hard Freeze Warning issued' })),
    true,
  );
  assert.equal(
    isHardFreeze(
      warning({
        parameters: { NWSheadline: ['HARD FREEZE WARNING IN EFFECT'] },
      }),
    ),
    true,
  );
  assert.equal(
    isHardFreeze(
      warning({ description: '* WHAT...A hard  freeze with lows near 20.' }),
    ),
    true,
  );
  assert.equal(
    isHardFreeze(warning({ headline: 'Freeze Warning issued' })),
    false,
  );
  assert.equal(isHardFreeze(warning({ description: 'Hardfreeze' })), false);
  // Only a Freeze Warning is tagged.
  assert.equal(
    isHardFreeze({ event: 'Freeze Watch', headline: 'Hard freeze possible' }),
    false,
  );
  assert.equal(isHardFreeze(null), false);
});

test('colour key: hard freeze first, then NWS severity, else Unknown', () => {
  assert.equal(
    colorKeyOf({ hardFreeze: true, severity: 'Minor' }),
    'hard-freeze',
  );
  assert.equal(colorKeyOf({ severity: 'Extreme' }), 'Extreme');
  assert.equal(colorKeyOf({ severity: 'Severe' }), 'Severe');
  assert.equal(colorKeyOf({ severity: 'Unknown' }), 'Unknown');
  assert.equal(colorKeyOf({ severity: 'nonsense' }), 'Unknown');
});

test('only NWS zone URLs name a zone to fetch', () => {
  assert.deepEqual(zoneOfUrl('https://api.weather.gov/zones/forecast/MNZ001'), {
    type: 'forecast',
    id: 'MNZ001',
    url: 'https://api.weather.gov/zones/forecast/MNZ001',
  });
  assert.equal(
    zoneOfUrl('https://api.weather.gov/zones/county/TXC485')?.id,
    'TXC485',
  );
  for (const bad of [
    'https://evil.example/zones/forecast/MNZ001',
    'http://api.weather.gov/zones/forecast/MNZ001',
    'https://api.weather.gov/zones/forecast/MNZ001/../../alerts',
    'https://api.weather.gov/zones/forecast/MNZ001?x=1',
    'https://api.weather.gov/zones/other/MNZ001',
    'https://api.weather.gov.evil.example/zones/forecast/MNZ001',
    42,
    null,
  ])
    assert.equal(zoneOfUrl(bad), null, String(bad));
});

test('polygons are rounded, deduplicated, capped and kept closed', () => {
  assert.deepEqual(
    polygonsOfGeometry({
      type: 'Polygon',
      coordinates: [
        [
          [-100.00001, 40.00002],
          [-100.0000001, 40.0000001],
          [-99, 40],
          [-99, 41],
          [-100, 40],
        ],
      ],
    }),
    [
      [
        [
          [-100, 40],
          [-99, 40],
          [-99, 41],
          [-100, 40],
        ],
      ],
    ],
  );
  // A coastline of thousands of points is thinned to the cap, still closed.
  const long = Array.from({ length: 5000 }, (_, i) => [
    -90 + Math.cos((i / 5000) * 2 * Math.PI),
    45 + Math.sin((i / 5000) * 2 * Math.PI),
  ]);
  long.push(long[0]);
  const [[ring]] = polygonsOfGeometry({ type: 'Polygon', coordinates: [long] });
  assert.ok(ring.length <= MAX_RING_POINTS + 1, `${ring.length} points`);
  assert.deepEqual(ring.at(-1), ring[0]);
  // MultiPolygon pieces each stand alone; broken rings and other types drop.
  assert.equal(
    polygonsOfGeometry({
      type: 'MultiPolygon',
      coordinates: [[square], [square]],
    }).length,
    2,
  );
  assert.deepEqual(
    polygonsOfGeometry({
      type: 'Polygon',
      coordinates: [
        [
          [0, 0],
          [1, 1],
        ],
      ],
    }),
    [],
  );
  assert.deepEqual(
    polygonsOfGeometry({ type: 'Point', coordinates: [0, 0] }),
    [],
  );
  assert.deepEqual(polygonsOfGeometry(null), []);
});

test('an alert uses its own polygon, else the shapes of its zones', () => {
  const feature = (geometry) => ({
    id: 'urn:oid:1',
    geometry,
    properties: {
      id: 'urn:oid:1',
      event: 'Freeze Warning',
      severity: 'Severe',
      headline: 'Hard Freeze Warning issued',
      areaDesc: 'Wichita, TX',
      onset: '2026-12-02T08:00:00-06:00',
      expires: '2026-12-02T15:00:00-06:00',
      affectedZones: [
        'https://api.weather.gov/zones/forecast/TXZ086',
        'https://api.weather.gov/zones/forecast/TXZ087',
        'https://evil.example/zones/forecast/TXZ088',
      ],
    },
  });
  const shapes = new Map([
    ['TXZ086', polygonsOfGeometry({ type: 'Polygon', coordinates: [square] })],
  ]);

  const zoned = freezeAlertRow(feature(null), shapes);
  assert.equal(zoned.hardFreeze, true);
  assert.equal(zoned.severity, 'Severe');
  assert.equal(zoned.onset, Date.parse('2026-12-02T14:00:00Z'));
  assert.deepEqual(zoned.zoneIds, ['TXZ086', 'TXZ087']);
  // TXZ087 has no shape yet: only TXZ086 is drawn.
  assert.equal(zoned.polygons.length, 1);
  assert.deepEqual(
    zonesToFetch(feature(null)).map((zone) => zone.id),
    ['TXZ086', 'TXZ087'],
  );

  const own = { type: 'Polygon', coordinates: [square] };
  assert.equal(freezeAlertRow(feature(own), new Map()).polygons.length, 1);
  assert.deepEqual(zonesToFetch(feature(own)), []);

  const other = feature(null);
  other.properties.event = 'Frost Advisory';
  assert.equal(freezeAlertRow(other), null);
});

test('the snapshot keeps valid rows once, with colour and card anchor', () => {
  const polygons = [[square]];
  const snapshot = freezeSnapshot(
    [
      {
        id: 'a',
        event: 'Freeze Warning',
        severity: 'Moderate',
        hardFreeze: true,
        polygons,
      },
      { id: 'a', event: 'Freeze Warning', polygons },
      {
        id: 'b',
        event: 'Extreme Cold Warning',
        severity: 'Extreme',
        polygons: [[[[0, 0]]]],
      },
      { id: 'c', event: 'Frost Advisory', polygons },
      { event: 'Freeze Watch', polygons },
      null,
    ],
    { fetchedAt: 5, stale: true, sample: true },
  );
  assert.deepEqual(
    snapshot.alerts.map(({ id, colorKey }) => [id, colorKey]),
    [
      ['a', 'hard-freeze'],
      ['b', 'Extreme'],
    ],
  );
  assert.deepEqual(snapshot.alerts[0].anchor, { lon: -99.5, lat: 40.5 });
  // A row whose polygons are all broken stays listed, undrawn, with no anchor.
  assert.deepEqual(snapshot.alerts[1].polygons, []);
  assert.equal(snapshot.alerts[1].anchor, null);
  assert.equal(snapshot.fetchedAt, 5);
  assert.equal(snapshot.stale, true);
  assert.equal(snapshot.sample, true);
  assert.deepEqual(freezeSnapshot(undefined).alerts, []);
});

test('an alert keeps the time zone of the place it covers', () => {
  // NWS writes times on the issuing office's clock; the offset names the zone.
  assert.equal(
    usTimeZoneOfOffset('2026-12-02T08:00:00-06:00'),
    'America/Chicago',
  );
  assert.equal(
    usTimeZoneOfOffset('2026-12-02T08:00:00-05:00'),
    'America/New_York',
  );
  assert.equal(
    usTimeZoneOfOffset('2026-07-02T08:00:00-05:00'),
    'America/Chicago',
  );
  assert.equal(
    usTimeZoneOfOffset('2026-12-02T08:00:00-10:00'),
    'Pacific/Honolulu',
  );
  assert.equal(usTimeZoneOfOffset('2026-12-02T08:00:00Z'), null);
  assert.equal(usTimeZoneOfOffset('2026-12-02T08:00:00+09:00'), null);
  assert.equal(usTimeZoneOfOffset(null), null);
  assert.equal(validTimeZone('America/Denver'), 'America/Denver');
  for (const bad of ['Mars/Olympus', '../etc', 'UTC; x', '', 7, null])
    assert.equal(validTimeZone(bad), null, String(bad));

  const feature = {
    id: 'a',
    geometry: null,
    properties: {
      id: 'a',
      event: 'Freeze Warning',
      onset: '2026-12-02T08:00:00-05:00',
      affectedZones: [
        'https://api.weather.gov/zones/forecast/TXZ001',
        'https://api.weather.gov/zones/forecast/TXZ086',
      ],
    },
  };
  // The first zone with a known zone wins over the onset's offset...
  const zoneTimeZones = new Map([['TXZ086', 'America/Chicago']]);
  assert.equal(
    freezeAlertRow(feature, new Map(), zoneTimeZones).timeZone,
    'America/Chicago',
  );
  // ...and the offset stands in when no zone says.
  assert.equal(freezeAlertRow(feature).timeZone, 'America/New_York');
  // The browser keeps only a zone this runtime knows.
  const [alert, bad] = freezeSnapshot([
    {
      id: 'x',
      event: 'Freeze Watch',
      timeZone: 'America/Chicago',
      polygons: [],
    },
    { id: 'y', event: 'Freeze Watch', timeZone: 'Nowhere/Land', polygons: [] },
  ]).alerts;
  assert.equal(alert.timeZone, 'America/Chicago');
  assert.equal(bad.timeZone, null);
});
