import { fromDegrees } from '../../geo/ellipsoid.js';
import { hexColor } from '../../render/color.js';
import { drawOf } from '../../render/rendererOf.js';
import { msg, t } from '../../i18n/index.js';
import { inputFor as defaultInputFor } from '../../input/dispatcher.js';
import { analystRecordLimit } from '../../data/analystRecordLimit.js';
import { SELECTED_CARD_SOURCE_OPTIONS } from '../../overlays/worldOverlayTokens.js';
import {
  FREEZEGUARD_OVERLAY_SOURCE_ID,
  buildFreezeAlertCard,
  freezeAlertName,
} from './cards.js';
import { FREEZEGUARD_COLOR_KEYS } from './records.js';
export * from './records.js';
export * from './cards.js';
export { createNwsFreezeSource } from './source.js';

export const FREEZEGUARD_LAYER_ID = 'freezeguard';
/** NWS freeze alerts are polled every 10 minutes. */
export const FREEZEGUARD_UPDATE_MS = 10 * 60_000;

const FILL_ALPHA = 0.3;
const LINE_ALPHA = 0.9;
const LINE_WIDTH_PX = 2;
const SET_PREFIX = 'freezeguard';
let instances = 0;

const colorOf = (key) =>
  FREEZEGUARD_COLOR_KEYS.find((entry) => entry.key === key)?.color ??
  FREEZEGUARD_COLOR_KEYS.at(-1).color;
const ringDegrees = (ring) => ring.map(([lon, lat]) => ({ lon, lat }));

/**
 * NWS freeze, extreme-cold and cold-weather alerts drawn as their areas,
 * coloured by severity, with a hard freeze in its own colour. A click on an
 * area shows the alert's card. A failed refresh keeps the last drawing and
 * reports the error on the layer row.
 *
 * `source.getSnapshot({signal})` resolves to records.js `freezeSnapshot`.
 */
export function createFreezeGuardLayer({
  source,
  overlayHost = null,
  inputFor = defaultInputFor,
  picking = null,
} = {}) {
  if (typeof source?.getSnapshot !== 'function')
    throw new TypeError('FreezeGuard requires a snapshot source');
  let _viewer = null;
  let _draw = null;
  let _setPrefix = null;
  let _fills = null;
  let _lines = null;
  let _drawnKey = null;
  let _request = null;
  let _enabled = false;
  let _clickSubscription = null;
  let _selectedId = null;
  let _alertById = new Map();
  let _lastUpdate = null;
  let _lastError = null;
  let _stale = false;
  let _sample = false;

  const canSelect = () => overlayHost && inputFor && picking;

  function publishSelectedCard() {
    if (!canSelect()) return;
    const alert = _selectedId ? _alertById.get(_selectedId) : null;
    if (!alert?.anchor) {
      _selectedId = null;
      overlayHost.setEntries(
        FREEZEGUARD_OVERLAY_SOURCE_ID,
        [],
        SELECTED_CARD_SOURCE_OPTIONS,
      );
      return;
    }
    overlayHost.setEntries(
      FREEZEGUARD_OVERLAY_SOURCE_ID,
      [
        {
          ...buildFreezeAlertCard(alert),
          position: fromDegrees(alert.anchor.lon, alert.anchor.lat),
        },
      ],
      SELECTED_CARD_SOURCE_OPTIONS,
    );
  }

  /** The alert a click's draw hit belongs to, if it is still listed. */
  function pickedAlertId(hit) {
    if (!hit || hit.surface || !hit.set?.startsWith(`${_setPrefix}:`))
      return null;
    const alertId = hit.meta?.alertId;
    return typeof alertId === 'string' && _alertById.has(alertId)
      ? alertId
      : null;
  }

  function installClickHandler() {
    if (!canSelect() || _clickSubscription || !_viewer) return;
    // Not registered in the pick-ownership registry, like fire perimeters:
    // large ground areas must not make other layers' cards inert over them.
    _clickSubscription = inputFor(_viewer).onClick((event) => {
      if (picking.clickCard?.(event)) return;
      const picked = event.topHit;
      const alertId = picked ? pickedAlertId(event.drawHit) : null;
      if (alertId) {
        _selectedId = alertId;
        publishSelectedCard();
        return;
      }
      if (picked) {
        const pickId = picking.resolvePickId(picked);
        if (pickId && picking.isOwnedByOtherLayer(layer.id, pickId)) return;
      }
      if (_selectedId) {
        _selectedId = null;
        publishSelectedCard();
      }
    });
  }

  function removeClickHandler() {
    _clickSubscription?.();
    _clickSubscription = null;
  }

  function clearSelection() {
    _selectedId = null;
    if (overlayHost) {
      overlayHost.clearSource(FREEZEGUARD_OVERLAY_SOURCE_ID);
      overlayHost.setVisible?.(FREEZEGUARD_OVERLAY_SOURCE_ID, false);
    }
  }

  function ensureSets() {
    // Fills first, so every outline draws over every fill.
    _fills ??= _draw.shapes({
      id: `${_setPrefix}:fills`,
      clampTo: 'both',
      show: _enabled,
    });
    _lines ??= _draw.lines({
      id: `${_setPrefix}:lines`,
      clampTo: 'both',
      show: _enabled,
    });
  }

  function dropSets() {
    _fills?.dispose();
    _lines?.dispose();
    _fills = null;
    _lines = null;
    _drawnKey = null;
  }

  /** Every alert's areas, drawn again; later alerts draw over earlier ones. */
  function drawAll(alerts) {
    ensureSets();
    const fills = [];
    const lines = [];
    for (const alert of alerts) {
      const color = colorOf(alert.colorKey);
      const meta = { alertId: alert.id };
      const base = `freezeguard:${encodeURIComponent(alert.id)}:`;
      alert.polygons.forEach((rings, index) => {
        fills.push({
          id: `${base}${index}`,
          meta,
          geometry: { kind: 'polygon', rings: rings.map(ringDegrees) },
          fill: hexColor(color, FILL_ALPHA),
          height: 'clampGround',
        });
        lines.push({
          id: `${base}line:${index}`,
          meta,
          positions: rings[0].map(([lon, lat]) => fromDegrees(lon, lat)),
          widthPx: LINE_WIDTH_PX,
          mode: 'draped',
          style: { kind: 'solid', color: hexColor(color, LINE_ALPHA) },
        });
      });
    }
    _fills.set(fills);
    _lines.set(lines);
    console.log(
      `[Data:FreezeGuard] Drew ${fills.length} areas of ${alerts.length} alerts`,
    );
  }

  /** What the drawing shows: each alert, its colour and its area count. */
  const drawKeyOf = (alerts) =>
    alerts
      .map(
        (alert) => `${alert.id}\t${alert.colorKey}\t${alert.polygons.length}`,
      )
      .join('\n');

  const layer = {
    id: FREEZEGUARD_LAYER_ID,
    name: 'FreezeGuard',
    icon: '❄',
    source: 'NWS',
    updateInterval: FREEZEGUARD_UPDATE_MS,

    init(viewer) {
      if (_viewer) throw new Error('FreezeGuard layer is already initialized');
      _draw = drawOf(viewer);
      _setPrefix = `${SET_PREFIX}:${++instances}`;
      _viewer = viewer;
      _lastUpdate = null;
      _lastError = null;
      _stale = false;
      _enabled = false;
      console.log('[Data:FreezeGuard] Initialized');
    },

    enable() {
      _enabled = true;
      if (_fills) _fills.show = true;
      if (_lines) _lines.show = true;
      overlayHost?.setVisible?.(FREEZEGUARD_OVERLAY_SOURCE_ID, true);
      installClickHandler();
    },

    disable() {
      _request?.abort();
      _request = null;
      _enabled = false;
      if (_fills) _fills.show = false;
      if (_lines) _lines.show = false;
      removeClickHandler();
      clearSelection();
    },

    async update(_viewerArg, { signal } = {}) {
      if (!_enabled || !_draw) return false;
      _request?.abort();
      const request = new AbortController();
      _request = request;
      const abort = () => request.abort(signal.reason);
      if (signal?.aborted) abort();
      else signal?.addEventListener('abort', abort, { once: true });
      try {
        const snapshot = await source.getSnapshot({ signal: request.signal });
        if (request.signal.aborted || _request !== request || !_enabled)
          return false;
        if (!Array.isArray(snapshot?.alerts))
          throw new Error(msg('Malformed freeze alert snapshot'));
        _stale = snapshot.stale === true;
        _sample = snapshot.sample === true;
        const alerts = snapshot.alerts;
        _alertById = new Map(alerts.map((alert) => [alert.id, alert]));
        const key = drawKeyOf(alerts);
        if (key !== _drawnKey) {
          try {
            drawAll(alerts);
            _drawnKey = key;
          } catch (e) {
            // A draw cut short: the next read draws everything again.
            _drawnKey = null;
            throw e;
          }
        }
        if (_selectedId) publishSelectedCard();
        _lastUpdate =
          _stale && Number.isFinite(snapshot.fetchedAt)
            ? snapshot.fetchedAt
            : Date.now();
        _lastError = null;
        return true;
      } catch (e) {
        if (request.signal.aborted || _request !== request || !_enabled)
          return false;
        console.warn('[Data:FreezeGuard] Fetch error:', e);
        _lastError = e?.message || msg('Freeze alert source unavailable');
        // A failure outranks the stale snapshot still drawn.
        _stale = false;
        return false;
      } finally {
        signal?.removeEventListener('abort', abort);
        if (_request === request) _request = null;
      }
    },

    destroy() {
      _request?.abort();
      _request = null;
      removeClickHandler();
      clearSelection();
      dropSets();
      _alertById = new Map();
      _viewer = null;
      _draw = null;
      _enabled = false;
      _lastUpdate = null;
      _lastError = null;
      _stale = false;
      _sample = false;
    },

    /** Alert facts at each alert's card anchor, for Context and search. */
    getAnalystRecords(maxCount = 2000) {
      if (!_draw || !_enabled) return [];
      const limit = analystRecordLimit(maxCount, { fallback: 2000, min: 1 });
      const result = [];
      for (const alert of _alertById.values()) {
        if (result.length >= limit) break;
        if (!alert.anchor) continue;
        result.push({
          id: alert.id,
          name: freezeAlertName(alert),
          event: alert.event,
          severity: alert.severity,
          hardFreeze: alert.hardFreeze,
          areaDesc: alert.areaDesc,
          onset: alert.onset,
          expires: alert.expires,
          lat: alert.anchor.lat,
          lon: alert.anchor.lon,
        });
      }
      return result;
    },

    getRowControls() {
      const counts = new Map(FREEZEGUARD_COLOR_KEYS.map(({ key }) => [key, 0]));
      for (const alert of _alertById.values())
        counts.set(alert.colorKey, (counts.get(alert.colorKey) ?? 0) + 1);
      const info = _sample
        ? t('SAMPLE DATA — not live NWS alerts')
        : _lastUpdate !== null && _alertById.size === 0
          ? t('No freeze or extreme-cold alerts are active in the US.')
          : null;
      return {
        chips: [],
        legend: FREEZEGUARD_COLOR_KEYS.map((entry, index) => ({
          label: t(entry.label),
          color: entry.color,
          count: counts.get(entry.key) ?? 0,
          ...(index === 0
            ? {
                blurb: t(
                  'Colour shows NWS severity; a hard freeze has its own.',
                ),
              }
            : {}),
        })),
        ...(info ? { info } : {}),
      };
    },

    getStats() {
      return {
        count: _alertById.size,
        lastUpdate: _lastUpdate,
        error: _lastError,
        stale: _stale,
        // Sample alerts are not a live feed: the row says so on its own line
        // ("FALLBACK · NWS · SAMPLE DATA — not live NWS alerts").
        ...(_sample
          ? {
              fallback: true,
              loadingLabel: msg('SAMPLE DATA — not live NWS alerts'),
            }
          : {}),
      };
    },
  };
  return layer;
}
