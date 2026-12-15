/**
 * Distortion Lab UI for Phase 3 (upgraded with true numerical Tissot Jacobian,
 * full projection fidelity, azimuthal aspects, interactive rotation, and standard line overlays).
 */
import * as d3Geo from 'd3-geo';
import * as d3GeoProjection from 'd3-geo-projection';
import type { GeoProjection } from 'd3-geo';
import { allProjections, getProjectionById } from '../shelf/catalog-loader';
import { getProjectionFactory } from '../projections/projection-registry';
import { renderMap } from '../projections/map-renderer';
import type { TissotMetrics } from '../projections/tissot-math';
import { onThemeChange } from '../styles/theme';
import distortionConfigData from '../../data/distortion-lab.json';
import type { DistortionLabConfig, ProjectionEntry } from '../types';

const config = distortionConfigData as DistortionLabConfig;

const PERSPECTIVE_IDS = new Set([
  'gnomonic',
  'stereographic',
  'general-perspective',
  'orthographic',
]);

const PERSPECTIVE_STOP_BY_ID: Record<string, number> = {
  gnomonic: 0.0,
  stereographic: 0.33,
  'general-perspective': 0.66,
  orthographic: 1.0,
};

let currentProjId = 'mercator';
let currentCase: 'tangent' | 'secant' = 'tangent';
let currentAspect = 'normal';
let azimuthalSliderValue = 1.0;
let showGreatCircles = false;
let showRhumbLines = false;
let showDayNight = false;
let showSizeCompare = false;
let showGraticuleLabels = true;
let overlayMode: 'tissot' | 'area' | 'angular' | 'both-area' = 'tissot';
let customRotateOffset: [number, number] = [0, 0]; // [deltaLon, deltaLat]

export function setLabProjection(projId: string): void {
  const proj = getProjectionById(projId);
  if (!proj) return;
  currentProjId = proj.id;
  resetDefaultsForProjection(proj);
}

function resetDefaultsForProjection(proj: ProjectionEntry): void {
  currentCase = proj.id === 'utm' || proj.id.includes('conic') ? 'secant' : 'tangent';
  customRotateOffset = [0, 0];

  if (proj.familyId === 'azimuthal') {
    currentAspect = 'polar';
    azimuthalSliderValue = PERSPECTIVE_STOP_BY_ID[proj.id] ?? 1.0;
  } else if (proj.id === 'transverse-mercator' || proj.id === 'utm') {
    currentAspect = 'transverse';
  } else {
    currentAspect = 'normal';
  }
}

export function renderDistortionLab(container: HTMLElement): void {
  const proj = getProjectionById(currentProjId) ?? allProjections[0];

  container.innerHTML = `
    <div class="distortion-lab">
      <div class="lab-header">
        <div class="lab-title-area">
          <h2>🔬 The Distortion Lab</h2>
          <p class="lab-subtitle">
            Visualize true metric deformation with <strong>Tissot's Indicatrix</strong>.
            Circles are color-coded by computed local distortion (green = zero distortion, blue = conformal, amber/red = angular shear).
            Drag on the map to rotate the projection center.
          </p>
        </div>
        <div class="lab-proj-picker">
          <label for="lab-proj-select">Select Projection:</label>
          <select id="lab-proj-select" class="lab-select">
            ${allProjections
              .map(
                (p) => `
              <option value="${p.id}" ${p.id === proj.id ? 'selected' : ''}>
                ${p.name} (${p.familyName} · ${p.property})
              </option>
            `
              )
              .join('')}
          </select>
        </div>
      </div>

      <!-- Controls bar -->
      <div class="lab-controls-bar" id="lab-controls-bar">
        ${buildControlsHTML(proj)}
      </div>

      <!-- Map Display Area -->
      <div class="lab-stage">
        <div class="lab-map-wrap">
          <div class="lab-map-toolbar">
            <div class="lab-presets">
              <span class="toolbar-label">Center:</span>
              <button type="button" class="toolbar-btn" data-center="0,0">Default</button>
              <button type="button" class="toolbar-btn" data-center="-26.7,-58.4">Tartu</button>
              <button type="button" class="toolbar-btn" data-center="-15,-50">Europe</button>
              <button type="button" class="toolbar-btn" data-center="0,-90">North Pole</button>
              <button type="button" class="toolbar-btn" data-center="96,-39">N. America</button>
              <button type="button" class="toolbar-btn" data-center="-139.7,-35.7">Tokyo</button>
            </div>
            <div class="lab-overlays">
              <label class="toolbar-label" for="lab-overlay-mode">Layer:</label>
              <select id="lab-overlay-mode" class="toolbar-select">
                <option value="tissot" ${overlayMode === 'tissot' ? 'selected' : ''}>Tissot Ellipses</option>
                <option value="area" ${overlayMode === 'area' ? 'selected' : ''}>Area Distortion Heatmap</option>
                <option value="angular" ${overlayMode === 'angular' ? 'selected' : ''}>Angular Shear Heatmap</option>
                <option value="both-area" ${overlayMode === 'both-area' ? 'selected' : ''}>Tissot + Area Heatmap</option>
              </select>
              <label class="toolbar-toggle">
                <input type="checkbox" id="toggle-gc" ${showGreatCircles ? 'checked' : ''} />
                <span>Great Circles</span>
              </label>
              <label class="toolbar-toggle">
                <input type="checkbox" id="toggle-rhumb" ${showRhumbLines ? 'checked' : ''} />
                <span>Rhumb Lines</span>
              </label>
              <label class="toolbar-toggle">
                <input type="checkbox" id="toggle-daynight" ${showDayNight ? 'checked' : ''} />
                <span>Day/Night</span>
              </label>
              <label class="toolbar-toggle">
                <input type="checkbox" id="toggle-size-compare" ${showSizeCompare ? 'checked' : ''} />
                <span>Greenland vs Brazil</span>
              </label>
              <label class="toolbar-toggle">
                <input type="checkbox" id="toggle-grat-labels" ${showGraticuleLabels ? 'checked' : ''} />
                <span>Labels</span>
              </label>
            </div>
          </div>

          <div class="lab-map-container" id="lab-map" title="Drag to rotate projection center">
            <div class="detail-map-loading">
              <span class="map-loading-icon">🔬</span>
              <span>Calculating Tissot deformation grid...</span>
            </div>
          </div>
          <div class="lab-map-caption" id="lab-map-caption">
            Hover any Tissot ellipse to inspect local scale factors · Hover a country to identify it
          </div>
        </div>

        <!-- Sidebar / HUD -->
        <div class="lab-hud">
          <div class="hud-card">
            <h4 class="hud-title">📐 Tissot Distortion Key</h4>
            <div class="hud-item">
              <span class="hud-legend-circle hud-circle--size"></span>
              <div>
                <strong>Standard Line / Point (s ≈ 1, 2ω &lt; 1.5°)</strong>
                <p>True scale and true shape — zero distortion.</p>
              </div>
            </div>
            <div class="hud-item">
              <span class="hud-legend-circle hud-circle--circle"></span>
              <div>
                <strong>Conformal Scale Shift (2ω &lt; 1.5°, s ≠ 1)</strong>
                <p>Circles stay circular (true local angles), but area changes.</p>
              </div>
            </div>
            <div class="hud-item">
              <span class="hud-legend-circle hud-circle--low"></span>
              <div>
                <strong>Low–Moderate Shear (2ω 1.5°–40°)</strong>
                <p>Ellipses stretch moderately along meridians or parallels.</p>
              </div>
            </div>
            <div class="hud-item">
              <span class="hud-legend-circle hud-circle--sheared"></span>
              <div>
                <strong>Severe Angular Shear (2ω &gt; 40°)</strong>
                <p>Heavy flattening or stretching of local angles.</p>
              </div>
            </div>
            <div id="hud-heatmap-legend"></div>
          </div>

          <div class="hud-card" id="distortion-inspector">
            <h4 class="hud-title">📊 Active Projection &amp; Point Readout</h4>
            <div class="hud-metric">
              <span class="metric-label">Family</span>
              <span class="metric-val" id="metric-family">${proj.familyName}</span>
            </div>
            <div class="hud-metric">
              <span class="metric-label">Preserved</span>
              <span class="metric-val" id="metric-prop">${proj.property}</span>
            </div>
            <div class="hud-metric">
              <span class="metric-label">Case / Lines</span>
              <span class="metric-val" id="metric-case">${getCaseSummary(proj)}</span>
            </div>
            <div class="hud-metric">
              <span class="metric-label">Center Offset</span>
              <span class="metric-val" id="metric-center">${formatRotate(customRotateOffset)}</span>
            </div>

            <div class="hud-point-readout" id="hud-point-readout">
              <span class="point-placeholder">Hover a Tissot ellipse on the map to read exact Jacobian values (a, b, s, 2ω).</span>
            </div>

            <div class="hud-distortion-note">
              <strong>Cartographic Note:</strong>
              <p id="metric-note">${proj.distortionNote}</p>
            </div>
          </div>
        </div>
      </div>
    </div>
  `;

  bindLabEventsOnce(container);
  updateLabMap();
}

function getCaseSummary(proj: ProjectionEntry): string {
  if (proj.familyId === 'azimuthal') {
    return `${currentAspect} aspect`;
  }
  if (proj.familyId === 'pseudocylindrical' || proj.familyId === 'compromise') {
    return 'Normal (central line)';
  }
  return currentCase === 'tangent' ? 'Tangent (1 std line)' : 'Secant (2 std lines)';
}

function formatRotate([lon, lat]: [number, number]): string {
  if (lon === 0 && lat === 0) return 'Default';
  const lonStr = `${Math.abs(Math.round(-lon))}°${-lon >= 0 ? 'E' : 'W'}`;
  const latStr = `${Math.abs(Math.round(-lat))}°${-lat >= 0 ? 'N' : 'S'}`;
  return `${latStr}, ${lonStr}`;
}

function getPerspectiveStop(val: number) {
  const stops = config.azimuthalPerspectiveType;
  let active = stops[0];
  let minDiff = Infinity;
  for (const s of stops) {
    const diff = Math.abs(s.position - val);
    if (diff < minDiff) {
      minDiff = diff;
      active = s;
    }
  }
  return active;
}

function buildControlsHTML(proj: ProjectionEntry): string {
  const isPerspectiveAzimuthal = PERSPECTIVE_IDS.has(proj.id);
  const aspects = config.aspectByFamily[proj.familyId] ?? config.aspectByFamily.cylindrical;

  if (isPerspectiveAzimuthal) {
    const stop = getPerspectiveStop(azimuthalSliderValue);
    return `
      <div class="azimuthal-controls-wrap">
        <div class="azimuthal-slider-panel">
          <div class="slider-header">
            <span class="slider-label">🔭 Continuous Viewpoint Distance (Center of Earth ➔ Deep Space):</span>
            <span class="slider-current-stop" id="current-perspective-label">${stop.name} (${stop.viewpoint})</span>
          </div>
          <div class="slider-track-wrap">
            <input
              type="range"
              id="azimuthal-slider"
              min="0"
              max="1"
              step="0.01"
              value="${azimuthalSliderValue}"
              class="azimuthal-range"
            />
            <div class="slider-stops">
              ${config.azimuthalPerspectiveType
                .map(
                  (s) => `
                <button type="button" class="slider-stop-mark" data-stop="${s.position}" style="left: ${s.position * 100}%" title="${s.viewpoint}">
                  <span class="stop-dot"></span>
                  <span class="stop-text">${s.name}</span>
                </button>
              `
                )
                .join('')}
            </div>
          </div>
          <p class="slider-explanation" id="slider-explanation">${stop.property}</p>
        </div>

        <div class="control-group" style="margin-top: 12px;">
          <span class="control-label">Aspect:</span>
          <div class="btn-group" id="aspect-btn-group">
            ${aspects
              .map(
                (asp) => `
              <button type="button" class="ctrl-btn ${currentAspect === asp.id ? 'ctrl-btn--active' : ''}" data-aspect="${asp.id}">
                ${asp.label}
              </button>
            `
              )
              .join('')}
          </div>
        </div>
      </div>
    `;
  }

  const showCaseToggle = proj.familyId === 'cylindrical' || proj.familyId === 'conic';

  return `
    <div class="case-aspect-panel">
      ${
        showCaseToggle
          ? `
        <div class="control-group">
          <span class="control-label">Surface Case:</span>
          <div class="btn-group" id="case-btn-group">
            <button type="button" class="ctrl-btn ${currentCase === 'tangent' ? 'ctrl-btn--active' : ''}" data-case="tangent">
              Tangent (1 standard line)
            </button>
            <button type="button" class="ctrl-btn ${currentCase === 'secant' ? 'ctrl-btn--active' : ''}" data-case="secant">
              Secant (2 standard lines)
            </button>
          </div>
        </div>
      `
          : ''
      }

      <div class="control-group">
        <span class="control-label">Aspect:</span>
        <div class="btn-group" id="aspect-btn-group">
          ${aspects
            .map(
              (asp) => `
            <button type="button" class="ctrl-btn ${currentAspect === asp.id ? 'ctrl-btn--active' : ''}" data-aspect="${asp.id}">
              ${asp.label}
            </button>
          `
            )
            .join('')}
        </div>
      </div>
    </div>
  `;
}

function bindLabEventsOnce(container: HTMLElement): void {
  if (container.dataset.labBound === '1') return;
  container.dataset.labBound = '1';

  onThemeChange(() => {
    const view = document.getElementById('view-lab');
    if (view && view.style.display !== 'none') {
      updateLabMap();
    }
  });

  // Projection selector change (event delegation)
  container.addEventListener('change', (e) => {
    const target = e.target as HTMLElement;
    if (target.id === 'lab-proj-select') {
      currentProjId = (target as HTMLSelectElement).value;
      const proj = getProjectionById(currentProjId)!;
      resetDefaultsForProjection(proj);
      const controlsBar = container.querySelector('#lab-controls-bar');
      if (controlsBar) controlsBar.innerHTML = buildControlsHTML(proj);
      updateLabMap();
    } else if (target.id === 'lab-overlay-mode') {
      overlayMode = (target as HTMLSelectElement).value as typeof overlayMode;
      updateLabMap();
    } else if (target.id === 'toggle-gc') {
      showGreatCircles = (target as HTMLInputElement).checked;
      updateLabMap();
    } else if (target.id === 'toggle-rhumb') {
      showRhumbLines = (target as HTMLInputElement).checked;
      updateLabMap();
    } else if (target.id === 'toggle-daynight') {
      showDayNight = (target as HTMLInputElement).checked;
      updateLabMap();
    } else if (target.id === 'toggle-size-compare') {
      showSizeCompare = (target as HTMLInputElement).checked;
      updateLabMap();
    } else if (target.id === 'toggle-grat-labels') {
      showGraticuleLabels = (target as HTMLInputElement).checked;
      updateLabMap();
    }
  });

  // Slider live input
  container.addEventListener('input', (e) => {
    const target = e.target as HTMLElement;
    if (target.id === 'azimuthal-slider') {
      azimuthalSliderValue = parseFloat((target as HTMLInputElement).value);
      updateAzimuthalLabel();
      updateLabMap();
    }
  });

  // Click delegation for case, aspect, slider stop marks, and center presets
  container.addEventListener('click', (e) => {
    const el = e.target as HTMLElement;

    const caseBtn = el.closest<HTMLButtonElement>('#case-btn-group .ctrl-btn');
    if (caseBtn && caseBtn.dataset.case) {
      container.querySelectorAll('#case-btn-group .ctrl-btn').forEach((b) => b.classList.remove('ctrl-btn--active'));
      caseBtn.classList.add('ctrl-btn--active');
      currentCase = caseBtn.dataset.case as 'tangent' | 'secant';
      updateLabMap();
      return;
    }

    const aspectBtn = el.closest<HTMLButtonElement>('#aspect-btn-group .ctrl-btn');
    if (aspectBtn && aspectBtn.dataset.aspect) {
      container.querySelectorAll('#aspect-btn-group .ctrl-btn').forEach((b) => b.classList.remove('ctrl-btn--active'));
      aspectBtn.classList.add('ctrl-btn--active');
      currentAspect = aspectBtn.dataset.aspect;
      customRotateOffset = [0, 0];
      updateLabMap();
      return;
    }

    const stopBtn = el.closest<HTMLButtonElement>('.slider-stop-mark');
    if (stopBtn && stopBtn.dataset.stop !== undefined) {
      azimuthalSliderValue = parseFloat(stopBtn.dataset.stop);
      const slider = container.querySelector<HTMLInputElement>('#azimuthal-slider');
      if (slider) slider.value = String(azimuthalSliderValue);
      updateAzimuthalLabel();
      updateLabMap();
      return;
    }

    const presetBtn = el.closest<HTMLButtonElement>('.toolbar-btn[data-center]');
    if (presetBtn && presetBtn.dataset.center) {
      const [lon, lat] = presetBtn.dataset.center.split(',').map(Number);
      customRotateOffset = [lon, lat];
      updateLabMap();
    }
  });

  // Drag-to-rotate inside #lab-map
  let dragging = false;
  let lastX = 0;
  let lastY = 0;
  let dragRaf: number | null = null;

  container.addEventListener('pointerdown', (e) => {
    const mapEl = (e.target as HTMLElement).closest('#lab-map');
    if (!mapEl) return;
    dragging = true;
    lastX = e.clientX;
    lastY = e.clientY;
    mapEl.classList.add('is-dragging');
  });

  window.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    const dx = e.clientX - lastX;
    const dy = e.clientY - lastY;
    lastX = e.clientX;
    lastY = e.clientY;

    customRotateOffset = [
      ((customRotateOffset[0] + dx * 0.4 + 540) % 360) - 180,
      Math.max(-89, Math.min(89, customRotateOffset[1] - dy * 0.4)),
    ];

    if (dragRaf === null) {
      dragRaf = requestAnimationFrame(() => {
        dragRaf = null;
        updateLabMap();
      });
    }
  });

  window.addEventListener('pointerup', () => {
    if (!dragging) return;
    dragging = false;
    container.querySelector('#lab-map')?.classList.remove('is-dragging');
  });
}

function updateAzimuthalLabel(): void {
  const labelEl = document.getElementById('current-perspective-label');
  const expEl = document.getElementById('slider-explanation');
  if (!labelEl || !expEl) return;

  const stop = getPerspectiveStop(azimuthalSliderValue);
  labelEl.textContent = `${stop.name} (${stop.viewpoint})`;
  expEl.textContent = stop.property;
}

async function updateLabMap(): Promise<void> {
  const mapContainer = document.getElementById('lab-map');
  if (!mapContainer) return;

  const proj = getProjectionById(currentProjId) ?? allProjections[0];
  const { projection, standardParallels, standardMeridian } = createConfiguredProjection(proj);

  const showTissot = overlayMode === 'tissot' || overlayMode === 'both-area';
  const distortionHeatmap =
    overlayMode === 'area' || overlayMode === 'both-area'
      ? 'area'
      : overlayMode === 'angular'
        ? 'angular'
        : 'none';

  await renderMap({
    width: 960,
    height: 540,
    projection,
    container: mapContainer,
    showTissot,
    distortionHeatmap,
    showGreatCircles,
    showRhumbLines,
    showDayNight,
    showSizeCompare,
    showGraticuleLabels,
    standardParallels,
    standardMeridian,
    onTissotHover: (metrics) => updatePointReadout(metrics),
    onCountryHover: (name) => {
      const cap = document.getElementById('lab-map-caption');
      if (cap) {
        cap.textContent = name
          ? `Country: ${name} · Hover any Tissot ellipse for exact distortion metrics`
          : 'Hover any Tissot ellipse to inspect local scale factors · Drag map to shift projection center';
      }
    },
  });

  // Update HUD summary without clobbering note
  const fEl = document.getElementById('metric-family');
  const pEl = document.getElementById('metric-prop');
  const cEl = document.getElementById('metric-case');
  const centerEl = document.getElementById('metric-center');
  const nEl = document.getElementById('metric-note');
  if (fEl) fEl.textContent = proj.familyName;
  if (pEl) pEl.textContent = proj.property;
  if (cEl) cEl.textContent = getCaseSummary(proj);
  if (centerEl) centerEl.textContent = formatRotate(customRotateOffset);
  if (nEl) nEl.textContent = proj.distortionNote;
  updateHeatmapLegend();
}

function updateHeatmapLegend(): void {
  const el = document.getElementById('hud-heatmap-legend');
  if (!el) return;
  if (overlayMode === 'tissot') {
    el.innerHTML = '';
    return;
  }
  if (overlayMode === 'angular') {
    el.innerHTML = `
      <div class="heatmap-legend-box">
        <span class="heatmap-legend-title">Angular Shear Heatmap (2ω)</span>
        <div class="heatmap-ramp heatmap-ramp--angular"></div>
        <div class="heatmap-ramp-labels"><span>0° (Conformal)</span><span>35°</span><span>75°+ Shear</span></div>
      </div>
    `;
    return;
  }
  el.innerHTML = `
    <div class="heatmap-legend-box">
      <span class="heatmap-legend-title">Area Scale Heatmap (s = a·b)</span>
      <div class="heatmap-ramp heatmap-ramp--area"></div>
      <div class="heatmap-ramp-labels"><span>0.25× Shrunk</span><span>1.0× True</span><span>4.5×+ Bloated</span></div>
    </div>
  `;
}

function updatePointReadout(m: TissotMetrics | null): void {
  const readout = document.getElementById('hud-point-readout');
  if (!readout) return;

  if (!m) {
    readout.innerHTML = `<span class="point-placeholder">Hover a Tissot ellipse on the map to read exact Jacobian values (a, b, s, 2ω).</span>`;
    return;
  }

  const latLabel = `${Math.abs(m.lat)}°${m.lat >= 0 ? 'N' : 'S'}`;
  const lonLabel = `${Math.abs(m.lon)}°${m.lon >= 0 ? 'E' : 'W'}`;

  readout.innerHTML = `
    <div class="point-readout-grid">
      <div class="point-coords">📍 ${latLabel}, ${lonLabel}</div>
      <div class="point-stat"><span>Area Scale (s = a·b)</span><code>${m.s.toFixed(3)}×</code></div>
      <div class="point-stat"><span>Max Angular Shear (2ω)</span><code>${m.twoOmegaDeg.toFixed(1)}°</code></div>
      <div class="point-stat"><span>Semi-axes (a / b)</span><code>${m.a.toFixed(2)} / ${m.b.toFixed(2)}</code></div>
      <div class="point-stat"><span>Meridian / Parallel (h / k)</span><code>${m.h.toFixed(2)} / ${m.k.toFixed(2)}</code></div>
    </div>
  `;
}

function getAspectRotation(familyId: string): [number, number, number] {
  const [dLon, dLat] = customRotateOffset;
  if (familyId === 'azimuthal') {
    if (currentAspect === 'polar') return [dLon, -90 + dLat * 0.5, 0];
    if (currentAspect === 'equatorial') return [dLon, dLat, 0];
    // oblique
    return [-15 + dLon, -45 + dLat, 0];
  }
  if (familyId === 'cylindrical') {
    if (currentAspect === 'transverse') return [dLon, dLat, 90];
    if (currentAspect === 'oblique') return [45 + dLon, -20 + dLat, 25];
    return [dLon, dLat, 0];
  }
  if (familyId === 'conic') {
    if (currentAspect === 'oblique') return [dLon, -20 + dLat, 18];
    return [dLon, dLat, 0];
  }
  return [dLon, dLat, 0];
}

function createConfiguredProjection(proj: ProjectionEntry): {
  projection: GeoProjection;
  standardParallels: number[];
  standardMeridian?: number;
} {
  let standardParallels: number[] = [];
  let standardMeridian: number | undefined;

  // 1. Perspective Azimuthals (continuous slider)
  if (PERSPECTIVE_IDS.has(proj.id)) {
    let projection: GeoProjection;
    if (azimuthalSliderValue < 0.2) {
      projection = d3Geo.geoGnomonic().clipAngle(60).precision(0.1);
    } else if (azimuthalSliderValue < 0.5) {
      projection = d3Geo.geoStereographic().clipAngle(110).precision(0.1);
    } else if (azimuthalSliderValue < 0.85) {
      const dist = 1.2 + (azimuthalSliderValue - 0.5) * 5;
      const angle = Math.acos(1 / Math.max(1.05, dist)) * (180 / Math.PI);
      projection = d3GeoProjection.geoSatellite().distance(dist).clipAngle(angle).precision(0.1);
    } else {
      projection = d3Geo.geoOrthographic().precision(0.1);
    }
    projection.rotate(getAspectRotation('azimuthal'));
    return { projection, standardParallels };
  }

  // 2. Non-perspective Azimuthals (Azimuthal Equidistant, Lambert Azimuthal EA)
  if (proj.familyId === 'azimuthal') {
    const factory = getProjectionFactory(proj.id);
    const projection = (factory ? factory() : d3Geo.geoAzimuthalEqualArea()).precision(0.1);
    projection.rotate(getAspectRotation('azimuthal'));
    return { projection, standardParallels };
  }

  // 3. Cylindrical
  if (proj.familyId === 'cylindrical') {
    const [dLon, dLat] = customRotateOffset;
    if (proj.id === 'mercator' || proj.id === 'transverse-mercator' || proj.id === 'utm') {
      if (currentAspect === 'transverse') {
        const baseMeridian = proj.id === 'utm' ? -15 : 0;
        const projection = d3Geo.geoTransverseMercator().rotate([baseMeridian + dLon, dLat]).precision(0.1);
        standardMeridian = proj.id === 'utm' ? 15 : 0;
        return { projection, standardParallels, standardMeridian };
      }
      const projection = d3Geo.geoMercator().rotate(getAspectRotation('cylindrical')).precision(0.1);
      if (currentAspect === 'normal') {
        standardParallels = currentCase === 'secant' ? [-30, 30] : [0];
      }
      return { projection, standardParallels };
    }

    if (proj.id === 'lambert-cylindrical-equal-area') {
      const stdLat = currentCase === 'secant' ? 30 : 0;
      const projection = d3GeoProjection
        .geoCylindricalEqualArea()
        .parallel(stdLat)
        .rotate(getAspectRotation('cylindrical'))
        .precision(0.1);
      if (currentAspect === 'normal') {
        standardParallels = currentCase === 'secant' ? [-30, 30] : [0];
      }
      return { projection, standardParallels };
    }

    // Plate Carree & Miller Cylindrical
    const factory = getProjectionFactory(proj.id);
    const projection = (factory ? factory() : d3Geo.geoEquirectangular()).rotate(getAspectRotation('cylindrical')).precision(0.1);
    if (currentAspect === 'normal') {
      standardParallels = currentCase === 'secant' ? [-30, 30] : [0];
    }
    return { projection, standardParallels };
  }

  // 4. Conic
  if (proj.familyId === 'conic') {
    const parallels: [number, number] = currentCase === 'secant' ? [30, 60] : [45, 45];
    const [dLon, dLat, dGamma] = getAspectRotation('conic');
    const baseLon = proj.id === 'lambert-conformal-conic' || proj.id === 'albers-equal-area-conic' ? 96 : 0;

    let projection: GeoProjection;
    if (proj.id === 'albers-equal-area-conic') {
      projection = d3Geo.geoConicEqualArea().parallels(parallels).rotate([baseLon + dLon, dLat, dGamma]).precision(0.1);
    } else if (proj.id === 'equidistant-conic') {
      projection = d3Geo.geoConicEquidistant().parallels(parallels).rotate([baseLon + dLon, dLat, dGamma]).precision(0.1);
    } else if (proj.id === 'polyconic') {
      projection = d3GeoProjection.geoPolyconic().rotate([baseLon + dLon, dLat, dGamma]).precision(0.1);
      standardMeridian = -baseLon;
      return { projection, standardParallels: [], standardMeridian };
    } else {
      projection = d3Geo.geoConicConformal().parallels(parallels).rotate([baseLon + dLon, dLat, dGamma]).precision(0.1);
    }

    standardParallels = currentCase === 'secant' ? [30, 60] : [45];
    return { projection, standardParallels };
  }

  // 5. Pseudocylindrical & Compromise
  const factory = getProjectionFactory(proj.id);
  const projection = (factory ? factory() : d3Geo.geoNaturalEarth1()).rotate(customRotateOffset).precision(0.1);
  standardParallels = [0];
  standardMeridian = 0;
  return { projection, standardParallels, standardMeridian };
}
