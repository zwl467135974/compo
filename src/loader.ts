/**
 * Project loading and validation.
 * Mirrors Compositor's safety stance: invalid data is rejected BEFORE render,
 * with every issue collected in one pass (agents fix faster with full lists).
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import {
  BLEND_MODES, FORMAT_ID, FORMAT_VERSION, LIMITS,
  type Adjustment, type Manifest,
} from './types.js';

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

const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp']);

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
      break;
    }
    case 'invert':
      break;
    default:
      issues.push(`${label}: adjustment.type must be exposure | levels | curves | hue-saturation | invert`);
  }
}

export function validateProject(root: string, m: unknown): asserts m is Manifest {
  const issues: string[] = [];
  const doc = m as Record<string, unknown>;

  if (doc.format !== FORMAT_ID) issues.push(`format must be "${FORMAT_ID}"`);
  if (doc.version !== FORMAT_VERSION) issues.push(`version must be ${FORMAT_VERSION} (found ${String(doc.version)})`);

  const canvas = doc.canvas as Record<string, unknown> | undefined;
  if (!canvas || !isFiniteNumber(canvas.width) || !isFiniteNumber(canvas.height)
    || !Number.isInteger(canvas.width) || !Number.isInteger(canvas.height)
    || canvas.width < 1 || canvas.height < 1
    || canvas.width > LIMITS.canvasSide || canvas.height > LIMITS.canvasSide) {
    issues.push(`canvas.width/height must be integers in [1, ${LIMITS.canvasSide}]`);
  }

  const layers = doc.layers;
  if (!Array.isArray(layers)) {
    issues.push('layers must be an array (bottom-to-top order)');
  } else {
    if (layers.length > LIMITS.maxLayers) issues.push(`too many layers (max ${LIMITS.maxLayers})`);
    const seen = new Set<string>();
    layers.forEach((raw, i) => {
      const layer = raw as Record<string, unknown>;
      const label = `layers[${i}]`;
      if (typeof layer?.id !== 'string' || layer.id.length === 0) {
        issues.push(`${label}: id must be a non-empty string`);
        return;
      }
      if (seen.has(layer.id)) issues.push(`${label}: duplicate id "${layer.id}"`);
      seen.add(layer.id);

      if (layer.kind === 'image') {
        const ok = checkSafeFile(root, layer.imageFile, `${label} (${layer.id}) imageFile`, issues);
        if (ok) {
          const ext = String(layer.imageFile).toLowerCase().match(/\.[a-z]+$/)?.[0] ?? '';
          if (!IMAGE_EXTS.has(ext))
            issues.push(`${label}: imageFile must be .png/.jpg/.jpeg/.webp (${String(layer.imageFile)})`);
        }
      } else if (layer.kind === 'adjustment') {
        if (typeof layer.imageFile !== 'undefined')
          issues.push(`${label}: adjustment layers must not carry imageFile`);
        validateAdjustment(layer.adjustment, `${label} (${layer.id})`, issues);
      } else {
        issues.push(`${label}: kind must be "image" or "adjustment"`);
      }

      if (layer.visible !== undefined && typeof layer.visible !== 'boolean')
        issues.push(`${label}: visible must be boolean`);
      if (layer.opacity !== undefined && (!isFiniteNumber(layer.opacity) || layer.opacity < 0 || layer.opacity > 1))
        issues.push(`${label}: opacity must be in [0, 1]`);
      if (layer.blendMode !== undefined) {
        if (!BLEND_MODES.includes(layer.blendMode as never))
          issues.push(`${label}: blendMode must be one of ${BLEND_MODES.join(', ')} (found ${String(layer.blendMode)})`);
        if (layer.kind === 'adjustment' && layer.blendMode !== 'normal')
          issues.push(`${label}: adjustment layers only support blendMode "normal"`);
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
      }
    });
  }

  if (issues.length > 0) throw new CompoValidationError(issues);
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
