/**
 * Project loading and validation.
 * Mirrors Compositor's safety stance: invalid data is rejected BEFORE render,
 * with every issue collected in one pass (agents fix faster with full lists).
 */
import { closeSync, existsSync, openSync, readFileSync, readSync, statSync } from 'node:fs';
import { totalmem } from 'node:os';
import { isAbsolute, resolve } from 'node:path';
import {
  ANIM_DELAY_MS, BLEND_MODES, FORMAT_ID, FORMAT_VERSION, LIMITS,
  type Adjustment, type Manifest,
} from './types.js';
import { handStrokeProblem } from './paint/hand-strokes.js';
import { inStrokeListProblem, recordContextProblem } from './paint/stroke-context.js';

/** The document surface budget, scaled by the machine's RAM: the working
 *  set is ~20 bytes/pixel (layer tiles + composite + mips), and we allow
 *  half of installed memory for it — floor 200 MP, ceiling 800 MP (the
 *  reference's class). */
export function canvasPixelBudget(): number {
  const BASE = LIMITS.canvasPixels; // 200 MP floor
  try {
    const byRam = Math.floor((totalmem() * 0.5) / 20);
    return Math.max(BASE, Math.min(800_000_000, byRam));
  } catch {
    return BASE;
  }
}

export class CompoValidationError extends Error {
  constructor(public readonly issues: string[]) {
    super(`Invalid compo project:\n  - ${issues.join('\n  - ')}`);
  }
}

export interface LoadedProject {
  /** Absolute path of the project directory (the `*.compo` folder). */
  root: string;
  manifest: Manifest;
}

const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.svg']); // svg decodes via Skia on both targets

function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

/** Path must be relative, use forward or back slashes, and stay inside the project. */
function checkSafeFile(root: string, rel: unknown, label: string, issues: string[]): boolean {
  if (typeof rel !== 'string' || rel.length === 0) {
    issues.push(`${label}: must be a non-empty relative path string`);
    return false;
  }
  if (isAbsolute(rel)) {
    issues.push(`${label}: absolute paths are not allowed (${rel})`);
    return false;
  }
  const segments = rel.split(/[\\/]/);
  if (segments.includes('..')) {
    issues.push(`${label}: path must stay inside the project (${rel})`);
    return false;
  }
  const abs = resolve(root, rel);
  if (!existsSync(abs) || !statSync(abs).isFile()) {
    issues.push(`${label}: file not found (${rel})`);
    return false;
  }
  return true;
}

export function validateAdjustment(adj: unknown, label: string, issues: string[]): void {
  if (typeof adj !== 'object' || adj === null) {
    issues.push(`${label}: adjustment must be an object`);
    return;
  }
  const a = adj as Record<string, unknown>;
  switch (a.type) {
    case 'exposure':
      if (!isFiniteNumber(a.exposure) || Math.abs(a.exposure as number) > 10)
        issues.push(`${label}: exposure.exposure must be a finite number in [-10, 10]`);
      if (a.offset !== undefined && (!isFiniteNumber(a.offset) || Math.abs(a.offset as number) > 0.5))
        issues.push(`${label}: exposure.offset must be in [-0.5, 0.5]`);
      if (a.gamma !== undefined && (!isFiniteNumber(a.gamma) || (a.gamma as number) < 0.1 || (a.gamma as number) > 9.99))
        issues.push(`${label}: exposure.gamma must be in [0.1, 9.99]`);
      break;
    case 'levels': {
      const { inBlack, inWhite, gamma, outBlack, outWhite } = a;
      const nums = [inBlack, inWhite, gamma, outBlack, outWhite];
      if (!nums.every(isFiniteNumber)) {
        issues.push(`${label}: levels fields must all be finite numbers`);
        break;
      }
      const [ib, iw, g, ob, ow] = nums as number[];
      if (ib < 0 || ib > 254 || iw < 1 || iw > 255 || ib >= iw)
        issues.push(`${label}: levels.inBlack (0..254) must be < levels.inWhite (1..255)`);
      if (g < 0.01 || g > 10) issues.push(`${label}: levels.gamma must be in [0.01, 10]`);
      if (ob < 0 || ob > 255 || ow < 0 || ow > 255 || ob > ow)
        issues.push(`${label}: levels.outBlack must be <= levels.outWhite, both in [0, 255]`);
      break;
    }
    case 'curves': {
      if (!Array.isArray(a.points) || a.points.length < 2 || a.points.length > LIMITS.maxCurvePoints) {
        issues.push(`${label}: curves.points must contain 2..${LIMITS.maxCurvePoints} points`);
        break;
      }
      for (const p of a.points) {
        const pt = p as Record<string, unknown>;
        if (!isFiniteNumber(pt.x) || !isFiniteNumber(pt.y) || pt.x < 0 || pt.x > 255 || pt.y < 0 || pt.y > 255) {
          issues.push(`${label}: curves points must have x/y in [0, 255]`);
          break;
        }
      }
      break;
    }
    case 'hue-saturation': {
      const { hue, saturation, lightness } = a;
      if (!isFiniteNumber(hue) || Math.abs(hue as number) > 180)
        issues.push(`${label}: hue-saturation.hue must be in [-180, 180]`);
      if (!isFiniteNumber(saturation) || Math.abs(saturation as number) > 100)
        issues.push(`${label}: hue-saturation.saturation must be in [-100, 100]`);
      if (!isFiniteNumber(lightness) || Math.abs(lightness as number) > 100)
        issues.push(`${label}: hue-saturation.lightness must be in [-100, 100]`);
      if (a.colorize !== undefined && typeof a.colorize !== 'boolean')
        issues.push(`${label}: hue-saturation.colorize must be boolean`);
      break;
    }
    case 'invert':
      break;
    case 'gradient-map': {
      const stops = a.stops as Array<Record<string, unknown>> | undefined;
      if (!Array.isArray(stops) || stops.length < 1 || stops.length > 32) {
        issues.push(`${label}: gradient-map.stops must contain 1..32 entries`);
        break;
      }
      let prev = -1;
      for (const s of stops) {
        const pos = s.pos as unknown;
        const color = s.color as unknown;
        if (!isFiniteNumber(pos) || pos < 0 || pos > 1) issues.push(`${label}: gradient-map stop pos must be in [0, 1]`);
        else if (pos < prev) issues.push(`${label}: gradient-map stops must ascend by pos`);
        else prev = pos;
        if (!Array.isArray(color) || color.length !== 3 || !color.every((c) => isFiniteNumber(c) && c >= 0 && c <= 255)) {
          issues.push(`${label}: gradient-map stop color must be [r,g,b] in 0..255`);
        }
      }
      if (a.reversed !== undefined && typeof a.reversed !== 'boolean') issues.push(`${label}: gradient-map.reversed must be boolean`);
      break;
    }
    case 'black-white': {
      for (const k of ['red', 'green', 'blue'] as const) {
        if (!isFiniteNumber(a[k]) || (a[k] as number) < 0 || (a[k] as number) > 2) {
          issues.push(`${label}: black-white.${k} must be in [0, 2]`);
        }
      }
      for (const k of ['reds', 'yellows', 'greens', 'cyans', 'blues', 'magentas'] as const) {
        if (a[k] !== undefined && (!isFiniteNumber(a[k]) || (a[k] as number) < -200 || (a[k] as number) > 300)) {
          issues.push(`${label}: black-white.${k} must be in [-200, 300]`);
        }
      }
      if (a.tintColor !== undefined) {
        const t = a.tintColor;
        if (!Array.isArray(t) || t.length !== 3 || !t.every((v) => isFiniteNumber(v) && v >= 0 && v <= 255)) { issues.push(`${label}: black-white.tintColor must be [r, g, b] in [0, 255]`); }
      }
      break;
    }
    case 'color-balance': {
      for (const k of ['shadow', 'mid', 'highlight'] as const) {
        const band = a[k] as unknown;
        if (!Array.isArray(band) || band.length !== 3 || !band.every((v) => isFiniteNumber(v) && Math.abs(v as number) <= 100)) {
          issues.push(`${label}: color-balance.${k} must be [c-r, m-g, y-b] each in [-100, 100]`);
        }
      }
      if (a.preserveLuminosity !== undefined && typeof a.preserveLuminosity !== 'boolean') {
        issues.push(`${label}: color-balance.preserveLuminosity must be boolean`);
      }
      break;
    }
    case 'gaussian-blur': {
      if (!isFiniteNumber(a.radius) || (a.radius as number) < 0.1 || (a.radius as number) > 250) {
        issues.push(`${label}: gaussian-blur.radius must be in [0.1, 250]`);
      }
      break;
    }
    case 'progressive-blur': {
      for (const k of ['from', 'to'] as const) {
        if (!isFiniteNumber(a[k]) || (a[k] as number) < 0 || (a[k] as number) > 250) {
          issues.push(`${label}: progressive-blur.${k} must be in [0, 250]`);
        }
      }
      for (const k of ['startX', 'startY', 'endX', 'endY'] as const) {
        if (a[k] !== undefined && !isFiniteNumber(a[k])) issues.push(`${label}: progressive-blur.${k} must be a finite number (document px)`);
      }
      for (const k of ['radial', 'inverted'] as const) {
        if (a[k] !== undefined && typeof a[k] !== 'boolean') issues.push(`${label}: progressive-blur.${k} must be boolean`);
      }
      break;
    }
    case 'camera-raw': {
      const pct = (v: unknown, what: string): void => {
        if (v !== undefined && (!isFiniteNumber(v) || Math.abs(v as number) > 100)) {
          issues.push(`${label}: camera-raw.${what} must be in [-100, 100]`);
        }
      };
      if (a.exposure !== undefined && (!isFiniteNumber(a.exposure) || Math.abs(a.exposure as number) > 5)) {
        issues.push(`${label}: camera-raw.exposure must be in [-5, 5]`);
      }
      for (const k of ['contrast', 'highlights', 'shadows', 'whites', 'blacks', 'temperature', 'tint', 'saturation', 'vibrance'] as const) {
        pct(a[k], k);
      }
      const cal = a.calibration as Record<string, unknown> | undefined;
      if (cal !== undefined) {
        for (const k of ['redHue', 'redSaturation', 'greenHue', 'greenSaturation', 'blueHue', 'blueSaturation'] as const) {
          pct(cal[k], `calibration.${k}`);
        }
      }
      const mixer = a.mixer as Record<string, unknown> | undefined;
      if (mixer !== undefined) {
        for (const k of ['hue', 'saturation', 'luminance'] as const) {
          const list = mixer[k];
          if (list === undefined) continue;
          if (!Array.isArray(list) || list.length !== 8 || !list.every((v) => isFiniteNumber(v) && Math.abs(v as number) <= 100)) {
            issues.push(`${label}: camera-raw.mixer.${k} must be 8 numbers in [-100, 100]`);
          }
        }
      }
      const param = a.parametric as Record<string, unknown> | undefined;
      if (param !== undefined) {
        for (const k of ['shadows', 'darks', 'lights', 'highlights'] as const) {
          pct(param[k], `parametric.${k}`);
        }
      }
      const grading = a.grading as Record<string, unknown> | undefined;
      if (grading !== undefined) {
        for (const k of ['shadows', 'midtones', 'highlights', 'global'] as const) {
          const wheel = grading[k] as Record<string, unknown> | undefined;
          if (wheel === undefined) continue;
          if (wheel.hue !== undefined && (!isFiniteNumber(wheel.hue) || (wheel.hue as number) < 0 || (wheel.hue as number) > 360)) {
            issues.push(`${label}: camera-raw.grading.${k}.hue must be in [0, 360]`);
          }
          if (wheel.saturation !== undefined && (!isFiniteNumber(wheel.saturation) || (wheel.saturation as number) < 0 || (wheel.saturation as number) > 100)) {
            issues.push(`${label}: camera-raw.grading.${k}.saturation must be in [0, 100]`);
          }
          pct(wheel.luminance, `grading.${k}.luminance`);
        }
        if (grading.blending !== undefined && (!isFiniteNumber(grading.blending) || (grading.blending as number) < 0 || (grading.blending as number) > 100)) {
          issues.push(`${label}: camera-raw.grading.blending must be in [0, 100]`);
        }
        pct(grading.balance, 'grading.balance');
      }
      break;
    }
    case 'motion-blur': {
      if (!isFiniteNumber(a.angle) || Math.abs(a.angle as number) > 90) issues.push(`${label}: motion-blur.angle must be in [-90, 90]`);
      if (!isFiniteNumber(a.distance) || (a.distance as number) < 1 || (a.distance as number) > 2000) {
        issues.push(`${label}: motion-blur.distance must be in [1, 2000]`);
      }
      break;
    }
    case 'vignette': {
      for (const k of ['amount', 'feather'] as const) {
        if (!isFiniteNumber(a[k]) || (a[k] as number) < 0 || (a[k] as number) > 1) {
          issues.push(`${label}: vignette.${k} must be in [0, 1]`);
        }
      }
      break;
    }
    case 'bloom': {
      if (!isFiniteNumber(a.size) || (a.size as number) < 1 || (a.size as number) > 100) issues.push(`${label}: bloom.size must be in [1, 100]`);
      if (!isFiniteNumber(a.threshold) || (a.threshold as number) < 0 || (a.threshold as number) > 255) issues.push(`${label}: bloom.threshold must be in [0, 255]`);
      if (!isFiniteNumber(a.intensity) || (a.intensity as number) < 0 || (a.intensity as number) > 1) issues.push(`${label}: bloom.intensity must be in [0, 1]`);
      break;
    }
    case 'dither': {
      if (!['bayer2', 'bayer4', 'bayer8'].includes(String(a.matrix))) issues.push(`${label}: dither.matrix must be bayer2|bayer4|bayer8`);
      if (!isFiniteNumber(a.strength) || (a.strength as number) < 0 || (a.strength as number) > 1) issues.push(`${label}: dither.strength must be in [0, 1]`);
      break;
    }
    case 'scanlines': {
      if (!Number.isInteger(a.spacing) || (a.spacing as number) < 1 || (a.spacing as number) > 16) issues.push(`${label}: scanlines.spacing must be an integer in [1, 16]`);
      if (!Number.isInteger(a.thickness) || (a.thickness as number) < 1 || (a.thickness as number) > 16) issues.push(`${label}: scanlines.thickness must be an integer in [1, 16]`);
      if (!isFiniteNumber(a.opacity) || (a.opacity as number) < 0 || (a.opacity as number) > 1) issues.push(`${label}: scanlines.opacity must be in [0, 1]`);
      break;
    }
    case 'tonal-contrast': {
      for (const k of ['highlight', 'mid', 'shadow'] as const) {
        if (!isFiniteNumber(a[k]) || Math.abs(a[k] as number) > 100) issues.push(`${label}: tonal-contrast.${k} must be in [-100, 100]`);
      }
      break;
    }
    case 'rgb-split': {
      if (!isFiniteNumber(a.amount) || (a.amount as number) < 0 || (a.amount as number) > 200) issues.push(`${label}: rgb-split.amount must be in [0, 200]`);
      if (a.radial !== undefined && typeof a.radial !== 'boolean') issues.push(`${label}: rgb-split.radial must be a boolean`);
      if (!isFiniteNumber(a.blur) || (a.blur as number) < 0 || (a.blur as number) > 100) issues.push(`${label}: rgb-split.blur must be in [0, 100]`);
      break;
    }
    case 'lens-effects': {
      const EFFECTS = ['anamorphic', 'starburst', 'mist', 'prism', 'bokeh', 'volumetric'];
      const SHAPES = ['round', 'hexagon', 'oval', 'cats-eye'];
      if (!EFFECTS.includes(a.effect as string)) issues.push(`${label}: lens-effects.effect must be one of ${EFFECTS.join('/')}`);
      const range = (k: string, lo: number, hi: number): void => {
        if (!isFiniteNumber(a[k]) || (a[k] as number) < lo || (a[k] as number) > hi) issues.push(`${label}: lens-effects.${k} must be in [${lo}, ${hi}]`);
      };
      range('threshold', 50, 100);
      range('flareAmount', 0, 100);
      range('flareLength', 1, 100);
      range('flareBlue', 0, 100);
      range('starAmount', 0, 100);
      range('starLength', 2, 40);
      if (![4, 6, 8, 12, 14].includes(a.starPoints as number)) issues.push(`${label}: lens-effects.starPoints must be 4/6/8/12/14`);
      range('starAngle', -180, 180);
      range('mistStrength', 0, 100);
      range('mistSize', 0, 100);
      range('prismAmount', 0, 100);
      if (!Number.isInteger(a.prismCopies) || (a.prismCopies as number) < 1 || (a.prismCopies as number) > 8) issues.push(`${label}: lens-effects.prismCopies must be an integer in [1, 8]`);
      range('prismOffset', 0, 50);
      range('prismAngle', -180, 180);
      if (a.prismBothWays !== undefined && typeof a.prismBothWays !== 'boolean') issues.push(`${label}: lens-effects.prismBothWays must be a boolean`);
      range('prismBlur', 0, 100);
      range('prismFringe', 0, 100);
      range('bokehRadius', 0.5, 6);
      range('bokehBrightness', 0, 100);
      range('bokehRing', 0, 100);
      if (!SHAPES.includes(a.bokehShape as string)) issues.push(`${label}: lens-effects.bokehShape must be one of ${SHAPES.join('/')}`);
      // additive-optional: absent fields ride the kernel's normalized() defaults
      if (a.volumetricAmount !== undefined) range('volumetricAmount', 0, 100);
      if (a.volumetricDecay !== undefined) range('volumetricDecay', 0, 100);
      if (a.volumetricLength !== undefined) range('volumetricLength', 1, 100);
      for (const k of ['volumetricX', 'volumetricY'] as const) {
        const v = a[k];
        if (v !== undefined && (!isFiniteNumber(v) || (v as number) < -1 || (v as number) > 1)) issues.push(`${label}: lens-effects.${k} must be -1 (auto) or in [0, 1]`);
      }
      break;
    }
    case 'sharpen': {
      if (!isFiniteNumber(a.amount) || (a.amount as number) < 0 || (a.amount as number) > 100) {
        issues.push(`${label}: sharpen.amount must be in [0, 100]`);
      }
      if (!isFiniteNumber(a.radius) || (a.radius as number) < 1 || (a.radius as number) > 10) {
        issues.push(`${label}: sharpen.radius must be in [1, 10]`);
      }
      break;
    }
    case 'denoise': {
      if (!isFiniteNumber(a.strength) || (a.strength as number) < 0 || (a.strength as number) > 100) {
        issues.push(`${label}: denoise.strength must be in [0, 100]`);
      }
      break;
    }
    case 'denoise-nlm': {
      if (!isFiniteNumber(a.strength) || (a.strength as number) < 0 || (a.strength as number) > 100) {
        issues.push(`${label}: denoise-nlm.strength must be in [0, 100]`);
      }
      for (const k of ['preserveDetails', 'colorNoise'] as const) {
        const v = a[k];
        if (v !== undefined && (!isFiniteNumber(v) || (v as number) < 0 || (v as number) > 100)) {
          issues.push(`${label}: denoise-nlm.${k} must be in [0, 100]`);
        }
      }
      break;
    }
    case 'field-blur': {
      const pins = a.pins;
      if (!Array.isArray(pins) || pins.length === 0 || pins.length > 32) {
        issues.push(`${label}: field-blur.pins must hold 1..32 pins`);
        break;
      }
      pins.forEach((pin: unknown, i: number) => {
        const p = pin as Record<string, unknown>;
        if (!isFiniteNumber(p.x) || !isFiniteNumber(p.y)) issues.push(`${label}: field-blur.pins[${i}] needs numeric x/y`);
        if (!isFiniteNumber(p.blur) || (p.blur as number) < 0 || (p.blur as number) > 250) issues.push(`${label}: field-blur.pins[${i}].blur must be in [0, 250]`);
      });
      checkBokeh(a.bokeh, label, issues);
      break;
    }
        case 'wave': {
      const a = adj as { generators?: unknown; wavelength?: unknown; amplitude?: unknown; shape?: unknown; undefinedAreas?: unknown; seed?: unknown };
      if (a.generators !== undefined && (!Number.isInteger(a.generators) || (a.generators as number) < 1 || (a.generators as number) > 64))
        issues.push(`${label}: wave.generators must be an integer in [1, 64]`);
      for (const [key, lo, hi] of [['wavelength', 1, 999], ['amplitude', 0, 999]] as const) {
        const pair = a[key];
        if (!Array.isArray(pair) || pair.length !== 2 || !pair.every((v) => isFiniteNumber(v) && (v as number) >= lo && (v as number) <= hi))
          issues.push(`${label}: wave.${key} must be [min, max] numbers in [${lo}, ${hi}] (min <= max not required — max(min−max, 0) clamps the ramp)`);
      }
      if (a.shape !== undefined && a.shape !== 'sine' && a.shape !== 'triangle' && a.shape !== 'square')
        issues.push(`${label}: wave.shape must be sine | triangle | square`);
      if (a.undefinedAreas !== undefined && a.undefinedAreas !== 'clamp' && a.undefinedAreas !== 'wrap' && a.undefinedAreas !== 'transparent')
        issues.push(`${label}: wave.undefinedAreas must be clamp | wrap | transparent`);
      if (a.seed !== undefined && (!Number.isInteger(a.seed) || (a.seed as number) < 0))
        issues.push(`${label}: wave.seed must be a non-negative integer`);
      break;
    }
case 'field-blur': {
      const pins = a.pins;
      if (!Array.isArray(pins) || pins.length === 0 || pins.length > 32) {
        issues.push(`${label}: field-blur.pins must hold 1..32 pins`);
        break;
      }
      pins.forEach((pin: unknown, i: number) => {
        const p = pin as Record<string, unknown>;
        if (!isFiniteNumber(p.x) || !isFiniteNumber(p.y)) issues.push(`${label}: field-blur.pins[${i}] needs numeric x/y`);
        if (!isFiniteNumber(p.blur) || (p.blur as number) < 0 || (p.blur as number) > 250) issues.push(`${label}: field-blur.pins[${i}].blur must be in [0, 250]`);
      });
      checkBokeh(a.bokeh, label, issues);
      break;
    }
    case 'tilt-shift': {
      if (!isFiniteNumber(a.blur) || (a.blur as number) < 0 || (a.blur as number) > 250) issues.push(`${label}: tilt-shift.blur must be in [0, 250]`);
      if (a.angle !== undefined && (!isFiniteNumber(a.angle) || (a.angle as number) < -180 || (a.angle as number) > 180)) issues.push(`${label}: tilt-shift.angle must be in [-180, 180]`);
      for (const k of ['center', 'band', 'falloff'] as const) {
        if (a[k] !== undefined && (!isFiniteNumber(a[k]) || (a[k] as number) < 0 || (a[k] as number) > 1)) issues.push(`${label}: tilt-shift.${k} must be in [0, 1]`);
      }
      checkBokeh(a.bokeh, label, issues);
      break;
    }
    case 'iris-blur': {
      for (const k of ['cx', 'cy', 'rx', 'ry', 'blur'] as const) {
        if (!isFiniteNumber(a[k]) || (a[k] as number) < 0) issues.push(`${label}: iris-blur.${k} must be a number ≥ 0`);
      }
      if (a.angle !== undefined && (!isFiniteNumber(a.angle) || (a.angle as number) < -180 || (a.angle as number) > 180)) issues.push(`${label}: iris-blur.angle must be in [-180, 180]`);
      if (a.feather !== undefined && (!isFiniteNumber(a.feather) || (a.feather as number) < 0 || (a.feather as number) > 1)) issues.push(`${label}: iris-blur.feather must be in [0, 1]`);
      checkBokeh(a.bokeh, label, issues);
      break;
    }
    case 'radial-blur': {
      if (a.mode !== 'spin' && a.mode !== 'zoom') issues.push(`${label}: radial-blur.mode must be "spin" or "zoom"`);
      const max = a.mode === 'zoom' ? 200 : 360;
      if (!isFiniteNumber(a.amount) || (a.amount as number) < 0 || (a.amount as number) > max) issues.push(`${label}: radial-blur.amount must be in [0, ${max}]`);
      for (const k of ['centerX', 'centerY'] as const) {
        if (a[k] !== undefined && !isFiniteNumber(a[k])) issues.push(`${label}: radial-blur.${k} must be a number`);
      }
      break;
    }
    case 'halftone': {
      if (!Number.isInteger(a.size) || (a.size as number) < 1 || (a.size as number) > 128) issues.push(`${label}: halftone.size must be an integer in [1, 128]`);
      if (a.shape !== 'circle' && a.shape !== 'dot' && a.shape !== 'line') issues.push(`${label}: halftone.shape must be circle/dot/line`);
      if (a.contrast !== undefined && (!isFiniteNumber(a.contrast) || (a.contrast as number) < -100 || (a.contrast as number) > 100)) issues.push(`${label}: halftone.contrast must be in [-100, 100]`);
      for (const k of ['color', 'background'] as const) {
        const v = a[k];
        if (v !== undefined && !(Array.isArray(v) && v.length === 3 && (v as unknown[]).every((x) => isFiniteNumber(x) && (x as number) >= 0 && (x as number) <= 255))) {
          issues.push(`${label}: halftone.${k} must be [r,g,b] in [0, 255]`);
        }
      }
      break;
    }
    case 'lens-correction': {
      if (!isFiniteNumber(a.distortion) || (a.distortion as number) < -100 || (a.distortion as number) > 100) {
        issues.push(`${label}: lens-correction.distortion must be in [-100, 100]`);
      }
      break;
    }
    case 'chromatic-aberration': {
      if (!isFiniteNumber(a.amount) || (a.amount as number) < 0 || (a.amount as number) > 100) {
        issues.push(`${label}: chromatic-aberration.amount must be in [0, 100]`);
      }
      break;
    }
    case 'defringe': {
      for (const k of ['purpleAmount', 'greenAmount'] as const) {
        if (!isFiniteNumber(a[k]) || (a[k] as number) < 0 || (a[k] as number) > 100) {
          issues.push(`${label}: defringe.${k} must be in [0, 100]`);
        }
      }
      for (const k of ['purpleHueLow', 'purpleHueHigh', 'greenHueLow', 'greenHueHigh'] as const) {
        if (!isFiniteNumber(a[k]) || (a[k] as number) < 0 || (a[k] as number) > 360) {
          issues.push(`${label}: defringe.${k} must be in [0, 360]`);
        }
      }
      break;
    }
    case 'lens-vignette': {
      if (!isFiniteNumber(a.amount) || (a.amount as number) < -100 || (a.amount as number) > 100) {
        issues.push(`${label}: lens-vignette.amount must be in [-100, 100]`);
      }
      if (!isFiniteNumber(a.midpoint) || (a.midpoint as number) < 0 || (a.midpoint as number) > 100) {
        issues.push(`${label}: lens-vignette.midpoint must be in [0, 100]`);
      }
      break;
    }
    case 'threshold': {
      if (!Number.isInteger(a.level) || (a.level as number) < 1 || (a.level as number) > 255) {
        issues.push(`${label}: threshold.level must be an integer in [1, 255]`);
      }
      break;
    }
    case 'posterize': {
      if (!Number.isInteger(a.levels) || (a.levels as number) < 2 || (a.levels as number) > 255) {
        issues.push(`${label}: posterize.levels must be an integer in [2, 255]`);
      }
      break;
    }
    case 'channel-mixer': {
      if (a.monochrome !== undefined && typeof a.monochrome !== 'boolean') issues.push(`${label}: channel-mixer.monochrome must be boolean`);
      for (const k of ['red', 'green', 'blue', 'gray'] as const) {
        const row = a[k] as Record<string, unknown> | undefined;
        if (row === undefined) continue;
        for (const f of ['red', 'green', 'blue', 'const'] as const) {
          if (!isFiniteNumber(row[f]) || Math.abs(row[f] as number) > 200) {
            issues.push(`${label}: channel-mixer.${k}.${f} must be in [-200, 200]`);
          }
        }
      }
      break;
    }
    case 'photo-filter': {
      const c = a.color;
      if (!Array.isArray(c) || c.length !== 3 || !c.every((v) => isFiniteNumber(v) && v >= 0 && v <= 255)) {
        issues.push(`${label}: photo-filter.color must be [r, g, b] in [0, 255]`);
      }
      if (!isFiniteNumber(a.density) || (a.density as number) < 0 || (a.density as number) > 100) {
        issues.push(`${label}: photo-filter.density must be in [0, 100]`);
      }
      break;
    }
    case 'selective-color': {
      if (typeof a.relative !== 'boolean') issues.push(`${label}: selective-color.relative must be boolean`);
      const r = a.ranges as Record<string, unknown> | undefined;
      const keys = ['reds', 'yellows', 'greens', 'cyans', 'blues', 'magentas', 'whites', 'neutrals', 'blacks'] as const;
      if (!r || typeof r !== 'object') {
        issues.push(`${label}: selective-color.ranges must be an object`);
        break;
      }
      for (const k of keys) {
        const v = r[k];
        if (!Array.isArray(v) || v.length !== 4 || !v.every((n) => isFiniteNumber(n) && n >= -100 && n <= 100)) {
          issues.push(`${label}: selective-color.ranges.${k} must be [c, m, y, k] in [-100, 100]`);
        }
      }
      break;
    }
    case 'vibrance': {
      if (!isFiniteNumber(a.vibrance) || Math.abs(a.vibrance as number) > 100) {
        issues.push(`${label}: vibrance.vibrance must be in [-100, 100]`);
      }
      if (a.saturation !== undefined && (!isFiniteNumber(a.saturation) || Math.abs(a.saturation as number) > 100)) {
        issues.push(`${label}: vibrance.saturation must be in [-100, 100]`);
      }
      break;
    }
    case 'brightness-contrast': {
      if (!isFiniteNumber(a.brightness) || Math.abs(a.brightness as number) > 255) {
        issues.push(`${label}: brightness-contrast.brightness must be in [-255, 255]`);
      }
      if (!isFiniteNumber(a.contrast) || (a.contrast as number) < -100 || (a.contrast as number) > 100) {
        issues.push(`${label}: brightness-contrast.contrast must be in [-100, 100]`);
      }
      break;
    }
    case 'calibration': {
      for (const k of ['shadowTint', 'redHue', 'redSaturation', 'greenHue', 'greenSaturation', 'blueHue', 'blueSaturation'] as const) {
        if (!isFiniteNumber(a[k]) || Math.abs(a[k] as number) > 100) {
          issues.push(`${label}: calibration.${k} must be in [-100, 100]`);
        }
      }
      break;
    }
    case 'grain': {
      if (!isFiniteNumber(a.amount) || (a.amount as number) < 0 || (a.amount as number) > 400) {
        issues.push(`${label}: grain.amount must be in [0, 400]`);
      }
      if (!Number.isInteger(a.size) || (a.size as number) < 1 || (a.size as number) > 10) {
        issues.push(`${label}: grain.size must be an integer in [1, 10]`);
      }
      if (a.seed !== undefined && !Number.isInteger(a.seed)) issues.push(`${label}: grain.seed must be an integer`);
      break;
    }
    case 'add-noise': {
      if (!isFiniteNumber(a.amount) || (a.amount as number) < 0.1 || (a.amount as number) > 400) {
        issues.push(`${label}: add-noise.amount must be in [0.1, 400]`);
      }
      for (const k of ['gaussian', 'monochromatic'] as const) {
        if (a[k] !== undefined && typeof a[k] !== 'boolean') issues.push(`${label}: add-noise.${k} must be boolean`);
      }
      if (a.seed !== undefined && !Number.isInteger(a.seed)) issues.push(`${label}: add-noise.seed must be an integer`);
      break;
    }
    default:
      issues.push(`${label}: adjustment.type must be a known adjustment kind (see format.md)`);
  }
}

/** Blur-gallery bokeh: every present field must be 0..1. */
function checkBokeh(bokeh: unknown, label: string, issues: string[]): void {
  if (bokeh === undefined || bokeh === null) return;
  const b = bokeh as Record<string, unknown>;
  if (typeof b !== 'object') {
    issues.push(`${label}: bokeh must be an object`);
    return;
  }
  for (const k of ['brightness', 'saturation', 'threshold'] as const) {
    if (b[k] !== undefined && (!isFiniteNumber(b[k]) || (b[k] as number) < 0 || (b[k] as number) > 1)) {
      issues.push(`${label}: bokeh.${k} must be in [0, 1]`);
    }
  }
}

export function validateProject(root: string, m: unknown): asserts m is Manifest {
  const issues: string[] = [];
  const doc = m as Record<string, unknown>;

  if (doc.format !== FORMAT_ID) issues.push(`format must be "${FORMAT_ID}"`);
  // the ceiling follows FORMAT_VERSION: a bump is one edit in types.ts
  const v = doc.version as number;
  if (!Number.isInteger(v) || v < 1 || v > FORMAT_VERSION) {
    issues.push(`version must be 1..${FORMAT_VERSION} (found ${String(doc.version)})`);
  }

  // spot channels (additive): names + jailed gray-asset files
  if (doc.spotChannels !== undefined) {
    if (!Array.isArray(doc.spotChannels)) {
      issues.push('spotChannels must be an array of { name, file }');
    } else {
      doc.spotChannels.forEach((sc: unknown, i: number) => {
        const sl = `spotChannels[${i}]`;
        const o = sc as Record<string, unknown> | null;
        if (!o || typeof o.name !== 'string' || !o.name) issues.push(`${sl}: name must be a non-empty string`);
        if (typeof o?.file !== 'string' || !o.file.startsWith('images/') || o.file.includes('..')) {
          issues.push(`${sl}: file must be a project-relative images/ path (${o?.file})`);
        }
        if (o?.color !== undefined) {
          const c = o.color as unknown[];
          if (!Array.isArray(c) || c.length !== 3 || !c.every((v) => isFiniteNumber(v) && (v as number) >= 0 && (v as number) <= 255)) {
            issues.push(`${sl}: color must be [r,g,b] in 0..255`);
          }
        }
      });
    }
  }

  // corrections as named revisions + review marks (additive, the iteration
  // list's 3.7): ids are unique across both, an overlay is a jailed file
  // that exists, a revision's strokes are the strokePath record shape
  const reviewIds = new Set<string>();
  const who = (v: unknown): boolean => v === 'owner' || v === 'agent';
  if (doc.marks !== undefined) {
    if (!Array.isArray(doc.marks)) {
      issues.push('marks must be an array');
    } else {
      doc.marks.forEach((mk: unknown, i: number) => {
        const ml = `marks[${i}]`;
        const k = mk as Record<string, unknown> | null;
        if (!k || typeof k.id !== 'string' || !k.id) issues.push(`${ml}: id must be a non-empty string`);
        else if (reviewIds.has(k.id)) issues.push(`${ml}: id "${k.id}" is duplicated`);
        else reviewIds.add(k.id);
        const rect = k?.rect as unknown[] | undefined;
        if (!Array.isArray(rect) || rect.length !== 4 || !rect.every(isFiniteNumber) || (rect[2] as number) < 0 || (rect[3] as number) < 0) {
          issues.push(`${ml}.rect must be [x, y, w, h] in document px, w and h not below 0`);
        }
        if (typeof k?.text !== 'string' || k.text.length < 1 || k.text.length > 2000) issues.push(`${ml}.text must be 1..2000 chars`);
        if (!who(k?.by)) issues.push(`${ml}.by must be "owner" or "agent"`);
        if (!isFiniteNumber(k?.at)) issues.push(`${ml}.at must be epoch ms`);
        if (k?.layerId !== undefined && typeof k.layerId !== 'string') issues.push(`${ml}.layerId must be a layer id`);
        const res = k?.resolved as Record<string, unknown> | undefined;
        if (res !== undefined && (!res || typeof res !== 'object' || !who(res.by) || !isFiniteNumber(res.at))) issues.push(`${ml}.resolved must be { by, at, note? }`);
      });
    }
  }
  if (doc.revisions !== undefined) {
    if (!Array.isArray(doc.revisions)) {
      issues.push('revisions must be an array');
    } else {
      doc.revisions.forEach((rv: unknown, i: number) => {
        const rl = `revisions[${i}]`;
        const r = rv as Record<string, unknown> | null;
        const text = (k: string): boolean => typeof r?.[k] === 'string' && (r[k] as string).length > 0;
        if (!r || !text('id') || !text('name') || !text('layer') || r.by !== 'owner' || !isFiniteNumber(r.at)) {
          issues.push(`${rl}: needs id, name, layer, by: "owner" and at (epoch ms)`);
        } else if (reviewIds.has(r.id as string)) {
          issues.push(`${rl}: id "${r.id}" is duplicated`);
        } else if (r) {
          reviewIds.add(r.id as string);
        }
        if (typeof r?.overlay === 'string') checkSafeFile(root, r.overlay, `${rl}.overlay`, issues);
        else issues.push(`${rl}.overlay: the overlay picture is required`);
        if (!Array.isArray(r?.strokes)) {
          issues.push(`${rl}.strokes must be an array (empty when the strokes had no data form)`);
        } else if (r) {
          r.strokes.forEach((st: unknown, si: number) => {
            // every stroke of the hand is a record; `kind` says which engine painted it (absent: the paint engine's)
            const problem = handStrokeProblem(st, `${rl}.strokes[${si}]`);
            if (problem) issues.push(problem);
            else if ((st as { by?: unknown }).by !== 'owner') issues.push(`${rl}.strokes[${si}]: needs by: "owner" — a revision holds the owner's strokes only`);
            else {
              const context = recordContextProblem(st as Record<string, unknown>, `${rl}.strokes[${si}]`, doc.version as number);
              if (context) issues.push(context);
            }
          });
        }
        if (!Array.isArray(r?.marks)) issues.push(`${rl}.marks must be an array of mark ids`);
        const read = r?.read as Record<string, unknown> | undefined;
        if (read !== undefined && (!read || typeof read !== 'object' || read.by !== 'agent' || !isFiniteNumber(read.at))) issues.push(`${rl}.read must be { by: "agent", at, note? }`);
      });
    }
  }

  const canvas = doc.canvas as Record<string, unknown> | undefined;
  if (!canvas || !isFiniteNumber(canvas.width) || !isFiniteNumber(canvas.height)
    || !Number.isInteger(canvas.width) || !Number.isInteger(canvas.height)
    || canvas.width < 1 || canvas.height < 1
    || canvas.width > LIMITS.canvasSide || canvas.height > LIMITS.canvasSide) {
    issues.push(`canvas.width/height must be integers in [1, ${LIMITS.canvasSide}]`);
  }
  if (canvas && canvas.linear !== undefined && typeof canvas.linear !== 'boolean') {
    issues.push('canvas.linear must be boolean when present');
  }
  if (canvas && canvas.gray !== undefined && typeof canvas.gray !== 'boolean') {
    issues.push('canvas.gray must be boolean when present');
  }
  const budget = canvasPixelBudget();
  if (canvas && Number.isInteger(canvas.width) && Number.isInteger(canvas.height)
    && (canvas.width as number) * (canvas.height as number) > budget) {
    issues.push(`canvas is ${canvas.width}×${canvas.height} = ${((canvas.width as number) * (canvas.height as number) / 1e6).toFixed(0)} MP; the surface cap is ${(budget / 1e6).toFixed(0)} MP on this machine (${(totalmem() / 2 ** 30).toFixed(0)} GB RAM)`);
  }

  const layers = doc.layers;
  if (!Array.isArray(layers)) {
    issues.push('layers must be an array (bottom-to-top order)');
  } else {
    if (layers.length > LIMITS.maxLayers) issues.push(`too many layers (max ${LIMITS.maxLayers})`);
    const seen = new Set<string>();
    const seenGroups = new Set<string>();
    for (const raw of layers) {
      const layer = raw as Record<string, unknown>;
      if (typeof layer?.id === 'string' && layer.isGroup === true) seenGroups.add(layer.id);
    }
    layers.forEach((raw, i) => {
      const layer = raw as Record<string, unknown>;
      const label = `layers[${i}]`;
      if (typeof layer?.id !== 'string' || layer.id.length === 0) {
        issues.push(`${label}: id must be a non-empty string`);
        return;
      }
      if (seen.has(layer.id)) issues.push(`${label}: duplicate id "${layer.id}"`);
      seen.add(layer.id);

      if (layer.recipe !== undefined) {
        const rc = layer.recipe as Record<string, unknown>;
        if (typeof rc.op !== 'string' || !rc.op || rc.params === null || typeof rc.params !== 'object' || Array.isArray(rc.params)) {
          issues.push(`${label}: recipe must be { op, params } — what made the layer`);
        }
        if (rc.seed !== undefined && !isFiniteNumber(rc.seed)) issues.push(`${label}: recipe.seed must be a number`);
        // v26: what a raster transform read — a record, so its file is not looked for here
        if (rc.input !== undefined) {
          const input = rc.input as Record<string, unknown> | null;
          if (typeof input !== 'object' || input === null || typeof input.file !== 'string' || !input.file || typeof input.stamp !== 'string') {
            issues.push(`${label}: recipe.input must be { file, stamp } — what the op read`);
          }
        }
      }

      if (layer.kind === 'adjustment') {
        if (typeof layer.imageFile !== 'undefined')
          issues.push(`${label}: adjustment layers must not carry imageFile`);
        validateAdjustment(layer.adjustment, `${label} (${layer.id})`, issues);
      } else if (layer.kind === 'solid') {
        // v25: a flat colour with no image file — a number, not a full-size raster
        if (typeof layer.imageFile !== 'undefined')
          issues.push(`${label}: solid layers must not carry imageFile (${layer.id})`);
        if ((doc.version as number) < 25)
          issues.push(`${label}: solid layers require version 25 (${layer.id})`);
        if (layer.adjustment !== undefined)
          issues.push(`${label}: solid layers must not carry adjustment (${layer.id})`);
        const colour = (layer.solid as { color?: unknown } | undefined)?.color;
        if (!Array.isArray(colour) || colour.length !== 3 || !colour.every((v) => isFiniteNumber(v) && (v as number) >= 0 && (v as number) <= 255)) {
          issues.push(`${label}: solid.color must be [r,g,b] in 0..255`);
        }
        if (layer.transform !== undefined) {
          const t = layer.transform as Record<string, unknown>;
          if (!isFiniteNumber(t.width) || !isFiniteNumber(t.height) || (t.width as number) <= 0 || (t.height as number) <= 0) {
            issues.push(`${label}: a solid layer's transform needs width and height above 0`);
          }
        }
      } else if (layer.kind === 'image' && layer.isGroup === true) {
        // group layers carry no pixels of their own
        if (typeof layer.imageFile !== 'undefined')
          issues.push(`${label}: group layers must not carry imageFile (${layer.id})`);
      } else if (layer.kind === 'image') {
        const ok = checkSafeFile(root, layer.imageFile, `${label} (${layer.id}) imageFile`, issues);
        if (ok) {
          const file = String(layer.imageFile);
          const ext = file.toLowerCase().match(/\.[a-z]+$/)?.[0] ?? '';
          if (ext === '.exr' || ext === '.hdr' || ext === '.dpx') {
            if ((doc.version as number) < 5) {
              issues.push(`${label}: EXR/HDR layer images require version 5 (${file})`);
            }
          } else if (!IMAGE_EXTS.has(ext)) {
            issues.push(`${label}: imageFile must be .png/.jpg/.jpeg/.webp/.svg/.exr/.hdr/.dpx (${file})`);
          } else if (layer.smartSource !== undefined) {
            const s2 = layer.smartSource as string;
            if (!s2.startsWith('images/') || s2.includes('..')) {
              issues.push(`${label}: smartSource must be a project-relative images/ path (${s2})`);
            }
          } else if (ext === '.png' && (doc.version as number) < 5) {
            // a 16-bit PNG is a deep layer — v4 readers would silently drop to 8 bits
            const fd = openSync(resolve(root, file), 'r');
            try {
              const head = Buffer.alloc(26);
              if (readSync(fd, head, 0, 26, 0) === 26 && head[24] === 16) {
                issues.push(`${label}: 16-bit PNG layer images require version 5 (${file})`);
              }
            } finally {
              closeSync(fd);
            }
          }
        }
        const pf = (layer.effects as { patternOverlay?: { patternFile?: unknown } } | undefined)?.patternOverlay?.patternFile;
        if (pf !== undefined) {
          checkSafeFile(root, pf, `${label} (${layer.id}) effects.patternOverlay.patternFile`, issues);
        }
        // v7 frame animation — files checked like imageFile, imageFile must
        // mirror frames[0] (still-frame fallback for readers without support)
        if (layer.animation !== undefined) {
          const anim = layer.animation as { frames?: unknown; loopCount?: unknown };
          if ((doc.version as number) < 7) {
            issues.push(`${label} (${layer.id}): layer.animation requires version 7`);
          }
          if (!Array.isArray(anim.frames) || anim.frames.length < 1 || anim.frames.length > LIMITS.animMaxFrames) {
            issues.push(`${label} (${layer.id}): animation.frames must hold 1..${LIMITS.animMaxFrames} entries`);
          } else {
            anim.frames.forEach((fr: unknown, fi: number) => {
              const f = fr as { file?: unknown; delayMs?: unknown };
              const okF = checkSafeFile(root, f.file, `${label} (${layer.id}) animation.frames[${fi}].file`, issues);
              if (okF && !String(f.file).toLowerCase().endsWith('.png')) {
                issues.push(`${label} (${layer.id}): animation frames must be .png (${String(f.file)})`);
              }
              if (!Number.isInteger(f.delayMs) || (f.delayMs as number) < ANIM_DELAY_MS.min || (f.delayMs as number) > ANIM_DELAY_MS.max) {
                issues.push(`${label} (${layer.id}): animation.frames[${fi}].delayMs must be an integer in [${ANIM_DELAY_MS.min}, ${ANIM_DELAY_MS.max}]`);
              }
            });
            if (layer.imageFile !== undefined && (anim.frames[0] as { file?: unknown }).file !== layer.imageFile) {
              issues.push(`${label} (${layer.id}): imageFile must equal animation.frames[0].file`);
            }
          }
          if (!Number.isInteger(anim.loopCount) || (anim.loopCount as number) < 0 || (anim.loopCount as number) > 65535) {
            issues.push(`${label} (${layer.id}): animation.loopCount must be an integer in [0, 65535]`);
          }
        }

        // v12 keyframe poses (Genesis 时间维) — doc.timeline required, image
        // layers only, along must ride a saved doc path
        if (layer.keyframes !== undefined) {
          const kfs = layer.keyframes as unknown[];
          if ((doc.version as number) < 12) {
            issues.push(`${label} (${layer.id}): layer.keyframes require version 12`);
          }
          if (layer.kind !== 'image' || layer.isGroup) {
            issues.push(`${label} (${layer.id}): keyframes belong on plain image layers`);
          }
          if (doc.timeline === undefined) {
            issues.push(`${label} (${layer.id}): layer.keyframes require doc.timeline`);
          }
          if (!Array.isArray(kfs) || kfs.length < 1 || kfs.length > LIMITS.animMaxFrames) {
            issues.push(`${label} (${layer.id}): keyframes must hold 1..${LIMITS.animMaxFrames} entries`);
          } else {
            const pathIds = new Set(((doc.paths ?? []) as Array<{ id?: unknown }>).map((p) => p.id));
            let prevT = -1;
            kfs.forEach((kf, ki) => {
              const k = kf as Record<string, unknown>;
              if (typeof k.t !== 'number' || !Number.isFinite(k.t) || k.t < 0 || k.t > 1) {
                issues.push(`${label} (${layer.id}): keyframes[${ki}].t must be 0..1`);
              } else if (k.t <= prevT) {
                issues.push(`${label} (${layer.id}): keyframes[${ki}].t must be strictly ascending`);
              } else prevT = k.t as number;
              for (const p of ['x', 'y', 'width', 'height', 'rotation'] as const) {
                if (k[p] !== undefined && !isFiniteNumber(k[p])) issues.push(`${label} (${layer.id}): keyframes[${ki}].${p} must be a finite number`);
              }
              if ((k.width !== undefined && (k.width as number) < 1) || (k.height !== undefined && (k.height as number) < 1)) {
                issues.push(`${label} (${layer.id}): keyframes[${ki}].width/height must be ≥ 1`);
              }
              if (k.opacity !== undefined && (!isFiniteNumber(k.opacity) || (k.opacity as number) < 0 || (k.opacity as number) > 1)) {
                issues.push(`${label} (${layer.id}): keyframes[${ki}].opacity must be 0..1`);
              }
              if (k.easing !== undefined && !['linear', 'hold', 'easeIn', 'easeOut', 'easeInOut'].includes(k.easing as string)) {
                issues.push(`${label} (${layer.id}): keyframes[${ki}].easing must be linear|hold|easeIn|easeOut|easeInOut`);
              }
              if (k.along !== undefined && (typeof k.along !== 'string' || !pathIds.has(k.along))) {
                issues.push(`${label} (${layer.id}): keyframes[${ki}].along must reference a saved doc path`);
              }
            });
            const alongs = new Set(kfs.map((kf) => (kf as Record<string, unknown>).along).filter((a) => a !== undefined));
            if (alongs.size > 1) issues.push(`${label} (${layer.id}): every along must name the same doc path`);
          }
        }
      } else {
        issues.push(`${label}: kind must be "image", "adjustment" or "solid"`);
      }

      if (layer.visible !== undefined && typeof layer.visible !== 'boolean')
        issues.push(`${label}: visible must be boolean`);
      if (layer.locked !== undefined && typeof layer.locked !== 'boolean')
        issues.push(`${label}: locked must be boolean`);
      // provenance (additive, any version): who made a layer and who has written to it
      if (layer.madeBy !== undefined && layer.madeBy !== 'owner' && layer.madeBy !== 'agent')
        issues.push(`${label}: madeBy must be "owner" or "agent"`);
      if (layer.touchedBy !== undefined && (!Array.isArray(layer.touchedBy) || layer.touchedBy.some((w) => w !== 'owner' && w !== 'agent')))
        issues.push(`${label}: touchedBy is an array of "owner" / "agent"`);
      // v13 strokes-as-data (paint engine v2): reader-side shape validation —
      // the pixels are the rasterization of the records, so the shape must be
      // exact even though the frozen TS engine does not render them.
      // v14 faceFit (the Genesis face-paint fit): reader-side shape check —
      // the fitted parameters the face renderer and stroke planner consume.
      // v15 adds the measured silhouette tables (all optional — older fits
      // fall back to the canon tables)
      if (layer.faceFit !== undefined) {
        if ((doc.version as number) < 14) {
          issues.push(`${label}: faceFit requires version 14`);
        } else {
          const ff = layer.faceFit as Record<string, unknown>;
          if (!ff.rows || typeof ff.rows !== 'object') issues.push(`${label}.faceFit: rows required`);
          if (!Array.isArray(ff.mult) || ff.mult.length === 0) issues.push(`${label}.faceFit: mult grid required`);
          if (!Array.isArray(ff.frgb) || !Array.isArray(ff.fcov)) issues.push(`${label}.faceFit: field required`);
          for (const tbl of ['outline', 'outlineL', 'outlineR', 'curtainInnerL', 'curtainInnerR', 'hairHalf', 'hairHalfL', 'hairHalfR'] as const) {
            const a = ff[tbl];
            if (a === undefined) continue;
            if (!Array.isArray(a) || a.length < 6 || a.length > 40
              || !a.every((p: unknown) => Array.isArray(p) && p.length === 2
                && typeof p[0] === 'number' && typeof p[1] === 'number')) {
              issues.push(`${label}.faceFit.${tbl}: must be 6..40 [t, half] pairs`);
            }
          }
          const hl = ff.hairlineCols;
          if (hl !== undefined && (!Array.isArray(hl) || hl.length < 8 || hl.length > 400
            || !hl.every((v: unknown) => typeof v === 'number' && isFinite(v as number) && (v as number) >= -0.3 && (v as number) <= 1.3))) {
            issues.push(`${label}.faceFit.hairlineCols: must be 8..400 faceH ratios in -0.3..1.3`);
          }
          if (ff.earBand !== undefined && ff.earBand !== null) {
            const eb = ff.earBand as Record<string, unknown>;
            if (typeof eb !== 'object' || typeof eb.top !== 'number' || typeof eb.bot !== 'number') {
              issues.push(`${label}.faceFit.earBand: must be { top, bot } or null`);
            }
          }
          // v19: the PER-SIDE ear bands — { left, right }, each a band or null
          if (ff.earBands !== undefined && ff.earBands !== null) {
            const ebs = ff.earBands as Record<string, unknown>;
            if (typeof ebs !== 'object' || !('left' in ebs) || !('right' in ebs)) {
              issues.push(`${label}.faceFit.earBands: must be { left, right } (each a band or null)`);
            } else {
              for (const k of ['left', 'right'] as const) {
                const b = ebs[k];
                if (b === null || b === undefined) continue;
                const bb = b as Record<string, unknown>;
                if (typeof bb !== 'object' || typeof bb.top !== 'number' || typeof bb.bot !== 'number'
                  || (bb.earring !== undefined && typeof bb.earring !== 'boolean')
                  || (bb.poke !== undefined && typeof bb.poke !== 'number')
                  || (bb.contour !== undefined && (!Array.isArray(bb.contour) || bb.contour.length < 4 || bb.contour.length > 120
                    || !bb.contour.every((p: unknown) => Array.isArray(p) && p.length === 3
                      && (p as number[]).every((q) => typeof q === 'number' && Number.isFinite(q))
                      && typeof (p as number[])[0] === 'number' && (p as number[])[0] >= 0 && (p as number[])[0] <= 1)))) {
                  issues.push(`${label}.faceFit.earBands.${k}: must be { top, bot, earring?, poke?, contour? } or null`);
                }
              }
            }
          }
        }
      }
      // v20 layer.faceParse (the face-parsing label map): reader-side shape
      // check — the RLE pairs must sum to W*H and the classes stay 0..18
      if (layer.faceParse !== undefined) {
        if ((doc.version as number) < 20) {
          issues.push(`${label}: faceParse requires version 20`);
        } else {
          const fp = layer.faceParse as Record<string, unknown>;
          if (typeof fp !== 'object' || fp === null || typeof fp.W !== 'number' || typeof fp.H !== 'number'
            || fp.W < 1 || fp.H < 1 || !Number.isInteger(fp.W) || !Number.isInteger(fp.H)) {
            issues.push(`${label}: faceParse.W/H must be positive integers`);
          } else if (!Array.isArray(fp.rle) || fp.rle.length === 0 || fp.rle.length % 2 !== 0
            || !fp.rle.every((v: unknown) => typeof v === 'number' && Number.isInteger(v) && (v as number) >= 0)
            || fp.rle.length > LIMITS.maxFaceParseRle) {
            issues.push(`${label}: faceParse.rle must be 1..${LIMITS.maxFaceParseRle} [count, class] pairs`);
          } else {
            let total = 0;
            let badClass = false;
            for (let i = 0; i < fp.rle.length; i += 2) total += fp.rle[i] as number;
            for (let i = 1; i < fp.rle.length; i += 2) {
              if ((fp.rle[i] as number) > 18) { badClass = true; break; }
            }
            if (total !== fp.W * fp.H) {
              issues.push(`${label}: faceParse.rle counts must sum to W*H (${total} ≠ ${(fp.W as number) * (fp.H as number)})`);
            }
            if (badClass) issues.push(`${label}: faceParse class labels must be 0..18`);
          }
        }
      }
      // pixels are the rasterization of the list — the shape must be exact
      // so the records replay through the shared TS kernels
      if (layer.conv !== undefined) {
        if ((doc.version as number) < 16) {
          issues.push(`${label}: conv records require version 16`);
        } else if (!Array.isArray(layer.conv)) {
          issues.push(`${label}: conv must be an array of records`);
        } else {
          if (layer.conv.length > LIMITS.maxConvRecords) {
            issues.push(`${label}: conv exceeds ${LIMITS.maxConvRecords} records`);
          }
          layer.conv.forEach((cr: Record<string, unknown> | null, ci: number) => {
            const cl = `${label}.conv[${ci}]`;
            if (!cr || typeof cr !== 'object') { issues.push(`${cl}: must be an object`); return; }
            const TOOLS = ['blur', 'smudge', 'warp', 'dodge', 'burn', 'sponge'];
            if (!TOOLS.includes(cr.tool as string)) issues.push(`${cl}.tool: must be one of ${TOOLS.join('|')}`);
            if (!Array.isArray(cr.points) || cr.points.length === 0 || cr.points.length > LIMITS.maxConvPoints) {
              issues.push(`${cl}.points: must be 1..${LIMITS.maxConvPoints} points`);
            } else {
              for (const pt of cr.points as Record<string, unknown>[]) {
                if (typeof pt.x !== 'number' || !isFinite(pt.x) || typeof pt.y !== 'number' || !isFinite(pt.y)) {
                  issues.push(`${cl}.points: every point needs finite x/y`);
                  break;
                }
                if (pt.pressure !== undefined && (typeof pt.pressure !== 'number' || pt.pressure < 0 || pt.pressure > 1)) {
                  issues.push(`${cl}.points: pressure must be 0..1`);
                  break;
                }
              }
            }
            if (typeof cr.size !== 'number' || !isFinite(cr.size) || cr.size < 1 || cr.size > 1000) {
              issues.push(`${cl}.size: must be 1..1000 px`);
            }
            if (typeof cr.strength !== 'number' || !isFinite(cr.strength) || cr.strength < 0 || cr.strength > 1) {
              issues.push(`${cl}.strength: must be 0..1`);
            }
          });
        }
      }
      if (layer.strokes !== undefined) {
        if ((doc.version as number) < 13) {
          issues.push(`${label}: strokes require version 13`);
        } else if (!Array.isArray(layer.strokes)) {
          issues.push(`${label}: strokes must be an array of { brush, points, seed }`);
        } else {
          (layer.strokes as Record<string, unknown>[]).forEach((st: Record<string, unknown> | null, si: number) => {
            const sl = `${label}.strokes[${si}]`;
            if (!st || typeof st !== 'object') {
              issues.push(`${sl}: must be an object`);
              return;
            }
            if (!st.brush || typeof st.brush !== 'object') {
              issues.push(`${sl}: brush required`);
            }
            if (st.by !== undefined && st.by !== 'owner' && st.by !== 'agent')
              issues.push(`${sl}: by must be "owner" or "agent"`);
            if (!Array.isArray(st.points) || st.points.length === 0) {
              issues.push(`${sl}: points must be a non-empty array`);
            } else {
              (st.points as Record<string, unknown>[]).forEach((pt: Record<string, unknown> | null, pi: number) => {
                const pl = `${sl}.points[${pi}]`;
                if (!pt || typeof pt.x !== 'number' || typeof pt.y !== 'number') {
                  issues.push(`${pl}: x and y are numbers`);
                  return;
                }
                const inRange = (k: string, lo: number, hi: number): boolean =>
                  pt[k] === undefined || (typeof pt[k] === 'number' && (pt[k] as number) >= lo && (pt[k] as number) <= hi);
                if (!inRange('pressure', 0, 1)) issues.push(`${pl}.pressure must be 0..1`);
                if (!inRange('tiltX', -90, 90) || !inRange('tiltY', -90, 90)) issues.push(`${pl}.tiltX/tiltY must be -90..90`);
                if (!inRange('wheel', 0, 1)) issues.push(`${pl}.wheel must be 0..1`);
                if (pt.rotation !== undefined && (typeof pt.rotation !== 'number' || (pt.rotation as number) < 0 || (pt.rotation as number) >= 360)) {
                  issues.push(`${pl}.rotation must be 0..360`);
                }
              });
            }
            if (st.seed !== undefined && typeof st.seed !== 'number') {
              issues.push(`${sl}.seed must be a number`);
            }
            const context = recordContextProblem(st, sl, doc.version as number);
            if (context) issues.push(context);
            // a mask stroke's record does not rasterize the layer's pixels: it does not belong in this list
            const list = inStrokeListProblem(st, sl);
            if (list) issues.push(list);
          });
        }
      }
      if (layer.opacity !== undefined && (!isFiniteNumber(layer.opacity) || layer.opacity < 0 || layer.opacity > 1))
        issues.push(`${label}: opacity must be in [0, 1]`);
      if (layer.fillOpacity !== undefined && (!isFiniteNumber(layer.fillOpacity) || layer.fillOpacity < 0 || layer.fillOpacity > 1))
        issues.push(`${label}: fillOpacity must be in [0, 1]`);
      if (layer.blendMode !== undefined) {
        if (!BLEND_MODES.includes(layer.blendMode as never))
          issues.push(`${label}: blendMode must be one of ${BLEND_MODES.join(', ')} (found ${String(layer.blendMode)})`);
        // adjustment layers take any blend mode: PS blends the ADJUSTED
        // backdrop back through the mode (compose's blended-adjustment path)
      }
      const t = layer.transform as Record<string, unknown> | undefined;
      if (t !== undefined) {
        for (const k of ['x', 'y', 'width', 'height'] as const) {
          // omitted → render defaults (x/y 0, natural source size); present values must be finite
          if (t[k] !== undefined && !isFiniteNumber(t[k])) issues.push(`${label}: transform.${k} must be a finite number`);
        }
        if (isFiniteNumber(t.width) && t.width <= 0) issues.push(`${label}: transform.width must be > 0`);
        if (isFiniteNumber(t.height) && t.height <= 0) issues.push(`${label}: transform.height must be > 0`);
        if (t.rotation !== undefined && !isFiniteNumber(t.rotation))
          issues.push(`${label}: transform.rotation must be a finite number (degrees)`);
      }
      const mask = layer.mask as Record<string, unknown> | undefined;
      if (mask !== undefined) {
        checkSafeFile(root, mask.file, `${label} (${layer.id}) mask.file`, issues);
        if (typeof mask.enabled !== 'boolean') issues.push(`${label}: mask.enabled must be boolean`);
        // additive unlink fields: maskLinked false requires a placement rect
        if (mask.maskLinked !== undefined) {
          if (typeof mask.maskLinked !== 'boolean') issues.push(`${label}: mask.maskLinked must be boolean`);
          if (mask.maskLinked === false) {
            const pl = mask.maskPlacement as Record<string, unknown> | undefined;
            if (!pl || !isFiniteNumber(pl.x) || !isFiniteNumber(pl.y) || !isFiniteNumber(pl.width) || !isFiniteNumber(pl.height) || (pl.width as number) <= 0 || (pl.height as number) <= 0) {
              issues.push(`${label}: an unlinked mask needs maskPlacement {x, y, width, height > 0}`);
            }
          }
        }
        if (mask.maskPlacement !== undefined && mask.maskLinked !== false) {
          issues.push(`${label}: maskPlacement requires maskLinked: false`);
        }
      }

      // ---- v2 structure (rejected on v1 documents, which cannot hold it) ----
      const version = doc.version as number;
      const hasV2Fields = layer.isGroup !== undefined || layer.parentId !== undefined
        || layer.clipTo !== undefined || layer.effects !== undefined;
      if (version < 2 && hasV2Fields) {
        issues.push(`${label}: v1 documents cannot contain groups, clipping or effects (${layer.id})`);
      }
      if (layer.isGroup !== undefined && typeof layer.isGroup !== 'boolean') {
        issues.push(`${label}: isGroup must be boolean`);
      }
      if (layer.isGroup === true) {
        if (layer.imageFile !== undefined) issues.push(`${label}: group layers must not carry imageFile (${layer.id})`);
        if (layer.adjustment !== undefined) issues.push(`${label}: group layers must not carry adjustment (${layer.id})`);
        // folder masks are the v3 addition — a v2 reader must reject loudly
        if (layer.mask !== undefined && (doc.version as number) < 3) {
          issues.push(`${label}: group masks require version 3 (${layer.id})`);
        }
      }
      if (layer.parentId !== undefined) {
        if (typeof layer.parentId !== 'string' || layer.parentId.length === 0) {
          issues.push(`${label}: parentId must be a non-empty string`);
        } else if (!seenGroups.has(layer.parentId)) {
          issues.push(`${label}: parentId references unknown or non-group layer "${layer.parentId}"`);
        }
      }
      if (layer.clipTo !== undefined) {
        if (typeof layer.clipTo !== 'string' || layer.clipTo.length === 0) {
          issues.push(`${label}: clipTo must be a non-empty string`);
        } else if (layer.clipTo === layer.id) {
          issues.push(`${label}: clipTo must not reference the layer itself (${layer.id})`);
        }
      }
      if (layer.clipFold !== undefined && typeof layer.clipFold !== 'boolean') {
        issues.push(`${label}: clipFold must be boolean (${layer.id})`);
      }
      // live masks are the v4 addition — a v3 reader must reject loudly
      if (layer.maskSourceId !== undefined) {
        if ((doc.version as number) < 4) {
          issues.push(`${label}: live masks (maskSourceId) require version 4 (${layer.id})`);
        }
        if (layer.isGroup === true) {
          issues.push(`${label}: group layers cannot carry a live mask (${layer.id})`);
        }
        if (typeof layer.maskSourceId !== 'string' || layer.maskSourceId.length === 0) {
          issues.push(`${label}: maskSourceId must be a non-empty string`);
        } else if (layer.maskSourceId === layer.id) {
          issues.push(`${label}: maskSourceId must not reference the layer itself (${layer.id})`);
        }
      }
      if (layer.blendIf !== undefined) {
        if (layer.kind !== 'image' || layer.isGroup === true) issues.push(`${label}: blendIf layers must be plain image layers`);
        if (layer.effects !== undefined) issues.push(`${label}: blendIf with effects is not supported — flatten first`);
        const bi = layer.blendIf as { this?: unknown; under?: unknown; channel?: unknown };
        if (bi.this === undefined && bi.under === undefined) issues.push(`${label}: blendIf needs this and/or under`);
        for (const [key, range] of [['this', bi.this], ['under', bi.under]] as const) {
          if (range === undefined) continue;
          const r = range as Record<string, unknown>;
          for (const f of ['black', 'white', 'feather']) {
            if (r[f] !== undefined && !isFiniteNumber(r[f])) issues.push(`${label}: blendIf.${key}.${f} must be a number`);
          }
          if (isFiniteNumber(r.black) && ((r.black as number) < 0 || (r.black as number) > 250)) issues.push(`${label}: blendIf.${key}.black must be 0..250`);
          if (isFiniteNumber(r.white) && ((r.white as number) < 5 || (r.white as number) > 255)) issues.push(`${label}: blendIf.${key}.white must be 5..255`);
          if (isFiniteNumber(r.feather) && ((r.feather as number) < 0 || (r.feather as number) > 255)) issues.push(`${label}: blendIf.${key}.feather must be 0..255`);
        }
        if (bi.channel !== undefined && bi.channel !== 'gray' && bi.channel !== 'red' && bi.channel !== 'green' && bi.channel !== 'blue')
          issues.push(`${label}: blendIf.channel must be gray | red | green | blue`);
      }
      if (layer.effects !== undefined) validateEffects(layer.effects, `${label} (${layer.id})`, issues, doc.version as number);
      if (layer.text !== undefined) {
        const t = layer.text as Record<string, unknown>;
        if (typeof t.content !== 'string') issues.push(`${label}: text.content must be a string`);
        if (typeof t.font !== 'string' || !t.font) issues.push(`${label}: text.font must be a non-empty string`);
        if (typeof t.size !== 'number' || !Number.isFinite(t.size) || t.size < 1 || t.size > 1000) issues.push(`${label}: text.size must be in 1..1000`);
        if (!Array.isArray(t.color) || t.color.length !== 3 || (t.color as unknown[]).some((v) => !Number.isFinite(v) || (v as number) < 0 || (v as number) > 255)) {
          issues.push(`${label}: text.color must be [r,g,b] in 0..255`);
        }
        if (t.align !== undefined && t.align !== 'left' && t.align !== 'center' && t.align !== 'right') {
          issues.push(`${label}: text.align must be left | center | right`);
        }
        for (const k of ['boxW', 'boxH'] as const) {
          if (t[k] !== undefined && (typeof t[k] !== 'number' || !Number.isFinite(t[k]) || (t[k] as number) < 1 || (t[k] as number) > 1e6)) {
            issues.push(`${label}: text.${k} must be in 1..1e6`);
          }
        }
        if (t.lineHeight !== undefined && (typeof t.lineHeight !== 'number' || !Number.isFinite(t.lineHeight) || t.lineHeight < 0.1 || t.lineHeight > 10)) {
          issues.push(`${label}: text.lineHeight must be in 0.1..10`);
        }
        if (t.letterSpacing !== undefined && (typeof t.letterSpacing !== 'number' || !Number.isFinite(t.letterSpacing) || t.letterSpacing < -100 || t.letterSpacing > 500)) {
          issues.push(`${label}: text.letterSpacing must be in -100..500`);
        }
        if (t.direction !== undefined && t.direction !== 'horizontal' && t.direction !== 'vertical') {
          issues.push(`${label}: text.direction must be horizontal | vertical`);
        }
        if (t.bold !== undefined && typeof t.bold !== 'boolean') issues.push(`${label}: text.bold must be a boolean`);
        if (t.italic !== undefined && typeof t.italic !== 'boolean') issues.push(`${label}: text.italic must be a boolean`);
        if (t.underline !== undefined && typeof t.underline !== 'boolean') issues.push(`${label}: text.underline must be a boolean`);
        if (t.strike !== undefined && typeof t.strike !== 'boolean') issues.push(`${label}: text.strike must be a boolean`);
        if (t.warp !== undefined) {
          const w = t.warp as Record<string, unknown>;
          const STYLES = ['arc', 'arcLower', 'arcUpper', 'arch', 'bulge', 'shellLower', 'shellUpper', 'flag', 'wave', 'fish', 'rise', 'fisheye', 'inflate', 'squeeze', 'twist'];
          if (!w || typeof w !== 'object' || !STYLES.includes(String(w.style))) {
            issues.push(`${label}: text.warp.style must be one of the fifteen preset ids`);
          } else {
            for (const k of ['bend', 'hDistort', 'vDistort'] as const) {
              const v = (w as Record<string, number>)[k];
              if (v !== undefined && (typeof v !== 'number' || !Number.isFinite(v) || v < -100 || v > 100)) {
                issues.push(`${label}: text.warp.${k} must be in -100..100`);
              }
            }
          }
        }
        if (t.path !== undefined) {
          const pts = t.path;
          if (!Array.isArray(pts) || pts.length < 2 || pts.some((p) => {
            const q = p as Record<string, unknown>;
            return typeof q !== 'object' || q === null || !Number.isFinite(q.x) || !Number.isFinite(q.y);
          })) {
            issues.push(`${label}: text.path must be >= 2 finite {x,y} vertices`);
          }
        }
        if (t.runs !== undefined) {
          const runs = t.runs as Array<Record<string, unknown>>;
          if (!Array.isArray(runs)) {
            issues.push(`${label}: text.runs must be an array`);
          } else {
            let joined = '';
            for (let ri = 0; ri < runs.length; ri++) {
              const run = runs[ri];
              if (typeof run.text !== 'string') {
                issues.push(`${label}: text.runs[${ri}].text must be a string`);
                continue;
              }
              joined += run.text;
              if (run.color !== undefined && (!Array.isArray(run.color) || run.color.length !== 3 || (run.color as unknown[]).some((v) => !Number.isFinite(v) || (v as number) < 0 || (v as number) > 255))) {
                issues.push(`${label}: text.runs[${ri}].color must be [r,g,b] in 0..255`);
              }
              if (run.size !== undefined && (typeof run.size !== 'number' || !Number.isFinite(run.size) || run.size < 1 || run.size > 1000)) {
                issues.push(`${label}: text.runs[${ri}].size must be in 1..1000`);
              }
              if (run.font !== undefined && (typeof run.font !== 'string' || !run.font)) {
                issues.push(`${label}: text.runs[${ri}].font must be a non-empty string`);
              }
            }
            if (typeof t.content === 'string' && joined !== t.content) {
              issues.push(`${label}: text.runs concatenated must equal text.content`);
            }
          }
        }
      }
      if (layer.shape !== undefined) {
        const s = layer.shape as Record<string, unknown>;
        if (s.kind !== 'rect' && s.kind !== 'roundrect' && s.kind !== 'ellipse' && s.kind !== 'line' && s.kind !== 'path') {
          issues.push(`${label}: shape.kind must be rect | roundrect | ellipse | line | path`);
        } else {
          for (const k of ['x0', 'y0', 'x1', 'y1'] as const) {
            if (!Number.isFinite(s[k])) issues.push(`${label}: shape.${k} must be finite`);
          }
          const col = s.color as unknown;
          if (!Array.isArray(col) || col.length !== 3 || col.some((v) => !Number.isFinite(v) || v < 0 || v > 255)) {
            issues.push(`${label}: shape.color must be [r,g,b] in 0..255`);
          }
          if (s.radius !== undefined && (typeof s.radius !== 'number' || !Number.isFinite(s.radius) || s.radius < 0)) {
            issues.push(`${label}: shape.radius must be >= 0`);
          }
          if (s.lineWidth !== undefined && (typeof s.lineWidth !== 'number' || !Number.isFinite(s.lineWidth) || s.lineWidth < 1 || s.lineWidth > 5000)) {
            issues.push(`${label}: shape.lineWidth must be in 1..5000`);
          }
          if (s.lineStyle !== undefined && s.lineStyle !== 'solid' && s.lineStyle !== 'dashed' && s.lineStyle !== 'dotted') {
            issues.push(`${label}: shape.lineStyle must be solid | dashed | dotted`);
          }
          if (s.lineCap !== undefined && s.lineCap !== 'butt' && s.lineCap !== 'round' && s.lineCap !== 'square') {
            issues.push(`${label}: shape.lineCap must be butt | round | square`);
          }
          if (s.kind === 'path') {
            const pts = s.points;
            const badPt = (p: unknown): boolean => {
              const q = p as Record<string, unknown>;
              return typeof q !== 'object' || q === null || !Number.isFinite(q.x) || !Number.isFinite(q.y);
            };
            const badHandle = (p: Record<string, unknown>, key: string): boolean => {
              const h = p[key] as Record<string, unknown> | undefined;
              return h !== undefined && (typeof h !== 'object' || h === null || !Number.isFinite(h.x) || !Number.isFinite(h.y));
            };
            const badAnchors = (arr: unknown): boolean => !Array.isArray(arr) || arr.length < 3 || (arr as Array<Record<string, unknown>>).some((q) => {
              return typeof q !== 'object' || q === null || !Number.isFinite(q.x) || !Number.isFinite(q.y) || badHandle(q, 'h1') || badHandle(q, 'h2');
            });
            // subpaths (v10) is the geometry of record; `points` is the
            // single-subpath shorthand and only REQUIRED without subpaths
            if (badAnchors(pts) && pts !== undefined) {
              issues.push(`${label}: shape.points must be >= 3 anchors with finite {x,y} and optional finite handles`);
            }
            if (pts === undefined && s.subpaths === undefined) {
              issues.push(`${label}: shape.points must be >= 3 anchors with finite {x,y} and optional finite handles`);
            }
            const subs = s.subpaths;
            if (subs !== undefined) {
              if (!Array.isArray(subs) || subs.length === 0) {
                issues.push(`${label}: shape.subpaths must be a non-empty array when present`);
              } else {
                subs.forEach((sb, k) => {
                  const sub = sb as Record<string, unknown>;
                  if (sub.op !== 'combine' && sub.op !== 'subtract' && sub.op !== 'intersect' && sub.op !== 'exclude') {
                    issues.push(`${label}: shape.subpaths[${k}].op must be combine | subtract | intersect | exclude`);
                  }
                  if (badAnchors(sub.points)) {
                    issues.push(`${label}: shape.subpaths[${k}].points must be >= 3 anchors with finite {x,y} and optional finite handles`);
                  }
                });
              }
            }
            const stroke = s.stroke;
            if (stroke !== undefined) {
              const st = stroke as Record<string, unknown>;
              if (!isFiniteNumber(st.width) || (st.width as number) < 1 || (st.width as number) > 500) {
                issues.push(`${label}: shape.stroke.width must be in 1..500 (layer-local px)`);
              }
              if (!Array.isArray(st.color) || (st.color as unknown[]).length !== 3 || !(st.color as unknown[]).every((c) => isFiniteNumber(c) && (c as number) >= 0 && (c as number) <= 255)) {
                issues.push(`${label}: shape.stroke.color must be [r,g,b] in 0..255`);
              }
              if (st.align !== undefined && st.align !== 'center' && st.align !== 'inside' && st.align !== 'outside') {
                issues.push(`${label}: shape.stroke.align must be center | inside | outside`);
              }
              if (st.style !== undefined && st.style !== 'solid' && st.style !== 'dashed' && st.style !== 'dotted') {
                issues.push(`${label}: shape.stroke.style must be solid | dashed | dotted`);
              }
            }
          }
        }
      }
    });

    // clipTo targets must exist, be non-group, and chains must stay short
    if (Array.isArray(layers)) {
      const byId = new Map<string, Record<string, unknown>>();
      layers.forEach((raw) => {
        const layer = raw as Record<string, unknown>;
        if (typeof layer.id === 'string') byId.set(layer.id, layer);
      });
      layers.forEach((raw, i) => {
        const layer = raw as Record<string, unknown>;
        if (typeof layer.clipTo !== 'string') return;
        const target = byId.get(layer.clipTo);
        if (!target) {
          issues.push(`layers[${i}]: clipTo references missing layer "${layer.clipTo}"`);
          return;
        }
        if (target.isGroup === true) issues.push(`layers[${i}]: clipTo must reference a non-group layer`);
        // walk the chain up to 256 hops — cycles and long chains are rejected
        let cur = layer as Record<string, unknown>;
        for (let hop = 0; hop < 256 && typeof cur.clipTo === 'string'; hop++) {
          const next = byId.get(cur.clipTo as string);
          if (!next) break;
          if (next === raw) {
            issues.push(`layers[${i}]: clipTo chain forms a cycle at "${layer.id}"`);
            break;
          }
          cur = next;
        }
      });
      // live-mask sources must be real pixel layers and the chain must be a DAG
      layers.forEach((raw, i) => {
        const layer = raw as Record<string, unknown>;
        if (typeof layer.maskSourceId !== 'string') return;
        const source = byId.get(layer.maskSourceId);
        if (!source) {
          issues.push(`layers[${i}]: maskSourceId references missing layer "${layer.maskSourceId}"`);
          return;
        }
        if (source.isGroup === true) issues.push(`layers[${i}]: maskSourceId must reference a non-group layer`);
        if (source.kind === 'adjustment') issues.push(`layers[${i}]: maskSourceId must reference a pixel layer`);
        let cur = layer as Record<string, unknown>;
        for (let hop = 0; hop < 256 && typeof cur.maskSourceId === 'string'; hop++) {
          const next = byId.get(cur.maskSourceId as string);
          if (!next) break;
          if (next === raw) {
            issues.push(`layers[${i}]: maskSourceId chain forms a cycle at "${layer.id}"`);
            break;
          }
          cur = next;
        }
      });
    }
  }

  const guides = doc.guides as unknown;
  if (guides !== undefined) {
    if (!Array.isArray(guides) || guides.length > 1000) {
      issues.push('guides must be an array of at most 1000 entries');
    } else {
      guides.forEach((g, i) => {
        const guide = g as Record<string, unknown>;
        if (typeof guide.id !== 'string' || guide.id.length === 0) issues.push(`guides[${i}].id must be a non-empty string`);
        if (guide.axis !== 'horizontal' && guide.axis !== 'vertical') issues.push(`guides[${i}].axis must be "horizontal" or "vertical"`);
        if (!isFiniteNumber(guide.position) || Math.abs(guide.position as number) > 1_000_000) issues.push(`guides[${i}].position must be within ±1,000,000`);
      });
    }
  }

  // v12: the document timeline (Genesis 时间维)
  const tl = doc.timeline;
  if (tl !== undefined) {
    if ((doc.version as number) < 12) {
      issues.push('doc.timeline requires version 12');
    }
    const t12 = tl as Record<string, unknown>;
    if (typeof t12 !== 'object' || t12 === null) {
      issues.push('timeline must be an object');
    } else {
      if (!Number.isInteger(t12.fps) || (t12.fps as number) < 1 || (t12.fps as number) > 120) issues.push('timeline.fps must be an integer in [1, 120]');
      if (!Number.isInteger(t12.frameCount) || (t12.frameCount as number) < 1 || (t12.frameCount as number) > LIMITS.animMaxFrames) issues.push(`timeline.frameCount must be an integer in [1, ${LIMITS.animMaxFrames}]`);
      if (!Number.isInteger(t12.loopCount) || (t12.loopCount as number) < 0 || (t12.loopCount as number) > 65535) issues.push('timeline.loopCount must be an integer in [0, 65535]');
    }
  }

  // v12: named palettes (Genesis 色板) — hex colors as data
  const swatches = doc.swatches;
  if (swatches !== undefined) {
    if ((doc.version as number) < 12) {
      issues.push('doc.swatches require version 12');
    }
    if (!Array.isArray(swatches) || swatches.length > 256) {
      issues.push('swatches must be an array of at most 256 entries');
    } else {
      const seen = new Set<string>();
      swatches.forEach((s, i) => {
        const sw = s as Record<string, unknown>;
        if (typeof sw.name !== 'string' || sw.name.length < 1 || sw.name.length > 80) {
          issues.push(`swatches[${i}].name must be 1..80 chars`);
        } else if (seen.has(sw.name)) {
          issues.push(`swatches[${i}].name "${sw.name}" is duplicated`);
        } else seen.add(sw.name);
        if (!Array.isArray(sw.colors) || (sw.colors as unknown[]).length < 1 || (sw.colors as unknown[]).length > 64) {
          issues.push(`swatches[${i}].colors must hold 1..64 entries`);
        } else {
          (sw.colors as unknown[]).forEach((c, ci) => {
            if (typeof c !== 'string' || !/^#[0-9a-fA-F]{3}([0-9a-fA-F]{3})?$/.test(c)) {
              issues.push(`swatches[${i}].colors[${ci}] must be #rgb or #rrggbb`);
            }
          });
        }
      });
    }
  }

  // v10: document-level saved paths (路径 panel) — geometry in doc px
  const paths = doc.paths;
  if (paths !== undefined) {
    if (!Array.isArray(paths) || paths.length > 1000) {
      issues.push('paths must be an array of at most 1000 entries');
    } else {
      const ids = new Set<string>();
      paths.forEach((p, i) => {
        const path = p as Record<string, unknown>;
        if (typeof path.id !== 'string' || path.id.length === 0) issues.push(`paths[${i}].id must be a non-empty string`);
        else if (ids.has(path.id)) issues.push(`paths[${i}].id "${path.id}" is duplicated`);
        else ids.add(path.id);
        if (typeof path.name !== 'string' || path.name.length === 0 || path.name.length > 80) {
          issues.push(`paths[${i}].name must be a string of 1..80 chars`);
        }
        const subs = path.subpaths;
        if (!Array.isArray(subs) || subs.length === 0) {
          issues.push(`paths[${i}].subpaths must be a non-empty array`);
        } else {
          subs.forEach((sb, k) => {
            const sub = sb as Record<string, unknown>;
            if (sub.op !== 'combine' && sub.op !== 'subtract' && sub.op !== 'intersect' && sub.op !== 'exclude') {
              issues.push(`paths[${i}].subpaths[${k}].op must be combine | subtract | intersect | exclude`);
            }
            const sp = sub.points;
            // >= 2 anchors (T16): doc paths carry STROKES too now — a
            // PowerStroke ribbon / an erase split legitimately has two
            // anchors; fills skip <3 at rasterization time as before
            const bad = !Array.isArray(sp) || sp.length < 2 || (sp as Array<Record<string, unknown>>).some((q) => {
              const badH = (key: string): boolean => {
                const h = q[key] as Record<string, unknown> | undefined;
                return h !== undefined && (typeof h !== 'object' || h === null || !Number.isFinite(h.x) || !Number.isFinite(h.y));
              };
              return typeof q !== 'object' || q === null || !Number.isFinite(q.x) || !Number.isFinite(q.y) || badH('h1') || badH('h2');
            });
            if (bad) issues.push(`paths[${i}].subpaths[${k}].points must be >= 2 anchors with finite {x,y} and optional finite handles`);
          });
        }
      });
    }
  }

  if (issues.length > 0) throw new CompoValidationError(issues);
}

function validateEffects(effects: unknown, label: string, issues: string[], version: number): void {
  if (typeof effects !== 'object' || effects === null) {
    issues.push(`${label}: effects must be an object`);
    return;
  }
  const e = effects as Record<string, unknown>;
  const color = (v: unknown, what: string): void => {
    if (!Array.isArray(v) || v.length !== 3 || !v.every((c) => isFiniteNumber(c) && c >= 0 && c <= 255)) {
      issues.push(`${label}: ${what} must be [r,g,b] in 0..255`);
    }
  };
  const num = (v: unknown, what: string, lo: number, hi: number): void => {
    if (!isFiniteNumber(v) || (v as number) < lo || (v as number) > hi) {
      issues.push(`${label}: ${what} must be in [${lo}, ${hi}]`);
    }
  };
  if (e.stroke !== undefined) {
    const s = e.stroke as Record<string, unknown>;
    num(s.size, 'effects.stroke.size', 0, 500);
    color(s.color, 'effects.stroke.color');
    num(s.opacity, 'effects.stroke.opacity', 0, 1);
    if (typeof s.inside !== 'boolean') issues.push(`${label}: effects.stroke.inside must be boolean`);
    if (s.position !== undefined && s.position !== 'inside' && s.position !== 'center' && s.position !== 'outside') {
      issues.push(`${label}: effects.stroke.position must be "inside" | "center" | "outside"`);
    }
  }
  for (const k of ['shadow', 'innerShadow'] as const) {
    if (e[k] !== undefined) {
      const s = e[k] as Record<string, unknown>;
      num(s.angle, `effects.${k}.angle`, -360, 360);
      num(s.distance, `effects.${k}.distance`, 0, 2000);
      num(s.blur, `effects.${k}.blur`, 0, 500);
      color(s.color, `effects.${k}.color`);
      num(s.opacity, `effects.${k}.opacity`, 0, 1);
    }
  }
  if (e.colorOverlay !== undefined) {
    const s = e.colorOverlay as Record<string, unknown>;
    color(s.color, 'effects.colorOverlay.color');
    num(s.opacity, 'effects.colorOverlay.opacity', 0, 1);
  }
  for (const k of ['outerGlow', 'innerGlow'] as const) {
    if (e[k] !== undefined) {
      const s = e[k] as Record<string, unknown>;
      num(s.size, `effects.${k}.size`, 0, 500);
      color(s.color, `effects.${k}.color`);
      num(s.opacity, `effects.${k}.opacity`, 0, 1);
      if (s.spread !== undefined) num(s.spread as number, `effects.${k}.spread`, 0, 1);
      if (s.range !== undefined) num(s.range as number, `effects.${k}.range`, 0.01, 1);
      if (s.technique !== undefined && s.technique !== 'softer' && s.technique !== 'precise') {
        issues.push(`${label}: effects.${k}.technique must be "softer" | "precise"`);
      }
      if (s.blend !== undefined && s.blend !== 'normal' && s.blend !== 'screen') {
        issues.push(`${label}: effects.${k}.blend must be "normal" | "screen"`);
      }
      if (s.source !== undefined && s.source !== 'edge' && s.source !== 'center') {
        issues.push(`${label}: effects.${k}.source must be "edge" | "center"`);
      }
      const curveCheck = (name: string, cv: unknown): void => {
        if (cv === undefined) return;
        const arr = cv as Array<{ x?: unknown; y?: unknown }>;
        if (!Array.isArray(arr) || arr.length < 2 || !arr.every(pt => isFiniteNumber(pt.x) && isFiniteNumber(pt.y))) {
          issues.push(`${label}: effects.${k}.${name} must be >= 2 {x,y} points`);
        }
      };
      curveCheck('contour', s.contour);
      if (s.gradient !== undefined) {
        const stops = (s.gradient as Record<string, unknown>).stops;
        if (!Array.isArray(stops) || stops.length < 2) {
          issues.push(`${label}: effects.${k}.gradient.stops needs ≥2 stops`);
        } else {
          for (const st of stops as Array<Record<string, unknown>>) {
            num(st.pos, `effects.${k}.gradient.stops[].pos`, 0, 1);
            color(st.color, `effects.${k}.gradient.stops[].color`);
          }
        }
      }
    }
  }
  if (e.patternOverlay !== undefined) {
    const s = e.patternOverlay as Record<string, unknown>;
    if (typeof s.patternFile !== 'string' || s.patternFile.length === 0) {
      issues.push(`${label}: effects.patternOverlay.patternFile must be a non-empty string`);
    }
    num(s.scale, 'effects.patternOverlay.scale', 1, 1000);
    num(s.opacity, 'effects.patternOverlay.opacity', 0, 1);
    if (s.blend !== undefined && !BLEND_MODES.includes(s.blend as never)) {
      issues.push(`${label}: effects.patternOverlay.blend must be a blend mode`);
    }
  }
  if (e.gradientOverlay !== undefined) {
    const s = e.gradientOverlay as Record<string, unknown>;
    num(s.angle, 'effects.gradientOverlay.angle', -360, 360);
    num(s.opacity, 'effects.gradientOverlay.opacity', 0, 1);
    const stops = s.stops;
    if (!Array.isArray(stops) || stops.length < 2) {
      issues.push(`${label}: effects.gradientOverlay.stops needs ≥2 stops`);
    } else {
      let prev = -1;
      for (const st of stops as Array<Record<string, unknown>>) {
        num(st.pos, 'effects.gradientOverlay.stops[].pos', 0, 1);
        color(st.color, 'effects.gradientOverlay.stops[].color');
        // v11: per-stop opacity (PS's gradient opacityStops) — default 1
        if (st.a !== undefined) {
          num(st.a, 'effects.gradientOverlay.stops[].a', 0, 1);
          if (isFiniteNumber(st.a) && version < 11) {
            issues.push(`${label}: effects.gradientOverlay per-stop alpha (a) requires version 11`);
          }
        }
        if (isFiniteNumber(st.pos) && (st.pos as number) < prev) {
          issues.push(`${label}: effects.gradientOverlay.stops must be ascending by pos`);
        }
        if (isFiniteNumber(st.pos)) prev = st.pos as number;
      }
    }
  }
  if (e.satin !== undefined) {
    const s = e.satin as Record<string, unknown>;
    num(s.angle, 'effects.satin.angle', -360, 360);
    num(s.distance, 'effects.satin.distance', 0, 2000);
    num(s.blur, 'effects.satin.blur', 0, 500);
    color(s.color, 'effects.satin.color');
    num(s.opacity, 'effects.satin.opacity', 0, 1);
    if (s.blend !== undefined && s.blend !== 'normal' && s.blend !== 'multiply' && s.blend !== 'screen') {
      issues.push(`${label}: effects.satin.blend must be "normal" | "multiply" | "screen"`);
    }
    if (s.invert !== undefined && typeof s.invert !== 'boolean') {
      issues.push(`${label}: effects.satin.invert must be boolean`);
    }
    if (s.contour !== undefined) {
      const cv = s.contour as Array<{ x?: unknown; y?: unknown }>;
      if (!Array.isArray(cv) || cv.length < 2 || !cv.every(pt => isFiniteNumber(pt.x) && isFiniteNumber(pt.y))) {
        issues.push(`${label}: effects.satin.contour must be >= 2 {x,y} points`);
      }
    }
  }
  if (e.bevelEmboss !== undefined) {
    const s = e.bevelEmboss as Record<string, unknown>;
    if (s.style !== 'outer' && s.style !== 'inner' && s.style !== 'emboss' && s.style !== 'pillow' && s.style !== 'stroke') {
      issues.push(`${label}: effects.bevelEmboss.style must be "outer" | "inner" | "emboss" | "pillow" | "stroke"`);
    }
    if (s.altitude !== undefined) num(s.altitude as number, 'effects.bevelEmboss.altitude', 0, 90);
    if (s.soften !== undefined) num(s.soften as number, 'effects.bevelEmboss.soften', 0, 100);
    if (s.contour !== undefined) {
      const cv = s.contour as Array<{ x?: unknown; y?: unknown }>;
      if (!Array.isArray(cv) || cv.length < 2 || !cv.every(pt => isFiniteNumber(pt.x) && isFiniteNumber(pt.y))) {
        issues.push(`${label}: effects.bevelEmboss.contour must be >= 2 {x,y} points`);
      }
    }
    if (s.glossContour !== undefined) {
      const cv = s.glossContour as Array<{ x?: unknown; y?: unknown }>;
      if (!Array.isArray(cv) || cv.length < 2 || !cv.every(pt => isFiniteNumber(pt.x) && isFiniteNumber(pt.y))) {
        issues.push(`${label}: effects.bevelEmboss.glossContour must be >= 2 {x,y} points`);
      }
    }
    if (s.contourRange !== undefined) num(s.contourRange as number, 'effects.bevelEmboss.contourRange', 0.01, 1);
    num(s.size, 'effects.bevelEmboss.size', 0, 500);
    num(s.depth, 'effects.bevelEmboss.depth', 0, 1000);
    num(s.angle, 'effects.bevelEmboss.angle', -360, 360);
    color(s.highlightColor, 'effects.bevelEmboss.highlightColor');
    color(s.shadowColor, 'effects.bevelEmboss.shadowColor');
    num(s.opacity, 'effects.bevelEmboss.opacity', 0, 1);
    if (s.highlightOpacity !== undefined) num(s.highlightOpacity as number, 'effects.bevelEmboss.highlightOpacity', 0, 1);
    if (s.shadowOpacity !== undefined) num(s.shadowOpacity as number, 'effects.bevelEmboss.shadowOpacity', 0, 1);
    if (s.highlightBlend !== undefined && !BLEND_MODES.includes(s.highlightBlend as never)) {
      issues.push(`${label}: effects.bevelEmboss.highlightBlend must be a blend mode`);
    }
    if (s.shadowBlend !== undefined && !BLEND_MODES.includes(s.shadowBlend as never)) {
      issues.push(`${label}: effects.bevelEmboss.shadowBlend must be a blend mode`);
    }
  }
}

export function loadProject(root: string): LoadedProject {
  const absRoot = resolve(root);
  const manifestPath = resolve(absRoot, 'manifest.json');
  if (!existsSync(manifestPath)) {
    throw new CompoValidationError([`manifest.json not found in ${absRoot}`]);
  }
  const raw = readFileSync(manifestPath);
  if (raw.byteLength > LIMITS.manifestBytes) {
    throw new CompoValidationError([`manifest.json exceeds ${LIMITS.manifestBytes} bytes`]);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.toString('utf8'));
  } catch (e) {
    throw new CompoValidationError([`manifest.json is not valid JSON: ${(e as Error).message}`]);
  }
  validateProject(absRoot, parsed);
  return { root: absRoot, manifest: parsed };
}
