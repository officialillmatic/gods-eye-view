/** Card model for one selected FreezeGuard alert. Pure — no Cesium types. */
import { formatDate, t } from '../../i18n/index.js';
import { FREEZEGUARD_COLOR_KEYS } from './records.js';

export const FREEZEGUARD_OVERLAY_SOURCE_ID = 'freezeguard';

const ALERT_TIME = Object.freeze({
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  hour: 'numeric',
  minute: '2-digit',
  timeZoneName: 'short',
});

/**
 * An alert time on the clock of the place it covers ("Wed, Dec 2, 8:30 PM
 * CST"), not the viewer's; the viewer's zone only when the alert has none.
 */
const alertTime = (ms, timeZone) =>
  formatDate(ms, timeZone ? { ...ALERT_TIME, timeZone } : ALERT_TIME);
const AREA_MAX = 160;

const colorOf = (key) =>
  FREEZEGUARD_COLOR_KEYS.find((entry) => entry.key === key)?.color ??
  FREEZEGUARD_COLOR_KEYS.at(-1).color;

/** NWS severity in the UI language; others as sent. */
function severityLabel(severity) {
  const entry = FREEZEGUARD_COLOR_KEYS.find(({ key }) => key === severity);
  return entry ? t(entry.label) : t('Unknown');
}

/**
 * The name lists show for an alert: what it is and where it starts, e.g.
 * "Hard freeze · Wichita, TX" or "Freeze Warning · North Fulton, GA".
 */
export function freezeAlertName(alert) {
  const what = alert.hardFreeze ? t('Hard freeze') : alert.event;
  const area =
    typeof alert.areaDesc === 'string'
      ? alert.areaDesc.split(';')[0].trim()
      : '';
  return area ? `${what} · ${area}` : what;
}

/**
 * The overlay-host entry for one selected alert: event, area, onset and
 * expiry. The caller adds `position`.
 */
export function buildFreezeAlertCard(alert) {
  const details = [];
  if (alert.hardFreeze) details.push(t('HARD FREEZE: burst-pipe risk'));
  details.push(
    t('Severity: {severity}', { severity: severityLabel(alert.severity) }),
  );
  if (alert.areaDesc) {
    const area =
      alert.areaDesc.length > AREA_MAX
        ? `${alert.areaDesc.slice(0, AREA_MAX - 1)}…`
        : alert.areaDesc;
    details.push(t('Area: {area}', { area }));
  }
  if (alert.onset != null)
    details.push(
      t('Onset: {time}', { time: alertTime(alert.onset, alert.timeZone) }),
    );
  if (alert.expires != null)
    details.push(
      t('Expires: {time}', { time: alertTime(alert.expires, alert.timeZone) }),
    );
  if (alert.ends != null && alert.ends !== alert.expires)
    details.push(
      t('Ends: {time}', { time: alertTime(alert.ends, alert.timeZone) }),
    );
  if (alert.senderName) details.push(alert.senderName);
  const event = alert.event.toUpperCase();
  return {
    id: `freezeguard-card:${alert.id}`,
    selected: true,
    interactive: false,
    title: alert.hardFreeze ? t('{event} · HARD FREEZE', { event }) : event,
    details,
    accent: colorOf(alert.colorKey),
    priority: Number.MAX_SAFE_INTEGER,
    gapPx: 15,
    verticalOnly: true,
    placement: 'above',
  };
}
