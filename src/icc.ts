/**
 * A minimal ICC profile reader — enough for CMYK output profiles: header +
 * tag table, lut16Type ('mft2') and lutAToBType ('mAB ') / lutBToAType
 * ('mBA ') pipelines with curve/parametric curves, matrix and multilinear
 * CLUT evaluation, and the legacy 16-bit Lab PCS encoding (ICC v2).
 * Windows ships SWOP (RSWOP.icm) in System32/spool/drivers/color on every
 * machine, so the CPU baseline needs no downloads; user profiles load the
 * same way. Pure typed-array code — Node and the browser editor both run
 * it.
 */

export interface IccLut16 {
  kind: 'mft2';
  inputChannels: number;
  outputChannels: number;
  grid: number;
  /** s15.16 numbers, row-major 3×3 (applied to XYZ-style inputs only) */
  matrix: number[];
  inputEntries: number;
  outputEntries: number;
  inputTables: Uint16Array;
  clut: Uint16Array;
  outputTables: Uint16Array;
}

/** One ICC curve: the identity, a power, a table, or a parametric
 *  segment set (ICC v4 parametricCurveType types 0–4). */
export type IccCurve =
  | { kind: 'id' }
  | { kind: 'gamma'; g: number }
  | { kind: 'table'; table: Float32Array }
  | { kind: 'para'; fn: number; p: number[] };

export interface IccLutAB {
  kind: 'mAB' | 'mBA';
  inputChannels: number;
  outputChannels: number;
  /** processing elements, each optional (offset 0 = absent) */
  aCurves: IccCurve[] | null;
  clut: { grid: number[]; precision: number; data: Uint8Array } | null;
  mCurves: IccCurve[] | null;
  /** row-major 3×4 (s15.16): three rows, constant column last */
  matrix: number[] | null;
  bCurves: IccCurve[] | null;
}

export type IccTransform = IccLut16 | IccLutAB;

export interface IccProfile {
  version: number;
  deviceClass: string;
  colorSpace: string;
  pcs: string;
  description: string;
  /** media white/black from wtpt/bkpt (D50-adapted XYZ as stored) */
  white: [number, number, number] | null;
  black: [number, number, number] | null;
  /** intent slot 0..3 → pipeline */
  a2b: Map<number, IccTransform>;
  b2a: Map<number, IccTransform>;
}

export class IccError extends Error {
  constructor(why: string) {
    super(`bad ICC profile: ${why}`);
  }
}

/* ---- big-endian reads over plain Uint8Arrays (no Buffer: browser-safe) ---- */

const u32 = (b: Uint8Array, at: number): number => (b[at] << 24 | b[at + 1] << 16 | b[at + 2] << 8 | b[at + 3]) >>> 0;
const u16 = (b: Uint8Array, at: number): number => b[at] << 8 | b[at + 1];
const s15_16 = (b: Uint8Array, at: number): number => (u32(b, at) | 0) / 65536;
const sig = (b: Uint8Array, at: number, n = 4): string => {
  let s = '';
  for (let i = 0; i < n; i++) s += String.fromCharCode(b[at + i]);
  return s;
};
const xyzTag = (b: Uint8Array, at: number): [number, number, number] => [
  s15_16(b, at + 8), s15_16(b, at + 12), s15_16(b, at + 16),
];

/** Parses an ICC profile; throws IccError on anything malformed/unsupported. */
export function parseIcc(bytes: Uint8Array): IccProfile {
  const b = bytes;
  if (b.length < 132) throw new IccError('too small');
  if (sig(b, 36) !== 'acsp') throw new IccError('missing acsp signature');
  const version = b[8];
  const deviceClass = sig(b, 12).trim();
  const colorSpace = sig(b, 16).trim();
  const pcs = sig(b, 20).trim();

  const n = u32(b, 128);
  if (n > 1024) throw new IccError(`tag count ${n}`);
  const tags = new Map<string, [number, number]>();
  for (let i = 0; i < n; i++) {
    const at = 132 + i * 12;
    tags.set(sig(b, at), [u32(b, at + 4), u32(b, at + 8)]);
  }

  const profile: IccProfile = {
    version, deviceClass, colorSpace, pcs,
    description: '',
    white: null, black: null,
    a2b: new Map(), b2a: new Map(),
  };

  const desc = tags.get('desc');
  if (desc) {
    const [off] = desc;
    if (sig(b, off) === 'desc') {
      // ASCII description: length-prefixed at +8
      const len = Math.min(256, u32(b, off + 8));
      profile.description = sig(b, off + 12, Math.max(0, len - 1)).trim();
    } else if (sig(b, off) === 'mluc') {
      const count = u32(b, off + 8);
      if (count > 0) {
        const len = u32(b, off + 20);
        const off2 = off + u32(b, off + 24);
        let text = '';
        for (let i = 0; i + 1 < len; i += 2) text += String.fromCharCode(u16(b, off2 + i));
        profile.description = text.replace(/\0.*$/, '').trim();
      }
    }
  }
  const isXyz = (at: number): boolean => {
    const s = sig(b, at);
    return s === 'XYZ ' || s === 'xyz ';
  };
  const wtpt = tags.get('wtpt');
  if (wtpt && isXyz(wtpt[0])) profile.white = xyzTag(b, wtpt[0]);
  const bkpt = tags.get('bkpt');
  if (bkpt && isXyz(bkpt[0])) profile.black = xyzTag(b, bkpt[0]);

  for (const slot of [0, 1, 2] as const) {
    const a2b = tags.get(`A2B${slot}`);
    if (a2b) profile.a2b.set(slot, parseTransform(b, a2b[0], a2b[1]));
    const b2a = tags.get(`B2A${slot}`);
    if (b2a) profile.b2a.set(slot, parseTransform(b, b2a[0], b2a[1]));
  }
  if (profile.a2b.size === 0) throw new IccError('no A2B/B2A pipeline tags found');
  return profile;
}

function parseTransform(b: Uint8Array, off: number, size: number): IccTransform {
  const type = sig(b, off);
  if (type === 'mft2') return parseLut16(b, off, size);
  if (type === 'mAB ' || type === 'mBA ') return parseLutAB(b, off, size, type === 'mAB ' ? 'mAB' : 'mBA');
  throw new IccError(`tag type ${type} not supported (lut16 'mft2', 'mAB ', 'mBA ' only)`);
}

function parseLut16(b: Uint8Array, off: number, size: number): IccLut16 {
  const inputChannels = b[off + 8];
  const outputChannels = b[off + 9];
  const grid = b[off + 10];
  if (inputChannels < 1 || inputChannels > 4 || outputChannels < 1 || outputChannels > 4 || grid < 2) {
    throw new IccError(`lut16 shape ${inputChannels}→${outputChannels} grid ${grid}`);
  }
  const matrix = [
    s15_16(b, off + 12), s15_16(b, off + 16), s15_16(b, off + 20),
    s15_16(b, off + 24), s15_16(b, off + 28), s15_16(b, off + 32),
    s15_16(b, off + 36), s15_16(b, off + 40), s15_16(b, off + 44),
  ];
  const at = off + 48;
  const inputEntries = Math.max(2, u16(b, at));
  const outputEntries = Math.max(2, u16(b, at + 2));
  let p = at + 4;
  const cells = Math.pow(grid, inputChannels);
  const want = inputChannels * inputEntries + cells * outputChannels + outputChannels * outputEntries;
  if (p + want * 2 > off + size + 2) throw new IccError('lut16 tables overflow the tag');
  const inputTables = new Uint16Array(inputChannels * inputEntries);
  for (let i = 0; i < inputTables.length; i++) inputTables[i] = u16(b, p + i * 2);
  p += inputTables.length * 2;
  const clut = new Uint16Array(cells * outputChannels);
  for (let i = 0; i < clut.length; i++) clut[i] = u16(b, p + i * 2);
  p += clut.length * 2;
  const outputTables = new Uint16Array(outputChannels * outputEntries);
  for (let i = 0; i < outputTables.length; i++) outputTables[i] = u16(b, p + i * 2);
  return { kind: 'mft2', inputChannels, outputChannels, grid, matrix, inputEntries, outputEntries, inputTables, clut, outputTables };
}

/* ---- curves (curveType / parametricCurveType) ---- */

function parseOneCurve(b: Uint8Array, off: number, end: number): IccCurve {
  const type = sig(b, off);
  if (type === 'curv') {
    const count = u32(b, off + 8);
    if (count === 0) return { kind: 'id' };
    if (count === 1) return { kind: 'gamma', g: u16(b, off + 12) / 256 };
    const table = new Float32Array(count);
    for (let i = 0; i < count; i++) table[i] = u16(b, off + 12 + i * 2) / 65535;
    return { kind: 'table', table };
  }
  if (type === 'para') {
    const fn = u16(b, off + 8);
    const paramCount = [1, 3, 4, 5, 7][fn];
    if (paramCount === undefined) throw new IccError(`parametric curve type ${fn}`);
    const p: number[] = [];
    for (let i = 0; i < paramCount; i++) p.push(s15_16(b, off + 12 + i * 4));
    return { kind: 'para', fn, p };
  }
  throw new IccError(`curve type ${type} at ${off} (curv/para only, ends ${end})`);
}

/** `n` consecutive curves starting at `off` (element sets in mAB tags). */
function parseCurveSet(b: Uint8Array, off: number, n: number, end: number): IccCurve[] {
  const out: IccCurve[] = [];
  let at = off;
  for (let i = 0; i < n; i++) {
    if (at + 12 > end) throw new IccError(`curve set truncated at channel ${i}`);
    out.push(parseOneCurve(b, at, end));
    const type = sig(b, at);
    at += type === 'para' ? 12 + [1, 3, 4, 5, 7][u16(b, at + 8)] * 4 : 12 + u32(b, at + 8) * 2;
  }
  return out;
}

function parseLutAB(b: Uint8Array, off: number, size: number, type: 'mAB' | 'mBA'): IccLutAB {
  const inputChannels = b[off + 8];
  const outputChannels = b[off + 9];
  if (inputChannels < 1 || inputChannels > 4 || outputChannels < 1 || outputChannels > 4) {
    throw new IccError(`${type} shape ${inputChannels}→${outputChannels}`);
  }
  const end = off + size;
  // element offsets are relative to the tag start; 0 = element absent. mBA
  // (BtoA) keeps the same slots but the pipeline runs in reverse.
  const curveCount = type === 'mAB' ? outputChannels : inputChannels;
  const bAt = u32(b, off + 10);
  const matrixAt = u32(b, off + 14);
  const mAt = u32(b, off + 18);
  const clutAt = u32(b, off + 22);
  const aAt = u32(b, off + 26);

  let clut: IccLutAB['clut'] = null;
  if (clutAt) {
    const at = off + clutAt;
    const grid: number[] = [];
    for (let c = 0; c < inputChannels; c++) {
      const g = b[at + c];
      if (g < 2) throw new IccError(`mAB clut grid ${g}`);
      grid.push(g);
    }
    // grid points pad to a 4-byte boundary of the clut element itself, then
    // precision + 3 reserved, then the samples
    const dataAt = at + inputChannels + ((4 - (inputChannels % 4)) % 4);
    const precision = b[dataAt];
    if (precision !== 1 && precision !== 2 && precision !== 4) throw new IccError(`mAB clut precision ${precision}`);
    let cells = outputChannels;
    for (const g of grid) cells *= g;
    const bytes = precision === 1 ? 1 : precision === 2 ? 2 : 4;
    clut = { grid, precision, data: b.subarray(dataAt + 4, dataAt + 4 + cells * bytes) };
  }
  let matrix: number[] | null = null;
  if (matrixAt) {
    matrix = [];
    for (let i = 0; i < 12; i++) matrix.push(s15_16(b, off + matrixAt + i * 4));
  }
  return {
    kind: type, inputChannels, outputChannels,
    aCurves: aAt ? parseCurveSet(b, off + aAt, type === 'mAB' ? inputChannels : outputChannels, end) : null,
    clut, mCurves: mAt ? parseCurveSet(b, off + mAt, curveCount, end) : null,
    matrix,
    bCurves: bAt ? parseCurveSet(b, off + bAt, curveCount, end) : null,
  };
}

const sampleCurve = (table: Uint16Array, entries: number, t: number): number => {
  const x = Math.min(1, Math.max(0, t)) * (entries - 1);
  const i = Math.min(entries - 2, Math.floor(x));
  return (table[i] + (table[i + 1] - table[i]) * (x - i)) / 65535;
};

const curveApply = (c: IccCurve, t: number): number => {
  const x = Math.min(1, Math.max(0, t));
  switch (c.kind) {
    case 'id': return x;
    case 'gamma': return Math.pow(x, c.g);
    case 'table': {
      const n = c.table.length;
      const fx = x * (n - 1);
      const i = Math.min(n - 2, Math.floor(fx));
      return c.table[i] + (c.table[i + 1] - c.table[i]) * (fx - i);
    }
    case 'para': {
      const [g, a, bb, cc, d, e, f] = c.p;
      switch (c.fn) {
        case 0: return Math.pow(x, g);
        case 1: return x >= -bb / a ? Math.pow(a * x + bb, g) : 0;
        case 2: return x >= -bb / a ? Math.pow(a * x + bb, g) + cc : cc;
        case 3: return x >= d ? Math.pow(a * x + bb, g) : cc * x;
        default: return x >= d ? Math.pow(a * x + bb, g) + e : cc * x + f;
      }
    }
  }
};

/** One CLUT sample, precision-aware (mft2 data is already u16). */
const clutSample = (clut: NonNullable<IccLutAB['clut']>, cell: number, ch: number): number => {
  const i = cell + ch;
  if (clut.precision === 1) return clut.data[i] / 255;
  if (clut.precision === 2) return (clut.data[i * 2] << 8 | clut.data[i * 2 + 1]) / 65535;
  return (clut.data[i * 4] << 24 | clut.data[i * 4 + 1] << 16 | clut.data[i * 4 + 2] << 8 | clut.data[i * 4 + 3]) / 4294967295;
};

/** Multilinear interpolation over an ic-dimensional lattice whose grid may
 *  differ per axis; `lookup(cell, channel)` gives a lattice sample. */
function multilinear(ic: number, grid: number[], coords: number[], base: number[], oc: number,
                     lookup: (cell: number, ch: number) => number): number[] {
  const out = new Array<number>(oc).fill(0);
  const strides = new Array<number>(ic);
  strides[ic - 1] = oc;
  for (let c = ic - 2; c >= 0; c--) strides[c] = strides[c + 1] * grid[c + 1];
  const corners = 1 << ic;
  for (let corner = 0; corner < corners; corner++) {
    let w = 1;
    let cell = 0;
    for (let c = 0; c < ic; c++) {
      const bit = (corner >> c) & 1;
      w *= bit ? coords[c] : 1 - coords[c];
      cell += (base[c] + bit) * strides[c];
    }
    if (w === 0) continue;
    for (let o = 0; o < oc; o++) out[o] += w * lookup(cell, o);
  }
  return out;
}

/** Runs one lut16 pipeline: normalized 0..1 in → out. Order per the spec:
 *  input curves → matrix (3×3, XYZ-PCS inputs only) → CLUT → output curves. */
export function lut16Apply(lut: IccLut16, input: number[]): number[] {
  const { inputChannels: ic, outputChannels: oc, grid } = lut;
  const curved: number[] = [];
  for (let c = 0; c < ic; c++) curved.push(sampleCurve(lut.inputTables.subarray(c * lut.inputEntries, (c + 1) * lut.inputEntries), lut.inputEntries, input[c]));
  const clutIn: number[] = [];
  if (ic === 3) {
    for (let r = 0; r < 3; r++) {
      clutIn.push(lut.matrix[r * 3] * curved[0] + lut.matrix[r * 3 + 1] * curved[1] + lut.matrix[r * 3 + 2] * curved[2]);
    }
  } else {
    for (let c = 0; c < ic; c++) clutIn.push(curved[c]);
  }

  const coords: number[] = [];
  const base: number[] = [];
  for (let c = 0; c < ic; c++) {
    const x = Math.min(1, Math.max(0, clutIn[c])) * (grid - 1);
    base.push(Math.min(grid - 2, Math.floor(x)));
    coords.push(x - Math.min(grid - 2, Math.floor(x)));
  }
  const out = multilinear(ic, new Array<number>(ic).fill(grid), coords, base, oc,
    (cell, ch) => lut.clut[cell + ch] / 65535);
  return out.map((t, o) => sampleCurve(lut.outputTables.subarray(o * lut.outputEntries, (o + 1) * lut.outputEntries), lut.outputEntries, t));
}

/** Runs one mAB/mBA pipeline: normalized 0..1 in → out. mAB processes
 *  A curves → CLUT → M curves → matrix → B curves; mBA runs the same
 *  elements in reverse (B → matrix → M → CLUT → A). */
export function lutABApply(t: IccLutAB, input: number[]): number[] {
  const { inputChannels: ic, outputChannels: oc } = t;
  const first = t.kind === 'mAB' ? t.aCurves : t.bCurves;
  const last = t.kind === 'mAB' ? t.bCurves : t.aCurves;
  let v = input.slice(0, ic);
  if (first) v = v.map((x, c) => curveApply(first[c], x));

  if (t.clut) {
    const cl = t.clut;
    const coords: number[] = [];
    const base: number[] = [];
    for (let c = 0; c < ic; c++) {
      const x = Math.min(1, Math.max(0, v[c])) * (cl.grid[c] - 1);
      base.push(Math.min(cl.grid[c] - 2, Math.floor(x)));
      coords.push(x - Math.min(cl.grid[c] - 2, Math.floor(x)));
    }
    v = multilinear(ic, cl.grid, coords, base, oc, (cell, ch) => clutSample(cl, cell, ch));
  }

  if (t.mCurves) v = v.map((x, c) => curveApply(t.mCurves![c], x));
  if (t.matrix && v.length === 3) {
    const m = t.matrix;
    v = [
      m[0] * v[0] + m[1] * v[1] + m[2] * v[2] + m[3],
      m[4] * v[0] + m[5] * v[1] + m[6] * v[2] + m[7],
      m[8] * v[0] + m[9] * v[1] + m[10] * v[2] + m[11],
    ];
  }
  if (last) v = v.map((x, c) => curveApply(last[c], x));
  return v;
}

/** Runs whichever pipeline a profile tag parsed to. */
export function iccApply(t: IccTransform, input: number[]): number[] {
  return t.kind === 'mft2' ? lut16Apply(t, input) : lutABApply(t, input);
}

/* ---- PCS Lab, legacy ICC v2 16-bit encoding ---- */

/** Lab (L 0..100, ab ±128) → the v2 u16 encoding, as 0..1 lut input. */
export function labToLut16(l: number, a: number, b: number): [number, number, number] {
  // L spans 0..0xff00 of the 0xffff range
  const L = Math.min(100, Math.max(0, l)) / 100 * (0xff00 / 0xffff);
  const A = (Math.min(127.5, Math.max(-128, a)) + 128) / 255;
  const B = (Math.min(127.5, Math.max(-128, b)) + 128) / 255;
  return [L, A, B];
}

/** The v2 u16 lut output (0..1) → Lab. */
export function lut16ToLab(L: number, a: number, b: number): [number, number, number] {
  return [L * (0xffff / 0xff00) * 100, a * 255 - 128, b * 255 - 128];
}
