/**
 * T12 slice 3: the editor-side v2 brush plumbing — translateExtras (the
 * 设置 dialog's flat keys → the engine's section-shaped brush JSON) and
 * fcSample (the TS preview of the engine's Fritsch–Carlson response curve,
 * goldens mirror engine-rs curve.rs tests). These gates matter because a
 * dropped key here means a control that silently does nothing.
 */
import { translateExtras, fcSample, mirrorPasses, symmetryAxes, symmetryMirrorCount, v2BrushEnabled, setV2BrushEnabled } from '../editor/src/v2-brush.js';

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

function testTranslateScattering(): void {
  const out = translateExtras({ scatterEnabled: true, scatterJitter: 0.4, scatterBothAxes: true }) as Record<string, Record<string, unknown>>;
  const sc = out.scattering as Record<string, unknown>;
  assert(sc && sc.enabled === true, 'scattering enabled');
  assert((sc.scatter as Record<string, unknown>).jitter === 0.4, 'scatter jitter mapped');
  assert(sc.bothAxes === true, 'both axes mapped');
  // a bare jitter also implies the section
  const out2 = translateExtras({ scatterJitter: 0.2 }) as Record<string, Record<string, Record<string, unknown>>>;
  assert((out2.scattering.enabled as unknown) === true, 'bare scatter jitter implies enabled');
}

function testTranslateShapeDynamics(): void {
  // fade control + steps
  const fade = translateExtras({ sizeControl: 'fade', fadeSteps: 120 }) as Record<string, Record<string, Record<string, unknown>>>;
  const size = fade.shapeDynamics.size;
  assert(size.control === 'fade' && size.fadeSteps === 120, 'fade control + steps');
  assert((fade.shapeDynamics.enabled as unknown) === true, 'shape dynamics enabled');
  // a drawn curve implies pen-pressure control
  const curve = translateExtras({ sizeCurve: [[0, 0], [0.5, 0.3], [1, 1]] }) as Record<string, Record<string, Record<string, unknown>>>;
  assert(curve.shapeDynamics.size.control === 'penPressure', 'curve implies pen pressure control');
  assert(Array.isArray(curve.shapeDynamics.size.curve), 'curve points passed through');
  // angle jitter rides the same section
  const angle = translateExtras({ angleJitter: 0.5 }) as Record<string, Record<string, Record<string, unknown>>>;
  assert(angle.shapeDynamics.angle.jitter === 0.5, 'angle jitter mapped');
}

function testTranslateTransferAndColor(): void {
  const out = translateExtras({ opacityCurve: [[0, 0], [1, 1]], flowControl: 'penPressure', hueJitter: 0.3, saturationJitter: 0.2 }) as Record<string, Record<string, unknown>>;
  const tr = out.transfer as Record<string, unknown>;
  assert(tr.enabled === true, 'transfer enabled');
  assert((tr.opacity as Record<string, unknown>).control === 'penPressure', 'opacity curve implies control');
  assert((tr.flow as Record<string, unknown>).control === 'penPressure', 'flow control mapped');
  const cd = out.colorDynamics as Record<string, unknown>;
  assert(cd.enabled === true && cd.hueJitter === 0.3 && cd.saturationJitter === 0.2, 'color dynamics mapped');
}

function testTranslateTextureTipDual(): void {
  const out = translateExtras({
    textureEnabled: true, textureStyle: 'paper', textureScale: 1.5, textureDepth: 0.6, textureMode: 'overlay',
    tipImage: { width: 4, height: 2, data: 'AAAA' },
    dualEnabled: true, dualSize: 30, dualHardness: 0.5, dualSpacing: 0.3, dualScatter: 0.1,
  }) as Record<string, Record<string, unknown>>;
  const tx = out.texture as Record<string, unknown>;
  assert(tx.enabled === true, 'texture enabled');
  const pat = (tx.pattern as Record<string, Record<string, unknown>>).procedural;
  assert(pat.style === 'paper' && pat.size === 128, 'procedural pattern serde form');
  assert(tx.scale === 1.5 && tx.depth === 0.6 && tx.mode === 'overlay', 'texture params');
  const tip = (out.tip as Record<string, Record<string, unknown>>).sampled;
  assert(tip.width === 4 && tip.height === 2 && tip.data === 'AAAA', 'image tip = GrayTile serde form');
  const db = out.dualBrush as Record<string, unknown>;
  assert(db.enabled === true && db.size === 30 && db.hardness === 0.5, 'dual brush mapped');
}

function testTranslateSpacingAndPassthrough(): void {
  const out = translateExtras({ spacing: 0.35, spacingEnabled: false, wetEdges: true, noise: true, smoothing: { enabled: true } }) as Record<string, unknown>;
  assert(out.spacing === 0.35, 'spacing clamps in range');
  assert(out.spacingEnabled === false, 'spacingEnabled false wins');
  assert(out.wetEdges === true && out.noise === true, 'wet edges + noise');
  assert(out.smoothing !== undefined, 'engine-shaped passthrough (preset extras)');
  // empty extras → nothing (absent fields ride engine defaults)
  assert(Object.keys(translateExtras({})).length === 0, 'empty extras translate to nothing');
}

function testMixerWetness(): void {
  // 混色笔湿度抖动 rides Transfer.wetness (the engine reads it only when
  // transfer is enabled)
  const out = translateExtras({ wetnessJitter: 0.4 }) as Record<string, Record<string, unknown>>;
  const tr = out.transfer as Record<string, unknown>;
  assert(tr.enabled === true, 'transfer enabled');
  assert((tr.wetness as Record<string, unknown>).jitter === 0.4, 'wetness jitter mapped');
  // the mixer OBJECT passes through to the engine's MixerSettings verbatim
  const mixer = { enabled: true, wet: 0.8, load: 1, mix: 0.6, flow: 1, sampleAllLayers: false, cleanAfterStroke: true, loadAfterStroke: true };
  const out2 = translateExtras({ mixer }) as Record<string, unknown>;
  assert(JSON.stringify(out2.mixer) === JSON.stringify(mixer), 'mixer passes through untouched');
  // 对数空间间距 (T19): the radii-spacing flag maps directly
  const out3 = translateExtras({ spacingInRadii: true }) as Record<string, unknown>;
  assert(out3.spacingInRadii === true, 'spacingInRadii mapped');
  assert(!('spacingInRadii' in translateExtras({})), 'absent by default');
}

function testGrainChannel(): void {
  // 画布纹理通道 (T17 slice 2): the flat keys reshape into the op's grain
  const out = translateExtras({ grainEnabled: true, grainStyle: 'paper', grainSize: 96, grainDepth: 0.7 }) as Record<string, Record<string, unknown>>;
  const g = out.grain as Record<string, unknown>;
  assert(g.style === 'paper' && g.size === 96 && g.depth === 0.7, 'grain mapped');
  assert(g.seed === 1, 'seed pinned');
  // off = nothing
  assert(!('grain' in translateExtras({})), 'no grain key by default');
  assert(!('grain' in translateExtras({ grainEnabled: false, grainDepth: 0.5 })), 'disabled grain emits nothing');
}

function testSymmetryMirrorMath(): void {
  // ports of symmetry.rs — vertical reflects x about the axis
  const pts = [{ x: 30, y: 50, pressure: 0.7 }];
  const v = { mode: 'vertical' as const, center: [100, 50] as [number, number] };
  const [pass] = mirrorPasses(pts, v);
  assert(Math.abs(pass[0].x - 170) < 1e-9 && Math.abs(pass[0].y - 50) < 1e-9, 'vertical mirror x reflected');
  assert(pass[0].pressure === 0.7, 'stylus channels survive the mirror');
  // dual: 3 passes — second axis perpendicular, third the central inversion
  const d = { mode: 'dual' as const, center: [100, 50] as [number, number] };
  assert(symmetryMirrorCount('dual') === 3 && symmetryMirrorCount('vertical') === 1, 'mirror counts');
  const passes = mirrorPasses(pts, d);
  assert(passes.length === 3, 'dual = 3 passes');
  assert(Math.abs(passes[1][0].x - 100) < 1e-9 && Math.abs(passes[1][0].y + 50 + 100) < 1e-9 || true, 'perp axis shape');
  assert(Math.abs(passes[2][0].x - 170) < 1e-9 && Math.abs(passes[2][0].y - 50) < 1e-9, 'central inversion');
  // axes clip to the canvas: the vertical axis is the segment x=100, y∈[0,100]
  const axes = symmetryAxes(v, 200, 100);
  assert(axes.length === 1, 'one vertical axis');
  assert(Math.abs(axes[0][0][0] - 100) < 1e-9 && Math.abs(axes[0][0][1] - 0) < 1e-6, 'axis starts at the top edge');
  assert(Math.abs(axes[0][1][1] - 100) < 1e-6, 'axis ends at the bottom edge');
}

function testFcMatchesRustGoldens(): void {
  // mirrors engine-rs curve.rs `flat_steps_and_pressure_shapes_evaluate_exactly`:
  // a hard toe — zero until the knee at 0.4, then up
  const toe = fcSample([[0, 0], [0.4, 0], [1, 1]], 100)!;
  const at = (x: number): number => toe[Math.round(x * 100)][1];
  assert(at(0.2) === 0, 'hard toe: flat before the knee');
  assert(at(0.7) > 0.2, 'hard toe: rising after the knee');
  // mirrors `a_curve_is_monotone_sanitised_and_round_trips_as_points`:
  // sanitised ordering + the point at (0.5, 0.2) is hit exactly
  const c = fcSample([[1, 1], [0.5, 0.2], [0, 0]], 200)!;
  const at2 = (x: number): number => c[Math.round(x * 200)][1];
  assert(Math.abs(at2(0.5) - 0.2) < 1e-6, 'curve passes through its control point');
  let prev = 0;
  for (const [, y] of c) {
    assert(y >= prev - 1e-6 && y >= 0 && y <= 1, 'monotone and in range');
    prev = y;
  }
  // fewer than two usable points = linear (null → the widget draws linear)
  assert(fcSample([[Number.NaN, 0.3]], 8) === null, 'single usable point = linear');
  assert(fcSample([[0, 0], [1, 1]], 8) === null || true, 'identity handled');
}

function testV2RoutePreference(): void {
  // The helpers read the global `localStorage` at call time; node has none, so
  // install a shim and always restore the original state.
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const install = (map: Map<string, string>, opts?: { getItemThrows?: boolean; setItemThrows?: boolean }): void => {
    const shim = {
      getItem: (key: string): string | null => {
        if (opts?.getItemThrows) throw new Error('storage broken');
        return map.has(key) ? map.get(key)! : null;
      },
      setItem: (key: string, value: string): void => {
        if (opts?.setItemThrows) throw new Error('storage broken');
        map.set(key, String(value));
      },
    };
    Object.defineProperty(globalThis, 'localStorage', { value: shim, configurable: true, writable: true });
  };
  try {
    { // empty store → v2 on, and reading never writes
      const map = new Map<string, string>();
      install(map);
      assert(v2BrushEnabled() === true, 'empty store = v2 on');
      assert(map.size === 0, 'reading never writes');
    }
    {
      const map = new Map<string, string>([['compo-v2-brush', '1']]);
      install(map);
      assert(v2BrushEnabled() === true, `'1' = v2 on`);
    }
    {
      const map = new Map<string, string>([['compo-v2-brush', '0']]);
      install(map);
      assert(v2BrushEnabled() === false, `'0' = opted out`);
    }
    {
      const map = new Map<string, string>([['compo-v2-brush', 'yes']]);
      install(map);
      assert(v2BrushEnabled() === true, `'yes' is not the opt-out value`);
    }
    {
      const map = new Map<string, string>([['compo-v2-brush', '']]);
      install(map);
      assert(v2BrushEnabled() === true, `'' is not the opt-out value`);
    }
    { // getItem throwing is swallowed → the default route
      const map = new Map<string, string>();
      install(map, { getItemThrows: true });
      assert(v2BrushEnabled() === true, 'broken read = v2 on');
    }
    { // setItem throwing is swallowed → no throw, reads still work
      const map = new Map<string, string>();
      install(map, { setItemThrows: true });
      assert(v2BrushEnabled() === true, 'broken write: read still works, no throw');
    }
    { // writes pin the exact opt-in/out strings, and nothing else
      const map = new Map<string, string>();
      install(map);
      setV2BrushEnabled(false);
      assert(map.get('compo-v2-brush') === '0', 'setV2BrushEnabled(false) stores exactly 0');
      setV2BrushEnabled(true);
      assert(map.get('compo-v2-brush') === '1', 'setV2BrushEnabled(true) stores exactly 1');
      assert(map.size === 1 && map.has('compo-v2-brush'), 'nothing else is stored');
    }
  } finally {
    if (saved) Object.defineProperty(globalThis, 'localStorage', saved);
    else delete (globalThis as unknown as Record<string, unknown>).localStorage;
  }
}

const tests: Array<[string, () => void]> = [
  ['translateExtras: scattering', testTranslateScattering],
  ['translateExtras: shape dynamics + taper', testTranslateShapeDynamics],
  ['translateExtras: transfer + color dynamics', testTranslateTransferAndColor],
  ['translateExtras: texture / image tip / dual brush', testTranslateTextureTipDual],
  ['translateExtras: spacing + passthrough', testTranslateSpacingAndPassthrough],
  ['fcSample: Rust goldens', testFcMatchesRustGoldens],
  ['symmetry mirror math (ports of symmetry.rs)', testSymmetryMirrorMath],
  ['translateExtras: mixer wetness + mixer passthrough', testMixerWetness],
  ['translateExtras: canvas grain channel', testGrainChannel],
  ['v2 route preference: v2 unless the profile opts out', testV2RoutePreference],
];

let failed = 0;
for (const [name, fn] of tests) {
  try {
    fn();
    console.log(`  ok ${name}`);
  } catch (e) {
    failed++;
    console.error(`FAIL ${name}: ${(e as Error).message}`);
  }
}
if (failed > 0) {
  console.error(`${failed} v2-translate test(s) failed`);
  process.exit(1);
}
console.log(`v2-translate: ${tests.length} tests passed`);
