/**
 * CMYK for print, from documents that stay RGB — the reference's model
 * (Compositor/IO/CMYK.swift), engine-side: proof of the chosen output
 * profile (what the press gives back, shown on screen), gamut warning
 * (grays where printing would move a color too far), ink values, and CMYK
 * TIFF export. Relative colorimetric, like Photoshop converts by default.
 *
 * Profiles come from the OS: every Windows machine ships SWOP
 * (RSWOP.icm) in System32/spool/drivers/color — no downloads. The
 * reference leans on macOS ColorSync; here the ICC lut16 pipeline runs in
 * our own code (src/icc.ts), which is what makes it cross-platform.
 */
import { lut16Apply, lut16ToLab, labToLut16, parseIcc, type IccProfile } from './icc.js';
import { readdirSync, readFileSync } from 'node:fs';
import { basename, isAbsolute, join, resolve } from 'node:path';

export { parseIcc };
export type { IccProfile };

/* ---- sRGB ↔ XYZ(D50) ↔ Lab ---- */

const srgbToLinear = (v: number): number => {
  const c = Math.min(1, Math.max(0, v));
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
};
const linearToSrgb = (v: number): number => {
  const c = Math.max(0, v);
  return c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
};

/* sRGB linear ↔ XYZ(D50) — the published combined matrices (sRGB primaries
 * Bradford-adapted to the ICC PCS illuminant; white maps white exactly). */
const SRGB_D65_TO_D50 = [
  0.4360747, 0.3850649, 0.1430804,
  0.2225045, 0.7168786, 0.0606169,
  0.0139322, 0.0971045, 0.7141733,
];
const D50_TO_SRGB_D65 = [
  3.1338561, -1.6168667, -0.4906146,
  -0.9787684, 1.9161415, 0.0334540,
  0.0719453, -0.2289914, 1.4052427,
];

export function srgbToLabD50(r: number, g: number, b: number): [number, number, number] {
  const R = srgbToLinear(r), G = srgbToLinear(g), B = srgbToLinear(b);
  const X = SRGB_D65_TO_D50[0] * R + SRGB_D65_TO_D50[1] * G + SRGB_D65_TO_D50[2] * B;
  const Y = SRGB_D65_TO_D50[3] * R + SRGB_D65_TO_D50[4] * G + SRGB_D65_TO_D50[5] * B;
  const Z = SRGB_D65_TO_D50[6] * R + SRGB_D65_TO_D50[7] * G + SRGB_D65_TO_D50[8] * B;
  const f = (t: number): number => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const fx = f(X / 0.9642), fy = f(Y / 1.0), fz = f(Z / 0.8251); // D50 white
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

export function labD50ToSrgb(l: number, a: number, bb: number): [number, number, number] {
  const fy = (l + 16) / 116;
  const fx = fy + a / 500;
  const fz = fy - bb / 200;
  const finv = (t: number): number => (t * t * t > 0.008856 ? t * t * t : (t - 16 / 116) / 7.787);
  const X = finv(fx) * 0.9642, Y = finv(fy) * 1.0, Z = finv(fz) * 0.8251;
  const R = D50_TO_SRGB_D65[0] * X + D50_TO_SRGB_D65[1] * Y + D50_TO_SRGB_D65[2] * Z;
  const G = D50_TO_SRGB_D65[3] * X + D50_TO_SRGB_D65[4] * Y + D50_TO_SRGB_D65[5] * Z;
  const B = D50_TO_SRGB_D65[6] * X + D50_TO_SRGB_D65[7] * Y + D50_TO_SRGB_D65[8] * Z;
  const cl = (v: number): number => Math.min(1, Math.max(0, linearToSrgb(v)));
  return [cl(R), cl(G), cl(B)];
}

/* ---- profile discovery (node fs) ---- */

/** Lists CMYK output profiles found on this machine: Windows' own color
 *  folder (SWOP ships there) plus COMPO_CMYK_PROFILES paths (os-separated). */
export function listCmykProfiles(): Array<{ name: string; path: string; description: string }> {
  const dirs = [
    join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'spool', 'drivers', 'color'),
    ...(process.env.COMPO_CMYK_PROFILES ?? '').split(';').filter(Boolean).map((p) => resolve(p)),
  ];
  const out: Array<{ name: string; path: string; description: string }> = [];
  const seen = new Set<string>();
  for (const dir of dirs) {
    let files: string[] = [];
    try {
      files = readdirSync(dir);
    } catch {
      continue;
    }
    for (const file of files) {
      if (!/\.(icc|icm)$/i.test(file)) continue;
      const path = join(dir, file);
      const key = file.toLowerCase();
      if (seen.has(key)) continue;
      try {
        const bytes = readFileSync(path);
        if (bytes.length < 132) continue;
        if (bytes.toString('latin1', 16, 20).trim() !== 'CMYK') continue;
        const profile = parseIcc(new Uint8Array(bytes));
        seen.add(key);
        out.push({ name: file.replace(/\.(icc|icm)$/i, ''), path, description: profile.description });
      } catch {
        // non-CMYK or unreadable — not a candidate
      }
    }
  }
  out.sort((a, b) => a.name.localeCompare(b.name));
  return out;
}

/** Loads a CMYK profile by name (from listCmykProfiles) or path. */
export function loadCmykProfile(nameOrPath: string): { name: string; path: string; profile: IccProfile } {
  let path = nameOrPath;
  if (!isAbsolute(path)) {
    const hit = listCmykProfiles().find((p) => p.name.toLowerCase() === nameOrPath.toLowerCase());
    if (!hit) throw new Error(`no CMYK profile named "${nameOrPath}" (compo cmyk list shows what's installed)`);
    path = hit.path;
  }
  const profile = parseIcc(new Uint8Array(readFileSync(path)));
  if (profile.colorSpace !== 'CMYK') throw new Error(`${path} is not a CMYK output profile`);
  return { name: basename(path).replace(/\.(icc|icm)$/i, ''), path, profile };
}

/* ---- Lab(D50) ↔ XYZ(D50) ---- */

function labToXyzD50(l: number, a: number, b: number): [number, number, number] {
  const fy = (l + 16) / 116;
  const fx = fy + a / 500;
  const fz = fy - b / 200;
  const finv = (t: number): number => (t * t * t > 0.008856 ? t * t * t : (t - 16 / 116) / 7.787);
  return [finv(fx) * 0.9642, finv(fy) * 1.0, finv(fz) * 0.8251];
}

function xyzToLabD50(X: number, Y: number, Z: number): [number, number, number] {
  const f = (t: number): number => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const fx = f(X / 0.9642), fy = f(Y / 1.0), fz = f(Z / 0.8251);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

/** The profile's paper white as a PCS-white-relative scale (D50 PCS white →
 *  media white), for relative colorimetric in/out. */
function mediaScale(profile: IccProfile): [number, number, number] {
  if (!profile.white) return [1, 1, 1];
  // wtpt is stored D50-adapted; clamp tiny/negative values away
  const safe = (v: number): number => (v > 0.01 ? v : 1);
  return [safe(profile.white[0]) / 0.9642, safe(profile.white[1]) / 1.0, safe(profile.white[2]) / 0.8251];
}

/* ---- the transforms ---- */

const intentSlot = (profile: IccProfile, kind: 'a2b' | 'b2a'): number => {
  const map = kind === 'a2b' ? profile.a2b : profile.b2a;
  // ICC v2 slot 1 is media-relative colorimetric — what Photoshop converts
  // by default; fall back to perceptual (0) when the profile has only that
  return map.has(1) ? 1 : map.has(0) ? 0 : map.keys().next().value as number;
};

/** sRGB 0..255 → ink percentages 0..100 (relative colorimetric through the
 *  profile's B2A pipeline — what Photoshop converts by default; the PCS
 *  white scales onto the profile's paper white first). */
export function rgbToInks(profile: IccProfile, r: number, g: number, b: number): [number, number, number, number] {
  const b2a = profile.b2a.get(intentSlot(profile, 'b2a'));
  if (!b2a) throw new Error('profile has no B2A pipeline');
  const [l0, a0, b0] = srgbToLabD50(r / 255, g / 255, b / 255);
  const [X, Y, Z] = labToXyzD50(l0, a0, b0);
  const s = mediaScale(profile);
  const [l, a, bb] = xyzToLabD50(X * s[0], Y * s[1], Z * s[2]);
  const lutIn = labToLut16(l, a, bb);
  const ink = lut16Apply(b2a, [lutIn[0], lutIn[1], lutIn[2]]);
  return [ink[0] * 100, ink[1] * 100, ink[2] * 100, ink[3] * 100];
}

/** Ink percentages 0..100 → the press's color back in sRGB 0..255 (the A2B
 *  output rescaled paper-white → PCS white, so paper shows as screen white —
 *  the white end of what a CMM's black-point-compensated roundtrip does). */
export function inksToRgb(profile: IccProfile, c: number, m: number, y: number, k: number): [number, number, number] {
  const a2b = profile.a2b.get(intentSlot(profile, 'a2b'));
  if (!a2b) throw new Error('profile has no A2B pipeline');
  const lab = lut16Apply(a2b, [c / 100, m / 100, y / 100, k / 100]);
  const [l, a, bb] = lut16ToLab(lab[0], lab[1], lab[2]);
  const [X, Y, Z] = labToXyzD50(l, a, bb);
  const s = mediaScale(profile);
  const [l2, a2, b2] = xyzToLabD50(X / s[0], Y / s[1], Z / s[2]);
  const [r, g, b] = labD50ToSrgb(l2, a2, b2);
  return [r * 255, g * 255, b * 255];
}

/* ---- proofing (the reference's proofLookups, structure kept) ---- */

export const PROOF_DIMENSION = 33;
export interface ProofLookups {
  /** each lattice RGB color printed back through the press, 0..255 floats */
  proof: Float32Array;
  /** same, but grays (0.5) where the press can't hold the color */
  warning: Float32Array;
  /** colors as they are, grays where printing would move them */
  marked: Float32Array;
}

/** Builds the 33³ proof lookups once per profile (red fastest in the
 *  lattice, matching the reference's layout and 10-gray out-of-gamut rule). */
export function buildProofLookups(profile: IccProfile): ProofLookups {
  const n = PROOF_DIMENSION;
  const count = n * n * n;
  const proof = new Float32Array(count * 4).fill(1);
  const warning = new Float32Array(count * 4).fill(1);
  const marked = new Float32Array(count * 4).fill(1);
  for (let bi = 0; bi < n; bi++) {
    for (let gi = 0; gi < n; gi++) {
      for (let ri = 0; ri < n; ri++) {
        const i = ((bi * n + gi) * n + ri) * 4;
        const level = (idx: number): number => Math.round((idx * 255) / (n - 1));
        const r = level(ri), g = level(gi), b = level(bi);
        const inks = rgbToInks(profile, r, g, b);
        const shown = inksToRgb(profile, inks[0], inks[1], inks[2], inks[3]);
        let off = 0;
        for (let c = 0; c < 3; c++) {
          proof[i + c] = shown[c];
          off = Math.max(off, Math.abs(shown[c] - (c === 0 ? r : c === 1 ? g : b)));
        }
        // out of gamut: printing moves it further than its own rounding there and back would
        const outside = off > 10;
        for (let c = 0; c < 3; c++) {
          warning[i + c] = outside ? 128 : shown[c];
          marked[i + c] = outside ? 128 : (c === 0 ? r : c === 1 ? g : b);
        }
      }
    }
  }
  return { proof, warning, marked };
}

/** Trilinear lookup in one of the 33³ proof tables (rgb 0..255). */
export function proofLookup(table: Float32Array, r: number, g: number, b: number): [number, number, number] {
  const n = PROOF_DIMENSION;
  const fx = Math.min(255, Math.max(0, r)) / 255 * (n - 1);
  const fy = Math.min(255, Math.max(0, g)) / 255 * (n - 1);
  const fz = Math.min(255, Math.max(0, b)) / 255 * (n - 1);
  const i = Math.min(n - 2, Math.floor(fx)), j = Math.min(n - 2, Math.floor(fy)), k = Math.min(n - 2, Math.floor(fz));
  const dx = fx - i, dy = fy - j, dz = fz - k;
  const at = (rr: number, gg: number, bb2: number, ch: number): number =>
    table[((bb2 * n + gg) * n + rr) * 4 + ch];
  const out: number[] = [0, 0, 0];
  for (let ch = 0; ch < 3; ch++) {
    const c00 = at(i, j, k, ch) * (1 - dz) + at(i, j, k + 1, ch) * dz;
    const c01 = at(i, j + 1, k, ch) * (1 - dz) + at(i, j + 1, k + 1, ch) * dz;
    const c10 = at(i + 1, j, k, ch) * (1 - dz) + at(i + 1, j, k + 1, ch) * dz;
    const c11 = at(i + 1, j + 1, k, ch) * (1 - dz) + at(i + 1, j + 1, k + 1, ch) * dz;
    const c0 = c00 * (1 - dy) + c01 * dy;
    const c1 = c10 * (1 - dy) + c11 * dy;
    out[ch] = c0 * (1 - dx) + c1 * dx;
  }
  return out as [number, number, number];
}
