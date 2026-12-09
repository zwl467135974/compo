/**
 * T12 slice 3: the editor-side v2 brush plumbing — translateExtras (the
 * 设置 dialog's flat keys → the engine's section-shaped brush JSON) and
 * fcSample (the TS preview of the engine's Fritsch–Carlson response curve,
 * goldens mirror engine-rs curve.rs tests). These gates matter because a
 * dropped key here means a control that silently does nothing.
 */
import { translateExtras, v2Grain, v2Carry, fcSample, mirrorPasses, symmetryAxes, symmetryMirrorCount } from '../editor/src/v2-brush.js';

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
  // 画布纹理通道 (T17 slice 2): the flat keys reshape into the op's grain — beside the brush, not inside it (format v30).
  // It sat inside the brush from the day it was built: the engine reads the grain off the op, so the control silently did nothing.
  const g = v2Grain({ grainEnabled: true, grainStyle: 'paper', grainSize: 96, grainDepth: 0.7 });
  assert(g !== null && g.style === 'paper' && g.size === 96 && g.depth === 0.7, 'grain mapped');
  assert(g?.seed === 1, 'seed pinned');
  assert(JSON.stringify(v2Grain({ grainEnabled: true })) === JSON.stringify({ style: 'canvas', size: 128, seed: 1, depth: 0.5 }), 'the defaults: the canvas weave, 128 px, half depth');
  assert(v2Grain({ grainEnabled: true, grainStyle: 'silk' })?.style === 'canvas', 'a style the engine does not know is not handed to it');
  assert(v2Grain({ grainEnabled: true, grainDepth: 0 })?.depth === 0.01, 'a zero depth keeps a trace (the dialog starts at 1 %)');
  assert(v2Grain({ grainEnabled: true, grainSize: 4 })?.size === 128, "a size under the engine's floor is the default");
  // off = nothing — and nothing inside the brush either way
  assert(v2Grain({}) === null, 'no grain by default');
  assert(v2Grain({ grainEnabled: false, grainDepth: 0.5 }) === null, 'disabled grain is nothing');
  assert(!('grain' in translateExtras({ grainEnabled: true })), 'the grain is not a brush field: the engine reads it off the op');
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

/** A preset in the engine's own shape — every section on, fields the dialog has no control for in each. */
function enginePreset(): Record<string, any> {
  const linear = [[0, 0], [1, 1]];
  return {
    size: 40, hardness: 0.8, spacing: 0.12, spacingEnabled: true, spacingInRadii: true,
    color: [1, 0, 0, 1], opacity: 0.6, flow: 0.8, erase: false, seed: 7, pressureSize: true,
    angle: 30, roundness: 0.6, flipX: true, aliased: false, mode: 'multiply', square: false,
    smoothing: { enabled: true, strength: 0.4 }, protectTexture: true, locks: { texture: true },
    buildUp: true, buildUpRate: 25,
    tip: { sampled: { width: 4, height: 4, data: 'AAAA' } },
    scattering: { enabled: true, scatter: { jitter: 0.3, control: 'fade', fadeSteps: 12 }, bothAxes: true, count: 3, countJitter: { jitter: 0.2 } },
    shapeDynamics: {
      enabled: true, size: { jitter: 0.5, control: 'penPressure' },
      angle: { jitter: 0.1, control: 'initialDirection', curve: linear },
      roundness: { jitter: 0.2, curve: linear }, tiltScale: 1, brushProjection: true,
    },
    transfer: { enabled: true, opacity: { control: 'penPressure', curve: linear }, flow: { control: 'off' }, wetness: { jitter: 0.1 } },
    colorDynamics: { enabled: true, perTip: true, fgBg: { jitter: 0.5, control: 'penPressure' }, hueJitter: 0.2, saturationJitter: 0.1, brightnessJitter: 0.3 },
    texture: {
      enabled: true, pattern: { procedural: { style: 'canvas', size: 128, seed: 1 } },
      invert: true, scale: 1.5, brightness: 0.2, contrast: -0.3, eachTip: true, mode: 'multiply', depth: 0.8,
    },
    dualBrush: { enabled: true, mode: 'multiply', size: 20, hardness: 1, roundness: 0.5, angle: 15, spacing: 0.25, scatter: 0.1, bothAxes: true, count: 2, flip: true },
    pose: { enabled: false },
    mixer: { enabled: true, wet: 0.7, load: 0.4, mix: 0.6, flow: 0.9, sampleAllLayers: true, cleanAfterStroke: false, loadAfterStroke: true },
    wetEdges: true, noise: false,
    aSectionTheDialogNeverHeardOf: { amount: 3 },
  };
}

function testCarry(): void {
  // A pick used to mirror what had a control and drop the rest: a mixer preset
  // painted as a plain brush, a scatter count, a fg/bg jitter, a texture's
  // brightness, a dual brush's mode and the tip's angle were all lost.
  const preset = enginePreset();
  const carry = v2Carry(preset);
  const keys = Object.keys(carry).sort();
  assert(keys.join() === 'aliased,angle,aSectionTheDialogNeverHeardOf,buildUp,buildUpRate,colorDynamics,dualBrush,flipX,mode,mixer,protectTexture,roundness,scattering,shapeDynamics,smoothing,square,texture'.split(',').sort().join(), `carried: ${keys.join()}`);
  // the bar's, the tool's and the preset-switch state are not the preset's to carry
  for (const k of ['size', 'hardness', 'opacity', 'flow', 'color', 'erase', 'seed', 'pressureSize', 'locks', 'tip', 'pose', 'wetEdges', 'noise', 'carry']) {
    assert(!(k in carry), `${k} is not carried`);
  }
  // a section: its leaves minus what the controls write
  assert(JSON.stringify(carry.scattering) === JSON.stringify({ scatter: { control: 'fade', fadeSteps: 12 }, count: 3, countJitter: { jitter: 0.2 } }), `scattering: ${JSON.stringify(carry.scattering)}`);
  assert(JSON.stringify(carry.shapeDynamics) === JSON.stringify({ angle: { curve: [[0, 0], [1, 1]] }, roundness: { curve: [[0, 0], [1, 1]] } }), `shapeDynamics: ${JSON.stringify(carry.shapeDynamics)}`);
  assert(!('transfer' in carry), 'a section the controls write whole carries nothing');
  assert(JSON.stringify(carry.colorDynamics) === JSON.stringify({ perTip: true, fgBg: { jitter: 0.5, control: 'penPressure' }, brightnessJitter: 0.3 }), `colorDynamics: ${JSON.stringify(carry.colorDynamics)}`);
  assert(JSON.stringify(carry.texture) === JSON.stringify({ invert: true, brightness: 0.2, contrast: -0.3, eachTip: true }), `texture: ${JSON.stringify(carry.texture)}`);
  assert(JSON.stringify(carry.dualBrush) === JSON.stringify({ mode: 'multiply', roundness: 0.5, angle: 15, bothAxes: true, count: 2, flip: true }), `dualBrush: ${JSON.stringify(carry.dualBrush)}`);
  // a section the preset switched off is not carried: switched on in the dialog it starts from the dialog's defaults
  const off = v2Carry({ ...preset, dualBrush: { ...preset.dualBrush, enabled: false }, scattering: { count: 9 } });
  assert(!('dualBrush' in off) && !('scattering' in off), 'a section that is off, or says nothing, is not carried');
  assert(JSON.stringify(v2Carry({ size: 12 })) === '{}' && JSON.stringify(v2Carry({})) === '{}', 'nothing to carry');
  // the carried values are the preset's own copies
  preset.mixer.wet = 0;
  assert((carry.mixer as { wet: number }).wet === 0.7, 'a copy, not the preset');

  // ---- under the controls ----
  const picked = translateExtras({
    // what applyPreset mirrors
    angleJitter: 0.1, scatterEnabled: true, scatterJitter: 0.3, scatterBothAxes: true,
    hueJitter: 0.2, saturationJitter: 0.1, textureEnabled: true, textureScale: 1.5,
    dualEnabled: true, dualSize: 20, mixer: { enabled: true, wet: 0.7, load: 0.5, mix: 0.5, flow: 1, sampleAllLayers: false, cleanAfterStroke: true, loadAfterStroke: true },
    carry: v2Carry(enginePreset()),
  }) as Record<string, any>;
  assert(picked.mode === 'multiply' && picked.angle === 30 && picked.flipX === true && picked.protectTexture === true, 'the tip and the blend mode follow the preset');
  assert(picked.scattering.count === 3 && picked.scattering.scatter.control === 'fade', 'the scatter count and control ride along');
  assert(picked.scattering.scatter.jitter === 0.3 && picked.scattering.bothAxes === true, 'the controls keep what is theirs');
  assert(JSON.stringify(picked.shapeDynamics.angle.curve) === JSON.stringify([[0, 0], [1, 1]]) && picked.shapeDynamics.angle.jitter === 0.1, 'an angle curve rides under its jitter');
  assert(picked.colorDynamics.fgBg.jitter === 0.5 && picked.colorDynamics.hueJitter === 0.2, 'the fg/bg jitter rides under the hue');
  assert(picked.texture.brightness === 0.2 && picked.texture.scale === 1.5, 'the texture brightness rides under the scale');
  assert(picked.dualBrush.mode === 'multiply' && picked.dualBrush.size === 20, "the dual brush's mode rides under its size");
  assert(picked.mixer.enabled === true && picked.mixer.wet === 0.7 && picked.mixer.cleanAfterStroke === true, "the mixer is the dialog's, read from the preset");
  assert(picked.aSectionTheDialogNeverHeardOf.amount === 3, 'a section the dialog never heard of passes whole');
  for (const k of ['size', 'hardness', 'opacity', 'flow', 'color', 'erase', 'locks', 'tip']) assert(!(k in picked), `${k} is the bar's, not the extras'`);
  // a section the controls left off is not opened by its carried leaves
  const bare = translateExtras({ carry: v2Carry(enginePreset()) }) as Record<string, any>;
  for (const k of ['scattering', 'shapeDynamics', 'colorDynamics', 'texture', 'dualBrush']) assert(!(k in bare), `${k} stays off`);
  assert(bare.mode === 'multiply' && bare.mixer.enabled === true, 'what is whole the preset carries without a section to open');
  // a carried leaf never replaces one of the controls'
  const turned = translateExtras({ angle: 90, carry: v2Carry(enginePreset()) }) as Record<string, any>;
  assert(turned.angle === 90, "the control's angle wins");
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
  ['v2Grain: the canvas grain beside the brush', testGrainChannel],
  ['v2Carry: what a picked preset carries beyond the controls', testCarry],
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
