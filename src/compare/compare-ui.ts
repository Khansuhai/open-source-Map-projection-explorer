/**
 * Compare Mode UI — Side-by-Side & Ghosted Overlay projection visualizer.
 * Lets users contrast any two projections side-by-side with live Tissot metrics
 * or superimposed as ghosted vector layers.
 */
import { geoPath, geoGraticule10 } from 'd3-geo';
import * as topojson from 'topojson-client';
import type { FeatureCollection, GeoJsonProperties, Geometry } from 'geojson';
import { allProjections, getProjectionById } from '../shelf/catalog-loader';
import { getProjectionFactory } from '../projections/projection-registry';
import { renderMap } from '../projections/map-renderer';
import { loadTopology } from '../projections/topology-loader';
import { computeTissotMetrics } from '../projections/tissot-math';

let projAId = 'mercator';
let projBId = 'equal-earth';
let compareMode: 'side-by-side' | 'overlay' = 'side-by-side';
let showTissot = true;
let showSizeCompare = true;
let overlayOpacity = 0.75;
let sharedRotation: [number, number] = [0, 0];

const PRESETS = [
  { label: 'Mercator vs Equal Earth (Area Illusion)', a: 'mercator', b: 'equal-earth' },
  { label: 'Albers EA vs Lambert Conformal Conic', a: 'albers-equal-area-conic', b: 'lambert-conformal-conic' },
  { label: 'Winkel Tripel vs Natural Earth', a: 'winkel-tripel', b: 'natural-earth' },
  { label: 'Gnomonic vs Orthographic', a: 'gnomonic', b: 'orthographic' },
];

export function setCompareProjections(aId: string, bId?: string): void {
  if (getProjectionById(aId)) projAId = aId;
  if (bId && getProjectionById(bId)) projBId = bId;
  else if (aId === projBId) {
    projBId = aId === 'mercator' ? 'equal-earth' : 'mercator';
  }
}

export function renderCompareView(container: HTMLElement): void {
  const projA = getProjectionById(projAId) ?? allProjections[0];
  const projB = getProjectionById(projBId) ?? allProjections[1];

  container.innerHTML = `
    <div class="compare-view">
      <div class="compare-header">
        <div>
          <h2>⚖️ Compare Mode &amp; Ghosted Overlays</h2>
          <p class="compare-subtitle">
            Compare two projections side-by-side with live Tissot metrics, or superimpose them to see shape &amp; area differences directly.
          </p>
        </div>
        <div class="compare-mode-switch" id="compare-mode-switch">
          <button type="button" class="ctrl-btn ${compareMode === 'side-by-side' ? 'ctrl-btn--active' : ''}" data-mode="side-by-side">
            ◫ Side-by-Side
          </button>
          <button type="button" class="ctrl-btn ${compareMode === 'overlay' ? 'ctrl-btn--active' : ''}" data-mode="overlay">
            ⧉ Ghosted Overlay
          </button>
        </div>
      </div>

      <!-- Controls Bar -->
      <div class="compare-controls">
        <div class="compare-pickers">
          <div class="compare-picker compare-picker--a">
            <label for="compare-select-a"><span class="dot-a"></span> Projection A</label>
            <select id="compare-select-a" class="lab-select">
              ${allProjections
                .map(
                  (p) => `<option value="${p.id}" ${p.id === projA.id ? 'selected' : ''}>${p.name} (${p.property})</option>`
                )
                .join('')}
            </select>
          </div>

          <button type="button" class="compare-swap-btn" id="compare-swap" title="Swap A and B">⇄</button>

          <div class="compare-picker compare-picker--b">
            <label for="compare-select-b"><span class="dot-b"></span> Projection B</label>
            <select id="compare-select-b" class="lab-select">
              ${allProjections
                .map(
                  (p) => `<option value="${p.id}" ${p.id === projB.id ? 'selected' : ''}>${p.name} (${p.property})</option>`
                )
                .join('')}
            </select>
          </div>
        </div>

        <div class="compare-options-row">
          <div class="compare-presets">
            <span class="toolbar-label">Presets:</span>
            ${PRESETS.map(
              (pr) => `
              <button type="button" class="toolbar-btn" data-preset-a="${pr.a}" data-preset-b="${pr.b}">
                ${pr.label}
              </button>
            `
            ).join('')}
          </div>

          <div class="compare-toggles">
            <label class="toolbar-toggle">
              <input type="checkbox" id="cmp-toggle-tissot" ${showTissot ? 'checked' : ''} />
              <span>Tissot Grid</span>
            </label>
            <label class="toolbar-toggle">
              <input type="checkbox" id="cmp-toggle-size" ${showSizeCompare ? 'checked' : ''} />
              <span>Greenland vs Brazil</span>
            </label>
            <button type="button" class="toolbar-btn" id="cmp-reset-rot">Reset Center</button>
          </div>
        </div>
      </div>

      <!-- Stage -->
      <div id="compare-stage"></div>
    </div>
  `;

  bindCompareEventsOnce(container);
  updateCompareStage(container);
}

function bindCompareEventsOnce(container: HTMLElement): void {
  if (container.dataset.compareBound === '1') return;
  container.dataset.compareBound = '1';

  container.addEventListener('change', (e) => {
    const target = e.target as HTMLElement;
    if (target.id === 'compare-select-a') {
      projAId = (target as HTMLSelectElement).value;
      updateCompareStage(container);
    } else if (target.id === 'compare-select-b') {
      projBId = (target as HTMLSelectElement).value;
      updateCompareStage(container);
    } else if (target.id === 'cmp-toggle-tissot') {
      showTissot = (target as HTMLInputElement).checked;
      updateCompareStage(container);
    } else if (target.id === 'cmp-toggle-size') {
      showSizeCompare = (target as HTMLInputElement).checked;
      updateCompareStage(container);
    }
  });

  container.addEventListener('input', (e) => {
    const target = e.target as HTMLElement;
    if (target.id === 'overlay-opacity-slider') {
      overlayOpacity = parseFloat((target as HTMLInputElement).value);
      const layerB = container.querySelector<SVGGElement>('#overlay-layer-b');
      if (layerB) layerB.style.opacity = String(overlayOpacity);
      const lbl = container.querySelector('#overlay-opacity-val');
      if (lbl) lbl.textContent = `${Math.round(overlayOpacity * 100)}%`;
    }
  });

  container.addEventListener('click', (e) => {
    const el = e.target as HTMLElement;

    const modeBtn = el.closest<HTMLButtonElement>('#compare-mode-switch .ctrl-btn');
    if (modeBtn && modeBtn.dataset.mode) {
      compareMode = modeBtn.dataset.mode as 'side-by-side' | 'overlay';
      container.querySelectorAll('#compare-mode-switch .ctrl-btn').forEach((b) => b.classList.remove('ctrl-btn--active'));
      modeBtn.classList.add('ctrl-btn--active');
      updateCompareStage(container);
      return;
    }

    if (el.closest('#compare-swap')) {
      const tmp = projAId;
      projAId = projBId;
      projBId = tmp;
      const selA = container.querySelector<HTMLSelectElement>('#compare-select-a');
      const selB = container.querySelector<HTMLSelectElement>('#compare-select-b');
      if (selA) selA.value = projAId;
      if (selB) selB.value = projBId;
      updateCompareStage(container);
      return;
    }

    const presetBtn = el.closest<HTMLButtonElement>('[data-preset-a]');
    if (presetBtn) {
      projAId = presetBtn.dataset.presetA!;
      projBId = presetBtn.dataset.presetB!;
      sharedRotation = [0, 0];
      const selA = container.querySelector<HTMLSelectElement>('#compare-select-a');
      const selB = container.querySelector<HTMLSelectElement>('#compare-select-b');
      if (selA) selA.value = projAId;
      if (selB) selB.value = projBId;
      updateCompareStage(container);
      return;
    }

    if (el.closest('#cmp-reset-rot')) {
      sharedRotation = [0, 0];
      updateCompareStage(container);
    }
  });
}

async function updateCompareStage(container: HTMLElement): Promise<void> {
  const stage = container.querySelector<HTMLElement>('#compare-stage');
  if (!stage) return;

  const projA = getProjectionById(projAId) ?? allProjections[0];
  const projB = getProjectionById(projBId) ?? allProjections[1];
  const factoryA = getProjectionFactory(projA.id);
  const factoryB = getProjectionFactory(projB.id);
  if (!factoryA || !factoryB) return;

  const pA = factoryA();
  const pB = factoryB();

  if (sharedRotation[0] !== 0 || sharedRotation[1] !== 0) {
    const rA = pA.rotate();
    const rB = pB.rotate();
    pA.rotate([rA[0] + sharedRotation[0], rA[1] + sharedRotation[1], rA[2]]);
    pB.rotate([rB[0] + sharedRotation[0], rB[1] + sharedRotation[1], rB[2]]);
  }

  if (compareMode === 'side-by-side') {
    stage.innerHTML = `
      <div class="compare-grid">
        <div class="compare-card compare-card--a">
          <div class="compare-card-head">
            <div>
              <span class="compare-badge-a">Projection A</span>
              <h3>${projA.name}</h3>
            </div>
            <span class="tag tag--property">${projA.familyName} · ${projA.property}</span>
          </div>
          <div class="compare-map-box" id="cmp-map-a"></div>
          <p class="compare-note">${projA.distortionNote}</p>
        </div>

        <div class="compare-card compare-card--b">
          <div class="compare-card-head">
            <div>
              <span class="compare-badge-b">Projection B</span>
              <h3>${projB.name}</h3>
            </div>
            <span class="tag tag--property">${projB.familyName} · ${projB.property}</span>
          </div>
          <div class="compare-map-box" id="cmp-map-b"></div>
          <p class="compare-note">${projB.distortionNote}</p>
        </div>
      </div>

      <div class="compare-metrics-card" id="cmp-metrics-card"></div>
    `;

    const boxA = stage.querySelector<HTMLElement>('#cmp-map-a')!;
    const boxB = stage.querySelector<HTMLElement>('#cmp-map-b')!;

    await Promise.all([
      renderMap({
        width: 640,
        height: 360,
        projection: pA,
        container: boxA,
        showTissot,
        showSizeCompare,
      }),
      renderMap({
        width: 640,
        height: 360,
        projection: pB,
        container: boxB,
        showTissot,
        showSizeCompare,
      }),
    ]);

    renderMetricsTable(stage.querySelector('#cmp-metrics-card')!, projA.name, pA, projB.name, pB);
  } else {
    stage.innerHTML = `
      <div class="overlay-card">
        <div class="overlay-toolbar">
          <div class="overlay-legend">
            <span class="overlay-key overlay-key--a"><span class="dot-a"></span> ${projA.name} (Base)</span>
            <span class="overlay-key overlay-key--b"><span class="dot-b"></span> ${projB.name} (Overlay)</span>
          </div>
          <div class="overlay-opacity-ctrl">
            <label for="overlay-opacity-slider">Overlay Opacity:</label>
            <input type="range" id="overlay-opacity-slider" min="0.1" max="1" step="0.05" value="${overlayOpacity}" />
            <span id="overlay-opacity-val">${Math.round(overlayOpacity * 100)}%</span>
          </div>
        </div>
        <div class="overlay-map-box" id="cmp-overlay-map"></div>
      </div>
      <div class="compare-metrics-card" id="cmp-metrics-card"></div>
    `;

    await renderGhostedOverlay(stage.querySelector('#cmp-overlay-map')!, pA, pB);
    renderMetricsTable(stage.querySelector('#cmp-metrics-card')!, projA.name, pA, projB.name, pB);
  }
}

async function renderGhostedOverlay(
  container: HTMLElement,
  pA: ReturnType<NonNullable<ReturnType<typeof getProjectionFactory>>>,
  pB: ReturnType<NonNullable<ReturnType<typeof getProjectionFactory>>>
): Promise<void> {
  const width = 960;
  const height = 520;
  const svgNS = 'http://www.w3.org/2000/svg';
  const topology = await loadTopology();
  const land = topojson.feature(
    topology,
    topology.objects.land as Parameters<typeof topojson.feature>[1]
  ) as unknown as FeatureCollection<Geometry, GeoJsonProperties>;

  pA.fitExtent(
    [
      [20, 20],
      [width - 20, height - 20],
    ],
    { type: 'Sphere' }
  );
  pB.fitExtent(
    [
      [20, 20],
      [width - 20, height - 20],
    ],
    { type: 'Sphere' }
  );

  const pathA = geoPath(pA);
  const pathB = geoPath(pB);

  container.innerHTML = '';
  const svg = document.createElementNS(svgNS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
  svg.setAttribute('width', '100%');
  svg.setAttribute('height', '100%');
  svg.classList.add('projection-map');

  // Layer A (Cyan)
  const gA = document.createElementNS(svgNS, 'g');
  gA.classList.add('overlay-layer-a');
  const sphereA = document.createElementNS(svgNS, 'path');
  sphereA.setAttribute('d', pathA({ type: 'Sphere' }) ?? '');
  sphereA.classList.add('overlay-sphere-a');
  const gratA = document.createElementNS(svgNS, 'path');
  gratA.setAttribute('d', pathA(geoGraticule10()) ?? '');
  gratA.classList.add('overlay-grat-a');
  const landA = document.createElementNS(svgNS, 'path');
  landA.setAttribute('d', pathA(land) ?? '');
  landA.classList.add('overlay-land-a');
  gA.append(sphereA, gratA, landA);

  // Layer B (Amber)
  const gB = document.createElementNS(svgNS, 'g');
  gB.setAttribute('id', 'overlay-layer-b');
  gB.classList.add('overlay-layer-b');
  gB.style.opacity = String(overlayOpacity);
  const sphereB = document.createElementNS(svgNS, 'path');
  sphereB.setAttribute('d', pathB({ type: 'Sphere' }) ?? '');
  sphereB.classList.add('overlay-sphere-b');
  const gratB = document.createElementNS(svgNS, 'path');
  gratB.setAttribute('d', pathB(geoGraticule10()) ?? '');
  gratB.classList.add('overlay-grat-b');
  const landB = document.createElementNS(svgNS, 'path');
  landB.setAttribute('d', pathB(land) ?? '');
  landB.classList.add('overlay-land-b');
  gB.append(sphereB, gratB, landB);

  svg.append(gA, gB);
  container.appendChild(svg);
}

function renderMetricsTable(
  container: HTMLElement,
  nameA: string,
  pA: ReturnType<NonNullable<ReturnType<typeof getProjectionFactory>>>,
  nameB: string,
  pB: ReturnType<NonNullable<ReturnType<typeof getProjectionFactory>>>
): void {
  const samplePoints: Array<{ label: string; lon: number; lat: number }> = [
    { label: 'Equator (0°, 0°)', lon: 0, lat: 0 },
    { label: 'Brazil / Tropics (15°S, 50°W)', lon: -50, lat: -15 },
    { label: 'Mid-Latitudes (45°N, 15°E)', lon: 15, lat: 45 },
    { label: 'Greenland / Arctic (72°N, 40°W)', lon: -40, lat: 72 },
  ];

  const fmt = (val: number | undefined, suffix = '') =>
    val !== undefined && Number.isFinite(val) ? `${val.toFixed(2)}${suffix}` : 'Clipped';

  container.innerHTML = `
    <h4 class="hud-title">📐 Computed Distortion Comparison (True Tissot Metrics)</h4>
    <div class="bridge-table-wrap">
      <table class="bridge-table">
        <thead>
          <tr>
            <th>Sample Location</th>
            <th>${nameA} — Area (s)</th>
            <th>${nameA} — Shear (2ω)</th>
            <th>${nameB} — Area (s)</th>
            <th>${nameB} — Shear (2ω)</th>
          </tr>
        </thead>
        <tbody>
          ${samplePoints
            .map((pt) => {
              const mA = computeTissotMetrics(pA, pt.lon, pt.lat);
              const mB = computeTissotMetrics(pB, pt.lon, pt.lat);
              return `
                <tr>
                  <td class="table-label-cell">${pt.label}</td>
                  <td><code>${fmt(mA?.s, '×')}</code></td>
                  <td><code>${fmt(mA?.twoOmegaDeg, '°')}</code></td>
                  <td><code>${fmt(mB?.s, '×')}</code></td>
                  <td><code>${fmt(mB?.twoOmegaDeg, '°')}</code></td>
                </tr>
              `;
            })
            .join('')}
        </tbody>
      </table>
    </div>
  `;
}
