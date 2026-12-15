/**
 * Theme state manager supporting Dark Atlas (deep ocean navy & slate)
 * and Light Paper Atlas (archival USGS/Natural Earth paper palette).
 */

export type ThemeMode = 'dark' | 'light';

const STORAGE_KEY = 'dish-atlas-theme';
const listeners = new Set<(theme: ThemeMode) => void>();

let currentTheme: ThemeMode = loadInitialTheme();

function loadInitialTheme(): ThemeMode {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved === 'light' || saved === 'dark') return saved;
  } catch {
    // Ignore storage errors in SSR / restricted contexts
  }
  return 'dark';
}

export function getTheme(): ThemeMode {
  return currentTheme;
}

export function applyTheme(theme: ThemeMode): void {
  currentTheme = theme;
  if (typeof document !== 'undefined') {
    document.documentElement.setAttribute('data-theme', theme);
  }
  try {
    localStorage.setItem(STORAGE_KEY, theme);
  } catch {
    // Ignore storage errors
  }
  for (const fn of listeners) {
    fn(theme);
  }
}

export function toggleTheme(): ThemeMode {
  const next: ThemeMode = currentTheme === 'dark' ? 'light' : 'dark';
  applyTheme(next);
  return next;
}

export function onThemeChange(fn: (theme: ThemeMode) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Palette values for HTML5 Canvas renderers (3D Unwrap) matching CSS tokens */
export function getCanvasPalette(theme: ThemeMode = currentTheme) {
  if (theme === 'light') {
    return {
      oceanInner: '#e6f2fb',
      oceanOuter: '#cfe4f5',
      sphereStroke: 'rgba(15, 23, 42, 0.35)',
      graticule: 'rgba(100, 116, 139, 0.22)',
      landFill: '#ecebe4',
      landStroke: '#64748b',
      tissotFill: 'rgba(2, 132, 199, 0.22)',
      tissotStroke: 'rgba(2, 132, 199, 0.85)',
      atmosphere: 'rgba(56, 189, 248, 0.28)',
      nightShadow: 'rgba(15, 23, 42, 0.22)',
      surfaceWire: 'rgba(217, 119, 6, 0.55)',
      stars: false,
    };
  }
  return {
    oceanInner: '#0e2238',
    oceanOuter: '#07121f',
    sphereStroke: 'rgba(56, 189, 248, 0.42)',
    graticule: 'rgba(148, 163, 184, 0.15)',
    landFill: '#1e3142',
    landStroke: '#4c7596',
    tissotFill: 'rgba(56, 189, 248, 0.22)',
    tissotStroke: 'rgba(56, 189, 248, 0.85)',
    atmosphere: 'rgba(56, 189, 248, 0.32)',
    nightShadow: 'rgba(3, 7, 14, 0.48)',
    surfaceWire: 'rgba(245, 158, 11, 0.58)',
    stars: true,
  };
}
