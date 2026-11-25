/** face-parse shared core (dual-target: browser editor AND node CLI/MCP) —
 *  the stored representation of a face-parsing label map, its census and
 *  the overlay palette. The INFERENCE lives in the node runner
 *  (src/ml-parse.ts, onnxruntime-node) and the editor runner
 *  (editor/src/ml-parse-web.ts, onnxruntime-web); this file is what both
 *  sides and the format agree on. */

export interface FaceParseData {
  W: number;
  H: number;
  /** per-pixel class label, row-major, box resolution */
  labels: Uint8Array;
}

/** the STORED representation (manifest): run-length pairs [count, class,
 *  count, class, …] summing to W*H — the chunky semantic masks compress
 *  hard (the genesis head box: 38k px → ~1.5k pairs) */
export interface StoredFaceParse {
  W: number;
  H: number;
  rle: number[];
}

/** this export's class order (verified empirically on the genesis photo;
 *  do not assume the dataset doc's order). The full 19: 0 background,
 *  1 skin/face, 2 r_brow, 3 l_brow, 4 l_eye, 5 r_eye, 6 eye_g, 7 r_ear,
 *  8 l_ear, 9 ear_r (earring), 10 nose, 11/13 neck, 12 mouth, 14 cloth,
 *  15 face, 16 ?, 17 hair, 18 ? */
export const FACE_PARSE_CLASSES = {
  background: 0,
  skin: 1,
  rBrow: 2,
  lBrow: 3,
  rEar: 7,
  lEar: 8,
  earRing: 9,
  nose: 10,
  mouth: 12,
  hair: 17,
} as const;

/** spellings accepted for a class besides its key: the side-first forms
 *  an agent naturally writes, and the un-camel-cased ones */
const CLASS_ALIASES: Record<string, keyof typeof FACE_PARSE_CLASSES> = {
  earl: 'lEar', earr: 'rEar', browl: 'lBrow', browr: 'rBrow', leftbrow: 'lBrow', rightbrow: 'rBrow',
  leftear: 'lEar', rightear: 'rEar', earring: 'earRing', bg: 'background',
};

/** A class as a mask asks for it — a verified name (`FACE_PARSE_CLASSES`
 *  key or alias, any case) or a raw label number — to its label, or null
 *  when it names nothing. */
export function faceParseClassId(want: string | number): number | null {
  if (typeof want === 'number') return Number.isInteger(want) && want >= 0 && want <= 18 ? want : null;
  const key = want.trim() as keyof typeof FACE_PARSE_CLASSES;
  if (key in FACE_PARSE_CLASSES) return FACE_PARSE_CLASSES[key];
  const alias = CLASS_ALIASES[want.trim().toLowerCase()];
  return alias ? FACE_PARSE_CLASSES[alias] : null;
}

/** the names a mask accepts, for error messages and pickers */
export function faceParseClassNames(): string[] {
  return Object.keys(FACE_PARSE_CLASSES);
}

/** overlay palette (editor display): one stable colour per class */
export const PARSE_OVERLAY_COLORS: Record<number, [number, number, number]> = {
  0: [20, 20, 20],
  1: [255, 220, 190],
  2: [120, 60, 0],
  3: [120, 60, 0],
  4: [80, 80, 255],
  5: [80, 80, 255],
  6: [0, 255, 255],
  7: [255, 0, 255],
  8: [255, 0, 255],
  9: [255, 255, 0],
  10: [255, 150, 150],
  11: [255, 150, 150],
  12: [200, 0, 0],
  13: [255, 150, 150],
  14: [100, 100, 200],
  15: [255, 200, 170],
  16: [255, 200, 170],
  17: [90, 45, 20],
  18: [90, 45, 20],
};

/** RLE-encode a label map: [count, class, count, class, …] */
export function rleEncodeFaceParse(labels: Uint8Array): number[] {
  const rle: number[] = [];
  let run = 1;
  for (let i = 1; i <= labels.length; i++) {
    if (i < labels.length && labels[i] === labels[i - 1]) run++;
    else { rle.push(run, labels[i - 1]); run = 1; }
  }
  return rle;
}

/** decode + validate shape; returns null on any inconsistency (the loader
 *  turns that into a loud issue) */
export function rleDecodeFaceParse(rle: number[], W: number, H: number): Uint8Array | null {
  if (rle.length === 0 || rle.length % 2 !== 0) return null;
  let total = 0;
  for (let i = 0; i < rle.length; i += 2) {
    const count = rle[i], cls = rle[i + 1];
    if (!Number.isInteger(count) || !Number.isInteger(cls) || count <= 0 || cls < 0 || cls > 18) return null;
    total += count;
  }
  if (total !== W * H) return null;
  const out = new Uint8Array(W * H);
  let i = 0;
  for (let p = 0; p < rle.length; p += 2) {
    for (let k = 0; k < rle[p]; k++) out[i++] = rle[p + 1];
  }
  return out;
}

/** per-class pixel census (percent of the box, 2 decimals) — the agent's
 *  quick "what does the model see" readout */
export function faceParseCensus(labels: Uint8Array): Array<{ cls: number; pct: number }> {
  const counts = new Map<number, number>();
  for (let i = 0; i < labels.length; i++) counts.set(labels[i], (counts.get(labels[i]) ?? 0) + 1);
  return [...counts.entries()]
    .map(([cls, n]) => ({ cls, pct: Math.round((1000 * n) / labels.length) / 10 }))
    .sort((a, b) => b.pct - a.pct);
}
