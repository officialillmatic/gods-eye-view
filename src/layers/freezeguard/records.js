/**
 * FreezeGuard records: NWS cold-weather alerts as drawable rows. Pure — no
 * Cesium, no catalogs — so the server proxy and the browser share it.
 */
import { msg } from '../../i18n/marker.js';

/**
 * The NWS event names FreezeGuard asks for, checked against
 * https://api.weather.gov/alerts/types on 2026-12-01. The API ignores names
 * it does not know, so a retired name would silently match nothing: the
 * Wind Chill products were renamed in October 2024 and "Hard Freeze Warning"
 * is not an NWS event (a hard freeze goes out as a Freeze Warning, see
 * `isHardFreeze`).
 */
export const FREEZEGUARD_EVENTS = Object.freeze([
  'Freeze Warning',
  'Freeze Watch',
  'Extreme Cold Warning',
  'Extreme Cold Watch',
  'Cold Weather Advisory',
]);
const EVENTS = new Set(FREEZEGUARD_EVENTS);

/** The live alerts query, every event above in one request. */
export const FREEZEGUARD_ALERTS_URL =
  'https://api.weather.gov/alerts/active?event=' +
  FREEZEGUARD_EVENTS.map(encodeURIComponent).join(',');

/**
 * Colour keys, in legend order. A Freeze Warning that calls itself a hard
 * freeze gets its own colour ahead of severity: it is the alert that bursts
 * pipes.
 */
export const FREEZEGUARD_COLOR_KEYS = Object.freeze([
  Object.freeze({
    key: 'hard-freeze',
    color: '#a855f7',
    label: msg('Hard freeze'),
  }),
  Object.freeze({ key: 'Extreme', color: '#d03b3b', label: msg('Extreme') }),
  Object.freeze({ key: 'Severe', color: '#ec835a', label: msg('Severe') }),
  Object.freeze({ key: 'Moderate', color: '#fab219', label: msg('Moderate') }),
  Object.freeze({ key: 'Minor', color: '#3fa7d6', label: msg('Minor') }),
  Object.freeze({ key: 'Unknown', color: '#a0aec0', label: msg('Unknown') }),
]);
const SEVERITIES = new Set(['Extreme', 'Severe', 'Moderate', 'Minor']);

const HARD_FREEZE = /\bhard\s+freeze\b/i;

/**
 * Whether an alert is a hard freeze: a Freeze Warning whose headline (or
 * NWSheadline parameter) or description mentions "hard freeze".
 */
export function isHardFreeze(properties) {
  if (properties?.event !== 'Freeze Warning') return false;
  const nwsHeadline = properties.parameters?.NWSheadline;
  const text = [
    properties.headline,
    ...(Array.isArray(nwsHeadline) ? nwsHeadline : []),
    properties.description,
  ]
    .filter((part) => typeof part === 'string')
    .join('\n');
  return HARD_FREEZE.test(text);
}

/** The colour key of a row: hard freeze first, then its NWS severity. */
export function colorKeyOf(row) {
  if (row?.hardFreeze === true) return 'hard-freeze';
  return SEVERITIES.has(row?.severity) ? row.severity : 'Unknown';
}

const ZONE_URL =
  /^https:\/\/api\.weather\.gov\/zones\/(forecast|county|fire|public)\/([A-Z]{2}[CZ]\d{3})$/;

/**
 * The zone an affectedZones URL names, or null. Only the NWS zone routes
 * match, so the proxy never fetches a URL the feed made up.
 * @returns {{type: string, id: string, url: string} | null}
 */
export function zoneOfUrl(url) {
  const match = typeof url === 'string' ? ZONE_URL.exec(url) : null;
  return match ? { type: match[1], id: match[2], url } : null;
}

/** Coordinates kept to 3 decimals (~110 m): plenty at globe scale. */
const round = (value) => Math.round(value * 1000) / 1000;
/** Longest ring sent; coastal zones run to thousands of points. */
export const MAX_RING_POINTS = 400;

function simplifyRing(ring) {
  if (!Array.isArray(ring)) return null;
  const out = [];
  for (const point of ring) {
    if (!Array.isArray(point)) return null;
    const [lon, lat] = point;
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) return null;
    const next = [round(lon), round(lat)];
    const last = out.at(-1);
    if (last && last[0] === next[0] && last[1] === next[1]) continue;
    out.push(next);
  }
  if (out.length > MAX_RING_POINTS) {
    const step = Math.ceil(out.length / MAX_RING_POINTS);
    const thinned = out.filter((_, index) => index % step === 0);
    // Keep the ring closed, without repeating the closing point.
    if (thinned.at(-1) !== out.at(-1)) thinned.push(out.at(-1));
    out.splice(0, out.length, ...thinned);
  }
  // A closed ring needs three corners plus the closing point.
  return out.length >= 4 ? out : null;
}

/**
 * A GeoJSON Polygon or MultiPolygon as `[outer, ...holes]` polygons of
 * `[lon, lat]` rings, simplified. Anything else is no polygons.
 */
export function polygonsOfGeometry(geometry) {
  const polygons =
    geometry?.type === 'Polygon'
      ? [geometry.coordinates]
      : geometry?.type === 'MultiPolygon'
        ? geometry.coordinates
        : [];
  const result = [];
  for (const rings of Array.isArray(polygons) ? polygons : []) {
    if (!Array.isArray(rings)) continue;
    const [outer, ...holes] = rings.map(simplifyRing);
    if (!outer) continue;
    result.push([outer, ...holes.filter(Boolean)]);
  }
  return result;
}

const text = (value, max) =>
  typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null;
const time = (value) => {
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
};

/** An IANA time zone name this runtime knows, else null. */
export function validTimeZone(name) {
  if (
    typeof name !== 'string' ||
    !/^[A-Za-z_]+(?:\/[A-Za-z_+-]+){1,2}$/.test(name)
  )
    return null;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: name });
    return name;
  } catch {
    return null;
  }
}

/** US time zones NWS serves, in the order a bare UTC offset is matched. */
const US_TIME_ZONES = Object.freeze([
  'America/New_York',
  'America/Chicago',
  'America/Denver',
  'America/Phoenix',
  'America/Los_Angeles',
  'America/Anchorage',
  'Pacific/Honolulu',
  'America/Puerto_Rico',
  'Pacific/Guam',
  'Pacific/Pago_Pago',
]);

/** A zone's UTC offset in minutes at `ms`, from "GMT-06:00". */
function offsetMinutesAt(zone, ms) {
  const name = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    timeZoneName: 'longOffset',
  })
    .formatToParts(ms)
    .find((part) => part.type === 'timeZoneName')?.value;
  const match = /GMT([+-])(\d{2}):(\d{2})/.exec(name ?? '');
  if (!match) return 0;
  return (
    (match[1] === '-' ? -1 : 1) * (Number(match[2]) * 60 + Number(match[3]))
  );
}

/**
 * The US time zone an NWS time is written in, from its UTC offset at that
 * instant ("2026-12-02T08:00:00-06:00" → America/Chicago). Null without one.
 */
export function usTimeZoneOfOffset(iso) {
  const match =
    typeof iso === 'string' ? /([+-])(\d{2}):(\d{2})$/.exec(iso) : null;
  const ms = Date.parse(iso);
  if (!match || !Number.isFinite(ms)) return null;
  const offset =
    (match[1] === '-' ? -1 : 1) * (Number(match[2]) * 60 + Number(match[3]));
  return (
    US_TIME_ZONES.find((zone) => offsetMinutesAt(zone, ms) === offset) ?? null
  );
}

/**
 * One alert row from an NWS alert feature. Its polygons are its own
 * geometry when it has one, else its zones' (`zoneShapes`: zone id →
 * polygons; zones without a shape are left out). Its time zone is its first
 * zone's (`zoneTimeZones`: zone id → IANA name), else the one its onset is
 * written in.
 */
export function freezeAlertRow(
  feature,
  zoneShapes = new Map(),
  zoneTimeZones = new Map(),
) {
  const properties = feature?.properties;
  if (!properties || !EVENTS.has(properties.event)) return null;
  const id = text(properties.id ?? feature.id, 300);
  if (!id) return null;
  const zones = (
    Array.isArray(properties.affectedZones) ? properties.affectedZones : []
  )
    .map(zoneOfUrl)
    .filter(Boolean);
  const own = polygonsOfGeometry(feature.geometry);
  const polygons = own.length
    ? own
    : zones.flatMap((zone) => zoneShapes.get(zone.id) ?? []);
  return {
    id,
    event: properties.event,
    severity: SEVERITIES.has(properties.severity) ? properties.severity : null,
    hardFreeze: isHardFreeze(properties),
    headline: text(properties.headline, 400),
    areaDesc: text(properties.areaDesc, 2000),
    senderName: text(properties.senderName, 120),
    sent: time(properties.sent),
    onset: time(properties.onset ?? properties.effective),
    expires: time(properties.expires),
    ends: time(properties.ends),
    timeZone:
      zones
        .map((zone) => validTimeZone(zoneTimeZones.get(zone.id)))
        .find(Boolean) ??
      usTimeZoneOfOffset(properties.onset ?? properties.effective),
    zoneIds: zones.map((zone) => zone.id),
    polygons,
  };
}

/** The zones an alert needs fetched: none when it carries its own shape. */
export function zonesToFetch(feature) {
  if (polygonsOfGeometry(feature?.geometry).length) return [];
  const zones = feature?.properties?.affectedZones;
  return (Array.isArray(zones) ? zones : []).map(zoneOfUrl).filter(Boolean);
}

function validRing(ring) {
  return (
    Array.isArray(ring) &&
    ring.length >= 4 &&
    ring.every(
      (point) =>
        Array.isArray(point) &&
        Number.isFinite(point[0]) &&
        Number.isFinite(point[1]),
    )
  );
}

/** Where an alert's card stands: the mean of its first outer ring. */
function anchorOf(polygons) {
  const outer = polygons[0]?.[0];
  if (!outer) return null;
  // The closing point repeats the first; leave it out of the mean.
  const points = outer.slice(0, -1);
  const lon = points.reduce((sum, [x]) => sum + x, 0) / points.length;
  const lat = points.reduce((sum, [, y]) => sum + y, 0) / points.length;
  return { lon, lat };
}

/**
 * The snapshot the layer draws, from the proxy's rows. Rows that are not
 * objects with an id are dropped; polygons that are not rings are dropped.
 */
export function freezeSnapshot(
  rows,
  { fetchedAt = null, stale = false, sample = false } = {},
) {
  const alerts = [];
  const seen = new Set();
  for (const row of Array.isArray(rows) ? rows : []) {
    if (typeof row?.id !== 'string' || seen.has(row.id)) continue;
    if (!EVENTS.has(row.event)) continue;
    seen.add(row.id);
    const polygons = (Array.isArray(row.polygons) ? row.polygons : []).filter(
      (rings) => Array.isArray(rings) && rings.length && rings.every(validRing),
    );
    alerts.push({
      ...row,
      hardFreeze: row.hardFreeze === true,
      timeZone: validTimeZone(row.timeZone),
      polygons,
      colorKey: colorKeyOf(row),
      anchor: anchorOf(polygons),
    });
  }
  return {
    alerts,
    fetchedAt: Number.isFinite(fetchedAt) ? fetchedAt : null,
    stale: stale === true,
    sample: sample === true,
  };
}
