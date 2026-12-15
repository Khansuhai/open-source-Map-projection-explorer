/**
 * Pure study-region bounding-box analyzer, GeoJSON bounds extractor,
 * UTM zone & 1/6th-rule standard-parallel calculator, and PROJ / WKT2 generator.
 */
import type { GeoProjection } from 'd3-geo';
import * as d3Geo from 'd3-geo';
import { getProjectionFactory } from '../projections/projection-registry';

export type BBox = [number, number, number, number]; // [minLon, minLat, maxLon, maxLat]
export type RegionPriority = 'equal-area' | 'conformal' | 'equidistant';

export interface RegionAnalysis {
  bbox: BBox;
  centerLon: number;
  centerLat: number;
  lonSpan: number;
  latSpan: number;
  utmZone: number;
  utmHemisphere: 'N' | 'S';
  utmEpsg: string;
  stdParallel1: number;
  stdParallel2: number;
  recommendedProjId: string;
  recommendedProjName: string;
  rationale: string;
  projString: string;
  wkt2Snippet: string;
}

export const REGION_PRESETS: Array<{ id: string; label: string; bbox: BBox }> = [
  { id: 'estonia', label: 'Estonia & Baltics', bbox: [21.5, 57.5, 28.2, 59.7] },
  { id: 'conus', label: 'Continental US', bbox: [-125.0, 24.5, -66.9, 49.4] },
  { id: 'europe', label: 'Europe', bbox: [-10.0, 35.0, 32.0, 70.0] },
  { id: 'chile', label: 'Chile (N–S Strip)', bbox: [-75.5, -55.9, -66.9, -17.5] },
  { id: 'arctic', label: 'Arctic Sea Ice', bbox: [-180.0, 66.5, 180.0, 89.0] },
  { id: 'amazon', label: 'Amazon Basin', bbox: [-79.0, -18.0, -48.0, 5.0] },
];

/**
 * Recursively extracts [minLon, minLat, maxLon, maxLat] from any GeoJSON object.
 */
export function computeBBoxFromGeoJSON(geojson: unknown): BBox | null {
  if (!geojson || typeof geojson !== 'object') return null;

  let minLon = Infinity;
  let minLat = Infinity;
  let maxLon = -Infinity;
  let maxLat = -Infinity;
  let count = 0;

  const visitCoords = (coords: unknown): void => {
    if (!Array.isArray(coords) || coords.length === 0) return;
    if (typeof coords[0] === 'number' && typeof coords[1] === 'number') {
      const lon = coords[0];
      const lat = coords[1];
      if (Number.isFinite(lon) && Number.isFinite(lat)) {
        minLon = Math.min(minLon, Math.max(-180, Math.min(180, lon)));
        maxLon = Math.max(maxLon, Math.max(-180, Math.min(180, lon)));
        minLat = Math.min(minLat, Math.max(-90, Math.min(90, lat)));
        maxLat = Math.max(maxLat, Math.max(-90, Math.min(90, lat)));
        count++;
      }
      return;
    }
    for (const item of coords) {
      visitCoords(item);
    }
  };

  const visitNode = (node: any): void => {
    if (!node || typeof node !== 'object') return;
    if (node.type === 'FeatureCollection' && Array.isArray(node.features)) {
      node.features.forEach(visitNode);
    } else if (node.type === 'Feature') {
      visitNode(node.geometry);
    } else if (node.type === 'GeometryCollection' && Array.isArray(node.geometries)) {
      node.geometries.forEach(visitNode);
    } else if (node.coordinates) {
      visitCoords(node.coordinates);
    }
  };

  visitNode(geojson);
  if (count === 0) return null;
  return [minLon, minLat, maxLon, maxLat];
}

/**
 * Computes optimal projection parameters, UTM zone, 1/6th-rule standard parallels,
 * and PROJ / WKT2 strings for a given study-area bounding box.
 */
export function analyzeStudyRegion(
  rawBBox: BBox,
  priority: RegionPriority = 'equal-area'
): RegionAnalysis {
  const minLon = Math.max(-180, Math.min(180, Math.min(rawBBox[0], rawBBox[2])));
  const maxLon = Math.max(-180, Math.min(180, Math.max(rawBBox[0], rawBBox[2])));
  const minLat = Math.max(-89.9, Math.min(89.9, Math.min(rawBBox[1], rawBBox[3])));
  const maxLat = Math.max(-89.9, Math.min(89.9, Math.max(rawBBox[1], rawBBox[3])));

  const centerLon = +((minLon + maxLon) / 2).toFixed(2);
  const centerLat = +((minLat + maxLat) / 2).toFixed(2);
  const lonSpan = +(maxLon - minLon).toFixed(2);
  const latSpan = +(maxLat - minLat).toFixed(2);

  // UTM zone & EPSG
  const utmZone = Math.min(60, Math.max(1, Math.floor((centerLon + 180) / 6) + 1));
  const utmHemisphere: 'N' | 'S' = centerLat >= 0 ? 'N' : 'S';
  const utmEpsg = `${utmHemisphere === 'N' ? '326' : '327'}${String(utmZone).padStart(2, '0')}`;

  // Standard parallels via Deetz & Adams / 1/6th rule
  const stdParallel1 = +(minLat + latSpan / 6).toFixed(2);
  const stdParallel2 = +(maxLat - latSpan / 6).toFixed(2);

  // Cosine-adjusted ground extent ratio (E-W vs N-S)
  const cosLat = Math.max(0.15, Math.cos((centerLat * Math.PI) / 180));
  const ewMetersRatio = (lonSpan * cosLat) / Math.max(0.5, latSpan);

  let recommendedProjId = 'equal-earth';
  let recommendedProjName = 'Equal Earth';
  let rationale = '';
  let projString = '';
  let wkt2Snippet = '';

  const isPolar = Math.abs(centerLat) > 66 || minLat > 66 || maxLat < -66;
  const isGlobal = !isPolar && (lonSpan > 220 || latSpan > 110);
  const isEquatorial = !isPolar && Math.abs(centerLat) < 18 && latSpan < 45;
  const isNarrowNS = !isPolar && lonSpan <= 8 && latSpan > 0;

  if (isPolar) {
    const poleLat = centerLat >= 0 ? 90 : -90;
    if (priority === 'conformal') {
      recommendedProjId = 'stereographic';
      recommendedProjName = 'Polar Stereographic';
      rationale = `Polar extent (${centerLat}°) with conformal priority — circular symmetry and true local angles.`;
      projString = `+proj=stere +lat_0=${poleLat} +lat_ts=${centerLat >= 0 ? 70 : -71} +lon_0=${centerLon} +datum=WGS84 +units=m +no_defs`;
    } else if (priority === 'equidistant') {
      recommendedProjId = 'azimuthal-equidistant';
      recommendedProjName = 'Azimuthal Equidistant (Polar)';
      rationale = 'Polar extent with equidistant priority — true radial distance from the pole.';
      projString = `+proj=aeqd +lat_0=${poleLat} +lon_0=${centerLon} +datum=WGS84 +units=m +no_defs`;
    } else {
      recommendedProjId = 'lambert-azimuthal-equal-area';
      recommendedProjName = 'Lambert Azimuthal Equal-Area (Polar)';
      rationale = 'Polar extent with equal-area priority — standard choice for Arctic/Antarctic cryosphere area analysis.';
      projString = `+proj=laea +lat_0=${poleLat} +lon_0=${centerLon} +datum=WGS84 +units=m +no_defs`;
    }
  } else if (isGlobal) {
    if (priority === 'conformal') {
      recommendedProjId = 'mercator';
      recommendedProjName = 'Mercator';
      rationale = 'Global conformal extent — preserves local angles everywhere (warning: severe polar area inflation).';
      projString = `+proj=merc +lon_0=${centerLon} +datum=WGS84 +units=m +no_defs`;
    } else if (priority === 'equidistant') {
      recommendedProjId = 'azimuthal-equidistant';
      recommendedProjName = 'Azimuthal Equidistant';
      rationale = `Global equidistant extent centered on (${centerLat}°, ${centerLon}°) — true radial distances from center.`;
      projString = `+proj=aeqd +lat_0=${centerLat} +lon_0=${centerLon} +datum=WGS84 +units=m +no_defs`;
    } else {
      recommendedProjId = 'equal-earth';
      recommendedProjName = 'Equal Earth';
      rationale = 'Global equal-area extent — preserves true area across all continents cleanly.';
      projString = `+proj=eqearth +lon_0=${centerLon} +datum=WGS84 +units=m +no_defs`;
    }
  } else if (isNarrowNS || (ewMetersRatio < 0.7 && lonSpan < 16)) {
    if (priority === 'equal-area') {
      recommendedProjId = 'lambert-azimuthal-equal-area';
      recommendedProjName = 'Lambert Azimuthal Equal-Area (Oblique)';
      rationale = `Narrow north–south strip (${lonSpan}° wide) with equal-area priority — locally centered LAEA preserves exact areas.`;
      projString = `+proj=laea +lat_0=${centerLat} +lon_0=${centerLon} +datum=WGS84 +units=m +no_defs`;
    } else {
      recommendedProjId = lonSpan <= 6 ? 'utm' : 'transverse-mercator';
      recommendedProjName = lonSpan <= 6 ? `UTM Zone ${utmZone}${utmHemisphere} (EPSG:${utmEpsg})` : 'Transverse Mercator';
      rationale = `Narrow north–south extent (${lonSpan}° wide) — Transverse Mercator / UTM Zone ${utmZone}${utmHemisphere} keeps scale error < 0.1%.`;
      projString =
        lonSpan <= 6
          ? `+proj=utm +zone=${utmZone}${utmHemisphere === 'S' ? ' +south' : ''} +datum=WGS84 +units=m +no_defs`
          : `+proj=tmerc +lat_0=0 +lon_0=${centerLon} +k=0.9996 +datum=WGS84 +units=m +no_defs`;
    }
  } else if (isEquatorial) {
    if (priority === 'conformal') {
      recommendedProjId = 'mercator';
      recommendedProjName = 'Mercator (Equatorial)';
      rationale = 'Low-latitude equatorial band — Mercator has negligible scale distortion near the equator.';
      projString = `+proj=merc +lon_0=${centerLon} +datum=WGS84 +units=m +no_defs`;
    } else if (priority === 'equidistant') {
      recommendedProjId = 'azimuthal-equidistant';
      recommendedProjName = 'Azimuthal Equidistant';
      rationale = `Equatorial region centered on (${centerLat}°, ${centerLon}°) — true radial distances from center.`;
      projString = `+proj=aeqd +lat_0=${centerLat} +lon_0=${centerLon} +datum=WGS84 +units=m +no_defs`;
    } else {
      recommendedProjId = 'lambert-azimuthal-equal-area';
      recommendedProjName = 'Lambert Azimuthal Equal-Area';
      rationale = `Equatorial compact region (${centerLat}°, ${centerLon}°) — centered LAEA preserves true area with minimal shape shear.`;
      projString = `+proj=laea +lat_0=${centerLat} +lon_0=${centerLon} +datum=WGS84 +units=m +no_defs`;
    }
  } else {
    // Mid-latitude regional / continental
    if (priority === 'conformal') {
      recommendedProjId = 'lambert-conformal-conic';
      recommendedProjName = 'Lambert Conformal Conic';
      rationale = `Mid-latitude extent (${minLat.toFixed(1)}° to ${maxLat.toFixed(1)}°) — secant parallels at ${stdParallel1}° & ${stdParallel2}° (1/6th rule) minimize conformal scale error.`;
      projString = `+proj=lcc +lat_1=${stdParallel1} +lat_2=${stdParallel2} +lat_0=${centerLat} +lon_0=${centerLon} +datum=WGS84 +units=m +no_defs`;
    } else if (priority === 'equidistant') {
      recommendedProjId = 'equidistant-conic';
      recommendedProjName = 'Equidistant Conic';
      rationale = `Mid-latitude extent with equidistant priority — true scale along meridians and parallels ${stdParallel1}° & ${stdParallel2}°.`;
      projString = `+proj=eqdc +lat_1=${stdParallel1} +lat_2=${stdParallel2} +lat_0=${centerLat} +lon_0=${centerLon} +datum=WGS84 +units=m +no_defs`;
    } else if (ewMetersRatio >= 1.1 || lonSpan > 25) {
      recommendedProjId = 'albers-equal-area-conic';
      recommendedProjName = 'Albers Equal-Area Conic';
      rationale = `Mid-latitude east–west extent (${minLat.toFixed(1)}° to ${maxLat.toFixed(1)}°) — Albers with 1/6th-rule parallels (${stdParallel1}°, ${stdParallel2}°) preserves true area with low angular shear.`;
      projString = `+proj=aea +lat_1=${stdParallel1} +lat_2=${stdParallel2} +lat_0=${centerLat} +lon_0=${centerLon} +datum=WGS84 +units=m +no_defs`;
    } else {
      recommendedProjId = 'lambert-azimuthal-equal-area';
      recommendedProjName = 'Lambert Azimuthal Equal-Area';
      rationale = `Compact mid-latitude region centered at (${centerLat}°, ${centerLon}°) — true area with symmetric radial balance.`;
      projString = `+proj=laea +lat_0=${centerLat} +lon_0=${centerLon} +datum=WGS84 +units=m +no_defs`;
    }
  }

  wkt2Snippet = buildWKT2Snippet(recommendedProjName, recommendedProjId, {
    centerLat,
    centerLon,
    stdParallel1,
    stdParallel2,
    utmZone,
    utmEpsg,
  });

  return {
    bbox: [minLon, minLat, maxLon, maxLat],
    centerLon,
    centerLat,
    lonSpan,
    latSpan,
    utmZone,
    utmHemisphere,
    utmEpsg,
    stdParallel1,
    stdParallel2,
    recommendedProjId,
    recommendedProjName,
    rationale,
    projString,
    wkt2Snippet,
  };
}

function buildWKT2Snippet(
  name: string,
  projId: string,
  params: {
    centerLat: number;
    centerLon: number;
    stdParallel1: number;
    stdParallel2: number;
    utmZone: number;
    utmEpsg: string;
  }
): string {
  const { centerLat, centerLon, stdParallel1, stdParallel2, utmEpsg } = params;
  if (projId === 'utm') {
    return `PROJCRS["WGS 84 / ${name}", BASEGEOGCRS["WGS 84"], CONVERSION["UTM"], CS[Cartesian,2], ID["EPSG",${utmEpsg}]]`;
  }
  if (projId === 'albers-equal-area-conic' || projId === 'lambert-conformal-conic') {
    const method = projId === 'albers-equal-area-conic' ? 'Albers Equal Area' : 'Lambert Conic Conformal (2SP)';
    return `PROJCRS["Custom ${name}", BASEGEOGCRS["WGS 84"], CONVERSION["${method}", METHOD["${method}"], PARAMETER["Latitude of false origin",${centerLat}], PARAMETER["Longitude of false origin",${centerLon}], PARAMETER["Latitude of 1st standard parallel",${stdParallel1}], PARAMETER["Latitude of 2nd standard parallel",${stdParallel2}]], CS[Cartesian,2], UNIT["metre",1]]`;
  }
  return `PROJCRS["Custom ${name}", BASEGEOGCRS["WGS 84"], CONVERSION["${name}", PARAMETER["Latitude of natural origin",${centerLat}], PARAMETER["Longitude of natural origin",${centerLon}]], CS[Cartesian,2], UNIT["metre",1]]`;
}

/**
 * Builds a d3 GeoProjection configured specifically for the analyzed study region.
 */
export function createRegionProjection(analysis: RegionAnalysis): GeoProjection {
  const { recommendedProjId, centerLon, centerLat, stdParallel1, stdParallel2 } = analysis;
  const factory = getProjectionFactory(recommendedProjId);
  const p = factory ? factory() : d3Geo.geoEqualEarth();

  if (
    recommendedProjId === 'albers-equal-area-conic' ||
    recommendedProjId === 'lambert-conformal-conic' ||
    recommendedProjId === 'equidistant-conic'
  ) {
    (p as d3Geo.GeoConicProjection)
      .parallels([stdParallel1, stdParallel2])
      .rotate([-centerLon, 0]);
    return p;
  }

  p.rotate([-centerLon, -centerLat]);
  return p;
}
