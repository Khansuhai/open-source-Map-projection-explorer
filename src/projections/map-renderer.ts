/**
 * Renders a world map in a given d3 projection onto an SVG element.
 * Supports Natural Earth 110m TopoJSON boundaries, Tissot's Indicatrix,
 * continuous area/angular distortion heatmaps, standard lines, great-circle
 * vs rhumb-line routes, graticule degree labels, and size-comparison highlights.
 */
import { geoPath, geoGraticule10, geoCircle } from 'd3-geo';
import type { GeoProjection } from 'd3-geo';
import type { FeatureCollection, GeoJsonProperties, Geometry } from 'geojson';
import * as topojson from 'topojson-client';
import { loadTopology } from './topology-loader';
import {
  computeTissotMetrics,
  classifyTissot,
  heatmapColor,
  rhumbLineCoords,
  type TissotMetrics,
} from './tissot-math';

export interface RenderOptions {
  width: number;
  height: number;
  projection: GeoProjection;
  container: HTMLElement;
  /** Compact mode for shelf thumbnail cards (skips interactive tooltips & extras) */
  compact?: boolean;
  /** Overlay Tissot's indicatrix circles */
  showTissot?: boolean;
  /** Continuous distortion heatmap overlay */
  distortionHeatmap?: 'none' | 'area' | 'angular';
  /** Highlight Greenland (304) vs Brazil (076) to reveal area distortion */
  showSizeCompare?: boolean;
  /** Draw sample great-circle routes (London->Tokyo, NY->Cape Town, Santiago->Sydney) */
  showGreatCircles?: boolean;
  /** Draw constant-bearing rhumb lines (loxodromes) along the same sample routes */
  showRhumbLines?: boolean;
  /** Draw degree ticks along the neatline */
  showGraticuleLabels?: boolean;
  /** Specific parallels to highlight as standard lines (e.g. [0] or [30, 60]) */
  standardParallels?: number[];
  /** Specific central meridian to highlight */
  standardMeridian?: number;
  /** Callback when hovering a Tissot circle */
  onTissotHover?: (metrics: TissotMetrics | null) => void;
  /** Callback when hovering a country */
  onCountryHover?: (name: string | null) => void;
}

const SVG_NS = 'http://www.w3.org/2000/svg';

const SIZE_COMPARE_IDS: Record<string, string> = {
  '304': 'compare-greenland',
  '076': 'compare-brazil',
};

const SAMPLE_ROUTES: Array<{ label: string; coords: [[number, number], [number, number]] }> = [
  { label: 'London → Tokyo', coords: [[-0.1, 51.5], [139.7, 35.7]] },
  { label: 'New York → Cape Town', coords: [[-74.0, 40.7], [18.4, -33.9]] },
  { label: 'Santiago → Sydney', coords: [[-70.6, -33.4], [151.2, -33.8]] },
];

function parallelLine(lat: number) {
  const coords: [number, number][] = [];
  for (let lon = -180; lon <= 180; lon += 4) {
    coords.push([lon, lat]);
  }
  return { type: 'LineString' as const, coordinates: coords };
}

function meridianLine(lon: number) {
  const coords: [number, number][] = [];
  for (let lat = -85; lat <= 85; lat += 3) {
    coords.push([lon, lat]);
  }
  return { type: 'LineString' as const, coordinates: coords };
}

export async function renderMap(opts: RenderOptions): Promise<SVGSVGElement> {
  const {
    width,
    height,
    projection,
    container,
    compact = false,
    showTissot = false,
    distortionHeatmap = 'none',
    showSizeCompare = false,
    showGreatCircles = false,
    showRhumbLines = false,
    showGraticuleLabels = false,
    standardParallels = [],
    standardMeridian,
    onTissotHover,
    onCountryHover,
  } = opts;

  const topology = await loadTopology();
  container.innerHTML = '';

  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
  svg.setAttribute('width', '100%');
  svg.setAttribute('height', '100%');
  svg.classList.add('projection-map');

  const padding = compact ? 8 : showGraticuleLabels ? 26 : 16;
  projection.fitExtent(
    [
      [padding, padding],
      [width - padding, height - padding],
    ],
    { type: 'Sphere' }
  );

  const path = geoPath(projection);

  const clipId = `sphere-clip-${Math.random().toString(36).slice(2, 9)}`;
  const defs = document.createElementNS(SVG_NS, 'defs');
  const clipPath = document.createElementNS(SVG_NS, 'clipPath');
  clipPath.setAttribute('id', clipId);
  const clipSphere = document.createElementNS(SVG_NS, 'path');
  clipSphere.setAttribute('d', path({ type: 'Sphere' }) ?? '');
  clipPath.appendChild(clipSphere);
  defs.appendChild(clipPath);
  svg.appendChild(defs);

  // ── 1. Background ocean sphere ──
  const sphere = document.createElementNS(SVG_NS, 'path');
  sphere.setAttribute('d', path({ type: 'Sphere' }) ?? '');
  sphere.classList.add('map-sphere');
  svg.appendChild(sphere);

  const clippedGroup = document.createElementNS(SVG_NS, 'g');
  clippedGroup.setAttribute('clip-path', `url(#${clipId})`);
  svg.appendChild(clippedGroup);

  // ── 2. Continuous Distortion Heatmap (underneath land/graticule) ──
  if (!compact && distortionHeatmap !== 'none') {
    const heatGroup = document.createElementNS(SVG_NS, 'g');
    heatGroup.classList.add('map-heatmap');
    const step = 10;
    const maxEdge = width * 0.28;

    for (let lat = -80; lat < 80; lat += step) {
      for (let lon = -180; lon < 180; lon += step) {
        const p1 = projection([lon, lat]);
        const p2 = projection([lon + step, lat]);
        const p3 = projection([lon + step, lat + step]);
        const p4 = projection([lon, lat + step]);
        if (!p1 || !p2 || !p3 || !p4) continue;

        if (
          Math.hypot(p1[0] - p2[0], p1[1] - p2[1]) > maxEdge ||
          Math.hypot(p2[0] - p3[0], p2[1] - p3[1]) > maxEdge ||
          Math.hypot(p3[0] - p4[0], p3[1] - p4[1]) > maxEdge ||
          Math.hypot(p4[0] - p1[0], p4[1] - p1[1]) > maxEdge
        ) {
          continue;
        }

        const metrics = computeTissotMetrics(projection, lon + step / 2, lat + step / 2);
        if (!metrics) continue;

        const poly = document.createElementNS(SVG_NS, 'polygon');
        poly.setAttribute(
          'points',
          `${p1[0].toFixed(1)},${p1[1].toFixed(1)} ${p2[0].toFixed(1)},${p2[1].toFixed(1)} ${p3[0].toFixed(1)},${p3[1].toFixed(1)} ${p4[0].toFixed(1)},${p4[1].toFixed(1)}`
        );
        poly.setAttribute('fill', heatmapColor(metrics, distortionHeatmap));
        poly.classList.add('map-heatmap-cell');
        heatGroup.appendChild(poly);
      }
    }
    clippedGroup.appendChild(heatGroup);
  }

  // ── 3. Graticule ──
  const graticule = document.createElementNS(SVG_NS, 'path');
  graticule.setAttribute('d', path(geoGraticule10()) ?? '');
  graticule.classList.add('map-graticule');
  clippedGroup.appendChild(graticule);

  if (!compact) {
    const equator = document.createElementNS(SVG_NS, 'path');
    equator.setAttribute('d', path(parallelLine(0)) ?? '');
    equator.classList.add('map-equator');
    clippedGroup.appendChild(equator);
  }

  // ── 4. Countries ──
  const countries = topojson.feature(
    topology,
    topology.objects.countries as Parameters<typeof topojson.feature>[1]
  ) as unknown as FeatureCollection<Geometry, GeoJsonProperties>;

  if (countries.type === 'FeatureCollection') {
    for (const feature of countries.features) {
      const d = path(feature);
      if (!d) continue;
      const countryPath = document.createElementNS(SVG_NS, 'path');
      countryPath.setAttribute('d', d);
      countryPath.classList.add('map-country');

      const fId = String(feature.id ?? '');
      if (showSizeCompare && SIZE_COMPARE_IDS[fId]) {
        countryPath.classList.add(SIZE_COMPARE_IDS[fId]);
      }

      if (!compact && onCountryHover) {
        const name = (feature.properties?.name as string) ?? 'Unknown';
        countryPath.addEventListener('mouseenter', () => onCountryHover(name));
        countryPath.addEventListener('mouseleave', () => onCountryHover(null));
      }

      clippedGroup.appendChild(countryPath);
    }
  }

  // ── 5. Country borders ──
  const borders = topojson.mesh(
    topology,
    topology.objects.countries as Parameters<typeof topojson.mesh>[1],
    (a, b) => a !== b
  );
  const borderPath = document.createElementNS(SVG_NS, 'path');
  borderPath.setAttribute('d', path(borders) ?? '');
  borderPath.classList.add('map-borders');
  clippedGroup.appendChild(borderPath);

  // ── 6. Standard parallels / meridian highlights ──
  if (!compact && (standardParallels.length > 0 || standardMeridian !== undefined)) {
    const stdGroup = document.createElementNS(SVG_NS, 'g');
    stdGroup.classList.add('map-standard-lines');
    for (const lat of standardParallels) {
      const d = path(parallelLine(lat));
      if (d) {
        const p = document.createElementNS(SVG_NS, 'path');
        p.setAttribute('d', d);
        p.classList.add('map-standard-line');
        stdGroup.appendChild(p);
      }
    }
    if (standardMeridian !== undefined) {
      const d = path(meridianLine(standardMeridian));
      if (d) {
        const p = document.createElementNS(SVG_NS, 'path');
        p.setAttribute('d', d);
        p.classList.add('map-standard-line');
        stdGroup.appendChild(p);
      }
    }
    clippedGroup.appendChild(stdGroup);
  }

  // ── 7. Rhumb Lines (Loxodromes) & Great Circle Routes ──
  if (!compact && (showGreatCircles || showRhumbLines)) {
    const routesGroup = document.createElementNS(SVG_NS, 'g');
    routesGroup.classList.add('map-great-circles');

    for (const route of SAMPLE_ROUTES) {
      if (showRhumbLines) {
        const rhumbCoords = rhumbLineCoords(route.coords[0], route.coords[1]);
        const dRhumb = path({ type: 'LineString', coordinates: rhumbCoords });
        if (dRhumb) {
          const rp = document.createElementNS(SVG_NS, 'path');
          rp.setAttribute('d', dRhumb);
          rp.classList.add('map-rhumb-line');
          routesGroup.appendChild(rp);
        }
      }

      if (showGreatCircles) {
        const dGc = path({ type: 'LineString', coordinates: route.coords });
        if (dGc) {
          const gp = document.createElementNS(SVG_NS, 'path');
          gp.setAttribute('d', dGc);
          gp.classList.add('map-great-circle');
          routesGroup.appendChild(gp);
        }
      }

      for (const pt of route.coords) {
        const projPt = projection(pt);
        if (projPt && Number.isFinite(projPt[0]) && Number.isFinite(projPt[1])) {
          const dot = document.createElementNS(SVG_NS, 'circle');
          dot.setAttribute('cx', projPt[0].toFixed(1));
          dot.setAttribute('cy', projPt[1].toFixed(1));
          dot.setAttribute('r', '3.5');
          dot.classList.add('map-gc-endpoint');
          routesGroup.appendChild(dot);
        }
      }
    }
    clippedGroup.appendChild(routesGroup);
  }

  // ── 8. Tissot's Indicatrix Grid ──
  if (showTissot) {
    const tissotGroup = document.createElementNS(SVG_NS, 'g');
    tissotGroup.classList.add('tissot-grid');
    const circleGenerator = geoCircle().radius(3.2);

    for (let lat = -75; lat <= 75; lat += 15) {
      for (let lon = -165; lon <= 165; lon += 30) {
        try {
          const circleGeo = circleGenerator.center([lon, lat])();
          const d = path(circleGeo);
          if (!d || d.length < 6) continue;

          const metrics = computeTissotMetrics(projection, lon, lat);
          if (!metrics) continue;

          const category = classifyTissot(metrics);
          const circlePath = document.createElementNS(SVG_NS, 'path');
          circlePath.setAttribute('d', d);
          circlePath.classList.add('tissot-circle', `tissot-circle--${category}`);

          if (!compact && onTissotHover) {
            circlePath.addEventListener('mouseenter', () => {
              circlePath.classList.add('tissot-circle--hover');
              onTissotHover(metrics);
            });
            circlePath.addEventListener('mouseleave', () => {
              circlePath.classList.remove('tissot-circle--hover');
              onTissotHover(null);
            });
          }

          tissotGroup.appendChild(circlePath);
        } catch {
          // Skip clipped or singular points
        }
      }
    }
    clippedGroup.appendChild(tissotGroup);
  }

  // ── 9. Neatline Sphere Border on top ──
  const neatline = document.createElementNS(SVG_NS, 'path');
  neatline.setAttribute('d', path({ type: 'Sphere' }) ?? '');
  neatline.classList.add('map-neatline');
  svg.appendChild(neatline);

  // ── 10. Graticule Degree Labels outside/near neatline ──
  if (!compact && showGraticuleLabels) {
    const labelGroup = document.createElementNS(SVG_NS, 'g');
    labelGroup.classList.add('map-graticule-labels');
    const placed: Array<[number, number]> = [];

    const tryAddLabel = (x: number, y: number, text: string, anchor: string) => {
      if (x < 8 || x > width - 8 || y < 10 || y > height - 4) return;
      if (placed.some(([px, py]) => Math.hypot(px - x, py - y) < 28)) return;
      placed.push([x, y]);
      const el = document.createElementNS(SVG_NS, 'text');
      el.setAttribute('x', x.toFixed(1));
      el.setAttribute('y', y.toFixed(1));
      el.setAttribute('text-anchor', anchor);
      el.classList.add('map-graticule-label');
      el.textContent = text;
      labelGroup.appendChild(el);
    };

    const rotLon = -projection.rotate()[0];
    const leftEdgeLon = ((rotLon - 179 + 540) % 360) - 180;
    for (const lat of [-60, -30, 0, 30, 60]) {
      const pt = projection([leftEdgeLon, lat]);
      if (pt && Number.isFinite(pt[0]) && Number.isFinite(pt[1])) {
        const lbl = lat === 0 ? '0°' : `${Math.abs(lat)}°${lat > 0 ? 'N' : 'S'}`;
        tryAddLabel(Math.max(22, pt[0] - 6), pt[1] + 3, lbl, 'end');
      }
    }

    for (const lon of [-120, -60, 0, 60, 120]) {
      const pt = projection([lon, -78]);
      if (pt && Number.isFinite(pt[0]) && Number.isFinite(pt[1])) {
        const lbl = lon === 0 ? '0°' : `${Math.abs(lon)}°${lon > 0 ? 'E' : 'W'}`;
        tryAddLabel(pt[0], Math.min(height - 6, pt[1] + 13), lbl, 'middle');
      }
    }

    svg.appendChild(labelGroup);
  }

  container.appendChild(svg);
  return svg;
}
