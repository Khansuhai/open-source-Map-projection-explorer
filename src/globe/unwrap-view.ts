/**
 * 3D Globe -> 2D Unwrap Studio
 * Continuously morphs a realistic 3D Orthographic globe (with atmospheric halo,
 * 3D spherical lighting, optional solar terminator, and developable surface wireframe)
 * into any of the 25 catalog 2D projections at 60fps on HTML5 Canvas.
 */
import * as d3Geo from 'd3-geo';
import type { GeoProjection } from 'd3-geo';
import type { FeatureCollection, GeoJsonProperties, Geometry } from 'geojson';
import * as topojson from 'topojson-client';
import { allProjections, getProjectionById } from '../shelf/catalog-loader';
import { getProjectionFactory } from '../projections/projection-registry';
import { loadTopology } from '../projections/topology-loader';
import { getNightHemispherePolygon, computeTissotMetrics, classifyTissot } from '../projections/tissot-math';
import { getCanvasPalette, onThemeChange } from '../styles/theme';

const RAD_TO_DEG = 180 / Math.PI;

let targetProjId = 'equal-earth';
let morphT = 0; // 0 = 3D Orthographic Globe, 1 = 2D Target Projection
let isPlaying = false;
let playDirection: 1 | -1 = 1;
let showTissot = true;
let showDayNight = true;
let showSurfaceWire = true;
let rotation: [number, number, number] = [-15, -25, 0];
let animFrameId: number | null = null;
let lastFrameTime = 0;

let cachedLand: FeatureCollection<Geometry, GeoJsonProperties> | null = null;
const cachedTargetNorm = new Map<string, GeoProjection>();

// Deterministic background starfield coordinates
const STARS = Array.from({ length: 95 }, (_, i) => ({
  x: ((i * 7919) % 960) / 960,
  y: ((i * 6271) % 540) / 540,
  r: (i % 3 === 0 ? 1.4 : 0.8),
  a: 0.25 + (i % 5) * 0.12,
}));

export function setUnwrapProjection(projId: string): void {
  if (getProjectionById(projId)) {
    targetProjId = projId;
  }
}

function easeInOutCubic(x: number): number {
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
}

function getNormalizedTarget(projId: string): GeoProjection {
  const existing = cachedTargetNorm.get(projId);
  if (existing) return existing;

  const factory = getProjectionFactory(projId);
  const p = (factory ? factory() : d3Geo.geoEqualEarth())
    .rotate([0, 0, 0])
    .precision(0.4);
  p.fitExtent(
    [
      [-1, -1],
      [1, 1],
    ],
    { type: 'Sphere' }
  );
  cachedTargetNorm.set(projId, p);
  return p;
}

/**
 * Creates a continuous interpolated GeoProjection between 3D Orthographic (t=0)
 * and the target 2D projection (t=1).
 */
export function createMorphProjection(
  projId: string,
  t: number,
  rot: [number, number, number] = [0, 0, 0]
): GeoProjection {
  const clampedT = Math.max(0, Math.min(1, t));
  if (clampedT <= 0.001) {
    return d3Geo.geoOrthographic().rotate(rot).precision(0.4);
  }
  if (clampedT >= 0.999) {
    const factory = getProjectionFactory(projId);
    const p = factory ? factory() : d3Geo.geoEqualEarth();
    const base = p.rotate();
    return p.rotate([base[0] + rot[0], base[1] + rot[1], base[2] + rot[2]]).precision(0.4);
  }

  const targetNorm = getNormalizedTarget(projId);
  const orthoRaw = (lambda: number, phi: number): [number, number] => [
    Math.cos(phi) * Math.sin(lambda),
    -Math.sin(phi),
  ];

  const morphed = d3Geo
    .geoProjection((lambda, phi) => {
      const a = orthoRaw(lambda, phi);
      const b = targetNorm([lambda * RAD_TO_DEG, phi * RAD_TO_DEG]);
      if (!b || !Number.isFinite(b[0]) || !Number.isFinite(b[1])) {
        return a;
      }
      return [a[0] * (1 - clampedT) + b[0] * clampedT, a[1] * (1 - clampedT) + b[1] * clampedT];
    })
    .rotate(rot)
    .precision(0.5);

  if (clampedT < 0.35) {
    morphed.clipAngle(90 + (clampedT / 0.35) * 89);
  }

  return morphed;
}

const SURFACE_DIAGRAMS: Record<string, { icon: string; title: string; steps: string }> = {
  cylindrical: {
    icon: '🗞️',
    title: 'Cylinder Unwrap',
    steps: 'A paper cylinder wraps around the globe tangent to the equator, then unrolls flat into straight vertical meridians.',
  },
  conic: {
    icon: '📐',
    title: 'Cone Unwrap',
    steps: 'A cone rests over the polar axis (touching 1 or 2 mid-latitude parallels), then slices down one meridian and fans open.',
  },
  azimuthal: {
    icon: '🎯',
    title: 'Planar Projection',
    steps: 'Rays project from a viewpoint (center, antipode, orbit, or infinity) directly onto a flat tangent plane.',
  },
  pseudocylindrical: {
    icon: '🌊',
    title: 'Curved-Meridian Peel',
    steps: 'Parallels stay horizontal while meridians curve inward to eliminate polar stretching and preserve global area.',
  },
  compromise: {
    icon: '⚖️',
    title: 'Balanced Blend',
    steps: 'Mathematically blends cylindrical and pseudocylindrical geometry so neither area nor shape dominates excessively.',
  },
};

export function renderUnwrapView(container: HTMLElement): void {
  stopAnimation();
  const proj = getProjectionById(targetProjId) ?? allProjections[0];
  const surf = SURFACE_DIAGRAMS[proj.familyId] ?? SURFACE_DIAGRAMS.compromise;

  container.innerHTML = `
    <div class="unwrap-view">
      <div class="unwrap-header">
        <div>
          <h2>🌐 3D Globe → 2D Unwrap Studio</h2>
          <p class="unwrap-subtitle">
            Watch a shaded 3D Orthographic globe with atmospheric halo &amp; live day/night terminator unwrap into any 2D projection. Drag to spin.
          </p>
        </div>
        <div class="lab-proj-picker">
          <label for="unwrap-proj-select">Target 2D Dish:</label>
          <select id="unwrap-proj-select" class="lab-select">
            ${allProjections
              .map(
                (p) => `<option value="${p.id}" ${p.id === proj.id ? 'selected' : ''}>${p.name} (${p.familyName})</option>`
              )
              .join('')}
          </select>
        </div>
      </div>

      <!-- Playback & Morph Controls -->
      <div class="unwrap-controls">
        <div class="unwrap-playback">
          <button type="button" class="unwrap-play-btn" id="unwrap-play-btn">
            ▶ Play Unwrap
          </button>
          <button type="button" class="toolbar-btn" id="unwrap-to-3d">3D Globe (0%)</button>
          <button type="button" class="toolbar-btn" id="unwrap-to-2d">2D Flat (100%)</button>
          <button type="button" class="toolbar-btn" id="unwrap-reset-rot">Reset Spin</button>
        </div>

        <div class="unwrap-slider-wrap">
          <span class="unwrap-end-label">🌍 3D Globe</span>
          <input type="range" id="unwrap-slider" min="0" max="1" step="0.005" value="${morphT}" class="azimuthal-range" />
          <span class="unwrap-end-label">🗺️ 2D Map</span>
          <span class="unwrap-pct" id="unwrap-pct">${Math.round(morphT * 100)}%</span>
        </div>

        <div class="unwrap-toggles">
          <div style="display: flex; flex-wrap: wrap; gap: 14px;">
            <label class="toolbar-toggle">
              <input type="checkbox" id="unwrap-tissot" ${showTissot ? 'checked' : ''} />
              <span>Tissot Circles</span>
            </label>
            <label class="toolbar-toggle">
              <input type="checkbox" id="unwrap-daynight" ${showDayNight ? 'checked' : ''} />
              <span>Live Day/Night</span>
            </label>
            <label class="toolbar-toggle">
              <input type="checkbox" id="unwrap-surface-wire" ${showSurfaceWire ? 'checked' : ''} />
              <span>Surface Guide</span>
            </label>
          </div>
          <div class="unwrap-quick-picks">
            <span class="toolbar-label">Quick:</span>
            <button type="button" class="toolbar-btn" data-unwrap-pick="mercator">Mercator</button>
            <button type="button" class="toolbar-btn" data-unwrap-pick="equal-earth">Equal Earth</button>
            <button type="button" class="toolbar-btn" data-unwrap-pick="albers-equal-area-conic">Albers Conic</button>
            <button type="button" class="toolbar-btn" data-unwrap-pick="goode-homolosine">Goode</button>
            <button type="button" class="toolbar-btn" data-unwrap-pick="winkel-tripel">Winkel Tripel</button>
          </div>
        </div>
      </div>

      <div class="unwrap-stage">
        <div class="unwrap-canvas-wrap">
          <canvas id="unwrap-canvas" width="960" height="540" title="Drag to rotate globe / center"></canvas>
          <div class="unwrap-canvas-legend">
            <span><i class="legend-dot legend-dot--tissot"></i> Tissot Circles (Teal = Low, Amber/Rose = High Distortion)</span>
            <span><i class="legend-dot legend-dot--wire"></i> Surface Guide (Cylinder / Cone / Plane)</span>
            <span><i class="legend-dot legend-dot--night"></i> Real-Time Day/Night Shadow</span>
          </div>
          <div class="lab-map-caption" id="unwrap-caption">
            3D Orthographic Globe (0%) — Drag anywhere on the canvas to rotate
          </div>
        </div>

        <aside class="unwrap-sidebar">
          <div class="hud-card" id="unwrap-surface-card">
            <h4 class="hud-title">${surf.icon} ${surf.title}</h4>
            <p class="unwrap-surface-desc">${surf.steps}</p>
          </div>

          <div class="hud-card">
            <h4 class="hud-title">📌 Target Dish Profile</h4>
            <div class="hud-metric">
              <span class="metric-label">Projection</span>
              <span class="metric-val" id="unwrap-meta-name">${proj.name}</span>
            </div>
            <div class="hud-metric">
              <span class="metric-label">Family</span>
              <span class="metric-val" id="unwrap-meta-family">${proj.familyName}</span>
            </div>
            <div class="hud-metric">
              <span class="metric-label">Preserves</span>
              <span class="metric-val" id="unwrap-meta-prop">${proj.property}</span>
            </div>
            <div class="hud-distortion-note">
              <strong>Watch closely as it unwraps:</strong>
              <p id="unwrap-meta-note">${proj.distortionNote}</p>
            </div>
          </div>
        </aside>
      </div>
    </div>
  `;

  bindUnwrapEventsOnce(container);
  ensureLandAndDraw(container);
}

function bindUnwrapEventsOnce(container: HTMLElement): void {
  if (container.dataset.unwrapBound === '1') return;
  container.dataset.unwrapBound = '1';

  onThemeChange(() => drawFrame(container));

  container.addEventListener('change', (e) => {
    const target = e.target as HTMLElement;
    if (target.id === 'unwrap-proj-select') {
      targetProjId = (target as HTMLSelectElement).value;
      updateSidebarMetadata(container);
      drawFrame(container);
    } else if (target.id === 'unwrap-tissot') {
      showTissot = (target as HTMLInputElement).checked;
      drawFrame(container);
    } else if (target.id === 'unwrap-daynight') {
      showDayNight = (target as HTMLInputElement).checked;
      drawFrame(container);
    } else if (target.id === 'unwrap-surface-wire') {
      showSurfaceWire = (target as HTMLInputElement).checked;
      drawFrame(container);
    }
  });

  container.addEventListener('input', (e) => {
    const target = e.target as HTMLElement;
    if (target.id === 'unwrap-slider') {
      stopAnimation(container);
      morphT = parseFloat((target as HTMLInputElement).value);
      updateProgressUI(container);
      drawFrame(container);
    }
  });

  container.addEventListener('click', (e) => {
    const el = e.target as HTMLElement;
    if (el.closest('#unwrap-play-btn')) {
      if (isPlaying) stopAnimation(container);
      else startAnimation(container);
      return;
    }
    if (el.closest('#unwrap-to-3d')) {
      stopAnimation(container);
      morphT = 0;
      updateProgressUI(container);
      drawFrame(container);
      return;
    }
    if (el.closest('#unwrap-to-2d')) {
      stopAnimation(container);
      morphT = 1;
      updateProgressUI(container);
      drawFrame(container);
      return;
    }
    if (el.closest('#unwrap-reset-rot')) {
      rotation = [-15, -25, 0];
      drawFrame(container);
      return;
    }
    const pickBtn = el.closest<HTMLButtonElement>('[data-unwrap-pick]');
    if (pickBtn && pickBtn.dataset.unwrapPick) {
      targetProjId = pickBtn.dataset.unwrapPick;
      const sel = container.querySelector<HTMLSelectElement>('#unwrap-proj-select');
      if (sel) sel.value = targetProjId;
      updateSidebarMetadata(container);
      if (morphT < 0.05) {
        startAnimation(container, 1);
      } else {
        drawFrame(container);
      }
    }
  });

  let dragging = false;
  let lastX = 0;
  let lastY = 0;

  container.addEventListener('pointerdown', (e) => {
    const canvas = (e.target as HTMLElement).closest('#unwrap-canvas');
    if (!canvas) return;
    dragging = true;
    lastX = e.clientX;
    lastY = e.clientY;
    canvas.classList.add('is-dragging');
  });

  window.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    const dx = e.clientX - lastX;
    const dy = e.clientY - lastY;
    lastX = e.clientX;
    lastY = e.clientY;
    rotation = [
      ((rotation[0] + dx * 0.45 + 540) % 360) - 180,
      Math.max(-85, Math.min(85, rotation[1] - dy * 0.45)),
      0,
    ];
    drawFrame(container);
  });

  window.addEventListener('pointerup', () => {
    if (!dragging) return;
    dragging = false;
    container.querySelector('#unwrap-canvas')?.classList.remove('is-dragging');
  });
}

function updateSidebarMetadata(container: HTMLElement): void {
  const proj = getProjectionById(targetProjId) ?? allProjections[0];
  const surf = SURFACE_DIAGRAMS[proj.familyId] ?? SURFACE_DIAGRAMS.compromise;

  const card = container.querySelector('#unwrap-surface-card');
  if (card) {
    card.innerHTML = `
      <h4 class="hud-title">${surf.icon} ${surf.title}</h4>
      <p class="unwrap-surface-desc">${surf.steps}</p>
    `;
  }
  const set = (id: string, val: string) => {
    const el = container.querySelector(`#${id}`);
    if (el) el.textContent = val;
  };
  set('unwrap-meta-name', proj.name);
  set('unwrap-meta-family', proj.familyName);
  set('unwrap-meta-prop', proj.property);
  set('unwrap-meta-note', proj.distortionNote);
}

function updateProgressUI(container: HTMLElement): void {
  const slider = container.querySelector<HTMLInputElement>('#unwrap-slider');
  if (slider) slider.value = String(morphT);
  const pct = container.querySelector('#unwrap-pct');
  if (pct) pct.textContent = `${Math.round(morphT * 100)}%`;
  const cap = container.querySelector('#unwrap-caption');
  const proj = getProjectionById(targetProjId);
  if (cap && proj) {
    if (morphT <= 0.02) {
      cap.textContent = '3D Orthographic Globe (0%) — Drag anywhere on the canvas to rotate';
    } else if (morphT >= 0.98) {
      cap.textContent = `2D ${proj.name} (100%) — Unwrapped flat plate`;
    } else {
      cap.textContent = `Unwrapping 3D Globe ➔ ${proj.name} (${Math.round(morphT * 100)}%)`;
    }
  }
}

function startAnimation(container: HTMLElement, forceDir?: 1 | -1): void {
  isPlaying = true;
  if (forceDir) {
    playDirection = forceDir;
  } else if (morphT >= 0.99) {
    playDirection = -1;
  } else if (morphT <= 0.01) {
    playDirection = 1;
  }

  const btn = container.querySelector('#unwrap-play-btn');
  if (btn) btn.textContent = '⏸ Pause';

  lastFrameTime = performance.now();
  const durationMs = 2600;

  const step = (now: number) => {
    if (!isPlaying) return;
    const viewEl = document.getElementById('view-unwrap');
    if (viewEl && viewEl.style.display === 'none') {
      stopAnimation(container);
      return;
    }

    const dt = now - lastFrameTime;
    lastFrameTime = now;
    morphT = Math.max(0, Math.min(1, morphT + (dt / durationMs) * playDirection));

    updateProgressUI(container);
    drawFrame(container);

    if ((playDirection === 1 && morphT >= 1) || (playDirection === -1 && morphT <= 0)) {
      stopAnimation(container);
      return;
    }
    animFrameId = requestAnimationFrame(step);
  };

  animFrameId = requestAnimationFrame(step);
}

function stopAnimation(container?: HTMLElement): void {
  isPlaying = false;
  if (animFrameId !== null) {
    cancelAnimationFrame(animFrameId);
    animFrameId = null;
  }
  if (container) {
    const btn = container.querySelector('#unwrap-play-btn');
    if (btn) btn.textContent = '▶ Play Unwrap';
  }
}

async function ensureLandAndDraw(container: HTMLElement): Promise<void> {
  if (!cachedLand) {
    const topo = await loadTopology();
    cachedLand = topojson.feature(
      topo,
      topo.objects.land as Parameters<typeof topojson.feature>[1]
    ) as unknown as FeatureCollection<Geometry, GeoJsonProperties>;
  }
  drawFrame(container);
}

function drawSurfaceWireframe(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  familyId: string,
  easedT: number,
  strokeColor: string
): void {
  const alpha = Math.max(0, 1 - easedT * 1.45);
  if (alpha <= 0.02) return;

  const cx = width / 2;
  const cy = height / 2;
  const r = Math.min(width, height) * 0.44;

  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.strokeStyle = strokeColor;
  ctx.lineWidth = 1.6;
  ctx.setLineDash([6, 5]);

  if (familyId === 'cylindrical' || familyId === 'pseudocylindrical') {
    // Tangent cylinder silhouette
    ctx.strokeRect(cx - r * 1.02, cy - r * 1.02, r * 2.04, r * 2.04);
    ctx.beginPath();
    ctx.ellipse(cx, cy - r * 1.02, r * 1.02, r * 0.16, 0, 0, Math.PI * 2);
    ctx.ellipse(cx, cy + r * 1.02, r * 1.02, r * 0.16, 0, 0, Math.PI * 2);
    ctx.stroke();
  } else if (familyId === 'conic') {
    // Cone silhouette sitting over sphere
    ctx.beginPath();
    ctx.moveTo(cx, cy - r * 1.38);
    ctx.lineTo(cx - r * 1.25, cy + r * 0.65);
    ctx.moveTo(cx, cy - r * 1.38);
    ctx.lineTo(cx + r * 1.25, cy + r * 0.65);
    ctx.stroke();
    ctx.beginPath();
    ctx.ellipse(cx, cy + r * 0.65, r * 1.25, r * 0.2, 0, 0, Math.PI * 2);
    ctx.stroke();
  } else if (familyId === 'azimuthal') {
    // Tangent plane diamond/quad
    ctx.beginPath();
    ctx.moveTo(cx - r * 1.12, cy - r * 0.88);
    ctx.lineTo(cx + r * 1.12, cy - r * 0.88);
    ctx.lineTo(cx + r * 0.94, cy - r * 1.14);
    ctx.lineTo(cx - r * 0.94, cy - r * 1.14);
    ctx.closePath();
    ctx.stroke();
  }

  ctx.restore();
}

function drawFrame(container: HTMLElement): void {
  const canvas = container.querySelector<HTMLCanvasElement>('#unwrap-canvas');
  if (!canvas || !cachedLand) return;

  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const width = canvas.width;
  const height = canvas.height;
  const pal = getCanvasPalette();
  ctx.clearRect(0, 0, width, height);

  // Subtle starfield in Dark Atlas when viewing globe
  const easedT = easeInOutCubic(morphT);
  if (pal.stars && easedT < 0.9) {
    ctx.save();
    ctx.globalAlpha = Math.max(0, 1 - easedT);
    for (const s of STARS) {
      ctx.fillStyle = `rgba(226, 232, 240, ${s.a})`;
      ctx.beginPath();
      ctx.arc(s.x * width, s.y * height, s.r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  const projection = createMorphProjection(targetProjId, easedT, rotation);
  projection.fitExtent(
    [
      [28, 28],
      [width - 28, height - 28],
    ],
    { type: 'Sphere' }
  );

  const path = d3Geo.geoPath(projection, ctx);

  // Atmospheric outer halo when spherical (t < 0.8)
  if (easedT < 0.8) {
    const cx = width / 2;
    const cy = height / 2;
    const r = Math.min(width, height) * 0.45;
    const halo = ctx.createRadialGradient(cx, cy, r * 0.85, cx, cy, r * 1.12);
    halo.addColorStop(0, pal.atmosphere);
    halo.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.save();
    ctx.globalAlpha = 1 - easedT / 0.8;
    ctx.fillStyle = halo;
    ctx.beginPath();
    ctx.arc(cx, cy, r * 1.12, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // 1. Ocean Sphere with realistic bathymetric gradient
  const oceanGrad = ctx.createRadialGradient(
    width * 0.42,
    height * 0.36,
    30,
    width * 0.5,
    height * 0.5,
    width * 0.5
  );
  oceanGrad.addColorStop(0, pal.oceanInner);
  oceanGrad.addColorStop(1, pal.oceanOuter);

  ctx.beginPath();
  path({ type: 'Sphere' });
  ctx.fillStyle = oceanGrad;
  ctx.fill();
  ctx.strokeStyle = pal.sphereStroke;
  ctx.lineWidth = 1.5;
  ctx.stroke();

  ctx.save();
  ctx.beginPath();
  path({ type: 'Sphere' });
  ctx.clip();

  // 2. Graticule
  ctx.beginPath();
  path(d3Geo.geoGraticule10());
  ctx.strokeStyle = pal.graticule;
  ctx.lineWidth = 0.7;
  ctx.stroke();

  // 3. Landmasses
  ctx.beginPath();
  path(cachedLand);
  ctx.fillStyle = pal.landFill;
  ctx.fill();
  ctx.strokeStyle = pal.landStroke;
  ctx.lineWidth = 0.85;
  ctx.stroke();

  // 4. Optional Live Day/Night Solar Terminator
  if (showDayNight) {
    ctx.beginPath();
    path(getNightHemispherePolygon());
    ctx.fillStyle = pal.nightShadow;
    ctx.fill();
  }

  // 5. Optional Tissot circles (color-coded by real distortion when near 2D, or sky-cyan on globe)
  if (showTissot) {
    const circleGen = d3Geo.geoCircle().radius(3.2);
    const tissotStyles: Record<string, { fill: string; stroke: string }> = {
      standard: { fill: 'rgba(20, 184, 166, 0.32)', stroke: '#14b8a6' },
      conformal: { fill: 'rgba(56, 189, 248, 0.25)', stroke: '#38bdf8' },
      low: { fill: 'rgba(45, 212, 191, 0.24)', stroke: '#2dd4bf' },
      moderate: { fill: 'rgba(245, 158, 11, 0.28)', stroke: '#f59e0b' },
      severe: { fill: 'rgba(244, 63, 94, 0.28)', stroke: '#f43f5e' },
    };
    ctx.lineWidth = 1.05;
    for (let lat = -60; lat <= 60; lat += 30) {
      for (let lon = -150; lon <= 150; lon += 45) {
        const metrics = easedT > 0.25 ? computeTissotMetrics(projection, lon, lat) : null;
        const cat = metrics ? classifyTissot(metrics) : 'conformal';
        const st = tissotStyles[cat] ?? { fill: pal.tissotFill, stroke: pal.tissotStroke };
        ctx.fillStyle = st.fill;
        ctx.strokeStyle = st.stroke;
        ctx.beginPath();
        path(circleGen.center([lon, lat])());
        ctx.fill();
        ctx.stroke();
      }
    }
  }

  // 6. 3D Spherical Limb Specular Shading (fades out as it flattens)
  if (easedT < 0.85) {
    const cx = width / 2;
    const cy = height / 2;
    const r = Math.min(width, height) * 0.45;
    const shade = ctx.createRadialGradient(
      cx - r * 0.35,
      cy - r * 0.35,
      r * 0.1,
      cx,
      cy,
      r
    );
    shade.addColorStop(0, 'rgba(255, 255, 255, 0.10)');
    shade.addColorStop(0.6, 'rgba(255, 255, 255, 0)');
    shade.addColorStop(1, 'rgba(0, 0, 0, 0.34)');
    ctx.save();
    ctx.globalAlpha = 1 - easedT / 0.85;
    ctx.fillStyle = shade;
    ctx.fillRect(0, 0, width, height);
    ctx.restore();
  }

  ctx.restore();

  // 7. Developable Surface Conceptual Wireframe Guide
  if (showSurfaceWire) {
    const proj = getProjectionById(targetProjId);
    if (proj) {
      drawSurfaceWireframe(ctx, width, height, proj.familyId, easedT, pal.surfaceWire);
    }
  }
}
