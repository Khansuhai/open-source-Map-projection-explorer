/**
 * True numerical Tissot's Indicatrix calculations via spherical finite differences,
 * CVD-safe distortion heatmap color scales, spherical rhumb-line geometry,
 * spherical country relocation ("True Size"), and astronomical solar terminator.
 */
import * as d3Geo from 'd3-geo';
import type { GeoProjection } from 'd3-geo';
import type { Feature, GeoJsonProperties, Geometry } from 'geojson';

export interface TissotMetrics {
  lon: number;
  lat: number;
  /** Semi-major scale factor (max local linear scale) */
  a: number;
  /** Semi-minor scale factor (min local linear scale) */
  b: number;
  /** Scale factor along meridian */
  h: number;
  /** Scale factor along parallel */
  k: number;
  /** Area scale factor (s = a * b) */
  s: number;
  /** Maximum angular deformation in degrees (2ω) */
  twoOmegaDeg: number;
}

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

/**
 * Evaluates true Tissot distortion parameters at (lon, lat) in degrees.
 * Returns null if the point is clipped or near a projection seam/singularity.
 */
export function computeTissotMetrics(
  projection: GeoProjection,
  lon: number,
  lat: number
): TissotMetrics | null {
  const R = projection.scale();
  if (!Number.isFinite(R) || R <= 0) return null;

  const safeLat = Math.max(-89.5, Math.min(89.5, lat));
  const safeLon = Math.max(-179.5, Math.min(179.5, lon));

  const center = projection([safeLon, safeLat]);
  if (!center || !Number.isFinite(center[0]) || !Number.isFinite(center[1])) {
    return null;
  }

  const d = 0.01;
  const dRad = d * DEG_TO_RAD;
  const cosPhi = Math.cos(safeLat * DEG_TO_RAD);
  if (cosPhi < 1e-4) return null;

  const pLonPlus = projection([safeLon + d, safeLat]);
  const pLonMinus = projection([safeLon - d, safeLat]);
  const pLatPlus = projection([safeLon, safeLat + d]);
  const pLatMinus = projection([safeLon, safeLat - d]);

  if (!pLonPlus || !pLonMinus || !pLatPlus || !pLatMinus) {
    return null;
  }

  const maxStep = R * 0.25;
  if (
    Math.hypot(pLonPlus[0] - pLonMinus[0], pLonPlus[1] - pLonMinus[1]) > maxStep ||
    Math.hypot(pLatPlus[0] - pLatMinus[0], pLatPlus[1] - pLatMinus[1]) > maxStep
  ) {
    return null;
  }

  const dxdl = (pLonPlus[0] - pLonMinus[0]) / (2 * dRad * R);
  const dydl = (pLonPlus[1] - pLonMinus[1]) / (2 * dRad * R);
  const dxdp = (pLatPlus[0] - pLatMinus[0]) / (2 * dRad * R);
  const dydp = (pLatPlus[1] - pLatMinus[1]) / (2 * dRad * R);

  const h = Math.hypot(dxdp, dydp);
  const k = Math.hypot(dxdl, dydl) / cosPhi;
  const s = Math.abs(dxdl * dydp - dydl * dxdp) / cosPhi;

  if (!Number.isFinite(h) || !Number.isFinite(k) || !Number.isFinite(s) || s <= 0) {
    return null;
  }

  const aPrime = Math.sqrt(Math.max(0, h * h + k * k + 2 * s));
  const bPrime = Math.sqrt(Math.max(0, h * h + k * k - 2 * s));

  const a = (aPrime + bPrime) / 2;
  const b = (aPrime - bPrime) / 2;
  const sinOmega = aPrime > 0 ? Math.min(1, bPrime / aPrime) : 0;
  const twoOmegaDeg = 2 * Math.asin(sinOmega) * RAD_TO_DEG;

  return {
    lon,
    lat,
    a,
    b,
    h,
    k,
    s,
    twoOmegaDeg,
  };
}

export type TissotCategory = 'standard' | 'conformal' | 'low' | 'moderate' | 'severe';

export function classifyTissot(m: TissotMetrics): TissotCategory {
  const areaErr = Math.abs(m.s - 1);
  if (areaErr < 0.03 && m.twoOmegaDeg < 1.5) return 'standard';
  if (m.twoOmegaDeg < 1.5) return 'conformal';
  if (m.twoOmegaDeg < 15 && areaErr < 0.35) return 'low';
  if (m.twoOmegaDeg < 40 && areaErr < 1.2) return 'moderate';
  return 'severe';
}

/**
 * Returns a CVD-safe (blue-teal-amber-coral) RGBA color for continuous area
 * (log2(s)) or angular shear (2ω) distortion heatmaps.
 */
export function heatmapColor(metrics: TissotMetrics, mode: 'area' | 'angular'): string {
  if (mode === 'area') {
    const logS = Math.log2(Math.max(0.05, metrics.s));
    const norm = Math.max(-1, Math.min(1, logS / 2.2));
    if (Math.abs(norm) < 0.04) {
      return 'rgba(20, 184, 166, 0.16)'; // near true-area teal
    }
    if (norm < 0) {
      const t = Math.abs(norm);
      return `rgba(56, 189, 248, ${(0.12 + t * 0.48).toFixed(2)})`; // compressed (sky blue)
    }
    // Exaggerated: warm amber -> coral rose (CVD safe against blue)
    const g = Math.round(158 - norm * 90);
    const b = Math.round(11 + norm * 80);
    return `rgba(245, ${g}, ${b}, ${(0.14 + norm * 0.52).toFixed(2)})`;
  }

  // Angular deformation 2ω (0° -> 75°+)
  const t = Math.max(0, Math.min(1, metrics.twoOmegaDeg / 75));
  if (t < 0.03) {
    return 'rgba(56, 189, 248, 0.09)';
  }
  if (t < 0.5) {
    const u = t / 0.5;
    const r = Math.round(20 + u * 225);
    const g = Math.round(184 - u * 26);
    const b = Math.round(166 - u * 155);
    return `rgba(${r}, ${g}, ${b}, ${(0.14 + u * 0.28).toFixed(2)})`;
  }
  const u = (t - 0.5) / 0.5;
  const g = Math.round(158 - u * 95);
  const b = Math.round(11 + u * 83);
  return `rgba(244, ${g}, ${b}, ${(0.42 + u * 0.25).toFixed(2)})`;
}

/**
 * Generates coordinates along the exact spherical rhumb line (loxodrome)
 * between two [lon, lat] degree pairs.
 */
export function rhumbLineCoords(
  start: [number, number],
  end: [number, number],
  segments = 48
): [number, number][] {
  const clampLat = (lat: number) => Math.max(-85, Math.min(85, lat));
  const phi1 = clampLat(start[1]) * DEG_TO_RAD;
  const phi2 = clampLat(end[1]) * DEG_TO_RAD;

  const psi1 = Math.log(Math.tan(Math.PI / 4 + phi1 / 2));
  const psi2 = Math.log(Math.tan(Math.PI / 4 + phi2 / 2));

  let dLon = end[0] - start[0];
  if (dLon > 180) dLon -= 360;
  if (dLon < -180) dLon += 360;

  const coords: [number, number][] = [];
  for (let i = 0; i <= segments; i++) {
    const t = i / segments;
    const lon = ((start[0] + t * dLon + 540) % 360) - 180;
    const psi = psi1 + t * (psi2 - psi1);
    const phi = 2 * Math.atan(Math.exp(psi)) - Math.PI / 2;
    coords.push([lon, phi * RAD_TO_DEG]);
  }
  return coords;
}

/**
 * Relocates a GeoJSON Polygon/MultiPolygon feature across the unit sphere
 * from `fromCenter` [lon, lat] to `toCenter` [lon, lat], preserving exact
 * spherical area and geodesic shape ("The True Size Of").
 */
export function relocateFeatureOnSphere(
  feature: Feature<Geometry, GeoJsonProperties>,
  fromCenter: [number, number],
  toCenter: [number, number]
): Feature<Geometry, GeoJsonProperties> {
  const toOrigin = d3Geo.geoRotation([-fromCenter[0], -fromCenter[1]]);
  const toTarget = d3Geo.geoRotation([toCenter[0], toCenter[1]]);

  const transformPoint = (pt: number[]): number[] => {
    const o = toOrigin([pt[0], pt[1]]);
    return toTarget(o);
  };

  const transformRing = (ring: number[][]): number[][] => ring.map(transformPoint);

  const geom = feature.geometry;
  if (geom.type === 'Polygon') {
    return {
      ...feature,
      geometry: {
        type: 'Polygon',
        coordinates: geom.coordinates.map(transformRing),
      },
    };
  }
  if (geom.type === 'MultiPolygon') {
    return {
      ...feature,
      geometry: {
        type: 'MultiPolygon',
        coordinates: geom.coordinates.map((poly) => poly.map(transformRing)),
      },
    };
  }
  return feature;
}

/**
 * Computes the approximate subsolar point [lon, lat] in degrees for a UTC Date,
 * used to render an authentic astronomical Day/Night solar terminator.
 */
export function getSolarSubpoint(date: Date = new Date()): [number, number] {
  const startOfYear = Date.UTC(date.getUTCFullYear(), 0, 1);
  const dayOfYear = (date.getTime() - startOfYear) / 86400000;
  // Solar declination approximation (degrees)
  const decl = -23.44 * Math.cos(((2 * Math.PI) / 365.24) * (dayOfYear + 10));
  const utcHours =
    date.getUTCHours() + date.getUTCMinutes() / 60 + date.getUTCSeconds() / 3600;
  const subLon = ((12 - utcHours) * 15 + 540) % 360 - 180;
  return [subLon, decl];
}

/**
 * Returns the spherical GeoJSON polygon covering Earth's night hemisphere.
 */
export function getNightHemispherePolygon(date: Date = new Date()) {
  const [sunLon, sunLat] = getSolarSubpoint(date);
  const antiLon = sunLon > 0 ? sunLon - 180 : sunLon + 180;
  const antiLat = -sunLat;
  return d3Geo.geoCircle().center([antiLon, antiLat]).radius(90)();
}

/**
 * Computes true spherical surface area of a GeoJSON feature in square kilometers
 * using Earth's mean radius R = 6,371 km.
 */
export function computeTrueAreaKm2(
  feature: Feature<Geometry, GeoJsonProperties>
): number {
  const EARTH_RADIUS_KM = 6371;
  return d3Geo.geoArea(feature) * EARTH_RADIUS_KM * EARTH_RADIUS_KM;
}
