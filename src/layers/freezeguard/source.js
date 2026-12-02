import { msg } from '../../i18n/marker.js';
import { readResponseJsonCapped } from '../../sources/httpBody.js';
import { freezeSnapshot } from './records.js';

// Failures stay English data. The Layers panel shows them translated.

/** Request NWS freeze alerts through the bounded, same-origin proxy. */
export function createNwsFreezeSource({
  fetchImpl = (...args) => globalThis.fetch(...args),
} = {}) {
  return {
    /**
     * Current alerts as `freezeSnapshot` rows. The proxy answers from its
     * last snapshot, marked stale, while NWS is unreachable, and marks
     * sample answers (dev server only) `sample`.
     */
    async getSnapshot({ signal } = {}) {
      signal?.throwIfAborted();
      const response = await fetchImpl('/api/freezeguard', { signal });
      if (!response.ok) throw new Error(`NWS HTTP ${response.status}`);
      const payload = await readResponseJsonCapped(
        response,
        64 * 1024 * 1024,
        signal,
      );
      signal?.throwIfAborted();
      if (!Array.isArray(payload?.rows))
        throw new Error(msg('Malformed freeze alert snapshot'));
      return freezeSnapshot(payload.rows, {
        fetchedAt: payload.fetchedAt,
        stale: payload.stale === true,
        sample: payload.sample === true,
      });
    },
  };
}
