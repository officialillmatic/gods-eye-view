import test from 'node:test';
import assert from 'node:assert/strict';
import { createFreezeGuardLayer, freezeSnapshot } from './index.js';
import { bindRenderer } from '../../render/rendererOf.js';
import { createStubRenderer } from '../../render/stub/index.js';
import { recordRow } from '../../data/entityContext.js';
import { LayerPanel } from '../../ui/layerPanel.js';

const square = [
  [-98.6, 33.8],
  [-98.4, 33.8],
  [-98.4, 34],
  [-98.6, 34],
  [-98.6, 33.8],
];
const rows = [
  {
    id: 'sample:freezeguard:1',
    event: 'Freeze Warning',
    severity: 'Severe',
    hardFreeze: true,
    areaDesc: 'Wichita, TX; Knox, TX; Oklahoma, OK (sample)',
    polygons: [[square]],
  },
  {
    id: 'sample:freezeguard:2',
    event: 'Freeze Warning',
    severity: 'Moderate',
    areaDesc: 'North Fulton, GA; Gwinnett, GA',
    polygons: [[square.map(([lon, lat]) => [lon + 14, lat])]],
  },
];

/** The layer, enabled on the stub renderer and updated once. */
async function updatedLayer({ sample }) {
  const viewer = {};
  bindRenderer(viewer, createStubRenderer());
  const layer = createFreezeGuardLayer({
    source: {
      getSnapshot: async () =>
        freezeSnapshot(rows, { fetchedAt: Date.now(), sample }),
    },
  });
  layer.init(viewer);
  layer.enable();
  assert.equal(await layer.update(viewer), true);
  return layer;
}

/** The status line the layer panel prints under the row's name. */
const rowStatus = (layer) =>
  LayerPanel.prototype._buildMetaText.call(LayerPanel.prototype, {
    id: layer.id,
    source: layer.source,
    enabled: true,
    lifecycleState: 'enabled',
    stats: layer.getStats(),
  });

test('in sample mode the row itself says the alerts are sample data', async () => {
  const layer = await updatedLayer({ sample: true });
  assert.equal(
    rowStatus(layer),
    'FALLBACK · NWS · SAMPLE DATA — not live NWS alerts',
  );
  // The controls keep their note too.
  assert.equal(
    layer.getRowControls().info,
    'SAMPLE DATA — not live NWS alerts',
  );
});

test('live alerts read as a normal NWS row, with no sample wording', async () => {
  const layer = await updatedLayer({ sample: false });
  const status = rowStatus(layer);
  assert.match(status, /^NWS · /);
  assert.doesNotMatch(status, /SAMPLE|FALLBACK/);
  assert.equal(layer.getStats().fallback, undefined);
});

test('the nearby list names alerts, not their ids', async () => {
  const layer = await updatedLayer({ sample: true });
  const titles = layer
    .getAnalystRecords()
    .map((record) => recordRow('freezeguard', record).title);
  assert.deepEqual(titles, [
    'Hard freeze · Wichita, TX',
    'Freeze Warning · North Fulton, GA',
  ]);
});
