/**
 * A minimal ICC profile reader — enough for CMYK output profiles: header +
 * tag table, lut16Type ('mft2') A2B/B2A pipelines with multilinear CLUT
 * evaluation, and the legacy 16-bit Lab PCS encoding (ICC v2). Windows ships
 * SWOP (RSWOP.icm) in System32/spool/drivers/color on every machine, so the
 * CPU baseline needs no downloads; user profiles load the same way.
 */

export interface IccLut16 {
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
  a2b: Map<number, IccLut16>;
  b2a: Map<number, IccLut16>;
}

export class IccError extends Error {
  constructor(why: string) {
    super(`bad ICC profile: ${why}`);
  }
}

const s15_16 = (b: Buffer, at: number): number => b.readInt32BE(at) / 65536;
const u16 = (b: Buffer, at: number): number => b.readUInt16BE(at);
const xyzTag = (b: Buffer, at: number): [number, number, number] => [
  s15_16(b, at + 8), s15_16(b, at + 12), s15_16(b, at + 16),
];

/** Parses an ICC profile; throws IccError on anything malformed/unsupported. */
export function parseIcc(bytes: Uint8Array): IccProfile {
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (b.length < 132) throw new IccError('too small');
  if (b.toString('latin1', 36, 40) !== 'acsp') throw new IccError('missing acsp signature');
  const version = b[8];
  const deviceClass = b.toString('latin1', 12, 16).trim();
  const colorSpace = b.toString('latin1', 16, 20).trim();
  const pcs = b.toString('latin1', 20, 24).trim();

  const n = b.readUInt32BE(128);
  if (n > 1024) throw new IccError(`tag count ${n}`);
  const tags = new Map<string, [number, number]>();
  for (let i = 0; i < n; i++) {
    const at = 132 + i * 12;
    tags.set(b.toString('latin1', at, at + 4), [b.readUInt32BE(at + 4), b.readUInt32BE(at + 8)]);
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
    if (b.toString('latin1', off, off + 4) === 'desc') {
      // ASCII description: length-prefixed at +8
      const len = Math.min(256, b.readUInt32BE(off + 8));
      profile.description = b.toString('latin1', off + 12, off + 12 + Math.max(0, len - 1)).trim();
    } else if (b.toString('latin1', off, off + 4) === 'mluc') {
      const count = b.readUInt32BE(off + 8);
      if (count > 0) {
        const len = b.readUInt32BE(off + 20);
        const off2 = off + b.readUInt32BE(off + 24);
        let text = '';
        for (let i = 0; i + 1 < len; i += 2) text += String.fromCharCode(b.readUInt16BE(off2 + i));
        profile.description = text.replace(/\0.*$/, '').trim();
      }
    }
  }
  const isXyz = (at: number): boolean => {
    const sig = b.toString('latin1', at, at + 4);
    return sig === 'XYZ ' || sig === 'xyz ';
  };
  const wtpt = tags.get('wtpt');
  if (wtpt && isXyz(wtpt[0])) profile.white = xyzTag(b, wtpt[0]);
  const bkpt = tags.get('bkpt');
  if (bkpt && isXyz(bkpt[0])) profile.black = xyzTag(b, bkpt[0]);

  for (const slot of [0, 1, 2] as const) {
    const a2b = tags.get(`A2B${slot}`);
    if (a2b) profile.a2b.set(slot, parseLut16(b, a2b[0], a2b[1]));
    const b2a = tags.get(`B2A${slot}`);
    if (b2a) profile.b2a.set(slot, parseLut16(b, b2a[0], b2a[1]));
  }
  if (profile.a2b.size === 0) throw new IccError('no A2B lut16 tags (only mft2 pipelines are supported)');
  return profile;
}

function parseLut16(b: Buffer, off: number, size: number): IccLut16 {
  const sig = b.toString('latin1', off, off + 4);
  if (sig !== 'mft2') throw new IccError(`tag type ${sig} not supported (lut16/'mft2' only)`);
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
  for (let i = 0; i < inputTables.length; i++) inputTables[i] = b.readUInt16BE(p + i * 2);
  p += inputTables.length * 2;
  const clut = new Uint16Array(cells * outputChannels);
  for (let i = 0; i < clut.length; i++) clut[i] = b.readUInt16BE(p + i * 2);
  p += clut.length * 2;
  const outputTables = new Uint16Array(outputChannels * outputEntries);
  for (let i = 0; i < outputTables.length; i++) outputTables[i] = b.readUInt16BE(p + i * 2);
  return { inputChannels, outputChannels, grid, matrix, inputEntries, outputEntries, inputTables, clut, outputTables };
}

const sampleCurve = (table: Uint16Array, entries: number, t: number): number => {
  const x = Math.min(1, Math.max(0, t)) * (entries - 1);
  const i = Math.min(entries - 2, Math.floor(x));
  return (table[i] + (table[i + 1] - table[i]) * (x - i)) / 65535;
};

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

  // multilinear CLUT over the ic-dimensional lattice
  const coords: number[] = [];
  const base: number[] = [];
  for (let c = 0; c < ic; c++) {
    const x = Math.min(1, Math.max(0, clutIn[c])) * (grid - 1);
    base.push(Math.min(grid - 2, Math.floor(x)));
    coords.push(x - Math.min(grid - 2, Math.floor(x)));
  }
  const out = new Array<number>(oc).fill(0);
  const corners = 1 << ic;
  const strides = new Array<number>(ic);
  strides[ic - 1] = oc;
  for (let c = ic - 2; c >= 0; c--) strides[c] = strides[c + 1] * grid;
  for (let corner = 0; corner < corners; corner++) {
    let w = 1;
    let cell = 0;
    for (let c = 0; c < ic; c++) {
      const bit = (corner >> c) & 1;
      w *= bit ? coords[c] : 1 - coords[c];
      cell += (base[c] + bit) * strides[c];
    }
    if (w === 0) continue;
    for (let o = 0; o < oc; o++) out[o] += w * lut.clut[cell + o] / 65535;
  }
  return out.map((t, o) => sampleCurve(lut.outputTables.subarray(o * lut.outputEntries, (o + 1) * lut.outputEntries), lut.outputEntries, t));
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
