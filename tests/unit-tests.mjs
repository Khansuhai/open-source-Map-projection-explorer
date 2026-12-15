/**
 * Unit test suite verifying actual TypeScript production modules via Vite SSR loader:
 * - Catalog & registry synchronization
 * - Tissot Jacobian math & rhumb-line geometry
 * - Mix Station rule evaluation
 * - Study-region GeoJSON / BBox / UTM / 1/6th-rule / PROJ & WKT2 generation
 * - 3D-to-2D morph projection interpolation
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as d3Geo from 'd3-geo';
import * as topojson from 'topojson-client';
import { createServer } from 'vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

let passed = 0;
function test(name, fn) {
  try {
    fn();
    console.log(`  ✓ ${name}`);
    passed++;
  } catch (err) {
    console.error(`  ❌ ${name}:`, err);
    process.exitCode = 1;
  }
}

console.log('🧪 Running TypeScript unit tests via Vite loader...\n');

const vite = await createServer({
  root: rootDir,
  server: { middlewareMode: true },
  appType: 'custom',
  logLevel: 'silent',
});

try {
  const catalogLoader = await vite.ssrLoadModule('/src/shelf/catalog-loader.ts');
  const registry = await vite.ssrLoadModule('/src/projections/projection-registry.ts');
  const tissotMath = await vite.ssrLoadModule('/src/projections/tissot-math.ts');
  const mixEngine = await vite.ssrLoadModule('/src/recipe/mix-engine.ts');
  const regionPicker = await vite.ssrLoadModule('/src/recipe/region-picker.ts');
  const unwrapView = await vite.ssrLoadModule('/src/globe/unwrap-view.ts');
  const themeMod = await vite.ssrLoadModule('/src/styles/theme.ts');

  // 1. Catalog & registry parity
  test('data/projections-catalog.json and root projections-catalog.json are identical', () => {
    const a = fs.readFileSync(path.join(rootDir, 'data/projections-catalog.json'), 'utf8');
    const b = fs.readFileSync(path.join(rootDir, 'projections-catalog.json'), 'utf8');
    assert.equal(a, b);
  });

  test('every catalog entry has a factory in projection-registry.ts', () => {
    assert.equal(catalogLoader.allProjections.length, 25);
    for (const p of catalogLoader.allProjections) {
      const factory = registry.getProjectionFactory(p.id);
      assert.ok(factory, `Missing factory for ${p.id}`);
    }
  });

  // 2. Tissot Jacobian mathematical invariants
  test('Mercator at 60°N is conformal (2ω ≈ 0°) with area scale s ≈ 4.00', () => {
    const p = registry.getProjectionFactory('mercator')().scale(200).translate([0, 0]);
    const m = tissotMath.computeTissotMetrics(p, 0, 60);
    assert.ok(m);
    assert.ok(Math.abs(m.s - 4.0) < 0.02, `Expected s≈4, got ${m.s}`);
    assert.ok(m.twoOmegaDeg < 0.1, `Expected 2ω≈0, got ${m.twoOmegaDeg}`);
    assert.equal(tissotMath.classifyTissot(m), 'conformal');
  });

  test('Equal Earth and Mollweide preserve area (s ≈ 1.00) across latitudes', () => {
    for (const id of ['equal-earth', 'mollweide']) {
      const p = registry.getProjectionFactory(id)().scale(200).translate([0, 0]);
      for (const [lon, lat] of [[0, 0], [45, 30], [-90, -45]]) {
        const m = tissotMath.computeTissotMetrics(p, lon, lat);
        assert.ok(m, `Null metrics for ${id} at ${lon},${lat}`);
        assert.ok(Math.abs(m.s - 1.0) < 0.02, `${id} s=${m.s} at ${lon},${lat}`);
      }
    }
  });

  test('Albers Equal-Area Conic has zero distortion (s≈1, 2ω≈0) on standard parallel 29.5°N', () => {
    const p = registry.getProjectionFactory('albers-equal-area-conic')().scale(200).translate([0, 0]);
    const m = tissotMath.computeTissotMetrics(p, -96, 29.5);
    assert.ok(m);
    assert.ok(Math.abs(m.s - 1.0) < 0.02);
    assert.ok(m.twoOmegaDeg < 0.2);
    assert.equal(tissotMath.classifyTissot(m), 'standard');
  });

  test('Sinusoidal at (120°E, 45°N) has s ≈ 1.00 and severe angular shear (> 60°)', () => {
    const p = registry.getProjectionFactory('sinusoidal')().scale(200).translate([0, 0]);
    const m = tissotMath.computeTissotMetrics(p, 120, 45);
    assert.ok(m);
    assert.ok(Math.abs(m.s - 1.0) < 0.02);
    assert.ok(m.twoOmegaDeg > 60);
    assert.equal(tissotMath.classifyTissot(m), 'severe');
  });

  test('heatmapColor returns valid rgba strings for area and angular modes', () => {
    const p = registry.getProjectionFactory('mercator')().scale(200).translate([0, 0]);
    const m = tissotMath.computeTissotMetrics(p, 0, 60);
    assert.match(tissotMath.heatmapColor(m, 'area'), /^rgba\(/);
    assert.match(tissotMath.heatmapColor(m, 'angular'), /^rgba\(/);
  });

  test('rhumbLineCoords projects to a straight line on Mercator', () => {
    const coords = tissotMath.rhumbLineCoords([-74, 40.7], [-0.1, 51.5], 24);
    assert.equal(coords.length, 25);
    const merc = d3Geo.geoMercator().scale(150).translate([0, 0]);
    const pts = coords.map((c) => merc(c));
    const [x0, y0] = pts[0];
    const [x1, y1] = pts[pts.length - 1];
    const len = Math.hypot(x1 - x0, y1 - y0);
    for (const [x, y] of pts) {
      const dist = Math.abs((y1 - y0) * x - (x1 - x0) * y + x1 * y0 - y1 * x0) / len;
      assert.ok(dist < 1e-4, `Expected straight rhumb on Mercator, deviation=${dist}`);
    }
  });

  // 3. Mix Station rules
  test('Mix Engine enforces Hard Law: conformal + equal-area = impossible', () => {
    const res = mixEngine.evaluateMix({
      properties: ['conformal', 'equal-area'],
      family: 'any',
      aspect: 'any',
      scope: 'world',
      location: 'mid-latitude',
      purpose: 'thematic',
    });
    assert.equal(res.verdict.id, 'impossible');
    assert.ok(res.suggestedProjections.length > 0);
  });

  test('Mix Engine evaluates transverse cylindrical aspect rule', () => {
    const res = mixEngine.evaluateMix({
      properties: ['conformal'],
      family: 'cylindrical',
      aspect: 'transverse',
      scope: 'country',
      location: 'mid-latitude',
      purpose: 'topographic',
    });
    assert.equal(res.verdict.id, 'great');
    assert.ok(res.suggestedProjections.some((p) => p.id === 'utm'));
  });

  test('Mix Engine handles world + web + conformal without falling through empty', () => {
    const res = mixEngine.evaluateMix({
      properties: ['conformal'],
      family: 'any',
      aspect: 'any',
      scope: 'world',
      location: 'mid-latitude',
      purpose: 'web',
    });
    assert.equal(res.verdict.id, 'workable');
    assert.ok(res.suggestedProjections.some((p) => p.id === 'equal-earth'));
  });

  // 4. Region / GeoJSON Auto-Picker
  test('computeBBoxFromGeoJSON extracts exact bounds from FeatureCollection', () => {
    const fc = {
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          properties: {},
          geometry: {
            type: 'Polygon',
            coordinates: [[[21.5, 57.5], [28.2, 57.5], [28.2, 59.7], [21.5, 59.7], [21.5, 57.5]]],
          },
        },
      ],
    };
    assert.deepEqual(regionPicker.computeBBoxFromGeoJSON(fc), [21.5, 57.5, 28.2, 59.7]);
    assert.equal(regionPicker.computeBBoxFromGeoJSON({ foo: 'bar' }), null);
  });

  test('analyzeStudyRegion computes UTM Zone 35N for Estonia and Albers 1/6th parallels for CONUS', () => {
    const ee = regionPicker.analyzeStudyRegion([21.5, 57.5, 28.2, 59.7], 'conformal');
    assert.equal(ee.utmZone, 35);
    assert.equal(ee.utmHemisphere, 'N');
    assert.equal(ee.utmEpsg, '32635');
    assert.match(ee.projString, /\+proj=tmerc|\+proj=utm|\+proj=lcc/);

    const us = regionPicker.analyzeStudyRegion([-125.0, 24.5, -66.9, 49.4], 'equal-area');
    assert.equal(us.recommendedProjId, 'albers-equal-area-conic');
    assert.ok(Math.abs(us.stdParallel1 - 28.65) < 0.05);
    assert.ok(Math.abs(us.stdParallel2 - 45.25) < 0.05);
    assert.match(us.projString, /\+proj=aea/);
    assert.match(us.wkt2Snippet, /Albers Equal Area/);
  });

  test('analyzeStudyRegion selects Stereographic for Arctic conformal priority', () => {
    const arctic = regionPicker.analyzeStudyRegion([-180, 66.5, 180, 89], 'conformal');
    assert.equal(arctic.recommendedProjId, 'stereographic');
    assert.match(arctic.projString, /\+proj=stere/);
  });

  // 5. 3D-to-2D Morph projection
  test('createMorphProjection blends Orthographic to 2D projections smoothly', () => {
    for (const id of ['mercator', 'equal-earth', 'albers-equal-area-conic', 'goode-homolosine']) {
      for (const t of [0, 0.5, 1]) {
        const p = unwrapView.createMorphProjection(id, t, [-15, -25, 0]);
        p.fitExtent([[20, 20], [780, 440]], { type: 'Sphere' });
        const d = d3Geo.geoPath(p)({ type: 'Sphere' });
        assert.ok(d && d.length > 10, `Empty sphere path for ${id} at t=${t}`);
      }
    }
  });

  // 6. True Size spherical country relocation & true area calculation
  test('relocateFeatureOnSphere preserves Equal Earth area and reveals >10x Mercator inflation on Greenland', () => {
    const topo = JSON.parse(fs.readFileSync(path.join(rootDir, 'public/world-110m.json'), 'utf8'));
    const countries = topojson.feature(topo, topo.objects.countries);
    const greenland = countries.features.find((f) => String(f.id) === '304');
    assert.ok(greenland);
    const trueKm2 = tissotMath.computeTrueAreaKm2(greenland);
    assert.ok(trueKm2 > 2.0e6 && trueKm2 < 2.3e6, `Expected Greenland ~2.19M km2, got ${trueKm2}`);

    const origCenter = d3Geo.geoCentroid(greenland);
    const moved = tissotMath.relocateFeatureOnSphere(greenland, origCenter, [0, 0]);

    const merc = d3Geo.geoMercator().scale(150).translate([0, 0]);
    const mercHome = d3Geo.geoPath(merc).area(greenland);
    const mercEq = d3Geo.geoPath(merc).area(moved);
    assert.ok(mercHome / mercEq > 10, `Expected >10x inflation, got ${mercHome / mercEq}`);

    const eqe = d3Geo.geoEqualEarth().scale(150).translate([0, 0]);
    const eqeHome = d3Geo.geoPath(eqe).area(greenland);
    const eqeEq = d3Geo.geoPath(eqe).area(moved);
    assert.ok(Math.abs(eqeHome - eqeEq) / eqeHome < 0.01, `Expected Equal Earth invariance: ${eqeHome} vs ${eqeEq}`);
  });

  // 7. Astronomical solar terminator & theme palettes
  test('getNightHemispherePolygon and Light/Dark Atlas palettes are valid', () => {
    const sub = tissotMath.getSolarSubpoint(new Date('2026-06-21T12:00:00Z'));
    assert.ok(sub[1] > 20 && sub[1] < 24);
    const poly = tissotMath.getNightHemispherePolygon(new Date('2026-06-21T12:00:00Z'));
    assert.equal(poly.type, 'Polygon');
    assert.ok(themeMod.getCanvasPalette('dark').stars === true);
    assert.ok(themeMod.getCanvasPalette('light').stars === false);
  });

  console.log(`\n🎉 All ${passed} unit tests passed!`);
} finally {
  await vite.close();
}
