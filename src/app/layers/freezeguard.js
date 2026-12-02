import { createFreezeGuardLayer } from '../../layers/freezeguard/index.js';
import * as picking from '../../data/pickRegistry.js';
import { overlayHost } from './overlayHost.js';

/** Wire FreezeGuard (NWS freeze alerts) into the application catalog. */
export function createApplicationFreezeGuard(options = {}) {
  return createFreezeGuardLayer({ overlayHost, picking, ...options });
}
