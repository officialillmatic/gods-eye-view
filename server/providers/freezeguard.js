import {
  FREEZEGUARD_ALERTS_URL,
  freezeAlertRow,
  polygonsOfGeometry,
  validTimeZone,
  zonesToFetch,
} from '../../src/layers/freezeguard/records.js';
import { freezeguardSampleFeatures } from './freezeguardSample.js';
import { coalesceProxyRequest, readResponseJsonCapped } from './common/http.js';
import { makeRateLimiter, clientKey } from './common/rate-limit.js';

// NWS active cold-weather alerts (public domain, keyless). Winter products are
// issued for whole forecast zones and arrive with `geometry: null`, so each
// alert's zones are fetched once and kept: zone boundaries change about yearly.

const MIB = 1024 * 1024;
/** How long one alert snapshot answers before NWS is asked again. */
const ALERTS_TTL_MS = 5 * 60_000;
/** Longest a failed refresh keeps serving the last snapshot, marked stale. */
const STALE_MAX_MS = 3 * 60 * 60_000;
const ZONE_TTL_MS = 7 * 24 * 60 * 60_000;
/** A zone NWS says does not exist is not asked for again for a day. */
const MISSING_ZONE_TTL_MS = 24 * 60 * 60_000;
const MAX_ZONE_CACHE = 4000;
/** Zones fetched for one snapshot at most; the rest wait for the next. */
const MAX_ZONES_PER_REFRESH = 800;
const ZONE_CONCURRENCY = 6;
const FALLBACK_USER_AGENT = 'freezeguard (gods-eye-view fork)';

/**
 * The User-Agent NWS asks API clients to send. The contact comes from the
 * operator's FREEZEGUARD_CONTACT (in the git-ignored .env), never from code.
 * Control characters are removed so the value cannot split the header.
 */
export function freezeguardUserAgent(env = process.env) {
  const contact = String(env.FREEZEGUARD_CONTACT ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim()
    .slice(0, 200);
  return contact ? `freezeguard (${contact})` : FALLBACK_USER_AGENT;
}

/**
 * Whether sample alerts may be served: only on the dev server, only when the
 * operator sets FREEZEGUARD_SAMPLE=1, and never with NODE_ENV=production.
 * The preview server (a production build) always serves live alerts.
 */
export function freezeguardSampleEnabled({ env = process.env, devServer }) {
  return (
    devServer === true &&
    env.FREEZEGUARD_SAMPLE === '1' &&
    env.NODE_ENV !== 'production'
  );
}

/** Fixed-origin, bounded NWS freeze-alert route for dev and preview. */
export function freezeguardProxy({
  fetchImpl = (...args) => globalThis.fetch(...args),
  now = () => Date.now(),
  env = process.env,
} = {}) {
  const snapshots = new Map();
  const zones = new Map();
  const inFlight = new Map();
  const allow = makeRateLimiter({ windowMs: 60_000, max: 30, globalMax: 600 });

  async function upstream(url, cap, timeout) {
    const signal = AbortSignal.timeout(timeout);
    const response = await fetchImpl(url, {
      signal,
      redirect: 'error',
      headers: {
        Accept: 'application/geo+json',
        'User-Agent': freezeguardUserAgent(env),
      },
    });
    if (response.status === 404) {
      await response.body?.cancel();
      return { missing: true };
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error('upstream_unavailable');
    }
    return { payload: await readResponseJsonCapped(response, cap, signal) };
  }

  /**
   * The zone's polygons and IANA time zone, from the cache or NWS; null when
   * unavailable.
   */
  async function zoneShape(zone) {
    const cached = zones.get(zone.id);
    if (cached && now() < cached.until) return cached;
    try {
      const { payload, missing } = await upstream(zone.url, 4 * MIB, 15_000);
      const polygons = missing ? [] : polygonsOfGeometry(payload?.geometry);
      const timeZone = missing
        ? null
        : validTimeZone(payload?.properties?.timeZone?.[0]);
      const entry = {
        polygons,
        timeZone,
        until: now() + (missing ? MISSING_ZONE_TTL_MS : ZONE_TTL_MS),
      };
      zones.delete(zone.id);
      zones.set(zone.id, entry);
      while (zones.size > MAX_ZONE_CACHE)
        zones.delete(zones.keys().next().value);
      return entry;
    } catch {
      // One zone failing leaves that zone undrawn, not the whole snapshot.
      return cached ?? null;
    }
  }

  async function zoneShapes(features) {
    const wanted = new Map();
    for (const feature of features)
      for (const zone of zonesToFetch(feature))
        if (wanted.size < MAX_ZONES_PER_REFRESH) wanted.set(zone.id, zone);
    const shapes = new Map();
    const timeZones = new Map();
    const queue = [...wanted.values()];
    const worker = async () => {
      for (let zone = queue.shift(); zone; zone = queue.shift()) {
        const entry = await zoneShape(zone);
        if (entry?.polygons?.length) shapes.set(zone.id, entry.polygons);
        if (entry?.timeZone) timeZones.set(zone.id, entry.timeZone);
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(ZONE_CONCURRENCY, queue.length) }, worker),
    );
    return { shapes, timeZones };
  }

  async function fetchSnapshot(sample) {
    let features;
    if (sample) features = freezeguardSampleFeatures(now());
    else {
      const { payload } = await upstream(
        FREEZEGUARD_ALERTS_URL,
        16 * MIB,
        20_000,
      );
      if (!Array.isArray(payload?.features)) throw new Error('invalid_alerts');
      features = payload.features;
    }
    const { shapes, timeZones } = await zoneShapes(features);
    const rows = features
      .map((feature) => freezeAlertRow(feature, shapes, timeZones))
      .filter(Boolean);
    return { fetchedAt: now(), rows, ...(sample ? { sample: true } : {}) };
  }

  async function acquire(key, load) {
    const previous = snapshots.get(key);
    if (previous && now() - previous.savedAt < ALERTS_TTL_MS)
      return { value: previous.value, stale: false };
    try {
      const { promise } = coalesceProxyRequest(inFlight, key, async () => {
        const value = await load();
        snapshots.set(key, { value, savedAt: now() });
        return value;
      });
      return { value: await promise, stale: false };
    } catch (error) {
      if (previous && now() - previous.savedAt <= STALE_MAX_MS)
        return { value: previous.value, stale: true };
      throw error;
    }
  }

  function createHandler({ devServer }) {
    return async function handler(req, res) {
      const json = (status, value) => {
        if (res.destroyed) return;
        res.writeHead(status, {
          'Content-Type': 'application/json',
          'Cache-Control': 'no-store',
          ...(status === 405 ? { Allow: 'GET' } : {}),
          ...(status === 429 ? { 'Retry-After': '60' } : {}),
        });
        res.end(JSON.stringify(value));
      };
      if (req.method !== 'GET')
        return json(405, { error: 'method_not_allowed' });
      const path = (req.url || '/').split('?')[0];
      if (path !== '/' && path !== '')
        return json(404, { error: 'unknown_route' });
      if (!allow(clientKey(req))) return json(429, { error: 'rate_limited' });
      const sample = freezeguardSampleEnabled({ env, devServer });
      try {
        const { value, stale } = await acquire(sample ? 'sample' : 'live', () =>
          fetchSnapshot(sample),
        );
        json(200, stale ? { ...value, stale: true } : value);
      } catch {
        json(502, { error: 'freezeguard_unavailable' });
      }
    };
  }

  return {
    name: 'freezeguard',
    configureServer({ middlewares }) {
      middlewares.use('/api/freezeguard', createHandler({ devServer: true }));
    },
    configurePreviewServer({ middlewares }) {
      middlewares.use('/api/freezeguard', createHandler({ devServer: false }));
    },
  };
}
