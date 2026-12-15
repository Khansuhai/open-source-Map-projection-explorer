/**
 * Mix Station UI for Phase 2 + Study-Region Auto-Picker (GeoJSON / BBox + PROJ/WKT2 export)
 */
import { geoPath } from 'd3-geo';
import type { MixSelection, PropertyId, ProjectionEntry } from '../types';
import { recipeRules, evaluateMix } from './mix-engine';
import { openDetail, openInLab } from '../shelf/shelf-ui';
import { getProjectionFactory } from '../projections/projection-registry';
import { renderMap } from '../projections/map-renderer';
import {
  REGION_PRESETS,
  analyzeStudyRegion,
  computeBBoxFromGeoJSON,
  createRegionProjection,
  type BBox,
  type RegionPriority,
} from './region-picker';

let currentSelection: MixSelection = {
  properties: ['equal-area'],
  family: 'any',
  aspect: 'any',
  scope: 'world',
  location: 'mid-latitude',
  purpose: 'thematic',
};

let activeMixTab: 'recipe' | 'region' = 'recipe';
let regionBBox: BBox = [21.5, 57.5, 28.2, 59.7]; // Default: Estonia & Baltics
let regionPriority: RegionPriority = 'equal-area';
let regionStatusMsg = '';

const familyColors: Record<string, string> = {
  cylindrical: 'var(--color-cylindrical)',
  conic: 'var(--color-conic)',
  azimuthal: 'var(--color-azimuthal)',
  pseudocylindrical: 'var(--color-pseudo)',
  compromise: 'var(--color-compromise)',
};

export function renderMixStation(container: HTMLElement): void {
  container.innerHTML = `
    <div class="mix-station">
      <div class="mix-station-header mix-header-row">
        <div>
          <h2>🧑‍🍳 The Mix Station</h2>
          <p class="mix-subtitle">
            Mix cartographic variables to test projection rules, or feed a study-area bounding box / GeoJSON to compute custom parameters &amp; PROJ/WKT2 strings.
          </p>
        </div>
        <div class="compare-mode-switch" id="mix-mode-switch">
          <button type="button" class="ctrl-btn ${activeMixTab === 'recipe' ? 'ctrl-btn--active' : ''}" data-mixtab="recipe">
            🧂 Recipe Mixer
          </button>
          <button type="button" class="ctrl-btn ${activeMixTab === 'region' ? 'ctrl-btn--active' : ''}" data-mixtab="region">
            📐 Region / GeoJSON Auto-Picker
          </button>
        </div>
      </div>

      <div id="mix-body"></div>
    </div>
  `;

  bindMixTabEvents(container);
  renderActiveMixBody(container);
}

function bindMixTabEvents(container: HTMLElement): void {
  const sw = container.querySelector('#mix-mode-switch');
  sw?.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('.ctrl-btn');
    if (!btn || !btn.dataset.mixtab) return;
    activeMixTab = btn.dataset.mixtab as 'recipe' | 'region';
    sw.querySelectorAll('.ctrl-btn').forEach((b) => b.classList.remove('ctrl-btn--active'));
    btn.classList.add('ctrl-btn--active');
    renderActiveMixBody(container);
  });
}

function renderActiveMixBody(container: HTMLElement): void {
  const body = container.querySelector<HTMLElement>('#mix-body');
  if (!body) return;
  if (activeMixTab === 'recipe') {
    renderRecipeMode(body);
  } else {
    renderRegionAutoPicker(body);
  }
}

function renderRecipeMode(body: HTMLElement): void {
  body.innerHTML = `
    <div class="mix-layout">
      <!-- Controls Column -->
      <div class="mix-controls-card">
        <h3 class="mix-section-title">
          <span>🧂</span> Select Your Ingredients
        </h3>

        <div class="mix-form-group">
          <label class="mix-label">
            ${recipeRules.variables.property.label}
            <span class="mix-badge-tag">Multi-select (min 1)</span>
          </label>
          <p class="mix-hint">${recipeRules.variables.property.description}</p>
          <div class="mix-chips-grid" id="prop-chips">
            ${recipeRules.variables.property.options
              .map(
                (opt) => `
              <button type="button" class="mix-chip ${currentSelection.properties.includes(opt.id as PropertyId) ? 'mix-chip--active' : ''}"
                      data-prop="${opt.id}">
                ${opt.label}
              </button>
            `
              )
              .join('')}
          </div>
        </div>

        <div class="mix-form-group">
          <label class="mix-label">
            ${recipeRules.variables.family.label}
            <span class="mix-badge-optional">Optional</span>
          </label>
          <select class="mix-select" id="family-select">
            ${recipeRules.variables.family.options
              .map(
                (opt) => `
              <option value="${opt.id}" ${currentSelection.family === opt.id ? 'selected' : ''}>
                ${opt.label}
              </option>
            `
              )
              .join('')}
          </select>
        </div>

        <div class="mix-form-group">
          <label class="mix-label">
            ${recipeRules.variables.aspect.label}
            <span class="mix-badge-optional">Optional</span>
          </label>
          <select class="mix-select" id="aspect-select">
            ${recipeRules.variables.aspect.options
              .map(
                (opt) => `
              <option value="${opt.id}" ${currentSelection.aspect === opt.id ? 'selected' : ''}>
                ${opt.label}
              </option>
            `
              )
              .join('')}
          </select>
        </div>

        <div class="mix-form-group">
          <label class="mix-label">${recipeRules.variables.scope.label}</label>
          <div class="mix-btn-row" id="scope-btns">
            ${recipeRules.variables.scope.options
              .map(
                (opt) => `
              <button type="button" class="mix-pill ${currentSelection.scope === opt.id ? 'mix-pill--active' : ''}"
                      data-scope="${opt.id}">
                ${opt.label}
              </button>
            `
              )
              .join('')}
          </div>
        </div>

        <div class="mix-form-group">
          <label class="mix-label">${recipeRules.variables.location.label}</label>
          <div class="mix-btn-row" id="location-btns">
            ${recipeRules.variables.location.options
              .map(
                (opt) => `
              <button type="button" class="mix-pill ${currentSelection.location === opt.id ? 'mix-pill--active' : ''}"
                      data-location="${opt.id}">
                ${opt.label}
              </button>
            `
              )
              .join('')}
          </div>
        </div>

        <div class="mix-form-group">
          <label class="mix-label">${recipeRules.variables.purpose.label}</label>
          <select class="mix-select" id="purpose-select">
            ${recipeRules.variables.purpose.options
              .map(
                (opt) => `
              <option value="${opt.id}" ${currentSelection.purpose === opt.id ? 'selected' : ''}>
                ${opt.label}
              </option>
            `
              )
              .join('')}
          </select>
        </div>
      </div>

      <!-- Verdict Column -->
      <div class="mix-verdict-column">
        <div class="mix-verdict-card" id="verdict-box"></div>
      </div>
    </div>
  `;

  bindRecipeEvents(body);
  updateVerdict();
}

function bindRecipeEvents(container: HTMLElement): void {
  const propChips = container.querySelectorAll<HTMLButtonElement>('#prop-chips .mix-chip');
  propChips.forEach((btn) => {
    btn.addEventListener('click', () => {
      const prop = btn.dataset.prop as PropertyId;
      if (currentSelection.properties.includes(prop)) {
        if (currentSelection.properties.length > 1) {
          currentSelection.properties = currentSelection.properties.filter((p) => p !== prop);
          btn.classList.remove('mix-chip--active');
        }
      } else {
        currentSelection.properties.push(prop);
        btn.classList.add('mix-chip--active');
      }
      updateVerdict();
    });
  });

  container.querySelector<HTMLSelectElement>('#family-select')?.addEventListener('change', (e) => {
    currentSelection.family = (e.target as HTMLSelectElement).value;
    updateVerdict();
  });

  container.querySelector<HTMLSelectElement>('#aspect-select')?.addEventListener('change', (e) => {
    currentSelection.aspect = (e.target as HTMLSelectElement).value;
    updateVerdict();
  });

  const scopeBtns = container.querySelectorAll<HTMLButtonElement>('#scope-btns .mix-pill');
  scopeBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      scopeBtns.forEach((b) => b.classList.remove('mix-pill--active'));
      btn.classList.add('mix-pill--active');
      currentSelection.scope = btn.dataset.scope!;
      updateVerdict();
    });
  });

  const locationBtns = container.querySelectorAll<HTMLButtonElement>('#location-btns .mix-pill');
  locationBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      locationBtns.forEach((b) => b.classList.remove('mix-pill--active'));
      btn.classList.add('mix-pill--active');
      currentSelection.location = btn.dataset.location!;
      updateVerdict();
    });
  });

  container.querySelector<HTMLSelectElement>('#purpose-select')?.addEventListener('change', (e) => {
    currentSelection.purpose = (e.target as HTMLSelectElement).value;
    updateVerdict();
  });
}

async function updateVerdict(): Promise<void> {
  const box = document.getElementById('verdict-box');
  if (!box) return;

  const result = evaluateMix(currentSelection);
  const { verdict, explanation, suggestedProjections } = result;
  const leadProj = suggestedProjections[0];

  box.innerHTML = `
    <div class="verdict-banner ${verdict.badgeClass}">
      <span class="verdict-icon">${verdict.icon}</span>
      <div class="verdict-header-text">
        <span class="verdict-label-sub">Tasting Verdict</span>
        <h3 class="verdict-title">${verdict.name}</h3>
      </div>
    </div>

    <div class="verdict-body">
      <div class="verdict-explanation">
        <h4 class="verdict-section-heading">Chef's Cartographic Assessment</h4>
        <p class="verdict-text">${explanation}</p>
      </div>

      ${
        leadProj
          ? `
        <div class="verdict-live-preview">
          <div class="verdict-preview-header">
            <h4 class="verdict-section-heading" style="margin-bottom: 0;">
              <span>🗺️</span> Live Plate Preview — ${leadProj.name}
            </h4>
            <button type="button" class="toolbar-btn" id="verdict-lab-btn" data-id="${leadProj.id}">
              🔬 Open in Distortion Lab
            </button>
          </div>
          <div class="verdict-map-frame" id="verdict-map-frame"></div>
        </div>
      `
          : ''
      }

      ${
        suggestedProjections.length > 0
          ? `
        <div class="verdict-suggestions">
          <h4 class="verdict-section-heading">
            <span>💡</span> Recommended Projections
          </h4>
          <div class="verdict-suggest-grid">
            ${suggestedProjections.map(buildSuggestedCardHTML).join('')}
          </div>
        </div>
      `
          : ''
      }
    </div>
  `;

  if (leadProj) {
    const mapFrame = document.getElementById('verdict-map-frame');
    const factory = getProjectionFactory(leadProj.id);
    if (mapFrame && factory) {
      renderMap({
        width: 560,
        height: 290,
        projection: factory(),
        container: mapFrame,
        showTissot: true,
      });
    }
    document.getElementById('verdict-lab-btn')?.addEventListener('click', () => {
      openInLab(leadProj.id);
    });
  }

  box.querySelectorAll<HTMLElement>('.suggest-card').forEach((card) => {
    card.addEventListener('click', (e) => {
      const target = e.target as HTMLElement;
      const projId = card.dataset.id;
      if (!projId) return;
      if (target.closest('.suggest-lab-btn')) {
        openInLab(projId);
      } else {
        openDetail(projId);
      }
    });
  });
}

function buildSuggestedCardHTML(proj: ProjectionEntry): string {
  const accent = familyColors[proj.familyId] ?? 'var(--color-accent)';
  return `
    <div class="suggest-card" data-id="${proj.id}" style="--suggest-accent: ${accent}">
      <div class="suggest-card-top">
        <span class="suggest-badge" style="color: ${accent}">${proj.familyName}</span>
        <span class="suggest-property">${proj.property}</span>
      </div>
      <h5 class="suggest-card-title">${proj.name}</h5>
      <p class="suggest-best-for">${proj.bestFor[0] ?? ''}</p>
      <div class="suggest-footer suggest-footer--split">
        <span class="suggest-link">View Plate →</span>
        <button type="button" class="suggest-lab-btn" title="Inspect in Distortion Lab">🔬 Lab</button>
      </div>
    </div>
  `;
}

// ── Region / GeoJSON Auto-Picker Mode ────────────────────────

function renderRegionAutoPicker(body: HTMLElement): void {
  body.innerHTML = `
    <div class="mix-layout">
      <div class="mix-controls-card">
        <h3 class="mix-section-title">
          <span>📐</span> Study Area &amp; Priority
        </h3>

        <div class="mix-form-group">
          <label class="mix-label">Quick Study Area Presets</label>
          <div class="region-presets">
            ${REGION_PRESETS.map(
              (pr) => `<button type="button" class="toolbar-btn" data-reg-preset="${pr.id}">${pr.label}</button>`
            ).join('')}
          </div>
        </div>

        <div class="mix-form-group">
          <label class="mix-label">Upload .geojson / .json Boundary</label>
          <input type="file" id="geojson-file-input" accept=".geojson,.json,application/geo+json,application/json" class="region-file-input" />
          ${regionStatusMsg ? `<p class="region-status">${regionStatusMsg}</p>` : ''}
        </div>

        <div class="mix-form-group">
          <label class="mix-label">Bounding Box (WGS 84 Degrees)</label>
          <div class="bbox-grid">
            <div>
              <span class="bbox-lbl">Min Lon (W)</span>
              <input type="number" step="0.1" id="bbox-min-lon" class="bbox-input" value="${regionBBox[0]}" />
            </div>
            <div>
              <span class="bbox-lbl">Min Lat (S)</span>
              <input type="number" step="0.1" id="bbox-min-lat" class="bbox-input" value="${regionBBox[1]}" />
            </div>
            <div>
              <span class="bbox-lbl">Max Lon (E)</span>
              <input type="number" step="0.1" id="bbox-max-lon" class="bbox-input" value="${regionBBox[2]}" />
            </div>
            <div>
              <span class="bbox-lbl">Max Lat (N)</span>
              <input type="number" step="0.1" id="bbox-max-lat" class="bbox-input" value="${regionBBox[3]}" />
            </div>
          </div>
        </div>

        <div class="mix-form-group">
          <label class="mix-label">Measurement Priority</label>
          <div class="mix-btn-row" id="region-priority-btns">
            <button type="button" class="mix-pill ${regionPriority === 'equal-area' ? 'mix-pill--active' : ''}" data-prio="equal-area">Equal-Area</button>
            <button type="button" class="mix-pill ${regionPriority === 'conformal' ? 'mix-pill--active' : ''}" data-prio="conformal">Conformal (Shape)</button>
            <button type="button" class="mix-pill ${regionPriority === 'equidistant' ? 'mix-pill--active' : ''}" data-prio="equidistant">Equidistant</button>
          </div>
        </div>
      </div>

      <div class="mix-verdict-column">
        <div class="mix-verdict-card" id="region-result-box"></div>
      </div>
    </div>
  `;

  bindRegionEvents(body);
  updateRegionOutput();
}

function bindRegionEvents(body: HTMLElement): void {
  body.querySelectorAll<HTMLButtonElement>('[data-reg-preset]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const preset = REGION_PRESETS.find((p) => p.id === btn.dataset.regPreset);
      if (!preset) return;
      regionBBox = [...preset.bbox] as BBox;
      regionStatusMsg = `Loaded preset: ${preset.label}`;
      renderRegionAutoPicker(body);
    });
  });

  const fileInput = body.querySelector<HTMLInputElement>('#geojson-file-input');
  fileInput?.addEventListener('change', async () => {
    const file = fileInput.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const json = JSON.parse(text);
      const bbox = computeBBoxFromGeoJSON(json);
      if (!bbox) {
        regionStatusMsg = '⚠️ Could not find valid coordinates in that GeoJSON.';
      } else {
        regionBBox = bbox.map((v) => +v.toFixed(3)) as BBox;
        regionStatusMsg = `✓ Extracted bounds from ${file.name}`;
      }
      renderRegionAutoPicker(body);
    } catch {
      regionStatusMsg = '⚠️ Invalid JSON/GeoJSON file.';
      renderRegionAutoPicker(body);
    }
  });

  ['bbox-min-lon', 'bbox-min-lat', 'bbox-max-lon', 'bbox-max-lat'].forEach((id, idx) => {
    body.querySelector<HTMLInputElement>(`#${id}`)?.addEventListener('input', (e) => {
      const val = parseFloat((e.target as HTMLInputElement).value);
      if (Number.isFinite(val)) {
        regionBBox[idx] = val;
        updateRegionOutput();
      }
    });
  });

  const prioBtns = body.querySelectorAll<HTMLButtonElement>('#region-priority-btns .mix-pill');
  prioBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      prioBtns.forEach((b) => b.classList.remove('mix-pill--active'));
      btn.classList.add('mix-pill--active');
      regionPriority = btn.dataset.prio as RegionPriority;
      updateRegionOutput();
    });
  });
}

async function updateRegionOutput(): Promise<void> {
  const box = document.getElementById('region-result-box');
  if (!box) return;

  const analysis = analyzeStudyRegion(regionBBox, regionPriority);

  box.innerHTML = `
    <div class="verdict-banner verdict-great">
      <span class="verdict-icon">🎯</span>
      <div class="verdict-header-text">
        <span class="verdict-label-sub">Recommended Study-Area CRS</span>
        <h3 class="verdict-title">${analysis.recommendedProjName}</h3>
      </div>
    </div>

    <div class="verdict-body">
      <p class="verdict-text">${analysis.rationale}</p>

      <div class="region-params-grid">
        <div class="meta-item"><span class="meta-label">Center</span><span class="meta-value">${analysis.centerLat}°, ${analysis.centerLon}°</span></div>
        <div class="meta-item"><span class="meta-label">Span (Lon × Lat)</span><span class="meta-value">${analysis.lonSpan}° × ${analysis.latSpan}°</span></div>
        <div class="meta-item"><span class="meta-label">Nearest UTM Zone</span><span class="meta-value">Zone ${analysis.utmZone}${analysis.utmHemisphere} (EPSG:${analysis.utmEpsg})</span></div>
        <div class="meta-item"><span class="meta-label">1/6th Parallels</span><span class="meta-value">${analysis.stdParallel1}° / ${analysis.stdParallel2}°</span></div>
      </div>

      <div class="verdict-live-preview">
        <div class="verdict-preview-header">
          <h4 class="verdict-section-heading" style="margin-bottom: 0;">🗺️ Centered Preview &amp; Study Bounding Box</h4>
          <div style="display: flex; gap: 8px;">
            <button type="button" class="toolbar-btn" id="region-open-detail">Inspect Plate →</button>
            <button type="button" class="toolbar-btn" id="region-open-lab">🔬 Open in Lab</button>
          </div>
        </div>
        <div class="verdict-map-frame" id="region-map-frame"></div>
      </div>

      <div class="crs-code-block">
        <div class="crs-code-head">
          <span>PROJ String</span>
          <button type="button" class="toolbar-btn" id="copy-proj-btn">Copy PROJ</button>
        </div>
        <pre class="crs-pre" id="proj-code">${analysis.projString}</pre>
      </div>

      <div class="crs-code-block">
        <div class="crs-code-head">
          <span>WKT2 (OGC PROJCRS)</span>
          <button type="button" class="toolbar-btn" id="copy-wkt-btn">Copy WKT2</button>
        </div>
        <pre class="crs-pre" id="wkt-code">${analysis.wkt2Snippet}</pre>
      </div>
    </div>
  `;

  // Render centered map + overlay bbox polygon
  const mapFrame = document.getElementById('region-map-frame');
  if (mapFrame) {
    const proj = createRegionProjection(analysis);
    const svg = await renderMap({
      width: 560,
      height: 300,
      projection: proj,
      container: mapFrame,
      showTissot: true,
    });

    // Overlay the study-area rectangle onto the SVG
    const [minLon, minLat, maxLon, maxLat] = analysis.bbox;
    if (maxLon - minLon > 0.05 && maxLat - minLat > 0.05) {
      const ring: [number, number][] = [];
      for (let lon = minLon; lon <= maxLon; lon += Math.max(1, (maxLon - minLon) / 16)) ring.push([lon, minLat]);
      ring.push([maxLon, minLat]);
      for (let lat = minLat; lat <= maxLat; lat += Math.max(1, (maxLat - minLat) / 12)) ring.push([maxLon, lat]);
      ring.push([maxLon, maxLat]);
      for (let lon = maxLon; lon >= minLon; lon -= Math.max(1, (maxLon - minLon) / 16)) ring.push([lon, maxLat]);
      ring.push([minLon, maxLat]);
      for (let lat = maxLat; lat >= minLat; lat -= Math.max(1, (maxLat - minLat) / 12)) ring.push([minLon, lat]);
      ring.push([minLon, minLat]);

      const d = geoPath(proj)({
        type: 'Feature',
        properties: {},
        geometry: { type: 'Polygon', coordinates: [ring] },
      });
      if (d) {
        const bboxEl = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        bboxEl.setAttribute('d', d);
        bboxEl.classList.add('region-bbox-overlay');
        svg.appendChild(bboxEl);
      }
    }
  }

  document.getElementById('region-open-detail')?.addEventListener('click', () => {
    openDetail(analysis.recommendedProjId);
  });
  document.getElementById('region-open-lab')?.addEventListener('click', () => {
    openInLab(analysis.recommendedProjId);
  });
  document.getElementById('copy-proj-btn')?.addEventListener('click', (e) => {
    navigator.clipboard?.writeText(analysis.projString);
    (e.target as HTMLElement).textContent = '✓ Copied';
  });
  document.getElementById('copy-wkt-btn')?.addEventListener('click', (e) => {
    navigator.clipboard?.writeText(analysis.wkt2Snippet);
    (e.target as HTMLElement).textContent = '✓ Copied';
  });
}
