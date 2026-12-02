import test from 'node:test';
import assert from 'node:assert/strict';
import {
  freezeguardProxy,
  freezeguardSampleEnabled,
  freezeguardUserAgent,
} from './freezeguard.js';
import { FREEZEGUARD_ALERTS_URL } from '../../src/layers/freezeguard/records.js';

const square = [
  [
    [-100, 40],
    [-99, 40],
    [-99, 41],
    [-100, 41],
    [-100, 40],
  ],
];

const alertFeature = (id, zones, geometry = null) => ({
  id,
  geometry,
  properties: {
    id,
    event: 'Freeze Warning',
    severity: 'Moderate',
    headline: 'Freeze Warning issued',
    areaDesc: 'Somewhere',
    onset: '2026-12-02T08:00:00Z',
    expires: '2026-12-02T15:00:00Z',
    affectedZones: zones.map(
      (z) => `https://api.weather.gov/zones/forecast/${z}`,
    ),
  },
});

/** A fake NWS: alerts and zones from tables; records every request. */
function fakeNws({ alerts = [], zones = {}, down = false } = {}) {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    if (down) return new Response('down', { status: 503 });
    if (url === FREEZEGUARD_ALERTS_URL)
      return Response.json({ type: 'FeatureCollection', features: alerts });
    const zone = /\/zones\/forecast\/(\w+)$/.exec(url)?.[1];
    if (zone && zones[zone])
      return Response.json({
        properties: { timeZone: ['America/Chicago'] },
        geometry: { type: 'Polygon', coordinates: zones[zone] },
      });
    return new Response('{}', { status: 404 });
  };
  return {
    calls,
    fetchImpl,
    set down(value) {
      down = value;
    },
  };
}

/** The dev (or preview) handler, and a GET helper answering {status, body}. */
function mount(plugin, { preview = false } = {}) {
  let handler;
  const middlewares = { use: (_path, fn) => (handler = fn) };
  if (preview) plugin.configurePreviewServer({ middlewares });
  else plugin.configureServer({ middlewares });
  return async (url = '/', method = 'GET') => {
    let status;
    let headers;
    let body = '';
    await handler(
      { method, url, socket: { remoteAddress: '127.0.0.1' } },
      {
        destroyed: false,
        writeHead(code, head) {
          status = code;
          headers = head;
        },
        end(text) {
          body = text;
        },
      },
    );
    return { status, headers, body: body ? JSON.parse(body) : null };
  };
}

test('User-Agent carries FREEZEGUARD_CONTACT, else the generic fallback', () => {
  assert.equal(freezeguardUserAgent({}), 'freezeguard (gods-eye-view fork)');
  assert.equal(
    freezeguardUserAgent({ FREEZEGUARD_CONTACT: '   ' }),
    'freezeguard (gods-eye-view fork)',
  );
  assert.equal(
    freezeguardUserAgent({ FREEZEGUARD_CONTACT: 'ops@example.test' }),
    'freezeguard (ops@example.test)',
  );
  // A value cannot split the header.
  assert.equal(
    freezeguardUserAgent({
      FREEZEGUARD_CONTACT: 'a@example.test\r\nX-Evil: 1',
    }),
    'freezeguard (a@example.testX-Evil: 1)',
  );
});

test('sample alerts need the dev server, FREEZEGUARD_SAMPLE=1 and a non-production NODE_ENV', () => {
  const on = { FREEZEGUARD_SAMPLE: '1' };
  assert.equal(freezeguardSampleEnabled({ env: on, devServer: true }), true);
  assert.equal(freezeguardSampleEnabled({ env: on, devServer: false }), false);
  assert.equal(freezeguardSampleEnabled({ env: {}, devServer: true }), false);
  assert.equal(
    freezeguardSampleEnabled({
      env: { FREEZEGUARD_SAMPLE: 'true' },
      devServer: true,
    }),
    false,
  );
  assert.equal(
    freezeguardSampleEnabled({
      env: { ...on, NODE_ENV: 'production' },
      devServer: true,
    }),
    false,
  );
});

test('live alerts are drawn from their zones, fetched once with the NWS User-Agent', async () => {
  const nws = fakeNws({
    alerts: [
      alertFeature('a', ['TXZ086', 'TXZ999']),
      alertFeature('b', [], { type: 'Polygon', coordinates: square }),
    ],
    zones: { TXZ086: square },
  });
  const get = mount(
    freezeguardProxy({
      fetchImpl: nws.fetchImpl,
      env: { FREEZEGUARD_CONTACT: 'ops@example.test' },
    }),
  );
  const first = await get();
  assert.equal(first.status, 200);
  assert.equal(first.body.sample, undefined);
  assert.deepEqual(
    first.body.rows.map(({ id, polygons, timeZone }) => [
      id,
      polygons.length,
      timeZone,
    ]),
    [
      // a takes its zone's time zone; b, with no zone fetched and a UTC
      // onset, has none (the card then falls back to the viewer's clock).
      ['a', 1, 'America/Chicago'],
      ['b', 1, null],
    ],
  );
  for (const { options } of nws.calls)
    assert.equal(
      options.headers['User-Agent'],
      'freezeguard (ops@example.test)',
    );
  // Alerts once, TXZ086 and the missing TXZ999 once each; alert b has its own shape.
  assert.deepEqual(
    nws.calls
      .map(({ url }) => url.replace('https://api.weather.gov', ''))
      .sort(),
    [
      FREEZEGUARD_ALERTS_URL.replace('https://api.weather.gov', ''),
      '/zones/forecast/TXZ086',
      '/zones/forecast/TXZ999',
    ].sort(),
  );
  // Within the cache window nothing is asked again.
  await get();
  assert.equal(nws.calls.length, 3);
});

test('NWS down: the last snapshot is served stale; with none, a 502 without upstream text', async () => {
  let clock = 0;
  const nws = fakeNws({
    alerts: [alertFeature('a', ['TXZ086'])],
    zones: { TXZ086: square },
  });
  const get = mount(
    freezeguardProxy({ fetchImpl: nws.fetchImpl, now: () => clock, env: {} }),
  );
  assert.equal((await get()).status, 200);
  nws.down = true;
  clock += 6 * 60_000;
  const stale = await get();
  assert.equal(stale.status, 200);
  assert.equal(stale.body.stale, true);
  assert.equal(stale.body.rows.length, 1);
  // Past three hours the old snapshot is no longer served.
  clock += 3 * 60 * 60_000;
  assert.deepEqual(await get(), {
    status: 502,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
    },
    body: { error: 'freezeguard_unavailable' },
  });

  const cold = fakeNws({ down: true });
  const coldGet = mount(
    freezeguardProxy({ fetchImpl: cold.fetchImpl, env: {} }),
  );
  assert.equal((await coldGet()).status, 502);
});

test('sample mode: dev server answers sample rows; preview never does, even with the switch on', async () => {
  const env = { FREEZEGUARD_SAMPLE: '1' };
  const devNws = fakeNws({ zones: { TXZ086: square, GAZ033: square } });
  const dev = await mount(
    freezeguardProxy({ fetchImpl: devNws.fetchImpl, env }),
  )();
  assert.equal(dev.status, 200);
  assert.equal(dev.body.sample, true);
  assert.ok(dev.body.rows.length >= 5);
  assert.ok(dev.body.rows.every((row) => row.id.startsWith('sample:')));
  assert.ok(dev.body.rows.some((row) => row.hardFreeze));
  // Every sample alert reads on a US clock, as real ones do.
  assert.ok(
    dev.body.rows.every((row) => /^(America|Pacific)\//.test(row.timeZone)),
  );
  // The live alerts feed is never asked in sample mode.
  assert.ok(!devNws.calls.some(({ url }) => url === FREEZEGUARD_ALERTS_URL));

  const previewNws = fakeNws();
  const preview = await mount(
    freezeguardProxy({ fetchImpl: previewNws.fetchImpl, env }),
    {
      preview: true,
    },
  )();
  assert.equal(preview.status, 200);
  assert.equal(preview.body.sample, undefined);
  assert.deepEqual(preview.body.rows, []);
  assert.deepEqual(
    previewNws.calls.map(({ url }) => url),
    [FREEZEGUARD_ALERTS_URL],
  );

  const prodNws = fakeNws();
  const prod = await mount(
    freezeguardProxy({
      fetchImpl: prodNws.fetchImpl,
      env: { ...env, NODE_ENV: 'production' },
    }),
  )();
  assert.equal(prod.body.sample, undefined);
});

test('only GET / is served', async () => {
  const get = mount(
    freezeguardProxy({ fetchImpl: fakeNws().fetchImpl, env: {} }),
  );
  assert.equal((await get('/', 'POST')).status, 405);
  assert.equal((await get('/zones/forecast/MNZ001')).status, 404);
});
