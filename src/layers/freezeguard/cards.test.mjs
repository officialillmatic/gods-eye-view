import test from 'node:test';
import assert from 'node:assert/strict';
import { buildFreezeAlertCard, freezeAlertName } from './cards.js';
import { recordRow } from '../../data/entityContext.js';

const alert = (fields) => ({
  id: 'a',
  event: 'Freeze Warning',
  severity: 'Severe',
  colorKey: 'Severe',
  areaDesc: 'Wichita, TX',
  // 02:00 UTC on Dec 3 is 8:00 PM on Dec 2 in Wichita Falls.
  onset: Date.parse('2026-12-03T02:00:00Z'),
  expires: Date.parse('2026-12-03T08:30:00Z'),
  ends: Date.parse('2026-12-03T15:00:00Z'),
  ...fields,
});

test('card times read on the clock of the place the alert covers', () => {
  const { details } = buildFreezeAlertCard(
    alert({ timeZone: 'America/Chicago' }),
  );
  assert.ok(
    details.includes('Onset: Wed, Dec 2, 8:00 PM CST'),
    details.join(' | '),
  );
  assert.ok(
    details.includes('Expires: Thu, Dec 3, 2:30 AM CST'),
    details.join(' | '),
  );
  assert.ok(
    details.includes('Ends: Thu, Dec 3, 9:00 AM CST'),
    details.join(' | '),
  );
  const east = buildFreezeAlertCard(
    alert({ timeZone: 'America/New_York' }),
  ).details;
  assert.ok(east.includes('Onset: Wed, Dec 2, 9:00 PM EST'), east.join(' | '));
});

test('lists name an alert by what it is and where, never by its id', () => {
  const hard = alert({
    id: 'sample:freezeguard:1',
    hardFreeze: true,
    areaDesc: 'Wichita, TX; Knox, TX; Oklahoma, OK (sample)',
  });
  assert.equal(freezeAlertName(hard), 'Hard freeze · Wichita, TX');
  assert.equal(
    freezeAlertName(
      alert({
        event: 'Extreme Cold Warning',
        areaDesc: 'West Polk, MN; Norman, MN',
      }),
    ),
    'Extreme Cold Warning · West Polk, MN',
  );
  assert.equal(freezeAlertName(alert({ areaDesc: null })), 'Freeze Warning');
  // The nearby list's row title is that name, as the layer hands it out.
  const row = recordRow('freezeguard', {
    id: hard.id,
    name: freezeAlertName(hard),
    lat: 33.9,
    lon: -98.5,
  });
  assert.equal(row.title, 'Hard freeze · Wichita, TX');
  assert.doesNotMatch(row.title, /sample:freezeguard/);
});
