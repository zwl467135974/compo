/** face-parse shared core (dual-target: browser editor AND node CLI/MCP) —
 *  the stored representation of a face-parsing label map, its class names,
 *  its census and the overlay palette. The INFERENCE lives in the node runner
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

/** The classes of this export's label map, 0..18, measured against the
 *  parse overlays (`demo/paint/lib.ts` read them off the portrait photo, and
 *  the kernel tests repeat the reading): 12 is the UPPER lip, 13 the LOWER,
 *  14 the neck, 16 the cloth, 17 the hair. The dataset's own order, with the
 *  side names taken as the picture's left and right — `lEar` is the ear on
 *  the left of the picture — which is how `test/ml-parse.test.ts` verifies
 *  the ears. The sides are a convention the model does not always keep: on
 *  one photo a single brow class spans both brows, so the paired classes are
 *  a starting point and connected pieces decide. */
export const FACE_PARSE_CLASSES = {
  background: 0,
  skin: 1,
  rBrow: 2,
  lBrow: 3,
  rEye: 4,
  lEye: 5,
  glasses: 6,
  rEar: 7,
  lEar: 8,
  earRing: 9,
  nose: 10,
  /** the inside of the mouth (label 11), visible only when the mouth is open — as a NAME, `mouth` is the union below (the inside and both lips); this label alone is `mouthInside` */
  mouth: 11,
  uLip: 12,
  lLip: 13,
  neck: 14,
  necklace: 15,
  cloth: 16,
  hair: 17,
  hat: 18,
} as const;

/** A name that means several labels: the whole mouth (its inside and both
 *  lips) — what "mouth" means to a reader, where label 11 alone is empty on
 *  a closed mouth. */
const CLASS_UNIONS: Record<string, number[]> = {
  lips: [12, 13],
  mouth: [11, 12, 13],
};

/** spellings accepted for a class besides its key: the side-first forms
 *  an agent naturally writes, and the un-camel-cased ones */
const CLASS_ALIASES: Record<string, string> = {
  earl: 'lEar', earr: 'rEar', browl: 'lBrow', browr: 'rBrow', leftbrow: 'lBrow', rightbrow: 'rBrow',
  leftear: 'lEar', rightear: 'rEar', earring: 'earRing', bg: 'background',
  lefteye: 'lEye', righteye: 'rEye', eyer: 'rEye', eyel: 'lEye',
  upperlip: 'uLip', lowerlip: 'lLip', clothes: 'cloth', clothing: 'cloth', top: 'cloth', shirt: 'cloth',
  spectacles: 'glasses', earrings: 'earRing', mouthinside: 'mouth', oral: 'mouth',
};

/** A class as a mask asks for it — a verified name (`FACE_PARSE_CLASSES`
 *  key, a union or an alias, any case) or a raw label number — to the labels
 *  it means, or null when it names nothing. A union comes first: "mouth"
 *  is the whole mouth, its inside and both lips, where the label of that
 *  name (11) is the inside alone — empty on a closed mouth. */
export function faceParseClassIds(want: string | number): number[] | null {
  if (typeof want === 'number') return Number.isInteger(want) && want >= 0 && want <= 18 ? [want] : null;
  const name = want.trim();
  const lower = name.toLowerCase();
  const union = CLASS_UNIONS[name] ?? CLASS_UNIONS[lower];
  if (union) return [...union];
  const key = name as keyof typeof FACE_PARSE_CLASSES;
  if (key in FACE_PARSE_CLASSES) return [FACE_PARSE_CLASSES[key]];
  const alias = CLASS_ALIASES[lower];
  if (!alias) return null;
  const aliased = alias as keyof typeof FACE_PARSE_CLASSES;
  return aliased in FACE_PARSE_CLASSES ? [FACE_PARSE_CLASSES[aliased]] : [...CLASS_UNIONS[alias]!];
}

/** The first label a class name means — for a caller that needs one number.
 *  A union (`mouth`, `lips`) is several: use `faceParseClassIds`. */
export function faceParseClassId(want: string | number): number | null {
  return faceParseClassIds(want)?.[0] ?? null;
}

/** the names a mask accepts, for error messages and pickers */
export function faceParseClassNames(): string[] {
  return [...Object.keys(FACE_PARSE_CLASSES), ...Object.keys(CLASS_UNIONS)];
}

/** overlay palette (editor display): one stable colour per class, paired
 *  classes sharing a colour — brows, eyes, ears, lips, the neck and its
 *  necklace, hair and hat */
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
  11: [200, 0, 0],
  12: [200, 0, 0],
  13: [200, 0, 0],
  14: [100, 100, 200],
  15: [100, 100, 200],
  16: [60, 200, 90],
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
