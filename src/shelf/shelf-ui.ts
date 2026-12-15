/**
 * The "shelf" — a filterable card grid showing all projections,
 * grouped by family and filterable by preserved property, plus top-level tab navigation
 * and the interactive projection Detail modal.
 */
import type { FamilyId, PropertyId, ProjectionEntry } from '../types';
import {
  allProjections,
  families,
  propertyClasses,
  filterProjections,
} from './catalog-loader';
import { renderMap } from '../projections/map-renderer';
import { getProjectionFactory } from '../projections/projection-registry';
import { computeTissotMetrics } from '../projections/tissot-math';
import { renderMixStation } from '../recipe/mix-station-ui';
import { renderDistortionLab, setLabProjection } from '../distortion/distortion-lab-ui';
import { renderCompareView, setCompareProjections } from '../compare/compare-ui';
import { renderUnwrapView, setUnwrapProjection } from '../globe/unwrap-view';
import { renderBridgeCourse } from '../bridge/bridge-course-ui';
import { getTheme, toggleTheme, onThemeChange } from '../styles/theme';

// ── State ────────────────────────────────────────────────────
let currentFamily: FamilyId | 'all' = 'all';
let currentProperty: PropertyId | 'all' = 'all';
let currentSearch = '';
let selectedProjection: ProjectionEntry | null = null;
let lastFilteredList: ProjectionEntry[] = allProjections;

// Detail modal visualization toggles
let detailShowTissot = false;
let detailShowGreatCircles = false;
let detailShowRhumbLines = false;
let detailShowDayNight = false;
let detailShowSizeCompare = false;
let detailShowLabels = true;
let detailRotateOffset: [number, number] = [0, 0];
let activeDetailDragMove: ((e: PointerEvent) => void) | null = null;
let activeDetailDragUp: (() => void) | null = null;

// ── Family display config ────────────────────────────────────
const familyIcons: Record<string, string> = {
  cylindrical: '🗞️',
  conic: '📐',
  azimuthal: '🎯',
  pseudocylindrical: '🌊',
  compromise: '⚖️',
};

const familyColors: Record<string, string> = {
  cylindrical: 'var(--color-cylindrical)',
  conic: 'var(--color-conic)',
  azimuthal: 'var(--color-azimuthal)',
  pseudocylindrical: 'var(--color-pseudo)',
  compromise: 'var(--color-compromise)',
};

const propertyIcons: Record<string, string> = {
  conformal: '📐',
  'equal-area': '📊',
  equidistant: '📏',
  'true-direction': '🧭',
  compromise: '⚖️',
};

// ── Public API ───────────────────────────────────────────────

export function initShelf(appEl: HTMLElement): void {
  appEl.innerHTML = buildShellHTML();
  bindFilterEvents();
  renderCards();
}

export function switchMainView(view: 'shelf' | 'mix' | 'lab' | 'unwrap' | 'compare' | 'bridge'): void {
  const navTabs = document.getElementById('site-nav-tabs');
  navTabs?.querySelectorAll('.site-nav-btn').forEach((b) => {
    const btnView = (b as HTMLButtonElement).dataset.view;
    b.classList.toggle('site-nav-btn--active', btnView === view);
  });

  const views: Record<string, string> = {
    shelf: 'view-shelf',
    mix: 'view-mix',
    lab: 'view-lab',
    unwrap: 'view-unwrap',
    compare: 'view-compare',
    bridge: 'view-bridge',
  };

  for (const [k, elId] of Object.entries(views)) {
    const el = document.getElementById(elId);
    if (el) el.style.display = k === view ? 'block' : 'none';
  }

  if (view === 'mix') {
    renderMixStation(document.getElementById('view-mix')!);
  } else if (view === 'lab') {
    renderDistortionLab(document.getElementById('view-lab')!);
  } else if (view === 'unwrap') {
    renderUnwrapView(document.getElementById('view-unwrap')!);
  } else if (view === 'compare') {
    renderCompareView(document.getElementById('view-compare')!);
  } else if (view === 'bridge') {
    renderBridgeCourse(document.getElementById('view-bridge')!);
  }
}

export function openInLab(projId: string): void {
  closeDetail();
  setLabProjection(projId);
  switchMainView('lab');
}

export function openInUnwrap(projId: string): void {
  closeDetail();
  setUnwrapProjection(projId);
  switchMainView('unwrap');
}

export function openInCompare(projId: string): void {
  closeDetail();
  setCompareProjections(projId);
  switchMainView('compare');
}

// ── HTML builders ────────────────────────────────────────────

function buildShellHTML(): string {
  return `
    <header class="site-header">
      <div class="header-content">
        <div class="logo-group">
          <span class="logo-icon">🌍</span>
          <div class="logo-text">
            <h1>The 3D → 2D Dish</h1>
            <p class="tagline">An open-source map projection explorer</p>
          </div>
        </div>

        <nav class="site-nav-tabs" id="site-nav-tabs">
          <button type="button" class="site-nav-btn site-nav-btn--active" data-view="shelf">
            <span class="nav-tab-icon">🍽️</span> The Shelf
          </button>
          <button type="button" class="site-nav-btn" data-view="mix">
            <span class="nav-tab-icon">🧑‍🍳</span> Mix Station
          </button>
          <button type="button" class="site-nav-btn" data-view="lab">
            <span class="nav-tab-icon">🔬</span> Distortion Lab
          </button>
          <button type="button" class="site-nav-btn" data-view="unwrap">
            <span class="nav-tab-icon">🌐</span> 3D Unwrap
          </button>
          <button type="button" class="site-nav-btn" data-view="compare">
            <span class="nav-tab-icon">⚖️</span> Compare
          </button>
          <button type="button" class="site-nav-btn" data-view="bridge">
            <span class="nav-tab-icon">🎓</span> Bridge Course
          </button>
        </nav>

        <div class="header-stats">
          <button type="button" class="theme-toggle-btn" id="theme-toggle-btn" title="Switch Dark Atlas / Light Paper Atlas">
            ${getTheme() === 'light' ? '🌙 Dark Atlas' : '☀️ Light Atlas'}
          </button>
          <span class="stat-badge" id="projection-count">${allProjections.length} projections</span>
          <span class="stat-badge">${families.length} families</span>
        </div>
      </div>
    </header>

    <main class="main-content">
      <!-- ── View 1: The Shelf ── -->
      <div id="view-shelf" class="main-view-container main-view--active">
        <div class="shelf-layout">
          <aside class="filter-panel" id="filter-panel">
            <div class="filter-section">
              <h3 class="filter-title">
                <span class="filter-icon">🔍</span>
                Search
              </h3>
              <input
                type="text"
                id="search-input"
                class="search-input"
                placeholder="Search projections…"
                autocomplete="off"
              />
            </div>

            <div class="filter-section">
              <h3 class="filter-title">
                <span class="filter-icon">📂</span>
                Surface Family
              </h3>
              <div class="filter-chips" id="family-filters">
                <button class="chip chip--active" data-family="all">All</button>
                ${families
                  .map(
                    (f) =>
                      `<button class="chip" data-family="${f.id}" style="--chip-color: ${familyColors[f.id] ?? 'var(--color-accent)'}">
                        <span class="chip-icon">${familyIcons[f.id] ?? '📁'}</span>
                        ${f.name}
                      </button>`
                  )
                  .join('')}
              </div>
            </div>

            <div class="filter-section">
              <h3 class="filter-title">
                <span class="filter-icon">🎯</span>
                Preserved Property
              </h3>
              <div class="filter-chips" id="property-filters">
                <button class="chip chip--active" data-property="all">All</button>
                ${propertyClasses
                  .map(
                    (p) =>
                      `<button class="chip" data-property="${p.id}">
                        <span class="chip-icon">${propertyIcons[p.id] ?? '📌'}</span>
                        ${p.name}
                      </button>`
                  )
                  .join('')}
              </div>
            </div>

            <button type="button" class="toolbar-btn clear-filters-btn" id="clear-filters-btn" style="display: none;">
              ✕ Reset All Filters
            </button>
          </aside>

          <section class="card-area">
            <div class="card-area-header">
              <h2 id="results-heading">All Projections</h2>
              <span class="result-count" id="result-count">${allProjections.length} results</span>
            </div>
            <div class="card-grid" id="card-grid"></div>
          </section>
        </div>
      </div>

      <!-- ── View 2: Mix Station ── -->
      <div id="view-mix" class="main-view-container" style="display: none;"></div>

      <!-- ── View 3: Distortion Lab ── -->
      <div id="view-lab" class="main-view-container" style="display: none;"></div>

      <!-- ── View 4: 3D Unwrap ── -->
      <div id="view-unwrap" class="main-view-container" style="display: none;"></div>

      <!-- ── View 5: Compare Mode ── -->
      <div id="view-compare" class="main-view-container" style="display: none;"></div>

      <!-- ── View 5: Bridge Course ── -->
      <div id="view-bridge" class="main-view-container" style="display: none;"></div>
    </main>

    <!-- Detail overlay -->
    <div class="detail-overlay" id="detail-overlay" role="dialog" aria-modal="true">
      <div class="detail-panel" id="detail-panel"></div>
    </div>
  `;
}

function buildCardHTML(proj: ProjectionEntry): string {
  return `
    <article class="projection-card" data-id="${proj.id}" tabindex="0"
             style="--card-accent: ${familyColors[proj.familyId] ?? 'var(--color-accent)'}">
      <div class="card-header">
        <span class="card-family-icon">${familyIcons[proj.familyId] ?? '📁'}</span>
        <span class="card-family-label" style="color: ${familyColors[proj.familyId] ?? 'var(--color-accent)'}">${proj.familyName}</span>
      </div>
      <div class="card-map-preview" id="preview-${proj.id}">
        <div class="card-map-placeholder">
          <span class="map-loading-icon">🗺️</span>
        </div>
      </div>
      <div class="card-body">
        <h3 class="card-title">${proj.name}</h3>
        <div class="card-tags">
          <span class="tag tag--property">${propertyIcons[proj.property] ?? ''} ${capitalize(proj.property)}</span>
          ${proj.year ? `<span class="tag tag--year">${proj.year}</span>` : ''}
        </div>
        <p class="card-best-for">${proj.bestFor[0]}</p>
      </div>
      <div class="card-footer">
        <button class="card-action-btn">
          Explore →
        </button>
      </div>
    </article>
  `;
}

function getNavList(): ProjectionEntry[] {
  if (selectedProjection && lastFilteredList.some((p) => p.id === selectedProjection!.id)) {
    return lastFilteredList;
  }
  return allProjections;
}

function buildDetailHTML(proj: ProjectionEntry): string {
  const list = getNavList();
  const currentIndex = Math.max(0, list.findIndex((p) => p.id === proj.id));
  const prevProj = list[(currentIndex - 1 + list.length) % list.length];
  const nextProj = list[(currentIndex + 1) % list.length];

  return `
    <div class="detail-top-bar">
      <div class="detail-nav-group">
        <button class="detail-nav-btn" id="detail-prev" data-id="${prevProj.id}" title="Previous projection (← key)">
          ← <span class="nav-btn-label">${prevProj.name}</span>
        </button>
        <span class="detail-nav-counter">${currentIndex + 1} / ${list.length}</span>
        <button class="detail-nav-btn" id="detail-next" data-id="${nextProj.id}" title="Next projection (→ key)">
          <span class="nav-btn-label">${nextProj.name}</span> →
        </button>
      </div>
      <button class="detail-close" id="detail-close" aria-label="Close detail view" title="Close (Esc)">✕</button>
    </div>

    <div class="detail-header">
      <div class="detail-title-row">
        <span class="detail-icon">${familyIcons[proj.familyId] ?? '📁'}</span>
        <div class="detail-title-meta">
          <h2 class="detail-title">${proj.name}</h2>
          <p class="detail-subtitle">${proj.familyName} · ${capitalize(proj.property)}</p>
        </div>
        <div class="detail-actions">
          <button type="button" class="detail-action-pill" id="detail-open-unwrap" title="Animate 3D Globe to 2D unwrap">
            🌐 3D Unwrap
          </button>
          <button type="button" class="detail-action-pill" id="detail-open-lab" title="Inspect in Distortion Lab">
            🔬 Open in Lab
          </button>
          <button type="button" class="detail-action-pill" id="detail-open-compare" title="Compare with another projection">
            ⚖️ Compare
          </button>
          <button type="button" class="detail-action-pill" id="detail-export-svg" title="Download vector SVG">
            ⬇️ SVG
          </button>
          <button type="button" class="detail-action-pill" id="detail-export-png" title="Download high-res PNG">
            🖼️ PNG
          </button>
        </div>
      </div>
    </div>

    <div class="detail-map-toolbar">
      <div class="detail-toggles">
        <label class="toolbar-toggle">
          <input type="checkbox" id="detail-toggle-tissot" ${detailShowTissot ? 'checked' : ''} />
          <span>Tissot's Indicatrix</span>
        </label>
        <label class="toolbar-toggle">
          <input type="checkbox" id="detail-toggle-gc" ${detailShowGreatCircles ? 'checked' : ''} />
          <span>Great Circles</span>
        </label>
        <label class="toolbar-toggle">
          <input type="checkbox" id="detail-toggle-rhumb" ${detailShowRhumbLines ? 'checked' : ''} />
          <span>Rhumb Lines</span>
        </label>
        <label class="toolbar-toggle">
          <input type="checkbox" id="detail-toggle-daynight" ${detailShowDayNight ? 'checked' : ''} />
          <span>Day/Night</span>
        </label>
        <label class="toolbar-toggle">
          <input type="checkbox" id="detail-toggle-size" ${detailShowSizeCompare ? 'checked' : ''} />
          <span>Greenland vs Brazil</span>
        </label>
        <label class="toolbar-toggle">
          <input type="checkbox" id="detail-toggle-labels" ${detailShowLabels ? 'checked' : ''} />
          <span>Labels</span>
        </label>
      </div>
      <button type="button" class="toolbar-btn" id="detail-reset-center">Reset Center</button>
    </div>

    <div class="detail-map-container" id="detail-map" title="Drag to rotate projection center">
      <div class="detail-map-loading">
        <span class="map-loading-icon">🗺️</span>
        <span>Rendering ${proj.name}...</span>
      </div>
    </div>
    <div class="detail-map-caption" id="detail-map-caption">
      Drag map to shift center · Hover a country or Tissot ellipse to inspect
    </div>

    <div class="detail-metadata">
      <div class="meta-grid">
        ${proj.year ? buildMetaItem('Year', `${proj.year}`) : ''}
        ${proj.author ? buildMetaItem('Author', proj.author) : ''}
        ${buildMetaItem('Family', proj.familyName)}
        ${buildMetaItem('Property', capitalize(proj.property))}
        ${buildMetaItem('Aspect', proj.aspect)}
        ${proj.epsg ? buildMetaItem('EPSG', proj.epsg) : ''}
      </div>

      <div class="meta-section">
        <h4 class="meta-heading">Best For</h4>
        <ul class="best-for-list">
          ${proj.bestFor.map((b) => `<li>${b}</li>`).join('')}
        </ul>
      </div>

      <div class="meta-section">
        <h4 class="meta-heading">Computed Distortion Snapshot (Tissot Metrics)</h4>
        <div class="detail-metrics-strip" id="detail-metrics-strip"></div>
      </div>

      <div class="meta-section">
        <h4 class="meta-heading">Distortion Note</h4>
        <p class="distortion-note">${proj.distortionNote}</p>
      </div>
    </div>
  `;
}

function buildMetaItem(label: string, value: string): string {
  return `
    <div class="meta-item">
      <span class="meta-label">${label}</span>
      <span class="meta-value">${value}</span>
    </div>
  `;
}

// ── Event binding ────────────────────────────────────────────

function bindFilterEvents(): void {
  const familyContainer = document.getElementById('family-filters')!;
  familyContainer.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('.chip');
    if (!btn) return;
    const family = btn.dataset.family as FamilyId | 'all';
    currentFamily = family;
    updateChipStates(familyContainer, 'family', family);
    renderCards();
  });

  const propertyContainer = document.getElementById('property-filters')!;
  propertyContainer.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('.chip');
    if (!btn) return;
    const prop = btn.dataset.property as PropertyId | 'all';
    currentProperty = prop;
    updateChipStates(propertyContainer, 'property', prop);
    renderCards();
  });

  const searchInput = document.getElementById('search-input') as HTMLInputElement;
  let searchTimeout: ReturnType<typeof setTimeout>;
  searchInput.addEventListener('input', () => {
    clearTimeout(searchTimeout);
    searchTimeout = setTimeout(() => {
      currentSearch = searchInput.value.trim();
      renderCards();
    }, 200);
  });

  const overlay = document.getElementById('detail-overlay')!;
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) closeDetail();
  });

  document.addEventListener('keydown', (e) => {
    if (!selectedProjection) return;
    const list = getNavList();
    if (e.key === 'Escape') {
      closeDetail();
    } else if (e.key === 'ArrowLeft') {
      const idx = list.findIndex((p) => p.id === selectedProjection!.id);
      const prev = list[(idx - 1 + list.length) % list.length];
      openDetail(prev.id);
    } else if (e.key === 'ArrowRight') {
      const idx = list.findIndex((p) => p.id === selectedProjection!.id);
      const next = list[(idx + 1) % list.length];
      openDetail(next.id);
    }
  });

  const navTabs = document.getElementById('site-nav-tabs');
  navTabs?.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('.site-nav-btn');
    if (!btn || !btn.dataset.view) return;
    switchMainView(btn.dataset.view as 'shelf' | 'mix' | 'lab' | 'unwrap' | 'compare' | 'bridge');
  });

  const themeBtn = document.getElementById('theme-toggle-btn');
  themeBtn?.addEventListener('click', () => {
    const next = toggleTheme();
    themeBtn.textContent = next === 'light' ? '🌙 Dark Atlas' : '☀️ Light Atlas';
  });

  onThemeChange(() => {
    renderCards();
    if (selectedProjection) {
      renderDetailMap(selectedProjection);
    }
  });

  document.getElementById('clear-filters-btn')?.addEventListener('click', resetShelfFilters);

  // Single delegated window drag listeners for Detail Modal map rotation
  window.addEventListener('pointermove', (e) => {
    activeDetailDragMove?.(e);
  });
  window.addEventListener('pointerup', () => {
    activeDetailDragUp?.();
  });
}

function resetShelfFilters(): void {
  currentFamily = 'all';
  currentProperty = 'all';
  currentSearch = '';
  const searchEl = document.getElementById('search-input') as HTMLInputElement | null;
  if (searchEl) searchEl.value = '';
  const famEl = document.getElementById('family-filters');
  if (famEl) updateChipStates(famEl, 'family', 'all');
  const propEl = document.getElementById('property-filters');
  if (propEl) updateChipStates(propEl, 'property', 'all');
  renderCards();
}

function updateChipStates(container: HTMLElement, dataAttr: string, activeValue: string): void {
  const chips = container.querySelectorAll<HTMLButtonElement>('.chip');
  chips.forEach((c) => {
    const val = c.dataset[dataAttr];
    c.classList.toggle('chip--active', val === activeValue);
  });
}

// ── Rendering ────────────────────────────────────────────────

function renderCards(): void {
  const grid = document.getElementById('card-grid')!;
  const filtered = filterProjections(currentFamily, currentProperty, currentSearch);
  lastFilteredList = filtered;

  const heading = document.getElementById('results-heading')!;
  const countEl = document.getElementById('result-count')!;
  countEl.textContent = `${filtered.length} result${filtered.length !== 1 ? 's' : ''}`;

  if (currentFamily === 'all' && currentProperty === 'all' && !currentSearch) {
    heading.textContent = 'All Projections';
  } else {
    const parts: string[] = [];
    if (currentFamily !== 'all') {
      const fam = families.find((f) => f.id === currentFamily);
      parts.push(fam?.name ?? currentFamily);
    }
    if (currentProperty !== 'all') {
      parts.push(capitalize(currentProperty));
    }
    heading.textContent = parts.join(' · ') || 'Filtered Projections';
  }

  const clearBtn = document.getElementById('clear-filters-btn');
  const hasFilters = currentFamily !== 'all' || currentProperty !== 'all' || Boolean(currentSearch);
  if (clearBtn) clearBtn.style.display = hasFilters ? 'inline-flex' : 'none';

  if (filtered.length === 0) {
    grid.innerHTML = `
      <div class="empty-state">
        <span class="empty-icon">🔭</span>
        <h3>No projections match your filters</h3>
        <p>Try broadening your search or clearing active filters</p>
        <button type="button" class="toolbar-btn" id="empty-clear-btn" style="margin-top: 14px;">Reset Filters</button>
      </div>
    `;
    document.getElementById('empty-clear-btn')?.addEventListener('click', resetShelfFilters);
    return;
  }

  if (currentFamily === 'all') {
    const grouped = groupByFamily(filtered);
    grid.innerHTML = families
      .filter((f) => grouped[f.id as FamilyId]?.length)
      .map(
        (f) => `
        <div class="family-group">
          <div class="family-group-header" style="--group-color: ${familyColors[f.id] ?? 'var(--color-accent)'}">
            <span class="group-icon">${familyIcons[f.id] ?? '📁'}</span>
            <div>
              <h3 class="group-title">${f.name}</h3>
              <p class="group-surface-note">${f.surface}</p>
            </div>
            <span class="group-count">${grouped[f.id as FamilyId]!.length}</span>
          </div>
          <div class="family-group-cards">
            ${grouped[f.id as FamilyId]!.map(buildCardHTML).join('')}
          </div>
        </div>
      `
      )
      .join('');
  } else {
    grid.innerHTML = `
      <div class="family-group-cards">
        ${filtered.map(buildCardHTML).join('')}
      </div>
    `;
  }

  grid.querySelectorAll<HTMLElement>('.projection-card').forEach((card) => {
    card.addEventListener('click', () => openDetail(card.dataset.id!));
    card.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        openDetail(card.dataset.id!);
      }
    });
  });

  const cards = grid.querySelectorAll<HTMLElement>('.projection-card');
  cards.forEach((card, i) => {
    setTimeout(() => renderCardPreview(card.dataset.id!), i * 40);
  });
}

async function renderCardPreview(projId: string): Promise<void> {
  const container = document.getElementById(`preview-${projId}`);
  if (!container) return;

  const factory = getProjectionFactory(projId);
  if (!factory) {
    container.innerHTML = `<div class="card-map-placeholder"><span class="map-na">N/A</span></div>`;
    return;
  }

  try {
    const projection = factory();
    await renderMap({
      width: 320,
      height: 180,
      projection,
      container,
      compact: true,
    });
  } catch {
    container.innerHTML = `<div class="card-map-placeholder"><span class="map-na">⚠️</span></div>`;
  }
}

export async function openDetail(projId: string): Promise<void> {
  const proj = allProjections.find((p) => p.id === projId);
  if (!proj) return;

  selectedProjection = proj;
  detailRotateOffset = [0, 0];

  const overlay = document.getElementById('detail-overlay')!;
  const panel = document.getElementById('detail-panel')!;

  panel.innerHTML = buildDetailHTML(proj);
  overlay.classList.add('active');
  document.body.classList.add('no-scroll');

  document.getElementById('detail-close')!.addEventListener('click', closeDetail);

  document.getElementById('detail-prev')?.addEventListener('click', (e) => {
    const id = (e.currentTarget as HTMLElement).getAttribute('data-id');
    if (id) openDetail(id);
  });

  document.getElementById('detail-next')?.addEventListener('click', (e) => {
    const id = (e.currentTarget as HTMLElement).getAttribute('data-id');
    if (id) openDetail(id);
  });

  document.getElementById('detail-open-unwrap')?.addEventListener('click', () => openInUnwrap(proj.id));
  document.getElementById('detail-open-lab')?.addEventListener('click', () => openInLab(proj.id));
  document.getElementById('detail-open-compare')?.addEventListener('click', () => openInCompare(proj.id));
  document.getElementById('detail-export-svg')?.addEventListener('click', () => exportDetailSVG(proj));
  document.getElementById('detail-export-png')?.addEventListener('click', () => exportDetailPNG(proj));

  document.getElementById('detail-toggle-tissot')?.addEventListener('change', (e) => {
    detailShowTissot = (e.target as HTMLInputElement).checked;
    renderDetailMap(proj);
  });
  document.getElementById('detail-toggle-gc')?.addEventListener('change', (e) => {
    detailShowGreatCircles = (e.target as HTMLInputElement).checked;
    renderDetailMap(proj);
  });
  document.getElementById('detail-toggle-rhumb')?.addEventListener('change', (e) => {
    detailShowRhumbLines = (e.target as HTMLInputElement).checked;
    renderDetailMap(proj);
  });
  document.getElementById('detail-toggle-daynight')?.addEventListener('change', (e) => {
    detailShowDayNight = (e.target as HTMLInputElement).checked;
    renderDetailMap(proj);
  });
  document.getElementById('detail-toggle-size')?.addEventListener('change', (e) => {
    detailShowSizeCompare = (e.target as HTMLInputElement).checked;
    renderDetailMap(proj);
  });
  document.getElementById('detail-toggle-labels')?.addEventListener('change', (e) => {
    detailShowLabels = (e.target as HTMLInputElement).checked;
    renderDetailMap(proj);
  });
  document.getElementById('detail-reset-center')?.addEventListener('click', () => {
    detailRotateOffset = [0, 0];
    renderDetailMap(proj);
  });

  // Drag-to-rotate inside detail map (bound cleanly via single window delegates)
  const mapEl = document.getElementById('detail-map')!;
  let dragging = false;
  let lastX = 0;
  let lastY = 0;
  let dragRaf: number | null = null;

  mapEl.addEventListener('pointerdown', (e) => {
    dragging = true;
    lastX = e.clientX;
    lastY = e.clientY;
    mapEl.classList.add('is-dragging');
  });

  activeDetailDragMove = (e: PointerEvent) => {
    if (!dragging || selectedProjection?.id !== proj.id) return;
    const dx = e.clientX - lastX;
    const dy = e.clientY - lastY;
    lastX = e.clientX;
    lastY = e.clientY;
    detailRotateOffset = [
      ((detailRotateOffset[0] + dx * 0.4 + 540) % 360) - 180,
      Math.max(-89, Math.min(89, detailRotateOffset[1] - dy * 0.4)),
    ];
    if (dragRaf === null) {
      dragRaf = requestAnimationFrame(() => {
        dragRaf = null;
        renderDetailMap(proj);
      });
    }
  };
  activeDetailDragUp = () => {
    if (!dragging) return;
    dragging = false;
    mapEl.classList.remove('is-dragging');
  };

  renderDetailMetricsSnapshot(proj);
  await renderDetailMap(proj);
}

function renderDetailMetricsSnapshot(proj: ProjectionEntry): void {
  const strip = document.getElementById('detail-metrics-strip');
  const factory = getProjectionFactory(proj.id);
  if (!strip || !factory) return;

  const p = factory().scale(200).translate([0, 0]);
  const centerLon = -p.rotate()[0];
  const samples = [
    { label: 'Equator (0°)', lon: centerLon, lat: 0 },
    { label: 'Mid-Lat (45°N)', lon: centerLon, lat: 45 },
    { label: 'Arctic (75°N)', lon: centerLon, lat: 75 },
  ];

  strip.innerHTML = samples
    .map((pt) => {
      const m = computeTissotMetrics(p, pt.lon, pt.lat);
      return `
        <div class="meta-item">
          <span class="meta-label">${pt.label}</span>
          <span class="meta-value">${
            m ? `Area ${m.s.toFixed(2)}× · Shear ${m.twoOmegaDeg.toFixed(1)}°` : 'Outside horizon'
          }</span>
        </div>
      `;
    })
    .join('');
}

async function renderDetailMap(proj: ProjectionEntry): Promise<void> {
  const mapContainer = document.getElementById('detail-map');
  if (!mapContainer) return;

  const factory = getProjectionFactory(proj.id);
  if (!factory) {
    mapContainer.innerHTML = `<div class="map-error">No d3 projection available for this entry</div>`;
    return;
  }

  try {
    const projection = factory();
    if (detailRotateOffset[0] !== 0 || detailRotateOffset[1] !== 0) {
      const r = projection.rotate();
      projection.rotate([r[0] + detailRotateOffset[0], r[1] + detailRotateOffset[1], r[2]]);
    }

    const cap = document.getElementById('detail-map-caption');
    await renderMap({
      width: 900,
      height: 500,
      projection,
      container: mapContainer,
      showTissot: detailShowTissot,
      showGreatCircles: detailShowGreatCircles,
      showRhumbLines: detailShowRhumbLines,
      showDayNight: detailShowDayNight,
      showSizeCompare: detailShowSizeCompare,
      showGraticuleLabels: detailShowLabels,
      onTissotHover: (m) => {
        if (!cap) return;
        if (m) {
          cap.textContent = `Tissot (${m.lat}°, ${m.lon}°) — Area Scale s: ${m.s.toFixed(2)}× · Max Shear 2ω: ${m.twoOmegaDeg.toFixed(1)}°`;
        } else {
          cap.textContent = 'Drag map to shift center · Hover a country or Tissot ellipse to inspect';
        }
      },
      onCountryHover: (name) => {
        if (!cap) return;
        cap.textContent = name
          ? `Country: ${name}`
          : 'Drag map to shift center · Hover a country or Tissot ellipse to inspect';
      },
    });
  } catch {
    mapContainer.innerHTML = `<div class="map-error">Could not render this projection</div>`;
  }
}

function buildStyledSVGClone(): SVGSVGElement | null {
  const svg = document.querySelector('#detail-map svg');
  if (!svg) return null;
  const clone = svg.cloneNode(true) as SVGSVGElement;
  clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  const isLight = getTheme() === 'light';

  const style = document.createElementNS('http://www.w3.org/2000/svg', 'style');
  style.textContent = `
    .map-sphere { stroke: ${isLight ? '#64748b' : '#38bdf8'}; stroke-width: 1; }
    .map-neatline { fill: none; stroke: ${isLight ? '#475569' : '#38bdf8'}; stroke-width: 1.2; }
    .map-graticule { fill: none; stroke: ${isLight ? 'rgba(100,116,139,0.25)' : 'rgba(148,163,184,0.16)'}; stroke-width: 0.5; }
    .map-equator { fill: none; stroke: ${isLight ? 'rgba(2,132,199,0.45)' : 'rgba(56,189,248,0.4)'}; stroke-width: 0.8; stroke-dasharray: 4 3; }
    .map-country { fill: ${isLight ? '#ecebe4' : '#1e3142'}; stroke: ${isLight ? '#64748b' : '#4c7596'}; stroke-width: 0.5; }
    .map-borders { fill: none; stroke: ${isLight ? '#94a3b8' : '#3e6280'}; stroke-width: 0.4; }
    .map-night-terminator { fill: ${isLight ? 'rgba(15,23,42,0.22)' : 'rgba(3,7,14,0.45)'}; }
    .compare-greenland { fill: rgba(245,158,11,0.45); stroke: #f59e0b; stroke-width: 1; }
    .compare-brazil { fill: rgba(56,189,248,0.42); stroke: #38bdf8; stroke-width: 1; }
    .map-great-circle { fill: none; stroke: #f59e0b; stroke-width: 1.6; stroke-dasharray: 5 3; }
    .map-rhumb-line { fill: none; stroke: #ec4899; stroke-width: 1.6; }
    .map-gc-endpoint { fill: #f59e0b; }
    .map-graticule-label { font-family: monospace; font-size: 9px; fill: ${isLight ? '#475569' : '#94a3b8'}; }
    .tissot-circle { fill: rgba(244,63,94,0.26); stroke: #f43f5e; stroke-width: 0.9; }
    .tissot-circle--standard { fill: rgba(20,184,166,0.34); stroke: #14b8a6; }
    .tissot-circle--conformal { fill: rgba(56,189,248,0.28); stroke: #38bdf8; }
    .tissot-circle--low { fill: rgba(56,189,248,0.22); stroke: #38bdf8; }
    .tissot-circle--moderate { fill: rgba(245,158,11,0.3); stroke: #f59e0b; }
  `;
  clone.prepend(style);
  return clone;
}

function exportDetailSVG(proj: ProjectionEntry): void {
  const clone = buildStyledSVGClone();
  if (!clone) return;
  const blob = new Blob([new XMLSerializer().serializeToString(clone)], { type: 'image/svg+xml;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${proj.id}-map.svg`;
  a.click();
  URL.revokeObjectURL(url);
}

function exportDetailPNG(proj: ProjectionEntry): void {
  const clone = buildStyledSVGClone();
  if (!clone) return;
  const svgStr = new XMLSerializer().serializeToString(clone);
  const img = new Image();
  const blob = new Blob([svgStr], { type: 'image/svg+xml;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  img.onload = () => {
    const canvas = document.createElement('canvas');
    canvas.width = 1800;
    canvas.height = 1000;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.fillStyle = getTheme() === 'light' ? '#f3f5f7' : '#08111e';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      const pngUrl = canvas.toDataURL('image/png');
      const a = document.createElement('a');
      a.href = pngUrl;
      a.download = `${proj.id}-map.png`;
      a.click();
    }
    URL.revokeObjectURL(url);
  };
  img.src = url;
}

function closeDetail(): void {
  selectedProjection = null;
  const overlay = document.getElementById('detail-overlay')!;
  overlay.classList.remove('active');
  document.body.classList.remove('no-scroll');
}

// ── Helpers ──────────────────────────────────────────────────

function groupByFamily(projections: ProjectionEntry[]): Partial<Record<FamilyId, ProjectionEntry[]>> {
  const result: Partial<Record<FamilyId, ProjectionEntry[]>> = {};
  for (const p of projections) {
    if (!result[p.familyId]) result[p.familyId] = [];
    result[p.familyId]!.push(p);
  }
  return result;
}

function capitalize(s: string): string {
  return s.split('-').map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join('-');
}
