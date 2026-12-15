/**
 * Shared cached TopoJSON loader for Natural Earth 110m world boundaries.
 */
import type { Topology } from 'topojson-specification';

let cachedTopology: Topology | null = null;
let pendingPromise: Promise<Topology> | null = null;

export async function loadTopology(): Promise<Topology> {
  if (cachedTopology) return cachedTopology;
  if (pendingPromise) return pendingPromise;

  pendingPromise = (async () => {
    const localUrl = `${import.meta.env.BASE_URL}world-110m.json`;
    try {
      const resp = await fetch(localUrl);
      if (resp.ok) {
        cachedTopology = (await resp.json()) as Topology;
        return cachedTopology;
      }
    } catch (e) {
      console.warn('Local topology fetch failed, attempting CDN fallback', e);
    }

    const cdnResp = await fetch(
      'https://cdn.jsdelivr.net/npm/world-atlas@2/countries-110m.json'
    );
    if (!cdnResp.ok) {
      throw new Error(`Failed to load world topology (${cdnResp.status})`);
    }
    cachedTopology = (await cdnResp.json()) as Topology;
    return cachedTopology;
  })();

  try {
    return await pendingPromise;
  } finally {
    pendingPromise = null;
  }
}
