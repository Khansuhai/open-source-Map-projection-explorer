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
  getNightHemispherePolygon,
  type TissotMetrics,
} from './tissot-math';
import { getTheme } from '../styles/theme';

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
  /** Draw real-time astronomical Day/Night solar terminator shadow */
  showDayNight?: boolean;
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
    showDayNight = false,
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

  const uid = Math.random().toString(36).slice(2, 9);
  const clipId = `sphere-clip-${uid}`;
  const gradId = `ocean-grad-${uid}`;
  const defs = document.createElementNS(SVG_NS, 'defs');

  // Bathymetric radial ocean gradient matching Dark Atlas / Light Paper Atlas
  const theme = getTheme();
  const radGrad = document.createElementNS(SVG_NS, 'radialGradient');
  radGrad.setAttribute('id', gradId);
  radGrad.setAttribute('cx', '45%');
  radGrad.setAttribute('cy', '40%');
  radGrad.setAttribute('r', '65%');
  const s1 = document.createElementNS(SVG_NS, 'stop');
  s1.setAttribute('offset', '0%');
  s1.setAttribute('stop-color', theme === 'light' ? '#eaf4fc' : '#0f253d');
  const s2 = document.createElementNS(SVG_NS, 'stop');
  s2.setAttribute('offset', '100%');
  s2.setAttribute('stop-color', theme === 'light' ? '#cfe3f5' : '#07111e');
  radGrad.append(s1, s2);
  defs.appendChild(radGrad);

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
  sphere.setAttribute('fill', `url(#${gradId})`);
  sphere.classList.add('map-sphere');
  svg.appendChild(sphere);

  const clippedGroup = document.createElementNS(SVG_NS, 'g');
  clippedGroup.setAttribute('clip-path', `url(#${clipId})`);
  svg.appendChild(clippedGroup);

  // ── 2. Continuous Distortion Heatmap (underneath land/graticule) ──
  if (!compact && distortionHeatmap !== 'none') {
    const heatGroup = document.createElementNS(SVG_NS, 'g');
    heatGroup.classList.add('map-heatmap');
    const step = 8;
    const maxEdge = width * 0.25;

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

    if (showGraticuleLabels) {
      for (const specialLat of [-66.56, -23.44, 23.44, 66.56]) {
        const sp = document.createElementNS(SVG_NS, 'path');
        sp.setAttribute('d', path(parallelLine(specialLat)) ?? '');
        sp.classList.add('map-special-parallel');
        clippedGroup.appendChild(sp);
      }
    }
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

  // ── 6b. Real-time Solar Terminator (Day/Night shadow) ──
  if (!compact && showDayNight) {
    const nightPoly = getNightHemispherePolygon();
    const dNight = path(nightPoly);
    if (dNight) {
      const nightPath = document.createElementNS(SVG_NS, 'path');
      nightPath.setAttribute('d', dNight);
      nightPath.classList.add('map-night-terminator');
      clippedGroup.appendChild(nightPath);
    }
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
          const glow = document.createElementNS(SVG_NS, 'path');
          glow.setAttribute('d', dRhumb);
          glow.classList.add('map-rhumb-glow');
          const rp = document.createElementNS(SVG_NS, 'path');
          rp.setAttribute('d', dRhumb);
          rp.classList.add('map-rhumb-line');
          routesGroup.append(glow, rp);
        }
      }

      if (showGreatCircles) {
        const dGc = path({ type: 'LineString', coordinates: route.coords });
        if (dGc) {
          const glow = document.createElementNS(SVG_NS, 'path');
          glow.setAttribute('d', dGc);
          glow.classList.add('map-great-circle-glow');
          const gp = document.createElementNS(SVG_NS, 'path');
          gp.setAttribute('d', dGc);
          gp.classList.add('map-great-circle');
          routesGroup.append(glow, gp);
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

  // ── 10. Graticule Degree Labels outside/near neatline perimeter ──
  if (!compact && showGraticuleLabels) {
    const labelGroup = document.createElementNS(SVG_NS, 'g');
    labelGroup.classList.add('map-graticule-labels');
    const placed: Array<[number, number]> = [];
    const bounds = path.bounds({ type: 'Sphere' });
    const [bx0, by0] = bounds[0];
    const [bx1, by1] = bounds[1];
    const bCx = (bx0 + bx1) / 2;
    const bCy = (by0 + by1) / 2;
    const bw = Math.max(1, bx1 - bx0);
    const bh = Math.max(1, by1 - by0);

    const tryAddLabel = (x: number, y: number, text: string, anchor: string, forceEdge = false) => {
      if (x < 6 || x > width - 6 || y < 10 || y > height - 4) return;
      if (!forceEdge) {
        // Skip points lying inside the central map body so labels never clutter continents
        const rx = Math.abs(x - bCx) / (bw * 0.5);
        const ry = Math.abs(y - bCy) / (bh * 0.5);
        if (rx < 0.72 && ry < 0.72) return;
      }
      if (placed.some(([px, py]) => Math.hypot(px - x, py - y) < 32)) return;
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
    const rightEdgeLon = ((rotLon + 179 + 540) % 360) - 180;
    for (const lat of [-60, -30, 0, 30, 60]) {
      const lbl = lat === 0 ? '0°' : `${Math.abs(lat)}°${lat > 0 ? 'N' : 'S'}`;
      const ptL = projection([leftEdgeLon, lat]);
      if (ptL && Number.isFinite(ptL[0]) && Number.isFinite(ptL[1])) {
        tryAddLabel(Math.max(24, ptL[0] - 6), ptL[1] + 3, lbl, 'end');
      }
      const ptR = projection([rightEdgeLon, lat]);
      if (ptR && Number.isFinite(ptR[0]) && Number.isFinite(ptR[1])) {
        tryAddLabel(Math.min(width - 24, ptR[0] + 6), ptR[1] + 3, lbl, 'start');
      }
    }

    for (const lon of [-120, -60, 0, 60, 120]) {
      const lbl = lon === 0 ? '0°' : `${Math.abs(lon)}°${lon > 0 ? 'E' : 'W'}`;
      const ptB = projection([lon, -78]);
      if (ptB && Number.isFinite(ptB[0]) && Number.isFinite(ptB[1])) {
        tryAddLabel(ptB[0], Math.min(height - 6, ptB[1] + 13), lbl, 'middle');
      }
      const ptT = projection([lon, 78]);
      if (ptT && Number.isFinite(ptT[0]) && Number.isFinite(ptT[1])) {
        tryAddLabel(ptT[0], Math.max(12, ptT[1] - 7), lbl, 'middle');
      }
    }

    svg.appendChild(labelGroup);
  }

  container.appendChild(svg);
  return svg;
}
