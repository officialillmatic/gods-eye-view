// Made-up FreezeGuard alerts for checking the layer on screen while no real
// cold alert is active. Served only by the dev server with FREEZEGUARD_SAMPLE=1
// (freezeguard.js `freezeguardSampleEnabled`); nothing in src/ imports this, so
// it never reaches a browser build. The zone codes are real NWS forecast zones,
// so their shapes come through the same live zone lookup as real alerts.

const HOUR_MS = 3_600_000;
const zone = (id) => `https://api.weather.gov/zones/forecast/${id}`;

/** "2026-12-02T08:00:00-06:00": the instant on `timeZone`'s clock, as NWS writes it. */
function nwsTime(ms, timeZone) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      timeZoneName: 'longOffset',
    })
      .formatToParts(ms)
      .map(({ type, value }) => [type, value]),
  );
  const offset = parts.timeZoneName.replace('GMT', '') || '+00:00';
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}${offset}`;
}

/** Sample alert features shaped like api.weather.gov/alerts/active, timed around `nowMs`. */
export function freezeguardSampleFeatures(nowMs) {
  const alert = (n, fields) => {
    // Times on the issuing office's clock, as NWS writes them.
    const at = (hours) => nwsTime(nowMs + hours * HOUR_MS, fields.timeZone);
    return {
      id: `sample:freezeguard:${n}`,
      type: 'Feature',
      geometry: fields.geometry ?? null,
      properties: {
        id: `sample:freezeguard:${n}`,
        senderName: 'SAMPLE DATA (not an NWS alert)',
        sent: at(-1),
        effective: at(-1),
        onset: at(fields.onsetH),
        expires: at(fields.onsetH + 6),
        ends: at(fields.onsetH + 12),
        description:
          'SAMPLE: made-up alert for checking the FreezeGuard layer.',
        ...fields.properties,
        affectedZones: (fields.zones ?? []).map(zone),
      },
    };
  };
  return [
    alert(1, {
      timeZone: 'America/Chicago',
      onsetH: 6,
      zones: ['TXZ086', 'TXZ087', 'OKZ025'],
      properties: {
        event: 'Freeze Warning',
        severity: 'Severe',
        headline:
          'SAMPLE: Hard Freeze Warning issued for north Texas and central Oklahoma',
        areaDesc: 'Wichita, TX; Knox, TX; Oklahoma, OK (sample)',
        parameters: { NWSheadline: ['HARD FREEZE WARNING IN EFFECT (SAMPLE)'] },
      },
    }),
    alert(2, {
      timeZone: 'America/New_York',
      onsetH: 8,
      zones: ['GAZ033', 'GAZ034', 'ALZ019'],
      properties: {
        event: 'Freeze Warning',
        severity: 'Moderate',
        headline: 'SAMPLE: Freeze Warning issued for north Georgia and Alabama',
        areaDesc: 'North Fulton, GA; Gwinnett, GA; Calhoun, AL (sample)',
      },
    }),
    alert(3, {
      timeZone: 'America/Chicago',
      onsetH: 2,
      zones: ['MNZ001', 'MNZ002', 'NDZ008'],
      properties: {
        event: 'Extreme Cold Warning',
        severity: 'Extreme',
        headline:
          'SAMPLE: Extreme Cold Warning issued for the Red River Valley',
        areaDesc: 'West Polk, MN; Norman, MN; Pembina, ND (sample)',
      },
    }),
    alert(4, {
      timeZone: 'America/New_York',
      onsetH: 30,
      // MTZ045 does not exist: the layer must skip it and draw the rest.
      zones: ['MIZ001', 'MTZ045'],
      properties: {
        event: 'Extreme Cold Watch',
        severity: 'Severe',
        headline:
          'SAMPLE: Extreme Cold Watch issued for the Keweenaw Peninsula',
        areaDesc: 'Keweenaw, MI (sample)',
      },
    }),
    alert(5, {
      timeZone: 'America/Chicago',
      onsetH: 4,
      zones: ['WIZ003'],
      properties: {
        event: 'Cold Weather Advisory',
        severity: 'Minor',
        headline: 'SAMPLE: Cold Weather Advisory issued for northern Wisconsin',
        areaDesc: 'Ashland, WI (sample)',
      },
    }),
    alert(6, {
      timeZone: 'America/Chicago',
      onsetH: 20,
      // A storm-style alert with its own polygon and no zones.
      geometry: {
        type: 'Polygon',
        coordinates: [
          [
            [-86.5, 30.45],
            [-85.0, 30.45],
            [-84.9, 31.0],
            [-86.6, 31.0],
            [-86.5, 30.45],
          ],
        ],
      },
      properties: {
        event: 'Freeze Watch',
        severity: 'Moderate',
        headline: 'SAMPLE: Freeze Watch issued for the Florida Panhandle',
        areaDesc: 'Florida Panhandle (sample)',
      },
    }),
  ];
}
