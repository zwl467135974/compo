/**
 * Ops: the mutation surface for agents. Instead of hand-editing manifest.json,
 * agents submit a batch of typed operations. Ops are applied in order to an
 * in-memory copy, the result is fully re-validated, and only then is
 * manifest.json replaced atomically (tmp + rename).
 */
import { copyFileSync, cpSync, existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { basename, dirname, extname, join, resolve, sep } from 'node:path';
import { createCanvas } from '@napi-rs/canvas';
import { loadProject, validateProject } from './loader.js';
import { adoptClipping, heldClips, removalClosure, removeLayers, settleClipping } from './clip-stack.js';
import { renderInputFiles } from './render.js';
import { layerReceipts, stampTree, writtenBetween, type LayerReceipt } from './receipt.js';
import { imageReply } from './image-reply.js';
import { LIMITS, ANIM_DELAY_MS, RAW_EXTS, HEIF_EXTS, type PerspectiveAssist, type PathOp } from './types.js';
import type { Layer, Manifest, DocPath, ShapeSubpath, Keyframe, RecipeInput, Swatch } from './types.js';
import { EASINGS } from './timeline.js';
import { rasterizeSubpathsCoverage } from './paint/pathfill.js';
import { traceMaskToSubpaths } from './paint/trace.js';
import { boxBlur3 } from './adjustments.js';
import { colorRangeMask } from './paint/color-range.js';
import { luminosityMask } from './paint/luminosity.js';
import { refineSelectionMask } from './paint/refine-mask.js';
import { contextProblem, grainProblem, isMaskRecord, versionToCarry, type StrokeGrain } from './paint/stroke-context.js';
import { autoLevels, grayPlane, lumaField, pruneStops, rampMask, toneCurve } from './paint/tone-bands.js';
import { keepForSnapshots, keepForSnapshotsAt, writeProjectFile, writeProjectPath } from './hygiene-node.js';
import { expandContractMask, featherMask, guidedFeatherMask, snapMaskToEdges } from './paint/selection-mods.js';
import { faceParseClassIds, faceParseClassNames, rleDecodeFaceParse } from './paint/face-parse-core.js';
import type { PortraitDetailOp, PortraitFeaturesOp, PortraitGlazeOp, PortraitInkOp, PortraitToneOp } from './ops-portrait.js';
import { checkFieldStrokePalette, fieldStrokeLayer, recordedCurve } from './paint/portrait-plan.js';
import { channelPlane, grayBlend, GRAY_BLEND_MODES, type ChannelId, type GrayBlendMode } from './paint/channels.js';
import type { LiquifyStroke } from './paint/liquify.js';
import { decodeToPng, isDecodedExt } from './rawheif.js';
import { parseAsl, resolveStyleEffects, writeAsl } from './asl.js';
import { readDpx } from './dpx.js';
import { pngInfo } from './png16.js';
import { isRasterTransform, runRasterTransform, type RasterTransformOutput } from './raster-transforms.js';
import { MISSING_STAMP, stampOf } from './hygiene.js';
import { readExr } from './exr.js';
import { readHdr } from './hdr.js';
import { rasterizeTextPng } from './text-raster.js';

/** One procedural shape inside a `fill` spec. */
export interface ShapeSpec {
  shape: 'rect' | 'ellipse';
  x: number;
  y: number;
  width: number;
  height: number;
  /** Hex color; defaults to #ffffff. On masks, luma is the reveal strength. */
  color?: string;
}

/** Procedural pixel source: a background plus shapes, rendered to a PNG. */
export interface FillSpec {
  width: number;
  height: number;
  /** Hex color; defaults to fully transparent. */
  background?: string;
  shapes?: ShapeSpec[];
}

/** A layer patch. `null` CLEARS an optional field — over JSON `undefined`
 *  cannot be sent, so before this rule a clip could be made but never
 *  released (`clipTo: null` failed validation as "not a non-empty string"). */
export type LayerPatch = { [K in Exclude<keyof Layer, 'id' | 'kind'>]?: Layer[K] | null };

type OpBody =
  | { op: 'addLayer'; layer: Layer; imageSource?: string; above?: string }
  | { op: 'updateLayer'; id: string; patch: LayerPatch }
  | { op: 'removeLayer'; id: string }
  | { op: 'reorderLayer'; id: string; above?: string | null } // above=null → bottom
  | { op: 'setMask'; id: string; file?: string; source?: string; fill?: ShapeSpec[]; enabled?: boolean;
      /** semantic-region mask (v2): a doc-space rect, optionally snapped to
       *  the layer's own opaque pixels inside it — the bridge from a vision
       *  model's coarse part box ("the head is here") to an exact mask */
      region?: { x: number; y: number; w: number; h: number };
      /** with region: keep only pixels with layer alpha > 60 inside the rect */
      snap?: boolean;
      /** with region: invert the mask (erase the region instead of keep it) */
      invert?: boolean;
      /** with region: shrink the rect by N px before snapping (halo tighten) */
      contract?: number;
      /** color-key mask (F4, the agent-surface magic wand): px within `tolerance`
       *  (Chebyshev, 0..255, default 40) of `keyColor` on the layer's own pixels
       *  become concealing (black), everything else revealing — the uniform-bg
       *  one-click cutout; `invert: true` flips (key the subject instead) */
      keyColor?: [number, number, number];
      /** with keyColor: the Chebyshev tolerance (default 40) */
      keyTolerance?: number;
      /** luminosity mask (the ⌘⌥2 semantic): the layer's own brightness is
       *  the reveal strength; `black`/`white` bound the revealed band and
       *  `feather` softens both edges in luma units. Top-level `invert`
       *  flips the soft mask (255 − v). */
      luminosity?: {
        black?: number;
        white?: number;
        feather?: number;
      };
      /** PS 选择主体 as a session: the u2net-family subject matte becomes
       *  the layer's reveal mask, then `threshold` (0..1, binarize the
       *  edge), `feather` (0..60 px, soften it), and `mode` fold it into
       *  the layer's EXISTING mask (add = union, subtract = carve the
       *  subject out). `model` picks the model id (u2net default, u2netp
       *  the small fallback). */
      subject?: { model?: string; threshold?: number; feather?: number; mode?: 'replace' | 'add' | 'subtract' };
      /** color-range mask (PS Select > Color Range): the layer's pixels within
       *  the fuzziness band of the sample color reveal, falling off linearly to
       *  conceal at twice the band — the editor kernel's exact falloff. Give the
       *  color explicitly OR sample it from the layer at `sampleAt` (layer-local
       *  px); `invert: true` flips (range conceals instead). */
      colorRange?: {
        color?: [number, number, number];
        sampleAt?: { x: number; y: number };
        /** 0..100, PS's Fuzziness percent (default 40) */
        fuzziness?: number;
      };
      /** with colorRange: top-level invert (shared with region) flips the soft
       *  selection — 255 − v per pixel */
      // (invert itself is declared above, shared with region)
      /** document-space rect the mask keeps on its own. Presence UNLINKS the
       *  mask (linked masks follow the layer transform and need no rect). */
      maskPlacement?: { x: number; y: number; width: number; height: number };
      /** semantic mask from a face parse (v20): the named classes of a
       *  layer's `faceParse` label map become the reveal — verified names
       *  (`skin`, `hair`, `lEar`, `rEar`, `lBrow`, `rBrow`, `nose`, `mouth`,
       *  `earRing`, `background`; side-first spellings like `earL` too) and/
       *  or raw label numbers. `from` names the parsed layer (default: the
       *  masked layer itself); the mask lands in the masked layer's own mask
       *  space, resampled through document space when the two differ. */
      faceParse?: { from?: string; classes: Array<string | number> } }
  | { op: 'setLayerStyle'; id: string; file: string; style: string | number;
      /** what to do with the style's own blend settings — 'keep' (default)
       *  leaves the layer's opacity/fillOpacity alone, 'apply' takes the
       *  style's when the library carries them */
      blend?: 'keep' | 'apply' }
  | { op: 'exportStyles';
      /** the .asl to write (a filesystem path, mirroring setLayerStyle's read) */
      file: string;
      /** layers whose effects become styles (name = style name); default:
       *  every pixel layer carrying effects, in manifest order */
      layers?: string[] }
  | { op: 'clearMask'; id: string }
  | { op: 'refineMask'; id: string;
      /** PS Select › Modify: expand (+px) or contract (−px) at the 128
       *  threshold — binary, soft edges quantize (feather afterwards) */
      expand?: number;
      /** 选择并遮住's chain in PS's order: smooth (open+close radius, px) →
       *  shiftEdge (±px) → contrast (S-curve gain around 128, 1 = off) —
       *  the editor dialog's kernel */
      smooth?: number; shiftEdge?: number; contrast?: number;
      /** Select › 羽化: three box passes ≈ a gaussian of this radius (px) —
       *  the editor menu's kernel */
      feather?: number;
      /** edge-aware feather: the boundary softens by `radius` px except
       *  across image edges at or above `edgeThreshold` (Sobel luma,
       *  default 120) — edges are read from the layer's own pixels */
      guided?: { radius: number; edgeThreshold?: number };
      /** magnetic snap: within `radius` px of the outline, it moves onto
       *  the image edges it reaches (overshoot pulled back, undershoot
       *  grown out; nothing in reach, nothing moves). Hardens where it moved */
      snap?: { radius: number; edgeThreshold?: number };
      invert?: boolean }
    /** refineMask: the layer's mask (its transparency when it has none) is
   *  the start; the result is written back as the layer's mask, in place */
  | { op: 'addPath';
      /** the named document path to store (geometry in DOC px, v10) */
      path: DocPath }
  | { op: 'updatePath'; id: string; name?: string; subpaths?: ShapeSubpath[] }
  | { op: 'deletePath'; id: string }
  | { op: 'pathToMask'; pathId: string; layerId: string;
      /** fill the mask with the path's INVERSE (erase inside the path) */
      invert?: boolean }
  | { op: 'pathFromImage';
      /** project-relative image (images/*.png) whose ALPHA becomes the path */
      image: string;
      /** alpha threshold 1..254 (default 128) */
      threshold?: number;
      /** simplification tolerance in px (default 2, PS 容差 ballpark) */
      tolerance?: number;
      /** stored path name (default "描摹 n") */
      name?: string }
  | { op: 'puppetWarp'; id: string;
      /** PS Puppet Warp (操控变形, agent-only v1): ARAP mesh deformation
       *  baked into the layer PNG. Pins are doc-space (src = where placed,
       *  dst = where moved to); the mesh follows the layer's opaque
       *  silhouette; Rigid/Normal/Distort modes. The result is baked —
       *  the transform resets to the deformed shape's whole-pixel bounds.
       *  Layer rotation must be 0; deep layers refused. */
      pins: Array<{ src: [number, number]; dst: [number, number] }>;
      mode?: 'rigid' | 'normal' | 'distort';
      density?: 'fewer' | 'normal' | 'more';
      expansion?: number }
  | { op: 'applyImage'; id: string;
      /** PS Apply Image (v1, agent-only): a source layer's channel blends
       *  into this layer's MASK (creating it when absent) through the
       *  grayscale blend mode. Channels: luminosity (house 0.2126/0.7152/
       *  0.0722), red/green/blue, alpha. The source PNG must match the
       *  target's pixel size. blendMode from GRAY_BLEND_MODES (default
       *  multiply), opacity mixes toward the source (0..1), invert flips
       *  the channel first */
      source: { layerId: string; channel?: ChannelId };
      blendMode?: GrayBlendMode;
      opacity?: number;
      invert?: boolean }
  | { op: 'calculations'; id: string;
      /** PS Calculations (v1, agent-only): two source channels blend
       *  through the grayscale mode into this layer's MASK (creating it
       *  when absent). invert1/invert2 flip each source first; both source
       *  PNGs must match the target's pixel size */
      source1: { layerId: string; channel?: ChannelId };
      source2: { layerId: string; channel?: ChannelId };
      blendMode?: GrayBlendMode;
      opacity?: number;
      invert1?: boolean;
      invert2?: boolean }
  | { op: 'frequencySeparate'; id: string;
      /** PS Frequency Separation (retouching): the layer splits into a LOW
       *  copy (box-blurred at this radius) and a HIGH copy above it (the
       *  high-pass, Linear Light) — retouch color/light on the low, the
       *  texture on the high survives untouched. high = (orig − low)/2 + 128
       *  and Linear Light is d + 2s − 1, so the pair reconstructs the
       *  original to ±1/255 by construction. radius 0.5..250 px. Plain
       *  Normal-blend pixel layers only — flatten first. */
      radius: number }
  | { op: 'cleanMatte'; id: string;
      /** recolor semi-transparent pixels from the nearest opaque pixel
       *  within this radius (PS Layer > Matting > Defringe) */
      radius?: number;
      /** drop semi pixels whose color saturation is below this fraction 0..1 —
       *  kills desaturated ground-shadow residue without touching colored glow */
      minSaturation?: number;
      /** with minSaturation: also require the pixel be darker than this
       *  luminance fraction 0..1 — pale glow falloff (low-sat but bright)
       *  survives; only dark desaturated residue is dropped */
      maxLuminance?: number }
  | { op: 'setMaskSource'; id: string; sourceLayerId?: string | null } // live mask (v4): null clears
  | { op: 'heal'; id: string;
      /** hole to rebuild: doc-space rect on the layer (clip to layer bounds) */
      region: { x: number; y: number; w: number; h: number };
      /** 'content-aware' (multi-scale PatchMatch, default) rebuilds surrounding
       *  texture; 'texture' (Create Texture) smooth-fills from the hole's own
       *  edges; 'proximity' copies the best-matching nearby patch */
      mode?: 'content-aware' | 'texture' | 'proximity';
      /** deterministic seed for the fill search */
      seed?: number }
  | { op: 'strokePath'; id: string;
      /** P0.2 (field-knight F2): the paint engine v2 spec — stylus channels,
       *  flow, scattering, airbrush, texture/dual tips, symmetry … the FULL
       *  BrushSettings vocabulary (docs/format.md §brush). Present means the
       *  op forwards to the native paint engine (`compo-rs paint-stroke` —
       *  the one shared v2 core); without the engine the error carries the
       *  build one-liner. Points carry pressure/tiltX/tiltY/rotation. */
      brush?: Record<string, unknown>;
      /** v13 strokes-as-data: store the executed stroke on the layer's
       *  `strokes` (the layer PNG is its rasterization) */
      record?: boolean;
      /** v2 seed protocol: explicit seed, or hash of the points */
      seed?: number;
      /** canvas grain the stroke is painted under (its record takes the
       *  document to v30): a procedural pattern's tile — `style` noise |
       *  canvas | paper | dots (default noise), `size` in px (default 128),
       *  `seed` — and `depth` 0..1, how much of it the ink takes. The engine
       *  folds it into what the stroke deposits, per pixel at its place in
       *  the layer: only the ink is textured, never the raster under it, and
       *  the eraser and a mask stroke take it the same way. `record: true`
       *  writes it on the layer's stroke record */
      grain?: StrokeGrain;
      /** the editor's stamp family, headless: brush/eraser run the shared
       *  density Stroke engine, the convolution tools run the same kernels
       *  the interactive brush uses (src/paint/conv.ts) — parity by
       *  construction. clone stamps source pixels along the path (needs
       *  `source`) */
      tool?: 'brush' | 'eraser' | 'blur' | 'smudge' | 'warp' | 'dodge' | 'burn' | 'sponge' | 'clone' | 'color-replace' | 'stamp' | 'background-eraser';
      /** document-space polyline the stroke follows — required unless
       *  `pathId` sources a stored document path (描边路径: its subpaths
       *  each stroke separately, holes never connect). v13 (P0.2): points
       *  carry the stylus channels — bare {x,y} = pressure 1 (backward
       *  compatible; the v2 core reads pressure/tiltX/tiltY/rotation/dt) */
      points?: Array<{ x: number; y: number; pressure?: number; tiltX?: number; tiltY?: number; rotation?: number; dt?: number }>;
      /** stroke a STORED document path instead of `points` (flattened per
       *  subpath, boolean ops' geometry as drawn) */
      pathId?: string;
      /** stamp ONLY at the given points — the drag-brush semantics
       *  (interpolated at the tool's spacing: brush/eraser 2.5% of size,
       *  clone/color-replace 15%) stay the default */
      discrete?: boolean;
      /** clone only: the sampling anchor in doc px (PS Alt+click) — the
       *  offset is source − points[0] and stays aligned along the path */
      source?: { x: number; y: number };
      /** target: which raster the stroke lands on: the layer's pixels
       *  (default) or its mask — a canvas-sized mask paints doc-space
       *  (scale 1), a native-size mask is linked and maps through the layer
       *  transform like pixel strokes do; both accept brush/eraser only,
       *  exactly like the editor's mask painting; a missing mask is created
       *  full-white on first stroke */
      target?: 'pixels' | 'mask';
      /** doc-space clip rect {x, y, w, h} — the stroke only lands inside
       *  (the interactive brush's selection rule; remapped through the same
       *  doc→local mapping) */
      selection?: { x: number; y: number; w: number; h: number };
      /** color-replace / background-eraser only: which components move
       *  (color-replace default 'color' — hue+sat from `color`, luminosity
       *  of the original kept); not a background-eraser option */
      mode?: 'hue' | 'saturation' | 'color' | 'luminosity';
      /** color-replace / background-eraser only: 0..1 match tolerance
       *  (Chebyshev RGB distance; color-replace default 0.3, background-
       *  eraser default 0.5 — PS's 50%) with a soft falloff over its last
       *  quarter — that falloff is the background-eraser's edge preservation */
      tolerance?: number;
      /** color-replace / background-eraser only: what to match against
       *  (default 'continuous' — resample under the brush every dab;
       *  'once' samples at points[0]; 'background' matches the `background`
       *  colour) */
      sampling?: 'continuous' | 'once' | 'background';
      /** color-replace / background-eraser only: 'contiguous' (default)
       *  keeps matches connected to the stroke, 'discontiguous' acts on any
       *  match under the brush; 'find-edges' is color-replace-only
       *  (contiguous with a hard tolerance edge) */
      limits?: 'contiguous' | 'discontiguous' | 'find-edges';
      /** color-replace / background-eraser only: the swatch for sampling
       *  'background' */
      background?: [number, number, number];
      /** background-eraser only: shield pixels within `tolerance` of `color`
       *  (PS's Protect Foreground Color — a shielded pixel also breaks the
       *  contiguity flood; default false) */
      protectForeground?: boolean;
      /** brush/eraser only: deterministic per-dab dynamics (PS's Size/
       *  Opacity Jitter + Minimum Diameter, compo-native in the replay
       *  sense — the "pressure" is the seed, identical on both engines and
       *  in the editor). sizeJitter 0..1 of the base size; minSize 0..1 the
       *  smallest dab's share; opacityJitter 0..1 dabs the density
       *  multiplier 1−jitter×rand; seed (default 0) keys the hash */
      dynamics?: {
        sizeJitter?: number;
        minSize?: number;
        opacityJitter?: number;
        seed?: number;
      };
      /** stamp only: project-relative source image (e.g. "images/x.png") —
       *  its pixels are brushed onto the layer 1:1 aligned (the headless
       *  history brush: stage the state you want with importImage, then
       *  stamp it back) */
      image?: string;
      /** stamp only: project-relative pattern tile (e.g. "images/tile.png")
       *  — the pattern stamp: the tile repeats across the layer in doc space
       *  (PS's aligned grid anchors at the document origin; `aligned: false`
       *  re-anchors at each stroke's first point). Exactly one of
       *  `image`/`pattern`. */
      pattern?: string;
      /** stamp only (pattern): false re-anchors the tile grid at each
       *  stroke's first point (PS's unchecked Aligned; default true) */
      aligned?: boolean;
      /** stamp only: art-history gate 0..1 — paint only where the CURRENT
       *  pixel differs from the source by more than this Chebyshev distance
       *  (PS's art history brush Tolerance; absent/0 = the plain history
       *  brush, paints everywhere). Shares `tolerance` with the erasers. */
      /** stamp only: 'normal' (default — source-over incl. alpha) or a
       *  non-separable blend taking hue/saturation/luminosity components
       *  from the source */
      stampMode?: 'normal' | 'hue' | 'saturation' | 'color' | 'luminosity';
      /** tip diameter in doc px, 1..5000 (default 40) */
      size?: number;
      /** 0..1 (default 0.65); brush/eraser only */
      hardness?: number;
      /** 0..1 whole-stroke cap (default 1); brush/eraser only */
      opacity?: number;
      /** 0..1 effect strength (default 0.5); convolution tools only */
      strength?: number;
      /** brush colour (default black); brush only — on masks the luma is
       *  the reveal strength (white reveals, black conceals) */
      color?: [number, number, number] }
  | { op: 'paintBucket'; id: string;
      /** 油漆桶 (T14): flood fill at `at` (doc px) — the SAME bucket math
       *  as the editor's tool (src/paint/bucket.ts), bit-identical fills.
       *  Samples the layer's own pixels; a selection clips the write. */
      at: { x: number; y: number };
      /** fill colour (default = the layer's pixel AT `at` — a no-op fill
       *  that still expands/gap-closes; give a colour to actually paint) */
      color?: [number, number, number];
      /** 0..1 Chebyshev tolerance (default 0.13 = 32/255, the wand's) */
      tolerance?: number;
      /** flood only the contiguous region (default true) */
      contiguous?: boolean;
      /** 间隙闭合半径 px (default 0): the flood bridges gaps ≤ 2× this */
      gapClose?: number;
      /** 扩展 px — dilate the fill outward past the matched edge */
      expand?: number }
  | { op: 'lassoFill'; id: string;
      /** 套索一手势填充 (T14): rasterize the doc-space polygon (the lasso
       *  gesture's points) and fill it — the editor's lasso-fill tool runs
       *  the same rasterizer+fill */
      points: Array<{ x: number; y: number }>;
      /** fill colour (default black) */
      color?: [number, number, number] }
  | { op: 'paintPowerStroke'; id: string;
      /** PowerStroke 逐节点宽度 (T16, self-built): fill the variable-width
       *  ribbon through `points` (doc px; per-point `width` = px diameter)
       *  or a stored `pathId`'s anchors (anchors without `width` take
       *  `size`). The same rasterizer as the editor's 描边路径 PowerStroke
       *  mode (src/paint/pathfill.ts powerStrokeCoverage). */
      points?: Array<{ x: number; y: number; width?: number }>;
      pathId?: string;
      /** px diameter for anchors/points without a width (default 8) */
      size?: number;
      color?: [number, number, number];
      /** 0..1 (default 1) */
      opacity?: number }
  | { op: 'erasePathAt'; pathId: string;
      /** 按交点擦除 (T16 slice 2): split the stored path's subpaths at the
       *  circle (`at` doc px, `radius` px) — anchors inside drop out, the
       *  surviving runs become separate subpaths; a fully-erased path is
       *  removed. No hit = a no-op (no error). */
      at: { x: number; y: number };
      radius: number }
  | { op: 'paintGradient'; id: string;
      /** the gradient tool's math headless: fg→bg linear or radial sweep over
       *  the layer, start/end in doc space */
      from: { x: number; y: number };
      to: { x: number; y: number };
      /** [from-colour, to-colour] (default black→white) */
      colors?: [[number, number, number], [number, number, number]];
      /** multi-stop ramp override (the editor tool's 停靠 presets): sorted
       *  pos 0..1 stops with optional per-stop alpha 0..1 — when present it
       *  replaces `colors`, and the painted alpha follows the ramp */
      stops?: Array<{ pos: number; color: [number, number, number]; alpha?: number }>;
      /** 'linear' (default) or 'radial' */
      type?: 'linear' | 'radial';
      /** swap the ramp's direction */
      reverse?: boolean }
  | { op: 'applyLensProfile'; id: string;
      /** apply a lensfun per-lens calibration: fuzzy-matched lens model
       *  (maker optional), interpolated at the shot's focal length.
       *  Parts run all by default. */
      model: string;
      maker?: string;
      /** focal length in mm (default: the middle of the calibration range) */
      focal?: number;
      parts?: { distortion?: boolean; tca?: boolean; vignette?: boolean } }
  | { op: 'liquify'; id: string;
      /** Photoshop's Liquify as replayable brush strokes over a dense
       *  displacement field (the editor's 液化… dialog runs the identical
       *  walk — same strokes, bit-identical result). Strokes apply in
       *  order; `cell` is the field resolution in px (default auto). */
      strokes: LiquifyStroke[];
      cell?: number }
  | { op: 'warp'; id: string;
      /** where the layer rect's four corners should land, doc space,
       *  handle order top-left, top-right, bottom-right, bottom-left.
       *  Convex quad = exact perspective; folded = two triangles along the
       *  TL-BR diagonal (PS Ctrl-drag free-transform distort). Pixels are
       *  resampled and baked into the layer PNG; the transform moves to the
       *  warped shape's whole-pixel bounds. Layer rotation must be 0. */
      corners: Array<{ x: number; y: number }> }
  | { op: 'contentAwareScale'; id: string; width: number; height: number }
  | { op: 'contentAwareMove'; id: string; region: { x: number; y: number; w: number; h: number }; to: { x: number; y: number }; seed?: number } // PS's Content-Aware Move: the region's pixels paste at `to` (clipped at the raster) and the source hole fills from the surrounding content — the fill runs before the paste, so it never samples the moved object
  | { op: 'importImage'; as: string; source?: string; fill?: FillSpec } // stage pixels once, reference from many layers; re-import overwrites
  | { op: 'definePattern';
      /** PS Edit › Define Pattern (定义图案): the layer's pixels within
       *  `rect` (LAYER pixel coords — a pattern tile is the layer's own
       *  content; doc placement is irrelevant) bake to a project PNG the
       *  pattern stamp / pattern overlay / fill reference by path.
       *  Transparent px are preserved (RGBA). Default rect: the layer's
       *  opaque bounding box. */
      id: string;
      /** project-relative PNG path; defaults to images/<id>.pattern-N.png
       *  (N = the next unused index for this layer) */
      file?: string;
      rect?: { x: number; y: number; w: number; h: number } }
  | { op: 'replaceImage'; id: string; source?: string; fill?: FillSpec } // swap pixels in place — id, transform, mask survive
  | { op: 'faceFit'; id: string;
      /** P4.3 (the Genesis face line): read the layer's photo densely —
       *  matte (u2net), masked low-pass field, palette + light-placement
       *  fit, geometry — and store the fitted parameters on the layer's
       *  `faceFit` (format v14). The photo's pixels never enter the output;
       *  only parameters do. Landmarks come from the native CLI when
       *  present, a pure-TS fallback otherwise. */
      modelRoot?: string }
  | { op: 'faceParse'; id: string;
      /** the face-parsing label map (format v20): run the 19-class
       *  BiSeNet-R18 (models/face-parse-r18.onnx, CPU ~120ms, ONCE per
       *  fit) over the layer's photo and store the semantic regions
       *  (skin / per-side ears / brows / eyes / nose / lips / hair / neck
       *  / cloth) as RLE pairs on the layer's `faceParse`. Needs the model
       *  file; the error carries the fetch one-liner. */
      modelRoot?: string;
      /** parse only this box of the layer's pixels [x0, y0, w, h]. The model
       *  sees one 512² picture whatever the layer's size, so a subject that
       *  fills it parses cleaner — its brows, both ears, where the shoulders
       *  end (measured: whole-photo, a portrait loses one ear and the hair
       *  swallows a shoulder). The label map still covers the whole layer:
       *  background outside the box */
      rect?: [number, number, number, number] }
  | { op: 'faceRender'; id: string; into: string;
      /** render the fitted face (renderHead in fit mode) into the `into`
       *  layer's raster (created canvas-sized when missing) */
      w?: number; h?: number }
  | { op: 'faceOutline'; id: string; into: string;
      /** the master workflow's L1: render the measured geometry as the
       *  LINE ART layer (the measured tables + feature shapes + accessories
       *  as ink lines on the photo's paper tone) into `into`'s raster.
       *  Composited over the photo at layer opacity ~0.55 it is the
       *  geometry gate: lines hugging the photo's edges = the green light
       *  for colour. guides=false drops the light construction lines. */
      w?: number; h?: number; guides?: boolean }
  | { op: 'planStrokes'; id: string; into: string;
      /** plan the face-detail strokes from `id`'s faceFit and append them
       *  to `into`'s strokes (strokes-as-data; materialized through the
       *  native v2 core). hairLocks plans the hair as LOCKS (one tone per
       *  lock, 2-4 strands each, some forking) instead of plain strands. */
      seed?: number; hairStrands?: number; hairLocks?: number; flyaways?: number; glints?: number }
  | { op: 'faceDetail'; id: string; into: string;
      /** LOCAL HIGH-RESOLUTION REPAINT: re-render the fitted frame at
       *  `scale`× and box-average the named regions back onto `into`'s
       *  raster — sub-pixel-smooth ears/eyes/mouth, the rest untouched.
       *  Regions: eyeL eyeR earL earR mouth nose (default: all six). */
      regions?: string[]; scale?: number }
  | { op: 'convStrokes'; id: string;
      /** v16 convolution-as-data: append the records to the layer's `conv`
       *  AND materialize them immediately through the shared TS kernels
       *  (src/paint/conv.ts — the same math the editor's tools run). The
       *  pixels are the rasterization of the list; smudge carries its
       *  colour buffer dab-to-dab, so the records replay in list order. */
      strokes: Array<{ tool: 'blur' | 'smudge' | 'warp' | 'dodge' | 'burn' | 'sponge';
        points: Array<{ x: number; y: number; pressure?: number }>;
        size: number; strength: number; seed?: number }> }
  | { op: 'softenBoundary'; id: string;
      /** BOUNDARY SOFTEN (the face line's wall-1 pass): plan small blur
       *  records walking the fit's MEASURED silhouette edges (the v15
       *  tables — face outline + hair curtains) and apply them through
       *  convStrokes semantics. `from` names the layer whose faceFit
       *  serves (default: `id` itself). The records persist on `id`'s
       *  `conv` — replayable like paint strokes. */
      from?: string; size?: number; strength?: number }
  | { op: 'paintProcedural'; id: string;
      /** procedural asset paint headless (Genesis track, docs/genesis):
       *  grain / clouds / checker / stripes / dots / glow over the layer
       *  (or rect), transcendental-free math mirrored bit-exact in Rust */
      kind: 'grain' | 'clouds' | 'checker' | 'stripes' | 'dots' | 'glow';
      seed?: number;
      /** cell size px 2..4096 (clouds/patterns); glow: falloff radius */
      scale?: number;
      /** clouds octaves 1..8 */
      octaves?: number;
      /** P0.3 (field-knight F3): 'preserve' (default) masks the pass by the
       *  destination layer's existing alpha — grain lands only inside the
       *  subject; 'overwrite' paints the whole rect (the pre-P0 behavior) */
      alpha?: 'preserve' | 'overwrite';
      colorA?: [number, number, number, number?];
      colorB?: [number, number, number, number?];
      direction?: 'x' | 'y';
      cx?: number;
      cy?: number;
      /** layer-local sub-rect to fill (default the whole layer) */
      rect?: { x: number; y: number; w: number; h: number } }
  | { op: 'faceTemplate'; x: number; y: number; w: number; h: number;
      /** Loomis head construction (Genesis north-star stage ①): ball+plane
       *  skeleton, facial thirds, five-eye placement, Asaro plane blocks —
       *  deterministic paint into a new images/face-N.png layer */
      turn?: number; lightDeg?: number; mode?: 'lines' | 'planes' | 'both' | 'render'; faceH?: number;
      /** measurement-driven overrides (genesis-faceread output) */
      maxHalfRatio?: number; rowRatios?: { brow?: number; eyes?: number; noseBase?: number; mouth?: number }; outlineAnchors?: Array<[number, number]>;
      ambient?: number; contrast?: number; elev?: number; name?: string }
  | { op: 'setLayerAnimation'; id: string; animation: { frames: Array<{ file: string; delayMs: number }>; loopCount: number } | null } // v7 GIF timeline — full-block replace (retime/delete/duplicate are array edits); null strips animation
  | { op: 'setTimeline'; timeline: { fps: number; frameCount: number; loopCount: number } | null } // v12 document timeline (Genesis 时间维) — full-block replace; null strips
  | { op: 'setKeyframes'; id: string; keyframes: Keyframe[] | null } // v12 keyframe poses on an image layer — requires doc.timeline; null strips
  | { op: 'addStrokes'; id: string;
      /** 笔画库追加 (T22): APPEND stroke records to a paint layer's list
       *  (setStrokes is the full-block form). Same record shape and store-
       *  only semantics as setStrokes — the pixels are the replay's product
       *  (strokePath ops re-render the layer). Combined cap 10 000 per
       *  layer. */
      strokes: Array<Record<string, unknown>> }
  | { op: 'setStrokes'; id: string;
      /** v13 strokes-as-data: full-block replace of a paint layer's stroke
       *  list ({ brush, points, seed } records — the pixels are the
       *  rasterization of the list; rendering is native-engine only, the
       *  frozen TS engine stores + validates). */
      strokes: Array<Record<string, unknown>> | null; }
  | { op: 'exportStrokes'; id: string;
      /** v13: write the layer's stroke list to a JSON file (native CLI/MCP
       *  only). */
      out: string; }
  | { op: 'replayRevision'; revision: string;
      /** target image layer id (defaults to the revision's own `layer`) */
      id?: string;
      /** true (default) appends and paints over existing pixels; false replaces & clears */
      append?: boolean;
      force?: boolean }
  | { op: 'setSwatches'; swatches: Swatch[] | null } // v12 named palettes (Genesis) — full-block replace; null strips
  | { op: 'setPerspective'; perspective: PerspectiveAssist | null } // 透视助手 (T13) — full-block replace; null strips (a painting aid: additive, never rendered)
  | { op: 'paletteApply'; id: string; swatch: string; index: number; target: 'fill' | 'stroke' | 'text' } // v12 stamp a swatch color onto a shape fill / shape stroke / text color
  | { op: 'alignLayers'; ids: string[]; to: 'canvas' | 'group'; edge: 'left' | 'hcenter' | 'right' | 'top' | 'vcenter' | 'bottom' } // the layout affordance: move layer frames to canvas or group-union edges/centers (transform-frame bounds)
  | { op: 'distributeLayers'; ids: string[]; axis: 'x' | 'y' } // even center spacing between the extremes (≥3 layers)
  // review marks (the iteration list's 3.7): a region and a sentence. The
  // owner's reach the agent through the apply report and compo_revisions;
  // the agent's reach the owner drawn on the canvas
  | { op: 'addMark'; mark: { rect: [number, number, number, number]; text: string; layerId?: string } }
  | { op: 'resolveMark'; id: string; note?: string } // the agent answers a mark, whoever wrote it
  | { op: 'removeMark'; id: string } // the agent's own mark only — an owner's note is resolved, never deleted by the agent
  // tone bands (the iteration list's 3.8): a region's shading measured as a
  // luminance→colour curve and written as solid layers — a base in the
  // darkest stop's colour, one clipped layer per further stop
  | { op: 'toneBands'; source: string; id: string; name?: string; above?: string | null;
      /** the region: a layer's mask, or a layer's own transparency; absent = the whole canvas */
      mask?: { layer: string; channel?: 'mask' | 'alpha' };
      /** the luma stops, ascending in 0..255; absent = `bands` equal-population stops */
      levels?: number[];
      /** 2..12, default 5 */
      bands?: number;
      /** the luma field's low-pass in px (default 4) */
      blur?: number;
      /** clip the tone layers to the base (default true) */
      clip?: boolean }
  // strokes from a direction field (the iteration list's 3.9): the flow
  // measured on a picture's own pixels, planned as strokes and written as a
  // new layer — strokes-as-data, or rasterized with the recipe kept
  | { op: 'fieldStrokes'; source: string; id: string; name?: string; above?: string | null;
      /** the region strokes are planned in: a layer's mask, or a layer's own transparency; absent = the source's opaque pixels when it has any, else the whole canvas */
      mask?: { layer: string; channel?: 'mask' | 'alpha' };
      /** the structure tensor's averaging radius, px (default 6) */
      radius?: number;
      /** px between seeds — the density (default 4) */
      spacing?: number;
      /** a stroke's length, px (default 12..30) */
      length?: number | [number, number];
      /** brush diameter, px (default 1..2) */
      width?: number | [number, number];
      /** a stroke's opacity cap (default 0.35..0.65) */
      opacity?: number | [number, number];
      hardness?: number; step?: number; minCoherence?: number; erode?: number; taper?: number;
      /** no stroke starts where the source's luma is darker than this (0..255; absent = anywhere) — in a crease a dark stroke is a smear */
      toneBelow?: number;
      /** per-stroke luma jitter of the colour, 0..255 (default 6) */
      jitter?: number;
      /** the chance a stroke takes a neighbouring palette level (default 0.2) */
      shift?: number;
      /** where the stroke colours come from: measured off `from` (default the source) at `bands` or `levels` stops — the tone-bands curve — or given as `colors`. The luma is read through a low-pass of `blur` px (default 1) */
      palette?: { from?: string; bands?: number; levels?: number[]; colors?: [number, number, number][]; blur?: number;
        /** the curve a tone layer measured and recorded in its recipe — a layer `toneBands` or `portraitTone` made: the strokes then lie in the very colours under them (the portrait's stroke stage painted from the same palette as its tone layers) */
        curve?: string };
      seed?: number;
      /** rasterize and keep the recipe instead of stroke records: no 10,000 cap.
       *  `'native'` — the paint engine replays the plan's own records in one pass, so a bake and the records of one plan are the same pixels;
       *  `true` / `'ts'` — the shared TS brush engine in-process: faster, another rasterizer — what every recipe recorded before 2026-11-28 re-runs through */
      bake?: boolean | 'native' | 'ts' }
  // the painted portrait (the iteration list's §5): the three stages of the
  // portrait line that had no op — the regions with each one's tone, the
  // features measured off the photo, the line art reconciled with the paint.
  // `toneBands` (3.8) and `fieldStrokes` (3.9) are its other two stages;
  // `compo painted-portrait` and the editor's 图层 › 手绘肖像… run all five as
  // one batch. Their parameters are the kernels' own (src/paint/portrait-*.ts).
  | ({ op: 'portraitTone' } & PortraitToneOp)
  | ({ op: 'portraitGlaze' } & PortraitGlazeOp)
  | ({ op: 'portraitDetail' } & PortraitDetailOp)
  | ({ op: 'portraitFeatures' } & PortraitFeaturesOp)
  | ({ op: 'portraitInk' } & PortraitInkOp)

/** Any op may carry `force: true`: the batch states that this edit of
 *  a LOCKED layer, or of one that is (or may be) the owner's work, is
 *  intended. Without it such an op is refused — see guard(). */
export type Op = OpBody & { force?: boolean };

export interface ApplyReport {
  root: string;
  applied: number;
  layerIds: string[];
  /** the layers this batch changed — added, or different after it (the receipt list) */
  /** `touched`: the layers this batch changed — added, or different after it (the receipt list) */
  touched: string[];
  removed: string[];
  /** project-relative image files the batch wrote or created */
  written: string[];
  /** set when the batch ran on a scratch copy and the project was not saved */
  dryRun?: boolean;
  /** the review state after the batch — on every report, so a correction
   *  or a question cannot go unnoticed: the revisions still unread (the
   *  owner's hand; read them with compo_revisions before any rule) and how
   *  many marks are open */
  review?: { unread: Array<{ id: string; name: string; layer: string; strokes: number; marks: number }>; openMarks: number };
  /** what the batch did to each touched layer (see receipt.ts) */
  receipts?: LayerReceipt[];
  /** the receipts could not be read; the batch itself landed */
  receiptError?: string;
  /** the preview render failed; the batch itself landed */
  previewError?: string;
  /** `preview`: the result's composite, downscaled to ≤ 1024 px a side (JPEG when opaque, PNG when not).
   *  `scope: 'cone'` with `layers`: only the touched layers and what their
   *  look depends on were rendered (preview: 'cone') — the rest of the
   *  document is not in the picture */
  preview?: { width: number; height: number; mimeType: string; data: string; scope?: 'document' | 'cone'; layers?: string[] };
}

/** The preview without its bytes — what a terminal or an MCP text reply
 *  prints (the bytes travel as image content). */
export function previewMeta(p: ApplyReport['preview']): Record<string, unknown> | undefined {
  if (!p) return undefined;
  const { data: _data, ...meta } = p;
  return meta;
}

export interface ApplyOptions {
  /** run the batch on a scratch copy of the project: the report, receipts
   *  and preview describe the result and nothing on disk changes */
  dryRun?: boolean;
  /** also render the result and return it as `preview`. `true`: the whole
   *  document. `'cone'`: only the touched layers and everything their look
   *  depends on (their groups, clip bases, live-mask sources, and what is
   *  clipped to or masked by them) — a small edit in a large document
   *  answers without composing the rest of the stack */
  preview?: boolean | 'cone';
  /** revisions the batch has read (compo_revisions shows the overlay of
   *  each). Recorded on the revision with the batch. While a revision is
   *  unread, a rule that would rewrite a protected layer is refused —
   *  `force` does not carry it; reading does. */
  read?: Array<string | { id: string; note?: string }>;
  /** ASCII maps (default 4) and thumbnails (default 4) for layers whose
   *  pixels or mask were written; 0 = none */
  maps?: number;
  thumbs?: number;
}

/** Records that the batch read the named revisions. An id that is no
 *  revision is the batch's own mistake — named before anything runs. */
function stampRead(m: Manifest, read: ApplyOptions['read']): void {
  if (!read?.length) return;
  const at = Date.now();
  for (const entry of read) {
    const id = typeof entry === 'string' ? entry : entry?.id;
    const note = typeof entry === 'string' ? undefined : entry?.note;
    const rev = m.revisions?.find((r) => r.id === id);
    if (!rev) throw new Error(`read: no revision with id "${id}" — compo_revisions lists them`);
    rev.read = { by: 'agent', at, ...(note ? { note } : {}) };
  }
}

function findIndex(m: Manifest, id: string): number {
  const i = m.layers.findIndex((l) => l.id === id);
  if (i < 0) throw new Error(`op failed: no layer with id "${id}"`);
  return i;
}

const COPYABLE_IMAGE_EXTS = ['.png', '.jpg', '.jpeg', '.webp', '.svg'];
const DECODED_EXTS_DOC = 'camera RAW (.cr2/.nef/.arw/.dng/…) or HEIF (.heic/.heif)';

/** A fully transparent canvas-sized PNG — the blank paint layer's
 *  rasterization (P0.1). Hand-rolled IHDR/IDAT so the helper stays
 *  dependency-light and synchronous. */
function writeBlankPng(root: string, rel: string, w: number, h: number): void {
  const cv = createCanvas(w, h);
  writeProjectFile(root, rel, cv.toBuffer('image/png'));
}

/** v16 convolution-as-data: materialize conv records onto a layer's raster
 *  through the shared TS kernels — the SAME stamp walk the strokePath
 *  conv tools and the editor run. Writes the layer PNG back. */
async function convMaterialize(root: string, layer: Layer, records: Array<{ tool: 'blur' | 'smudge' | 'warp' | 'dodge' | 'burn' | 'sponge'; points: Array<{ x: number; y: number }>; size: number; strength: number }>): Promise<void> {
  if (!layer.imageFile) throw new Error('convMaterialize: needs an image layer with pixels');
  const { loadImage } = await import('@napi-rs/canvas');
  const img = await loadImage(resolve(root, layer.imageFile));
  const cv = createCanvas(img.width, img.height);
  const ctx = cv.getContext('2d');
  ctx.drawImage(img, 0, 0);
  const id = ctx.getImageData(0, 0, img.width, img.height);
  const { RasterStore } = await import('./paint/tiles.js');
  const { convStamp } = await import('./paint/conv.js');
  const store = new RasterStore(img.width, img.height);
  store.loadFrom(id.data, img.width);
  for (const cr of records) {
    const st: import('./paint/conv.js').ConvStroke = {
      kind: cr.tool,
      radius: Math.max(1, cr.size / 2),
      strength: cr.strength,
      spacing: Math.max(2, cr.size * 0.15),
      last: null, selLocal: null,
      before: new Map(), touched: new Set(),
      tip: null, tipW: 0, tipH: 0,
    };
    const pts = cr.points;
    convStamp(store, st, pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i];
      const steps = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / st.spacing));
      for (let k = 1; k <= steps; k++) {
        convStamp(store, st, a.x + ((b.x - a.x) * k) / steps, a.y + ((b.y - a.y) * k) / steps);
      }
    }
  }
  store.exportTo(id.data, img.width);
  ctx.putImageData(id, 0, 0);
  writeProjectFile(root, layer.imageFile, cv.encodeSync('png'));
}

/** P1.4 (strokes-as-data): re-materializes a paint layer's PNG from its
 *  stroke records through the native engine — each record replays through
 *  the SAME v2 core (paint_v2::stroke_v2_execute) it was written with, so
 *  a replay is bit-identical to the original strokes. Records carry
 *  layer-local points, so the mapping is identity. `from` replays only the
 *  tail (addStrokes' incremental half). */
async function replayStrokes(root: string, layer: Layer, records: Array<Record<string, unknown>>, from = 0): Promise<void> {
  const engine = findNativeEngine();
  if (!engine) {
    throw new Error('replayStrokes: the native paint engine is unreachable — build it once with `cd engine-rs && cargo build --release`, or point COMPO_NATIVE_ENGINE at an existing compo-rs binary');
  }
  const tail = records.slice(from);
  if (tail.length === 0) return;
  const pixelTail: Array<Record<string, unknown>> = [];
  const maskTail: Array<Record<string, unknown>> = [];
  for (const rec of records) {
    // records normally carry engine-native colours (0..1); a record with
    // 8-bit channels (or 3-channel RGB) is normalized defensively — the
    // engine clamps >1 to white, which painted whole strokes white
    const recBrush = rec.brush as Record<string, unknown>;
    for (const key of ['color', 'background'] as const) {
      const c = recBrush[key] as number[] | undefined;
      if (!Array.isArray(c)) continue;
      if (c.some((v) => v > 1)) {
        recBrush[key] = [c[0] / 255, c[1] / 255, c[2] / 255, (c[3] ?? 1) > 1 ? (c[3] as number) / 255 : (c[3] ?? 1)];
      } else if (c.length === 3) {
        recBrush[key] = [c[0], c[1], c[2], 1];
      }
    }
  }
  for (const rec of tail) (isMaskRecord(rec) ? maskTail : pixelTail).push(rec);
  const runTarget = (relFile: string, list: Array<Record<string, unknown>>, mask: boolean): void => {
    if (list.length === 0) return;
    const png = resolve(root, relFile);
    const tmp = resolve(tmpdir(), `compo-replay-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
    mkdirSync(tmp, { recursive: true });
    try {
      // the engine writes the PNG itself: the snapshots keep what it replaces
      keepForSnapshots(root, relFile);
      const maskArgs = mask ? ['--mask'] : [];
      // one process per slice (`replaySlice`): the PNG is decoded and encoded once a slice
      let resume = 0;
      for (let at = 0; list.length - at > 1; at += replaySlice()) {
        const listPath = resolve(tmp, `records-${at}.json`);
        writeFileSync(listPath, JSON.stringify(list.slice(at, at + replaySlice())));
        const res = spawnSync(engine, ['paint-strokes', png, listPath, '--sx', '1', '--sy', '1', ...maskArgs], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
        if (res.error && (res.error as NodeJS.ErrnoException).code === 'ENOENT') {
          throw new Error('replayStrokes: the native paint engine is unreachable — build it once with `cd engine-rs && cargo build --release`, or point COMPO_NATIVE_ENGINE at an existing compo-rs binary');
        }
        if (res.status !== 0) break;
        resume = at + replaySlice();
      }
      for (let i = resume; i < list.length; i++) {
        const opPath = resolve(tmp, `r${i}.json`);
        writeFileSync(opPath, JSON.stringify(list[i]));
        const res = spawnSync(engine, ['paint-stroke', png, opPath, '--sx', '1', '--sy', '1', ...maskArgs], { encoding: 'utf8' });
        if (res.error && (res.error as NodeJS.ErrnoException).code === 'ENOENT') {
          throw new Error('replayStrokes: the native paint engine is unreachable — build it once with `cd engine-rs && cargo build --release`, or point COMPO_NATIVE_ENGINE at an existing compo-rs binary');
        }
        if (res.status !== 0) throw new Error(`replayStrokes: stroke ${i}: ${res.stderr?.trim() || `exit ${res.status}`}`);
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  };
  if (pixelTail.length > 0) {
    if (!layer.imageFile) throw new Error('replayStrokes: needs an image layer');
    runTarget(layer.imageFile, pixelTail, false);
  }
  if (maskTail.length > 0) {
    if (!layer.mask?.file) throw new Error('replayStrokes: mask records need a layer mask');
    runTarget(layer.mask.file, maskTail, true);
  }
}

/** How many records one `paint-strokes` process replays: the layer PNG is
 *  decoded and encoded once per slice, and a dense plan runs to a million
 *  records — one JSON string of which is longer than V8 builds, and no file
 *  of them need be held at once. 50,000 is some 30 MB of JSON. (A test
 *  lowers it through COMPO_REPLAY_CHUNK to run a plan through many slices.) */
function replaySlice(): number {
  const asked = Math.trunc(Number(process.env.COMPO_REPLAY_CHUNK));
  return Number.isFinite(asked) && asked >= 2 ? asked : 50_000;
}

/** Locates the native paint engine (compo-rs): COMPO_NATIVE_ENGINE wins,
 *  then the dev build location. P0.2 (field-knight F2). */
function findNativeEngine(): string | null {
  const env = process.env.COMPO_NATIVE_ENGINE;
  if (env) return env;
  const cand = resolve('engine-rs', 'target', 'release', process.platform === 'win32' ? 'compo-rs.exe' : 'compo-rs');
  return existsSync(cand) ? cand : null;
}

/** P0.2 (field-knight F2): forwards a v2 `brush`-spec strokePath to the
 *  native paint engine (`compo-rs paint-stroke`). The native side runs the
 *  ONE shared v2 core (paint_v2::stroke_v2_execute — the same function the
 *  native `apply` path runs), so headless agents get the full brush
 *  semantics (stylus channels, flow, scattering, airbrush, …) and the
 *  pixels are exactly what the native CLI would write. TS owns the context
 *  mapping (transform, selection — the legacy tools' own rules); Rust
 *  executes the core. `record: true` mirrors the stroke into the layer's
 *  `strokes` (format v13) from the native record, keeping TS and native
 *  manifests identical. */
async function forwardStrokeV2(root: string, m: Manifest, op: Record<string, unknown>, layer: Layer): Promise<void> {
  const engine = findNativeEngine();
  if (!engine) {
    throw new Error('strokePath: the "brush" spec (paint engine v2, stylus channels, strokes-as-data) needs the native paint engine — build it once with `cd engine-rs && cargo build --release`, or point COMPO_NATIVE_ENGINE at an existing compo-rs binary');
  }
  if (op.discrete !== undefined) throw new Error('strokePath v2: discrete is legacy-tool semantics');
  // the grain by its shape, before the engine reads it
  if (op.grain !== undefined && op.grain !== null) {
    const problem = grainProblem(op.grain, 'strokePath: grain');
    if (problem) throw new Error(problem);
  }
  // which raster takes the stroke: the layer's pixels, or its mask (created
  // full-white and canvas-size on first paint — the editor's getMaskRaster
  // contract, and the legacy tools' rule). Since 3.16 `record: true` records
  // mask strokes beside pixel strokes in `layer.strokes` (format v28).
  const target = (op.target as string | undefined) ?? 'pixels';
  if (target !== 'pixels' && target !== 'mask') throw new Error('strokePath: target must be "pixels" or "mask"');
  let relFile: string;
  if (target === 'mask') {
    if (layer.mask) {
      relFile = layer.mask.file;
    } else {
      relFile = `images/${String(op.id)}.mask.png`;
      synthesizePng(root, resolve(root, relFile), { width: m.canvas.width, height: m.canvas.height, background: '#ffffff', shapes: [] });
      layer.mask = { file: relFile, enabled: true, linked: true };
      // folder masks are the v3 addition — same guard as setMask
      if (layer.isGroup === true && m.version < 3) m.version = 3;
    }
  } else {
    if (!layer.imageFile) throw new Error('strokePath: needs an image layer');
    relFile = layer.imageFile;
  }
  const { loadImage } = await import('@napi-rs/canvas');
  const img = await loadImage(resolve(root, relFile));
  const nw = img.width;
  const nh = img.height;
  const t = layer.transform;
  // A canvas-sized mask paints doc-space (the raster IS the canvas); a
  // native-size mask is linked — it stretches with the layer — so doc strokes
  // map through the layer transform exactly like pixel strokes (the legacy
  // tools' rule)
  const maskDocSpace = target === 'mask' && nw === m.canvas.width && nh === m.canvas.height;
  let sx = 1;
  let sy = 1;
  if (!maskDocSpace) {
    if (t?.rotation) throw new Error('strokePath: rotated layers are not stroke-targetable (same rule as the editor)');
    if (t) {
      sx = (t.width ?? nw) / nw;
      sy = (t.height ?? nh) / nh;
      if (target === 'mask') {
        // agent fit transforms round width/height independently — sub-0.1% anisotropy is rounding, not intent: paint with the mean scale (the legacy tools' rule)
        if (Math.abs(sx / sy - 1) > 1e-3) throw new Error('strokePath: anisotropic transform — not stroke-targetable (same rule as the editor)');
        const s = (sx + sy) / 2;
        sx = s;
        sy = s;
      } else if (Math.abs(sx - sy) > 1e-6) {
        throw new Error('strokePath: anisotropic transform — not stroke-targetable (same rule as the editor)');
      }
    }
  }
  // the doc → raster mapping the native entry receives: the identity for a doc-space mask
  const mx = maskDocSpace
    ? { sx: 1, sy: 1, tx: 0, ty: 0, flipX: false, flipY: false }
    : { sx, sy, tx: t?.x ?? 0, ty: t?.y ?? 0, flipX: t?.flipX === true, flipY: t?.flipY === true };
  // polyline source: the stored path's flattened subpaths, or the raw points
  let polys: Array<Array<{ x: number; y: number }>>;
  if (op.pathId) {
    const p = m.paths?.find((q) => q.id === op.pathId);
    if (!p) throw new Error(`strokePath: no path "${op.pathId}"`);
    const { flattenPathAnchors } = await import('./paint/pathfill.js');
    polys = p.subpaths.map((sub) => flattenPathAnchors(sub.points).map((q) => ({ x: q.x, y: q.y })));
  } else {
    if (!(op.points as Array<unknown> | undefined)?.length) throw new Error('strokePath: needs points or pathId');
    polys = [op.points as Array<{ x: number; y: number }>];
  }
  const bad = polys.findIndex((q) => q.some((pt) => !Number.isFinite(pt?.x) || !Number.isFinite(pt?.y)));
  if (bad >= 0)
    throw new Error(`strokePath: points[${bad}] has a non-finite coordinate — points is Array<{x, y}> (objects, not [x, y] pairs), and the values must be numbers`);
  // selection clip: doc-space rect → layer-local 0/255 mask png (the
  // legacy tools' localSelectionFor remap, nearest-sampled)
  let selFile: string | null = null;
  const sel = op.selection as { x: number; y: number; w: number; h: number } | undefined;
  let selDoc: Uint8Array | null = null;
  if (sel) {
    if (![sel.x, sel.y, sel.w, sel.h].every((n) => typeof n === 'number' && Number.isFinite(n)) || sel.w <= 0 || sel.h <= 0)
      throw new Error('strokePath selection: {x, y, w, h} with w/h > 0');
    const W = m.canvas.width, H = m.canvas.height;
    selDoc = new Uint8Array(W * H);
    const rx0 = Math.max(0, Math.floor(sel.x));
    const ry0 = Math.max(0, Math.floor(sel.y));
    const rx1 = Math.min(W, Math.ceil(sel.x + sel.w));
    const ry1 = Math.min(H, Math.ceil(sel.y + sel.h));
    for (let y = ry0; y < ry1; y++) selDoc.fill(255, y * W + rx0, y * W + rx1);
  }
  const tmp = mkdtempSync(resolve(tmpdir(), `compo-v2-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`));
  try {
    if (selDoc) {
      selFile = resolve(tmp, 'sel.png');
      const scv = createCanvas(nw, nh);
      const sid = scv.getContext('2d').createImageData(nw, nh);
      for (let y = 0; y < nh; y++) {
        for (let x = 0; x < nw; x++) {
          const dx = (mx.flipX ? nw - (x + 0.5) : x + 0.5) * mx.sx + mx.tx;
          const dy = (mx.flipY ? nh - (y + 0.5) : y + 0.5) * mx.sy + mx.ty;
          const v = dx < 0 || dy < 0 || dx >= m.canvas.width || dy >= m.canvas.height ? 0 : selDoc![(dy | 0) * m.canvas.width + (dx | 0)];
          const pi = (y * nw + x) * 4;
          // the native engine reads the coverage off this PNG's alpha (main.rs, --sel)
          sid.data[pi] = v; sid.data[pi + 1] = v; sid.data[pi + 2] = v; sid.data[pi + 3] = v;
        }
      }
      scv.getContext('2d').putImageData(sid, 0, 0);
      writeFileSync(selFile, scv.toBuffer('image/png'));
    }
    const opPath = resolve(tmp, 'op.json');
    // the engine's colour fields are straight RGBA in 0..1 floats (the
    // default [0,0,0,1] = black): agents write 0..255 8-bit channels —
    // normalize, padding a 3-channel [r,g,b] with alpha 1
    const brush = op.brush as Record<string, unknown>;
    for (const key of ['color', 'background'] as const) {
      const c = brush[key] as number[] | undefined;
      if (Array.isArray(c) && c.some((v) => v > 1)) {
        brush[key] = [c[0] / 255, c[1] / 255, c[2] / 255, (c[3] ?? 1) > 1 ? (c[3] as number) / 255 : (c[3] ?? 1)];
      } else if (Array.isArray(c) && c.length === 3) {
        brush[key] = [c[0], c[1], c[2], 1];
      }
    }
    for (const poly of polys) {
      writeFileSync(opPath, JSON.stringify({ ...op, points: poly }));
      const args = [
        'paint-stroke', resolve(root, relFile), opPath,
        '--sx', String(mx.sx), '--sy', String(mx.sy), '--tx', String(mx.tx), '--ty', String(mx.ty),
        ...(mx.flipX ? ['--flip-x'] : []), ...(mx.flipY ? ['--flip-y'] : []),
        // a mask is painted under the lock by its own mode; a layer's lock is the layer flag
        ...(target === 'mask' ? ['--mask'] : layer.lockAlpha === true ? ['--lock-alpha'] : []),
        ...(selFile ? ['--sel', selFile] : []),
        ...(op.record ? ['--record'] : []),
      ];
      const res = spawnSync(engine, args, { encoding: 'utf8' });
      if (res.error && (res.error as NodeJS.ErrnoException).code === 'ENOENT') {
        throw new Error('strokePath: the native paint engine is unreachable — build it once with `cd engine-rs && cargo build --release`, or point COMPO_NATIVE_ENGINE at an existing compo-rs binary');
      }
      if (res.error) throw new Error(`strokePath (native v2): ${res.error.message}`);
      if (res.status !== 0) throw new Error(`strokePath (native v2): ${res.stderr?.trim() || `exit ${res.status}`}`);
      if (op.record) {
        const out = JSON.parse(res.stdout) as { record: Record<string, unknown> };
        const strokes = (layer.strokes ?? []) as Array<Record<string, unknown>>;
        if (out.record.by === undefined) out.record.by = 'agent';
        strokes.push(out.record);
        layer.strokes = strokes;
        if (m.version < 13) m.version = 13;
        // …and one with a context 27 or the grain 30 (src/paint/stroke-context.ts)
        const carries = versionToCarry(m.version, out.record);
        if (carries) m.version = carries;
      }
    }
    console.error(`strokePath ${op.id}: v2 brush stroke applied (native engine)`);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/** Stages an external image into the project as `images/<name>` and returns
 *  the project-relative path plus whether the pixels are deep (16-bit PNG,
 *  EXR or .hdr — copied verbatim after a full decode validates them; raster
 *  formats copy verbatim; camera RAW / HEIF decode once and bake to PNG).
 *  Projects never store undecodable formats. */
async function importExternal(root: string, name: string, source: string): Promise<{ rel: string; deep: boolean }> {
  const ext = extname(source).toLowerCase();
  const bytes = new Uint8Array(readFileSync(resolve(source)));
  if (ext === '.exr' || ext === '.hdr' || ext === '.dpx') {
    // full decode validates before anything is written
    if (ext === '.exr') await readExr(bytes);
    else if (ext === '.dpx') readDpx(bytes);
    else readHdr(bytes);
    const rel = `images/${name}${ext}`;
    const abs = resolve(root, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeProjectPath(root, abs, bytes);
    return { rel, deep: true };
  }
  const info = pngInfo(bytes);
  if (info && info.bitDepth === 16) {
    const { decodePng16 } = await import('./png16.js');
    await decodePng16(bytes); // validate
    const rel = `images/${name}.png`;
    const abs = resolve(root, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeProjectPath(root, abs, bytes);
    return { rel, deep: true };
  }
  if (isDecodedExt(ext)) {
    const rel = `images/${name}.png`;
    const abs = resolve(root, rel);
    const { png, deep } = await decodeToPng(bytes, ext);
    mkdirSync(dirname(abs), { recursive: true });
    writeProjectPath(root, abs, png);
    return { rel, deep };
  }
  if (!COPYABLE_IMAGE_EXTS.includes(ext)) {
    throw new Error(`imageSource must be .png/.jpg/.jpeg/.webp/.svg/.exr/.hdr/.dpx or ${DECODED_EXTS_DOC} (got "${source}")`);
  }
  const rel = `images/${name}${ext}`;
  const abs = resolve(root, rel);
  mkdirSync(dirname(abs), { recursive: true });
  keepForSnapshotsAt(root, abs);
  copyFileSync(resolve(source), abs);
  return { rel, deep: false };
}

/** Deep pixels in images/ are the v5 addition — v4 readers would render them
 *  at 8 bits silently. */
function bumpDeep(m: Manifest): void {
  if (m.version < 5) m.version = 5;
}

function bumpAnim(m: Manifest): void {
  if (m.version < 7) m.version = 7;
}

/** Decodes a GIF into per-frame full-canvas PNGs under `images/<id>.f<k>.png`
 *  and returns the animation block. Single-frame GIFs come back without one —
 *  a still image needs no timeline. */
async function importGifFrames(
  root: string,
  id: string,
  source: string,
): Promise<{ rel: string; animation: Layer['animation'] | null; width: number; height: number }> {
  const { decodeGif, GifError } = await import('./gif.js');
  const { encodeRgbaPng } = await import('./channel-pack.js');
  const bytes = new Uint8Array(readFileSync(resolve(source)));
  let gif;
  try {
    gif = decodeGif(bytes, { maxFrames: LIMITS.animMaxFrames, maxTotalPixels: LIMITS.animMaxFramePixels });
  } catch (e) {
    if (e instanceof GifError) throw new Error(`GIF 导入失败：${e.message}`);
    throw e;
  }
  mkdirSync(resolve(root, 'images'), { recursive: true });
  const files: Array<{ file: string; delayMs: number }> = [];
  for (let k = 0; k < gif.frames.length; k++) {
    const rel = `images/${id}.f${k}.png`;
    writeProjectFile(root, rel, await encodeRgbaPng(gif.frames[k].rgba, gif.width, gif.height));
    files.push({ file: rel, delayMs: Math.max(ANIM_DELAY_MS.min, gif.frames[k].delayMs || 100) });
  }
  return {
    rel: files[0].file,
    animation: gif.frames.length > 1 ? { frames: files, loopCount: gif.loopCount } : null,
    width: gif.width,
    height: gif.height,
  };
}

const HEX_COLOR = /^#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;

function checkHexColor(v: unknown, label: string): void {
  if (typeof v !== 'string' || !HEX_COLOR.test(v)) {
    throw new Error(`${label} must be a hex color (#rgb / #rgba / #rrggbb / #rrggbbaa)`);
  }
}

function checkShape(s: ShapeSpec, label: string): void {
  if (s.shape !== 'rect' && s.shape !== 'ellipse') {
    throw new Error(`${label}.shape must be "rect" or "ellipse"`);
  }
  for (const k of ['x', 'y', 'width', 'height'] as const) {
    if (!Number.isFinite(s[k])) throw new Error(`${label}.${k} must be a finite number`);
  }
  if (s.width <= 0 || s.height <= 0) throw new Error(`${label}.width/height must be > 0`);
  if (s.color !== undefined) checkHexColor(s.color, `${label}.color`);
}

function checkFill(f: FillSpec, label: string): void {
  for (const k of ['width', 'height'] as const) {
    if (!Number.isInteger(f[k]) || f[k] < 1 || f[k] > LIMITS.canvasSide) {
      throw new Error(`${label}.${k} must be an integer in [1, ${LIMITS.canvasSide}]`);
    }
  }
  if (f.width * f.height > LIMITS.canvasPixels) {
    throw new Error(`${label} is ${(Number(f.width) * Number(f.height) / 1e6).toFixed(0)} MP; the surface cap is ${LIMITS.canvasPixels / 1e6} MP`);
  }
  if (f.background !== undefined) checkHexColor(f.background, `${label}.background`);
  (f.shapes ?? []).forEach((s, i) => checkShape(s, `${label}.shapes[${i}]`));
}

/** Renders a procedural PNG (background + shapes) to abs. */
/** doc-path op validation — the loader's paths[] rules, localized to the op
 *  (`others` = entries the id must not collide with). */
function checkDocPath(path: DocPath, others: DocPath[], label: string): void {
  if (typeof path.id !== 'string' || path.id.length === 0) throw new Error(`${label}: id must be a non-empty string`);
  if (others.some((p) => p.id === path.id)) throw new Error(`${label}: id "${path.id}" already exists`);
  if (typeof path.name !== 'string' || path.name.length === 0 || path.name.length > 80) {
    throw new Error(`${label}: name must be a string of 1..80 chars`);
  }
  if (!Array.isArray(path.subpaths) || path.subpaths.length === 0) {
    throw new Error(`${label}: subpaths must be a non-empty array`);
  }
  const anchor = (a: unknown, what: string): void => {
    const q = a as Record<string, unknown>;
    if (typeof q !== 'object' || q === null || !Number.isFinite(q.x) || !Number.isFinite(q.y)) {
      throw new Error(`${what}: anchors need finite {x, y}`);
    }
    for (const key of ['h1', 'h2'] as const) {
      const h = q[key] as Record<string, unknown> | undefined;
      if (h !== undefined && (typeof h !== 'object' || h === null || !Number.isFinite(h.x) || !Number.isFinite(h.y))) {
        throw new Error(`${what}: handles need finite {x, y}`);
      }
    }
  };
  path.subpaths.forEach((s, i) => {
    if (s.op !== 'combine' && s.op !== 'subtract' && s.op !== 'intersect' && s.op !== 'exclude') {
      throw new Error(`${label}.subpaths[${i}].op must be combine | subtract | intersect | exclude`);
    }
    if (!Array.isArray(s.points) || s.points.length < 3) {
      throw new Error(`${label}.subpaths[${i}].points must hold >= 3 anchors`);
    }
    s.points.forEach((a, k) => anchor(a, `${label}.subpaths[${i}].points[${k}]`));
  });
}

function synthesizePng(root: string, abs: string, fill: FillSpec): void {  const cv = createCanvas(fill.width, fill.height);
  const ctx = cv.getContext('2d');
  if (fill.background !== undefined) {
    ctx.fillStyle = fill.background;
    ctx.fillRect(0, 0, fill.width, fill.height);
  }
  for (const s of fill.shapes ?? []) {
    ctx.fillStyle = s.color ?? '#ffffff';
    if (s.shape === 'rect') {
      ctx.fillRect(s.x, s.y, s.width, s.height);
    } else {
      ctx.beginPath();
      ctx.ellipse(s.x + s.width / 2, s.y + s.height / 2, s.width / 2, s.height / 2, 0, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  mkdirSync(dirname(abs), { recursive: true });
  writeProjectPath(root, abs, cv.encodeSync('png'));
}

/** Region mask (doc-space): white inside the (contracted) rect. With snap,
 *  only pixels where the layer's own alpha > 60 count as inside — a coarse
 *  semantic box becomes an exact cutout; invert flips to erase-the-region. */
async function regionMaskPng(
  root: string, abs: string, layerPng: string, canvas: { width: number; height: number },
  r: { x: number; y: number; w: number; h: number }, contract: number, snap: boolean, invert: boolean,
): Promise<void> {
  const { loadImage } = await import('@napi-rs/canvas');
  let alpha: Uint8ClampedArray | null = null;
  let layerW = 0;
  if (snap) {
    const img = await loadImage(layerPng);
    const cv = createCanvas(img.width, img.height);
    const ctx = cv.getContext('2d');
    ctx.drawImage(img, 0, 0);
    alpha = ctx.getImageData(0, 0, img.width, img.height).data;
    layerW = img.width;
  }
  const x0 = Math.max(0, Math.round(r.x + contract));
  const y0 = Math.max(0, Math.round(r.y + contract));
  const x1 = Math.min(canvas.width, Math.round(r.x + r.w - contract));
  const y1 = Math.min(canvas.height, Math.round(r.y + r.h - contract));
  const cv = createCanvas(canvas.width, canvas.height);
  const ctx = cv.getContext('2d');
  const on = invert ? '#000000' : '#ffffff';
  const off = invert ? '#ffffff' : '#000000';
  ctx.fillStyle = off;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = on;
  if (!snap) {
    ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
  } else {
    const d = alpha!;
    // snap against the layer's natural-size raster; masks are doc-space, so
    // unscale when the layer carries a transform (uniform scale assumed —
    // non-uniform layers fall back to the unsnapped rect via 1:1 mapping)
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const lx = Math.min(layerW - 1, Math.max(0, Math.round(x * layerW / canvas.width)));
        const ly = Math.min(Math.round(d.length / 4 / layerW) - 1, Math.max(0, Math.round(y * (d.length / 4 / layerW) / canvas.height)));
        if (d[(ly * layerW + lx) * 4 + 3] > 60) ctx.fillRect(x, y, 1, 1);
      }
    }
  }
  mkdirSync(dirname(abs), { recursive: true });
  writeProjectPath(root, abs, cv.encodeSync('png'));
}

/** The layer's pixels in the space of a mw×mh mask raster, placed as the
 *  compositor places the mask (compose.ts renderMaskPlane): a linked mask
 *  lies on the layer's transform rect, or on its own size at the origin
 *  when the layer has no transform; an unlinked mask has its own
 *  document-space placement. The layer's rect is mapped into that of the
 *  mask. */
async function pixelsInMaskSpace(root: string, layer: Layer, mw: number, mh: number): Promise<Uint8ClampedArray> {
  const { loadImage } = await import('@napi-rs/canvas');
  const img = await loadImage(resolve(root, layer.imageFile!));
  const t = layer.transform;
  const p = layer.mask?.maskLinked === false ? layer.mask.maskPlacement : undefined;
  const L = [t?.x ?? 0, t?.y ?? 0, t?.width ?? img.width, t?.height ?? img.height];
  const M = p ? [p.x, p.y, p.width, p.height] : t ? [t.x ?? 0, t.y ?? 0, t.width ?? mw, t.height ?? mh] : [0, 0, mw, mh];
  const cv = createCanvas(mw, mh);
  const cx = cv.getContext('2d');
  cx.imageSmoothingEnabled = L[2] * mw !== M[2] * img.width || L[3] * mh !== M[3] * img.height;
  cx.imageSmoothingQuality = 'high';
  cx.drawImage(img, ((L[0] - M[0]) * mw) / M[2], ((L[1] - M[1]) * mh) / M[3], (L[2] * mw) / M[2], (L[3] * mh) / M[3]);
  return cx.getImageData(0, 0, mw, mh).data;
}

/** setMask faceParse: the named classes of a layer's face-parse label map as
 *  the masked layer's mask raster. The label map sits at the parsed layer's
 *  raster; another target (an image layer's own raster, or the canvas for a
 *  layer without pixels) is reached through document space, both unrotated.
 *  Returns the project-relative file written. */
async function faceParseMaskPng(
  root: string, m: Manifest, layer: Layer, selfId: string,
  want: { from?: string; classes: Array<string | number> },
): Promise<string> {
  const fromId = want.from ?? selfId;
  const from = m.layers.find((l) => l.id === fromId);
  if (!from?.faceParse) throw new Error(`setMask faceParse: layer "${fromId}" carries no faceParse — run faceParse on it first`);
  const fp = from.faceParse as { W: number; H: number; rle: number[] };
  const labels = rleDecodeFaceParse(fp.rle, fp.W, fp.H);
  if (!labels) throw new Error(`setMask faceParse: the label map on "${fromId}" is inconsistent`);
  const keep = new Set<number>();
  for (const c of want.classes) {
    // a name may mean several labels (the whole mouth: its inside and both lips)
    const ids = faceParseClassIds(c);
    if (ids === null) throw new Error(`setMask faceParse: unknown class "${c}" — names: ${faceParseClassNames().join(', ')}, or a label number`);
    for (const id of ids) keep.add(id);
  }
  if (!keep.size) throw new Error('setMask faceParse: classes is empty');
  const src = createCanvas(fp.W, fp.H);
  const scx = src.getContext('2d');
  const sid = scx.createImageData(fp.W, fp.H);
  for (let q = 0; q < labels.length; q++) {
    const v = keep.has(labels[q]) ? 255 : 0;
    sid.data[q * 4] = sid.data[q * 4 + 1] = sid.data[q * 4 + 2] = v;
    sid.data[q * 4 + 3] = 255;
  }
  scx.putImageData(sid, 0, 0);

  const docRect = (l: Layer, w: number, h: number): [number, number, number, number] => {
    const t = l.transform;
    if (t?.rotation) throw new Error('setMask faceParse: rotation must be 0 on both layers');
    return [t?.x ?? 0, t?.y ?? 0, t?.width ?? w, t?.height ?? h];
  };
  const [sx0, sy0, sw, sh] = docRect(from, fp.W, fp.H);
  let canvas = src;
  if (layer.id !== fromId) {
    let tw = m.canvas.width, th = m.canvas.height;
    if (layer.kind === 'image' && layer.imageFile) {
      const { loadImage } = await import('@napi-rs/canvas');
      const img = await loadImage(resolve(root, layer.imageFile));
      tw = img.width;
      th = img.height;
    }
    const [tx0, ty0, twd, thd] = docRect(layer, tw, th);
    canvas = createCanvas(tw, th);
    canvas.getContext('2d').drawImage(src, (sx0 - tx0) * (tw / twd), (sy0 - ty0) * (th / thd), sw * (tw / twd), sh * (th / thd));
  }
  const rel = `images/${selfId}.mask.png`;
  mkdirSync(dirname(resolve(root, rel)), { recursive: true });
  writeProjectFile(root, rel, canvas.encodeSync('png'));
  return rel;
}

/** Who made what, and what the lock stops. A layer's lock used to be
 *  advisory on this surface — thirteen brush-type ops respected it,
 *  everything else from `replaceImage` to `removeLayer` walked through — and
 *  nothing recorded whose work a layer held, so a rule of the agent's cut the
 *  owner's hand-drawn ear outlines into dashes. Now every op passes guard():
 *  a locked layer refuses a change, and a layer that is (or may be) the
 *  owner's refuses to be rewritten whole; `force: true` on the op is the
 *  batch saying it meant it. The record is additive — a stamp never moves a
 *  document's version, so the version keeps saying what the document needs. */
type Who = 'owner' | 'agent';

/** ops that rewrite a layer whole: what it holds is replaced, or a pass runs
 *  over all of it by parameter. The brush-type ops are not in here — a
 *  stroke, a heal, a smudge or a liquify push is placed by hand and adds to
 *  the layer; a mask swapped out or an edge pass over its silhouette is a
 *  rule, and a rule has to ask. */
const WHOLESALE = new Set<string>([
  'removeLayer', 'replaceImage', 'importImage', 'setStrokes', 'setLayerAnimation',
  'warp', 'contentAwareScale', 'contentAwareMove', 'frequencySeparate', 'cleanMatte', 'softenBoundary', 'applyLensProfile',
  'setMask', 'clearMask', 'setMaskSource', 'pathToMask', 'applyImage', 'calculations', 'refineMask',
]);

/** the ops that write a layer's own raster */
const PIXEL_OPS = new Set<string>([
  'setStrokes', 'addStrokes', 'heal', 'paintGradient', 'paintBucket', 'lassoFill', 'paintPowerStroke',
  'convStrokes', 'softenBoundary', 'paintProcedural', 'applyLensProfile', 'liquify', 'warp',
  'contentAwareScale', 'contentAwareMove', 'puppetWarp', 'frequencySeparate', 'cleanMatte', 'replaceImage', 'setLayerAnimation',
]);

type Target = { id: string; what: 'pixels' | 'mask' | 'existence' | 'place'; whole?: true };

/** the layers an op rewrites, and what it rewrites in them */
function opTargets(op: Op, m: Manifest): Target[] {
  const one = (id: string | undefined, what: 'pixels' | 'mask'): Target[] =>
    id ? [{ id, what }] : [];
  const sharing = (rel: string): string[] => m.layers.filter((l) => l.imageFile === rel).map((l) => l.id);
  switch (op.op) {
    case 'removeLayer':
      // a folder goes with everything under it (removalClosure), and so does
      // the guard: a locked layer anywhere inside refuses, and so does the owner's
      return removalClosure(m.layers, [op.id]).map((id) => ({ id, what: 'existence' as const }));
    case 'updateLayer':
      // properties are free on a locked layer (opacity, blend, its own lock); a patch that
      // swaps the mask is a mask change, one that replaces the stroke records a whole rewrite
      return [
        ...('mask' in op.patch || 'maskSourceId' in op.patch ? [{ id: op.id, what: 'mask' as const }] : []),
        ...('strokes' in op.patch ? [{ id: op.id, what: 'pixels' as const, whole: true as const }] : []),
      ];
    case 'setMask': case 'clearMask': case 'setMaskSource': case 'applyImage': case 'calculations': case 'refineMask':
      return [{ id: op.id, what: 'mask' }];
    case 'pathToMask':
      return [{ id: op.layerId, what: 'mask' }];
    case 'strokePath':
      return [{ id: op.id, what: op.target === 'mask' ? 'mask' : 'pixels' }];
    case 'faceRender': case 'faceDetail': case 'faceOutline': case 'planStrokes':
      return one(op.into, 'pixels');
    case 'replaceImage': {
      const own = m.layers.find((l) => l.id === op.id)?.imageFile;
      return [...one(op.id, 'pixels'), ...(own ? sharing(own).map((id) => ({ id, what: 'pixels' as const })) : [])];
    }
    case 'importImage':
      // overwrites images/<as>.png in place: every layer on that file changes
      return sharing(`images/${op.as}.png`).map((id) => ({ id, what: 'pixels' as const }));
    case 'alignLayers': case 'distributeLayers':
      return op.ids.map((id) => ({ id, what: 'place' as const }));
    case 'replayRevision': {
      const rev = (m.revisions ?? []).find((r) => r.id === op.revision);
      const tid = op.id ?? rev?.layer;
      return tid ? [{ id: tid, what: 'pixels' as const, ...(op.append === false ? { whole: true as const } : {}) }] : [];
    }
    default:
      return PIXEL_OPS.has(op.op) ? one((op as { id?: string }).id, 'pixels') : [];
  }
}

const UNATTRIBUTED = 'carries no record of who made it';

/** why the layer is protected, or null when it is not: made by the owner,
 *  painted on by them, carrying their strokes — or with no record at all.
 *  The last case is every layer of a document that predates the record,
 *  and most of those are the owner's, so the guard fails closed on them.
 *  The record is what releases a layer, and changing it is a guarded act. */
function protectedWhy(layer: Layer): string | null {
  if (layer.madeBy === 'owner') return 'is made by the owner';
  if (layer.touchedBy?.includes('owner')) return 'was painted on by the owner';
  if ((layer.strokes as Array<Record<string, unknown>> | undefined)?.some((st) => st?.by === 'owner')) return 'holds strokes by the owner';
  return layer.madeBy === 'agent' ? null : UNATTRIBUTED;
}

/** how a batch gets past an unread correction: it reads it */
function readFirst(unread: NonNullable<Manifest['revisions']>): string {
  const n = unread.length;
  const names = unread.map((r) => `"${r.name}" (${r.id})`).join(', ');
  const ids = unread.map((r) => `"${r.id}"`).join(', ');
  return `${n} correction revision${n === 1 ? '' : 's'} by the owner ${n === 1 ? 'is' : 'are'} unread — ${names}. Read ${n === 1 ? 'it' : 'them'} first (compo_revisions returns the overlay of each), then pass read: [${ids}] with the batch; force alone does not carry a rule over the owner's hand`;
}

/** Refuses an op that a locked layer, or a layer that is (or may be) the
 *  owner's, must refuse. A missing layer id is left to the op's own error.
 *  While the owner has a correction nobody has read (the iteration list's
 *  3.7), `force` is suspended for a whole rewrite: a rule does not go over
 *  the owner's hand unseen. Reading the revision is what carries it. */
function guard(m: Manifest, op: Op): void {
  const unread = m.revisions?.filter((r) => !r.read) ?? [];
  if (op.force === true && unread.length === 0) return;
  for (const { id, what, whole } of opTargets(op, m)) {
    const layer = m.layers.find((l) => l.id === id);
    if (!layer) continue;
    if (layer.locked && op.force !== true) {
      const change = what === 'existence' ? 'being removed' : what === 'place' ? 'being moved' : `changes to its ${what}`;
      throw new Error(`${op.op}: layer "${id}" is locked and refuses ${change}. Unlock it first (updateLayer { id: "${id}", patch: { locked: null } }), or pass force: true on the op when the edit is meant`);
    }
    const why = what === 'place' ? null : protectedWhy(layer);
    if (why && (WHOLESALE.has(op.op) || whole)) {
      if (unread.length) throw new Error(`${op.op}: layer "${id}" ${why}, and ${op.op} would rewrite it whole — ${readFirst(unread)}`);
      if (op.force === true) continue;
      const out = why === UNATTRIBUTED
        ? `Look at it first (compo_render with layers: ["${id}"]), then pass force: true on the op when the rewrite is meant — and if the layer is the agent's own, say so once (updateLayer { id: "${id}", patch: { madeBy: "agent" }, force: true }) and it stops asking`
        : 'Paint onto it instead, or pass force: true on the op when the rewrite is meant';
      throw new Error(`${op.op}: layer "${id}" ${why}, and ${op.op} would rewrite it whole. ${out}`);
    }
  }
  // the record is what protects a layer, so re-attributing a protected one
  // is a guarded act too — every release from the guard is one `force`
  if (op.op === 'updateLayer' && ('madeBy' in op.patch || 'touchedBy' in op.patch)) {
    const layer = m.layers.find((l) => l.id === op.id);
    const why = layer ? protectedWhy(layer) : null;
    if (why) {
      if (unread.length) throw new Error(`${op.op}: layer "${op.id}" ${why}; changing who it is recorded as waits on the owner's corrections — ${readFirst(unread)}`);
      throw new Error(`${op.op}: layer "${op.id}" ${why}; changing who it is recorded as needs force: true on the op`);
    }
  }
}

function stampMade(layer: Layer): void {
  if (layer.madeBy === undefined) layer.madeBy = 'agent';
}

function stampTouched(layer: Layer, who: Who): void {
  if (layer.madeBy === who) return; // the maker writing to their own layer is no news
  if (!layer.touchedBy?.includes(who)) layer.touchedBy = [...(layer.touchedBy ?? []), who];
}

/** copies of stroke records, each stamped with who added it */
function stampRecords(records: Array<Record<string, unknown>>): Array<Record<string, unknown>> {
  const out = (records ?? []).map((r) => ({ ...r }));
  for (const r of out) if (r && r.by === undefined) r.by = 'agent';
  return out;
}

/** A raster transform's step over a layer's own file (`runRasterTransform`,
 *  src/raster-transforms.ts) and the writing the op channel does with it: the
 *  same file, or a new one beside it with the layer re-pointed at it and the
 *  placement that follows. The file the op read stays as it is — a re-run of
 *  the recipe reads it again. Answers the step's output, for the log line. */
async function rasterTransform(root: string, layer: Layer, op: Op & { id: string }): Promise<RasterTransformOutput> {
  if (!isRasterTransform(op.op) || !layer.imageFile) throw new Error(`${op.op}: not a raster transform of an image layer`);
  const abs = resolve(root, layer.imageFile);
  const raw = new Uint8Array(readFileSync(abs));
  // the four that resample refuse a 16-bit file, each in its own words
  if (op.op !== 'cleanMatte' && op.op !== 'applyLensProfile' && pngInfo(raw)?.bitDepth === 16) {
    throw new Error(op.op === 'puppetWarp' ? 'puppetWarp: deep layers refused — convert to 8-bit first' : `${op.op}: deep layers are not supported`);
  }
  const { loadImage, ImageData } = await import('@napi-rs/canvas');
  const img = await loadImage(raw);
  const cv = createCanvas(img.width, img.height);
  const ctx = cv.getContext('2d');
  ctx.drawImage(img, 0, 0);
  const id = ctx.getImageData(0, 0, img.width, img.height);
  const { op: _name, id: _id, force: _force, ...params } = op as Record<string, unknown>;
  const out = await runRasterTransform(op.op, { pixels: id.data, width: img.width, height: img.height, transform: layer.transform }, params);
  if (out.file === 'same') {
    if (out.pixels !== id.data) id.data.set(out.pixels);
    ctx.putImageData(id, 0, 0);
    writeProjectPath(root, abs, cv.encodeSync('png'));
  } else {
    const rel = layer.imageFile.replace(/\.png$/i, out.file.suffix);
    const ocv = createCanvas(out.width, out.height);
    ocv.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(out.pixels), out.width, out.height), 0, 0);
    writeProjectFile(root, rel, ocv.encodeSync('png'));
    layer.imageFile = rel;
  }
  if (out.transform) layer.transform = out.transform;
  if (out.puppetWarp) layer.puppetWarp = out.puppetWarp;
  return out;
}

/** What a raster transform read — its layer's file, the file's stamp and the
 *  layer's placement as they were when the op ran. The recipe keeps it
 *  (`input`, format v26), and the editor's 配方… re-runs the recipe in place
 *  over a file that still answers to that stamp. */
function rasterInputOf(m: Manifest, root: string, op: Op): RecipeInput | undefined {
  if (!('id' in op) || typeof op.id !== 'string' || !isRasterTransform(op.op)) return undefined;
  const layer = m.layers.find((l) => l.id === op.id);
  if (!layer || layer.kind !== 'image' || !layer.imageFile) return undefined;
  const st = statSync(resolve(root, layer.imageFile), { throwIfNoEntry: false });
  return { file: layer.imageFile, stamp: st ? stampOf(st) : MISSING_STAMP, ...(layer.transform ? { transform: structuredClone(layer.transform) } : {}) };
}
/** `dry`: the batch runs on a scratch copy — an op that writes OUTSIDE the
 *  project (an export to a named path) is skipped, so a dry run writes nothing anywhere. */
async function applyOne(m: Manifest, op: Op, root: string, dry = false): Promise<void> {
  guard(m, op);
  const written = opTargets(op, m).filter((t) => t.what !== 'place');
  // what a raster transform reads, as it is now — its recipe keeps it
  const read = rasterInputOf(m, root, op);
  const known = new Set(m.layers.map((l) => l.id));
  switch (op.op) {
    case 'addLayer': {
      const layer = structuredClone(op.layer);
      if (!layer.id) layer.id = randomUUID();
      if (layer.kind !== 'image' && layer.kind !== 'adjustment' && layer.kind !== 'solid') {
        throw new Error('addLayer: layer.kind must be "image", "adjustment" or "solid"');
      }
      if (layer.kind === 'solid') {
        // v25: a flat colour is a number — it needs the colour and no file
        const colour = (layer.solid as { color?: unknown } | undefined)?.color;
        if (!Array.isArray(colour) || colour.length !== 3 || !colour.every((v) => Number.isFinite(v) && (v as number) >= 0 && (v as number) <= 255)) {
          throw new Error('addLayer: a solid layer needs solid.color: [r, g, b] in 0..255');
        }
        delete layer.imageFile;
        if (m.version < 25) m.version = 25;
      }
      if (m.layers.some((l) => l.id === layer.id)) {
        throw new Error(`addLayer: duplicate id "${layer.id}"`);
      }
      // a group carries no raster — the blank-paint fallback below used to
      // hand one to every group, and validation then refused the layer
      if (layer.kind === 'image' && layer.isGroup !== true) {
        if (op.imageSource) {
          if (extname(op.imageSource).toLowerCase() === '.gif') {
            const staged = await importGifFrames(root, layer.id, op.imageSource);
            layer.imageFile = staged.rel;
            if (staged.animation) {
              layer.animation = staged.animation;
              bumpAnim(m);
            }
          } else {
            const staged = await importExternal(root, layer.id, op.imageSource);
            layer.imageFile = staged.rel;
            if (staged.deep) bumpDeep(m);
          }
        }
        if (!layer.imageFile && layer.text) {
          // F11: Node-side text rasterization — a text layer's pixels are a
          // rasterization of its spec; the editor re-rasterizes on edit. The
          // agent surface can now create live text layers without an
          // out-of-band fillText pass.
          const rel = `images/${layer.id}.png`;
          rasterizeTextPng(resolve(root, rel), layer.text as { content: string; font: string; size: number; color: [number, number, number] }, m.canvas.width);
          layer.imageFile = rel;
        }
        if (!layer.imageFile) {
          // P0.1 (field-knight F1): a BLANK PAINT LAYER — the op
          // materializes the transparent raster itself (the text-layer
          // pattern: pixels are a rasterization of a spec), so a headless
          // agent starts painting with `{op:'addLayer',
          // layer:{id,kind:'image'}}` and never touches the filesystem.
          const rel = `images/${layer.id}.png`;
          writeBlankPng(root, rel, m.canvas.width, m.canvas.height);
          layer.imageFile = rel;
        }
      }
      const at = op.above != null ? findIndex(m, op.above) + 1 : m.layers.length;
      m.layers.splice(at, 0, layer);
      break;
    }
    case 'updateLayer': {
      const i = findIndex(m, op.id);
      const patch = structuredClone(op.patch) as Record<string, unknown>;
      delete patch.imageFile; // assets change via addLayer/setMask ops, not patches
      delete patch.animation; // timelines change via setLayerAnimation (keeps the imageFile mirror)
      for (const key of Object.keys(patch)) {
        if (patch[key] === null) {
          delete patch[key];
          delete (m.layers[i] as unknown as Record<string, unknown>)[key];
        }
      }
      Object.assign(m.layers[i], patch);
      // shape.subpaths is the v10 form — readers ≤9 reject loudly, so the
      // writer bumps the moment a patch carries it
      if ((m.layers[i].shape as { subpaths?: unknown } | undefined)?.subpaths && m.version < 10) m.version = 10;
      // per-stop gradient alpha is the v11 form — same reasoning
      const fx = (m.layers[i].effects ?? {}) as { gradientOverlay?: { stops?: Array<{ a?: number }> } };
      if (fx.gradientOverlay?.stops?.some((st) => st.a !== undefined && st.a < 1) && m.version < 11) m.version = 11;
      break;
    }
    case 'setLayerAnimation': {
      const i = findIndex(m, op.id);
      const layer = m.layers[i];
      if (layer.kind !== 'image' || layer.isGroup) {
        throw new Error(`setLayerAnimation: "${op.id}" must be a plain image layer`);
      }
      if (op.animation === null) {
        delete layer.animation; // imageFile keeps the last still frame
        break;
      }
      const anim = op.animation;
      if (!Array.isArray(anim.frames) || anim.frames.length < 1 || anim.frames.length > LIMITS.animMaxFrames) {
        throw new Error(`setLayerAnimation: frames must hold 1..${LIMITS.animMaxFrames} entries`);
      }
      anim.frames.forEach((f, fi) => {
        if (typeof f.file !== 'string' || !f.file.startsWith('images/') || /[\\/]/.test(f.file.slice(7)) || f.file.includes('..') || !f.file.endsWith('.png')) {
          throw new Error(`setLayerAnimation: frames[${fi}].file must be an images/*.png project path (got ${String(f.file)})`);
        }
        if (!Number.isInteger(f.delayMs) || f.delayMs < ANIM_DELAY_MS.min || f.delayMs > ANIM_DELAY_MS.max) {
          throw new Error(`setLayerAnimation: frames[${fi}].delayMs must be an integer in [${ANIM_DELAY_MS.min}, ${ANIM_DELAY_MS.max}]`);
        }
      });
      if (!Number.isInteger(anim.loopCount) || anim.loopCount < 0 || anim.loopCount > 65535) {
        throw new Error('setLayerAnimation: loopCount must be an integer in [0, 65535]');
      }
      layer.animation = structuredClone(anim);
      layer.imageFile = anim.frames[0].file; // the still-frame mirror every plain render shows
      bumpAnim(m);
      break;
    }
    case 'setTimeline': {
      // v12 (Genesis 时间维): the document timeline — keyframe layers pose
      // per frame, v7 frame-swap layers ride along, GIF/APNG export renders
      // frameCount frames at t = k/(frameCount−1)
      if (op.timeline === null) {
        delete m.timeline;
        break;
      }
      const tl = op.timeline;
      if (!Number.isInteger(tl.fps) || tl.fps < 1 || tl.fps > 120) {
        throw new Error('setTimeline: fps must be an integer in [1, 120]');
      }
      if (!Number.isInteger(tl.frameCount) || tl.frameCount < 1 || tl.frameCount > LIMITS.animMaxFrames) {
        throw new Error(`setTimeline: frameCount must be an integer in [1, ${LIMITS.animMaxFrames}]`);
      }
      if (!Number.isInteger(tl.loopCount) || tl.loopCount < 0 || tl.loopCount > 65535) {
        throw new Error('setTimeline: loopCount must be an integer in [0, 65535]');
      }
      m.timeline = structuredClone(tl);
      if (m.version < 12) m.version = 12;
      break;
    }
    case 'setKeyframes': {
      const i = findIndex(m, op.id);
      const layer = m.layers[i];
      if (layer.kind !== 'image' || layer.isGroup) {
        throw new Error(`setKeyframes: "${op.id}" must be a plain image layer`);
      }
      if (op.keyframes === null) {
        delete layer.keyframes;
        break;
      }
      if (!m.timeline) {
        throw new Error('setKeyframes: the document has no timeline — setTimeline first');
      }
      const kfs = op.keyframes;
      if (!Array.isArray(kfs) || kfs.length < 1 || kfs.length > LIMITS.animMaxFrames) {
        throw new Error(`setKeyframes: keyframes must hold 1..${LIMITS.animMaxFrames} entries`);
      }
      kfs.forEach((k, ki) => {
        if (typeof k.t !== 'number' || !Number.isFinite(k.t) || k.t < 0 || k.t > 1) {
          throw new Error(`setKeyframes: keyframes[${ki}].t must be a number in 0..1`);
        }
        if (ki > 0 && k.t <= kfs[ki - 1].t) {
          throw new Error(`setKeyframes: keyframes[${ki}].t must be strictly ascending`);
        }
        for (const p of ['x', 'y', 'width', 'height', 'rotation'] as const) {
          if (k[p] !== undefined && (typeof k[p] !== 'number' || !Number.isFinite(k[p]))) {
            throw new Error(`setKeyframes: keyframes[${ki}].${p} must be a finite number`);
          }
        }
        if ((k.width !== undefined && k.width < 1) || (k.height !== undefined && k.height < 1)) {
          throw new Error(`setKeyframes: keyframes[${ki}].width/height must be ≥ 1`);
        }
        if (k.opacity !== undefined && (typeof k.opacity !== 'number' || k.opacity < 0 || k.opacity > 1)) {
          throw new Error(`setKeyframes: keyframes[${ki}].opacity must be 0..1`);
        }
        if (k.easing !== undefined && !(k.easing in EASINGS)) {
          throw new Error(`setKeyframes: keyframes[${ki}].easing must be one of ${Object.keys(EASINGS).join('/')}`);
        }
        if (k.along !== undefined && (typeof k.along !== 'string' || !m.paths?.some((p) => p.id === k.along))) {
          throw new Error(`setKeyframes: keyframes[${ki}].along must reference a saved doc path (addPath first)`);
        }
      });
      const alongs = new Set(kfs.map((k) => k.along).filter((a) => a !== undefined));
      if (alongs.size > 1) {
        throw new Error('setKeyframes: every along on a layer must name the same doc path');
      }
      layer.keyframes = structuredClone(kfs);
      if (m.version < 12) m.version = 12;
      break;
    }
    case 'setStrokes': {
      // v13 strokes-as-data: full-block replace of a paint layer's stroke
      // list (the TS engine stores and validates; rendering is native-only).
      const id = op.id;
      const li = findIndex(m, id);
      const layer = m.layers[li];
      if (layer.kind !== 'image') throw new Error('setStrokes: needs an image layer');
      if (!op.strokes || op.strokes === null) {
        delete layer.strokes;
        break;
      }
      if (!Array.isArray(op.strokes)) throw new Error('setStrokes: strokes must be an array or null');
      if (op.strokes.length > 10_000) throw new Error('setStrokes: at most 10_000 strokes per layer');
      op.strokes.forEach((st: { brush?: unknown; points?: unknown; seed?: unknown }, si: number) => {
        if (!st || typeof st.brush !== 'object' || st.brush === null) throw new Error(`setStrokes: strokes[${si}].brush required`);
        if (!Array.isArray(st.points) || st.points.length === 0) throw new Error(`setStrokes: strokes[${si}].points must be a non-empty array`);
        if (st.seed !== undefined && typeof st.seed !== 'number') throw new Error(`setStrokes: strokes[${si}].seed must be a number`);
        const context = contextProblem(st as Record<string, unknown>, `setStrokes: strokes[${si}]`);
        if (context) throw new Error(context);
      });
      layer.strokes = stampRecords(op.strokes as Array<Record<string, unknown>>);
      if (m.version < 13) m.version = 13;
      // …27 for context (lockAlpha/selection), 28 for mask records (target: "mask")
      const carries = versionToCarry(m.version, ...(op.strokes as unknown[]));
      if (carries) m.version = carries;
      // P1.4 / 3.16: materialize the layer's pixels and mask each from its own records
      if (layer.strokes.length > 0) {
        const hasPixels = layer.strokes.some((r) => !isMaskRecord(r));
        const hasMask = layer.strokes.some((r) => isMaskRecord(r));
        const { loadImage } = await import('@napi-rs/canvas');
        if (hasPixels) {
          if (!layer.imageFile) {
            const rel = `images/${id}.png`;
            writeBlankPng(root, rel, m.canvas.width, m.canvas.height);
            layer.imageFile = rel;
          }
          const img = await loadImage(resolve(root, layer.imageFile));
          const cv = createCanvas(img.width, img.height);
          cv.getContext('2d').clearRect(0, 0, img.width, img.height);
          writeProjectFile(root, layer.imageFile, cv.toBuffer('image/png'));
        }
        if (hasMask) {
          if (!layer.mask) {
            const rel = `images/${id}.mask.png`;
            synthesizePng(root, resolve(root, rel), { width: m.canvas.width, height: m.canvas.height, background: '#ffffff', shapes: [] });
            layer.mask = { file: rel, enabled: true, linked: true };
            if (layer.isGroup === true && m.version < 3) m.version = 3;
          } else {
            const mimg = await loadImage(resolve(root, layer.mask.file));
            const cv = createCanvas(mimg.width, mimg.height);
            const cx = cv.getContext('2d');
            cx.fillStyle = '#ffffff';
            cx.fillRect(0, 0, mimg.width, mimg.height);
            writeProjectFile(root, layer.mask.file, cv.toBuffer('image/png'));
          }
        }
        await replayStrokes(root, layer, layer.strokes, 0);
        console.error(`setStrokes ${id}: ${layer.strokes.length} strokes replayed`);
      }
      break;
    }
    case 'addStrokes': {
      // 笔画库追加 (T22): the append-only half of the stroke library. Same
      // record validation as setStrokes; the combined list caps at 10 000.
      const id = op.id;
      const li = findIndex(m, id);
      const layer = m.layers[li];
      if (layer.kind !== 'image') throw new Error('addStrokes: needs an image layer');
      if (!Array.isArray(op.strokes) || op.strokes.length === 0) throw new Error('addStrokes: strokes must be a non-empty array');
      const existing = (layer.strokes ?? []) as Array<Record<string, unknown>>;
      if (existing.length + op.strokes.length > 10_000) throw new Error('addStrokes: at most 10_000 strokes per layer');
      op.strokes.forEach((st: { brush?: unknown; points?: unknown; seed?: unknown }, si: number) => {
        if (!st || typeof st.brush !== 'object' || st.brush === null) throw new Error(`addStrokes: strokes[${si}].brush required`);
        if (!Array.isArray(st.points) || st.points.length === 0) throw new Error(`addStrokes: strokes[${si}].points must be a non-empty array`);
        if (st.seed !== undefined && typeof st.seed !== 'number') throw new Error(`addStrokes: strokes[${si}].seed must be a number`);
        const context = contextProblem(st as Record<string, unknown>, `addStrokes: strokes[${si}]`);
        if (context) throw new Error(context);
      });
      const appended = stampRecords(op.strokes as Array<Record<string, unknown>>);
      layer.strokes = [...existing, ...appended];
      if (m.version < 13) m.version = 13;
      // …27 for context, 28 for mask records, the appended ones too
      const carries = versionToCarry(m.version, ...(op.strokes as unknown[]));
      if (carries) m.version = carries;
      // P1.4 / 3.16: incremental materialization — only the appended tail replays, per target
      if (appended.some((r) => !isMaskRecord(r)) && !layer.imageFile) {
        const rel = `images/${id}.png`;
        writeBlankPng(root, rel, m.canvas.width, m.canvas.height);
        layer.imageFile = rel;
      }
      if (appended.some((r) => isMaskRecord(r)) && !layer.mask) {
        const rel = `images/${id}.mask.png`;
        synthesizePng(root, resolve(root, rel), { width: m.canvas.width, height: m.canvas.height, background: '#ffffff', shapes: [] });
        layer.mask = { file: rel, enabled: true, linked: true };
        if (layer.isGroup === true && m.version < 3) m.version = 3;
      }
      await replayStrokes(root, layer, layer.strokes, existing.length);
      console.error(`addStrokes ${id}: +${op.strokes.length} strokes replayed`);
      break;
    }
    case 'exportStrokes': {
      // v13: write a paint layer's stroke list to a JSON file (replay /
      // archive / the agent's stroke library half). Node-only by nature.
      const id = op.id;
      const li = findIndex(m, id);
      const layer = m.layers[li];
      if (!layer.strokes || !Array.isArray(layer.strokes)) throw new Error('exportStrokes: the layer carries no strokes');
      if (typeof op.out !== 'string' || !op.out.endsWith('.json')) throw new Error('exportStrokes: out must be a .json path');
      throw new Error('exportStrokes: the frozen TS engine does not write files — run it via the native CLI/MCP');
    }
    case 'replayRevision': {
      // Replay the paint-engine stroke records from a submitted owner revision
      // directly onto a target layer (defaults to rev.layer; append=true by default).
      const rev = (m.revisions ?? []).find((r) => r.id === op.revision);
      if (!rev) throw new Error(`replayRevision: no revision "${op.revision}"`);
      const id = op.id ?? rev.layer;
      const li = findIndex(m, id);
      const layer = m.layers[li];
      if (layer.kind !== 'image') throw new Error('replayRevision: needs an image layer');
      const engineRecs = (rev.strokes ?? []).filter(
        (r) => r && typeof r === 'object' && !('kind' in r),
      ) as unknown as Array<Record<string, unknown>>;
      if (engineRecs.length === 0) {
        throw new Error(`replayRevision: revision "${op.revision}" has no replayable paint-engine strokes (${(rev.strokes ?? []).length} total)`);
      }
      const append = op.append !== false;
      const existing = append ? ((layer.strokes ?? []) as Array<Record<string, unknown>>) : [];
      if (existing.length + engineRecs.length > 10_000) throw new Error('replayRevision: at most 10_000 strokes per layer');
      engineRecs.forEach((st, si) => {
        if (!st || typeof st.brush !== 'object' || st.brush === null) throw new Error(`replayRevision: strokes[${si}].brush required`);
        if (!Array.isArray(st.points) || st.points.length === 0) throw new Error(`replayRevision: strokes[${si}].points must be a non-empty array`);
        const context = contextProblem(st, `replayRevision: strokes[${si}]`);
        if (context) throw new Error(context);
      });
      const stamped = stampRecords(engineRecs.map((r) => structuredClone(r)));
      layer.strokes = append ? [...existing, ...stamped] : stamped;
      if (m.version < 13) m.version = 13;
      const carries = versionToCarry(m.version, ...engineRecs);
      if (carries) m.version = carries;
      const hasPixels = stamped.some((r) => !isMaskRecord(r));
      const hasMask = stamped.some((r) => isMaskRecord(r));
      const { loadImage } = await import('@napi-rs/canvas');
      if (hasPixels) {
        if (!layer.imageFile) {
          const rel = `images/${id}.png`;
          writeBlankPng(root, rel, m.canvas.width, m.canvas.height);
          layer.imageFile = rel;
        } else if (!append) {
          const img = await loadImage(resolve(root, layer.imageFile));
          const cv = createCanvas(img.width, img.height);
          cv.getContext('2d').clearRect(0, 0, img.width, img.height);
          writeProjectFile(root, layer.imageFile, cv.toBuffer('image/png'));
        }
      }
      if (hasMask) {
        if (!layer.mask) {
          const rel = `images/${id}.mask.png`;
          synthesizePng(root, resolve(root, rel), { width: m.canvas.width, height: m.canvas.height, background: '#ffffff', shapes: [] });
          layer.mask = { file: rel, enabled: true, linked: true };
          if (layer.isGroup === true && m.version < 3) m.version = 3;
        } else if (!append) {
          const mimg = await loadImage(resolve(root, layer.mask.file));
          const cv = createCanvas(mimg.width, mimg.height);
          const cx = cv.getContext('2d');
          cx.fillStyle = '#ffffff';
          cx.fillRect(0, 0, mimg.width, mimg.height);
          writeProjectFile(root, layer.mask.file, cv.toBuffer('image/png'));
        }
      }
      await replayStrokes(root, layer, layer.strokes, existing.length);
      console.error(`replayRevision ${op.revision} -> ${id}: ${stamped.length} strokes (${append ? 'append' : 'replace'})`);
      break;
    }
    case 'setSwatches': {
      // v12 (Genesis): the color system as data — paletteApply stamps these
      // onto shape fills / strokes / text colors
      if (op.swatches === null) {
        delete m.swatches;
        break;
      }
      const sw = op.swatches;
      if (!Array.isArray(sw) || sw.length > 256) {
        throw new Error('setSwatches: swatches must be an array of at most 256 entries');
      }
      const names = new Set<string>();
      sw.forEach((s, si) => {
        if (typeof s.name !== 'string' || s.name.length < 1 || s.name.length > 80) {
          throw new Error(`setSwatches: swatches[${si}].name must be 1..80 chars`);
        }
        if (names.has(s.name)) throw new Error(`setSwatches: duplicate swatch name "${s.name}"`);
        names.add(s.name);
        if (!Array.isArray(s.colors) || s.colors.length < 1 || s.colors.length > 64) {
          throw new Error(`setSwatches: swatches[${si}].colors must hold 1..64 entries`);
        }
        s.colors.forEach((c: unknown, ci: number) => {
          if (typeof c !== 'string' || !/^#[0-9a-fA-F]{3}([0-9a-fA-F]{3})?$/.test(c)) {
            throw new Error(`setSwatches: swatches[${si}].colors[${ci}] must be #rgb or #rrggbb (got ${String(c)})`);
          }
        });
      });
      m.swatches = structuredClone(sw);
      if (m.version < 12) m.version = 12;
      break;
    }
    case 'setPerspective': {
      // 透视助手 (T13): full-block replace, like the guides — an aid that
      // never affects rendering, so additive on any version
      if (op.perspective === null) {
        delete m.perspective;
        break;
      }
      const p = op.perspective as PerspectiveAssist;
      const need = p.mode === 'one' ? 1 : p.mode === 'two' ? 2 : 3;
      if (!Number.isFinite(p.horizon)) throw new Error('setPerspective: horizon must be a finite number');
      if (!Array.isArray(p.vanishingPoints) || p.vanishingPoints.length !== need) {
        throw new Error(`setPerspective: mode "${p.mode}" needs exactly ${need} vanishing point(s)`);
      }
      p.vanishingPoints.forEach((vp, vi) => {
        if (!Number.isFinite(vp.x) || !Number.isFinite(vp.y) || Math.abs(vp.x) > 1e6 || Math.abs(vp.y) > 1e6) {
          throw new Error(`setPerspective: vanishingPoints[${vi}] must be finite within ±1e6`);
        }
      });
      m.perspective = { mode: p.mode, horizon: p.horizon, vanishingPoints: p.vanishingPoints.map((vp) => ({ x: vp.x, y: vp.y })) };
      break;
    }
    case 'paletteApply': {
      const hexToRgb = (hex: string): [number, number, number] => {
        const h = hex.replace('#', '');
        const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h;
        return [parseInt(full.slice(0, 2), 16), parseInt(full.slice(2, 4), 16), parseInt(full.slice(4, 6), 16)];
      };
      const swatch = (m.swatches ?? []).find((s) => s.name === op.swatch);
      if (!swatch) throw new Error(`paletteApply: no swatch named "${op.swatch}" (setSwatches first)`);
      if (!Number.isInteger(op.index) || op.index < 0 || op.index >= swatch.colors.length) {
        throw new Error(`paletteApply: index must be an integer in [0, ${swatch.colors.length - 1}]`);
      }
      const layer = m.layers[findIndex(m, op.id)];
      const rgb = hexToRgb(swatch.colors[op.index]);
      if (op.target === 'text') {
        if (!layer.text) throw new Error(`paletteApply: "${op.id}" has no text spec`);
        layer.text = { ...layer.text, color: rgb };
      } else if (op.target === 'stroke') {
        if (!layer.shape?.stroke) throw new Error(`paletteApply: "${op.id}" has no shape stroke`);
        layer.shape.stroke = { ...layer.shape.stroke, color: rgb };
      } else {
        if (!layer.shape) throw new Error(`paletteApply: "${op.id}" has no shape spec`);
        layer.shape = { ...layer.shape, color: rgb };
      }
      if (m.version < 12) m.version = 12;
      break;
    }
    case 'alignLayers': {
      // the layout affordance (Genesis gap 4): move transform frames to
      // canvas or group-union edges/centers — pure geometry, mirrored
      // exactly in Rust (integer landing on x/y)
      if (!Array.isArray(op.ids) || op.ids.length < 1) throw new Error('alignLayers: ids must be a non-empty array');
      const edge = op.edge;
      const horizontal = edge === 'left' || edge === 'hcenter' || edge === 'right';
      const boundsOf = (layer: Layer): { x0: number; y0: number; w: number; h: number } => {
        if (layer.kind !== 'image' || !layer.imageFile) {
          throw new Error(`alignLayers: "${layer.id}" must be an image layer with pixels`);
        }
        const nat = pngInfo(new Uint8Array(readFileSync(resolve(root, layer.imageFile))));
        if (!nat) throw new Error(`alignLayers: "${layer.id}" has an unreadable PNG`);
        const t = layer.transform;
        return {
          x0: t?.x ?? 0,
          y0: t?.y ?? 0,
          w: t?.width ?? nat.width,
          h: t?.height ?? nat.height,
        };
      };
      const targets = op.ids.map((id) => {
        const layer = m.layers[findIndex(m, id)];
        return { layer, ...boundsOf(layer) };
      });
      const rnd = (v: number): number => Math.round(v);
      for (const { layer, w, h } of targets) {
        layer.transform = { ...(layer.transform ?? {}) };
        if (horizontal) {
          const cw = m.canvas.width;
          const nx = op.to === 'canvas'
            ? (edge === 'left' ? 0 : edge === 'right' ? cw - w : (cw - w) / 2)
            : (() => {
              const minX = Math.min(...targets.map((t) => t.x0));
              const maxX = Math.max(...targets.map((t) => t.x0 + t.w));
              return edge === 'left' ? minX : edge === 'right' ? maxX - w : minX + (maxX - minX - w) / 2;
            })();
          layer.transform.x = rnd(nx);
        } else {
          const chh = m.canvas.height;
          const ny = op.to === 'canvas'
            ? (edge === 'top' ? 0 : edge === 'bottom' ? chh - h : (chh - h) / 2)
            : (() => {
              const minY = Math.min(...targets.map((t) => t.y0));
              const maxY = Math.max(...targets.map((t) => t.y0 + t.h));
              return edge === 'top' ? minY : edge === 'bottom' ? maxY - h : minY + (maxY - minY - h) / 2;
            })();
          layer.transform.y = rnd(ny);
        }
      }
      break;
    }
    case 'distributeLayers': {
      if (!Array.isArray(op.ids) || op.ids.length < 3) throw new Error('distributeLayers: needs at least 3 ids (first/last hold still)');
      const axis = op.axis;
      const entries = op.ids.map((id) => {
        const layer = m.layers[findIndex(m, id)];
        if (layer.kind !== 'image' || !layer.imageFile) {
          throw new Error(`distributeLayers: "${id}" must be an image layer with pixels`);
        }
        const nat = pngInfo(new Uint8Array(readFileSync(resolve(root, layer.imageFile))));
        if (!nat) throw new Error(`distributeLayers: "${id}" has an unreadable PNG`);
        const t = layer.transform;
        const x0 = t?.x ?? 0;
        const y0 = t?.y ?? 0;
        const w = t?.width ?? nat.width;
        const h = t?.height ?? nat.height;
        return { layer, id, x0, y0, w, h, c: axis === 'x' ? x0 + w / 2 : y0 + h / 2 };
      });
      entries.sort((a, b) => a.c - b.c || (a.id < b.id ? -1 : 1));
      const c0 = entries[0].c;
      const cn = entries[entries.length - 1].c;
      const n = entries.length;
      for (let r = 1; r < n - 1; r++) {
        const e = entries[r];
        const center = c0 + (cn - c0) * (r / (n - 1));
        e.layer.transform = { ...(e.layer.transform ?? {}) };
        if (axis === 'x') e.layer.transform.x = Math.round(center - e.w / 2);
        else e.layer.transform.y = Math.round(center - e.h / 2);
      }
      break;
    }
    // ---- review marks (the iteration list's 3.7) -------------------------
    case 'addMark': {
      const { rect, text, layerId } = op.mark;
      if (!Array.isArray(rect) || rect.length !== 4 || !rect.every((n) => Number.isFinite(n)) || rect[2] < 0 || rect[3] < 0) {
        throw new Error('addMark: mark.rect must be [x, y, w, h] in document px');
      }
      if (typeof text !== 'string' || text.trim().length === 0) throw new Error('addMark: mark.text is the sentence — it cannot be empty');
      if (text.length > 2000) throw new Error('addMark: mark.text is at most 2000 chars');
      if (layerId !== undefined && !m.layers.some((l) => l.id === layerId)) throw new Error(`addMark: no layer with id "${layerId}"`);
      const marks = m.marks ?? [];
      let id: string;
      do id = `m-${randomUUID().slice(0, 8)}`; while (marks.some((k) => k.id === id));
      m.marks = [...marks, { id, rect: [rect[0], rect[1], rect[2], rect[3]], text: text.trim(), by: 'agent', at: Date.now(), ...(layerId !== undefined ? { layerId } : {}) }];
      console.error(`addMark ${id}: "${text.trim().slice(0, 40)}"`);
      break;
    }
    case 'resolveMark': {
      const mark = (m.marks ?? []).find((k) => k.id === op.id);
      if (!mark) throw new Error(`resolveMark: no mark with id "${op.id}"`);
      if (mark.resolved) throw new Error(`resolveMark: mark "${op.id}" is already resolved`);
      mark.resolved = { by: 'agent', at: Date.now(), ...(op.note ? { note: op.note } : {}) };
      console.error(`resolveMark ${op.id}`);
      break;
    }
    case 'removeMark': {
      const at = (m.marks ?? []).findIndex((k) => k.id === op.id);
      if (at < 0) throw new Error(`removeMark: no mark with id "${op.id}"`);
      if (m.marks![at].by !== 'agent') {
        throw new Error(`removeMark: mark "${op.id}" is the owner's note — answer it (resolveMark { id: "${op.id}", note }) with what was done; only the agent's own mark is removed`);
      }
      m.marks!.splice(at, 1);
      console.error(`removeMark ${op.id}`);
      break;
    }
    case 'toneBands': {
      // 色调分带 (the iteration list's 3.8). The portrait's fifteen
      // hand-built colour layers are this measurement done by hand.
      const src = m.layers[findIndex(m, op.source)];
      if (src.kind !== 'image' || !src.imageFile) throw new Error(`toneBands: source "${op.source}" must be an image layer`);
      if (m.layers.some((l) => l.id === op.id)) throw new Error(`toneBands: duplicate id "${op.id}"`);
      const given = op.levels;
      const count = op.bands ?? given?.length ?? 5;
      if (!Array.isArray(given) && (!Number.isInteger(count) || count < 2 || count > 12)) {
        throw new Error('toneBands: bands must be an integer 2..12');
      }
      const blur = op.blur ?? 4;
      if (!Number.isFinite(blur) || blur < 0 || blur > 400) throw new Error('toneBands: blur must be 0..400 px');
      const W = m.canvas.width;
      const H = m.canvas.height;
      const project = { root, manifest: m };
      // the source alone at document size (a hidden photo included), and the
      // region read through the render views
      const { renderSubset, renderViewCanvas } = await import('./render-view.js');
      const shot = await renderSubset(project, [src.id]);
      if (shot.canvas.width !== W || shot.canvas.height !== H) throw new Error('toneBands: the source did not render at document size');
      const d = shot.canvas.getContext('2d').getImageData(0, 0, W, H).data;
      let weight: Float32Array | null = null;
      if (op.mask) {
        const ml = m.layers[findIndex(m, op.mask.layer)];
        const view = await renderViewCanvas(project, { layers: [ml.id], channel: op.mask.channel ?? 'mask' });
        const md = view.canvas.getContext('2d').getImageData(0, 0, W, H).data;
        weight = new Float32Array(W * H);
        for (let p = 0; p < weight.length; p++) weight[p] = md[p * 4] / 255;
      }
      const field = lumaField(d, W, H, blur);
      const levels = Array.isArray(given) ? [...given] : autoLevels(field, weight, count);
      // one stop is a region of a single tone: the base layer alone carries it
      if (levels.length < 1 || levels.length > 12 || !levels.every((v) => Number.isFinite(v) && v >= 0 && v <= 255) || levels.some((v, k) => k > 0 && v <= levels[k - 1])) {
        throw new Error('toneBands: levels must be 1..12 ascending stops in 0..255');
      }
      // stops that measured the previous stop's colour carry no plate of their own
      const stops = pruneStops(toneCurve(d, field, weight, levels));
      const writePlane = (rel: string, plane: ArrayLike<number>): string => {
        const cv = createCanvas(W, H);
        const cx = cv.getContext('2d');
        const id = cx.createImageData(W, H);
        id.data.set(grayPlane(plane, W, H));
        cx.putImageData(id, 0, 0);
        mkdirSync(dirname(resolve(root, rel)), { recursive: true });
        writeProjectFile(root, rel, cv.toBuffer('image/png'));
        return rel;
      };
      const title = op.name ?? src.name ?? src.id;
      const curve = stops.map((s) => ({ level: s.level, color: s.color.map((v) => Math.round(v)) }));
      // what a re-run needs (the iteration list's 3.10): the op's own
      // arguments, and what it measured kept for the record
      const recipe = (part: string): Layer['recipe'] => ({
        op: 'toneBands', part, by: 'agent', at: Date.now(),
        params: {
          source: src.id, levels: stops.map((s) => s.level), blur,
          ...(Array.isArray(given) ? {} : { bands: count }), clip: op.clip !== false,
          ...(op.name ? { name: op.name } : {}), ...(op.above != null ? { above: op.above } : {}),
          ...(op.mask ? { mask: op.mask } : {}), curve,
        },
      });
      const made: Layer[] = [];
      const solid = (id: string, name: string, color: number[], mask: string, clipTo?: string, part?: string): Layer => ({
        id, name, kind: 'solid', solid: { color: [color[0], color[1], color[2]] },
        mask: { file: mask, enabled: true, linked: true },
        ...(clipTo ? { clipTo } : {}),
        recipe: recipe(part ?? id),
      });
      // the new layers' ids and mask files must be free: a file overwritten
      // before the batch validates would not come back with a rejected batch
      const taken = [op.id, ...stops.slice(1).map((_, k) => `${op.id}-t${k + 1}`)]
        .find((id) => m.layers.some((l) => l.id === id || l.mask?.file === `images/${id}.mask.png`));
      if (taken !== undefined) throw new Error(`toneBands: "${taken}" (or its mask file) already belongs to a layer`);
      // the base: the darkest stop's colour over the whole region
      const region = new Float32Array(W * H).fill(1);
      if (weight) region.set(weight);
      made.push(solid(op.id, `${title}·底色`, curve[0].color, writePlane(`images/${op.id}.mask.png`, region), undefined, 'base'));
      for (let k = 1; k < stops.length; k++) {
        const rel = `images/${op.id}-t${k}.mask.png`;
        made.push(solid(`${op.id}-t${k}`, `${title}·色阶${Math.round(stops[k].level)}`, curve[k].color, writePlane(rel, rampMask(field, stops[k - 1].level, stops[k].level)), op.clip === false ? undefined : op.id, `tone ${k}`));
      }
      const at = op.above != null ? findIndex(m, op.above) + 1 : findIndex(m, op.source) + 1;
      m.layers.splice(at, 0, ...made);
      if (m.version < 25) m.version = 25;
      console.error(`toneBands ${op.id}: ${stops.length} stops ${curve.map((c) => Math.round(c.level)).join('/')} → ${curve.map((c) => c.color.join(',')).join(' | ')}`);
      break;
    }
    case 'fieldStrokes': {
      // 顺着方向场铺笔触 (the iteration list's 3.9). The portrait's stroke
      // round painted its strands on a raw canvas; this is that measurement
      // as an op — the flow on a picture's own pixels, planned as strokes.
      const src = m.layers[findIndex(m, op.source)];
      if (src.kind !== 'image' || !src.imageFile) throw new Error(`fieldStrokes: source "${op.source}" must be an image layer`);
      if (m.layers.some((l) => l.id === op.id)) throw new Error(`fieldStrokes: duplicate id "${op.id}"`);
      const rel = `images/${op.id}.png`;
      if (m.layers.some((l) => l.imageFile === rel)) throw new Error(`fieldStrokes: "${rel}" already belongs to a layer`);
      const W = m.canvas.width;
      const H = m.canvas.height;
      const project = { root, manifest: m };
      const { renderSubset, renderViewCanvas } = await import('./render-view.js');
      const pixels = async (id: string): Promise<Uint8ClampedArray> => {
        const shot = await renderSubset(project, [id]);
        if (shot.canvas.width !== W || shot.canvas.height !== H) throw new Error(`fieldStrokes: layer "${id}" did not render at document size`);
        return shot.canvas.getContext('2d').getImageData(0, 0, W, H).data;
      };
      const source = await pixels(src.id);
      let region: Float32Array | null = null;
      if (op.mask) {
        findIndex(m, op.mask.layer); // a missing layer is a named error, not an empty region
        const view = await renderViewCanvas(project, { layers: [op.mask.layer], channel: op.mask.channel ?? 'mask' });
        const md = view.canvas.getContext('2d').getImageData(0, 0, W, H).data;
        region = new Float32Array(W * H);
        for (let p = 0; p < region.length; p++) region[p] = md[p * 4] / 255;
      }
      const { runFieldStrokes, fieldStrokeRecords, rasterizeFieldStrokes } = await import('./paint/field-strokes.js');
      const asked = op.palette ?? {};
      checkFieldStrokePalette(asked);
      const { plan, params } = runFieldStrokes({
        source, region, w: W, h: H,
        palette: op.palette && {
          ...(asked.curve !== undefined ? { stops: recordedCurve(m.layers, asked.curve) } : {}),
          from: asked.from ? await pixels(asked.from) : undefined, bands: asked.bands, levels: asked.levels, colors: asked.colors, blur: asked.blur,
        },
        params: {
          radius: op.radius, spacing: op.spacing, length: op.length, width: op.width, opacity: op.opacity, hardness: op.hardness,
          step: op.step, minCoherence: op.minCoherence, erode: op.erode, taper: op.taper, jitter: op.jitter, shift: op.shift, seed: op.seed, toneBelow: op.toneBelow,
        },
      });
      if (plan.strokes.length === 0) {
        throw new Error(`fieldStrokes: no stroke was planned — ${plan.seeds} seed${plan.seeds === 1 ? '' : 's'} fell inside the region and none found a direction to follow (lower minCoherence, or a larger radius)`);
      }
      // `bake: 'native'` rasterizes through the paint engine itself: the
      // plan's own records replayed in one pass, so a bake and the records of
      // one plan are the same pixels. `true` / `'ts'` is the shared TS brush
      // engine — faster, another rasterizer — and stays because the recipes
      // recorded before it re-run through it, byte for byte.
      const bake = op.bake === true || op.bake === 'ts' ? 'ts' : op.bake === 'native' ? 'native' : null;
      if (bake === null && plan.strokes.length > 10_000) {
        throw new Error(`fieldStrokes: ${plan.strokes.length} strokes exceed the 10,000 cap of strokes-as-data — pass bake: 'native' to have the paint engine rasterize the plan in one pass and keep the recipe (bake: true rasterizes through the shared TS brush engine instead)`);
      }
      // the layer's record — its recipe, when it is baked — is the plan module's
      // (fieldStrokeLayer): the editor's 手绘肖像 lays the same one
      const plain: Layer = { id: op.id, name: op.name ?? `${src.name ?? src.id}·笔触`, kind: 'image', imageFile: rel, madeBy: 'agent' };
      const layer: Layer = bake ? fieldStrokeLayer(op, src, rel, { plan, params }, asked, params.seed, 'agent') : plain;
      mkdirSync(dirname(resolve(root, rel)), { recursive: true });
      if (bake === 'ts') {
        const cv = createCanvas(W, H);
        const ctx = cv.getContext('2d');
        const image = ctx.createImageData(W, H);
        image.data.set(rasterizeFieldStrokes(plan, W, H));
        ctx.putImageData(image, 0, 0);
        writeProjectFile(root, rel, cv.toBuffer('image/png'));
      }
      if (!bake) {
        layer.strokes = stampRecords(fieldStrokeRecords(plan));
        if (m.version < 13) m.version = 13;
      }
      const at = op.above != null ? findIndex(m, op.above) + 1 : findIndex(m, op.source) + 1;
      m.layers.splice(at, 0, layer);
      // the TS bake wrote its pixels above; the engine's two ways start from
      // a blank layer and paint the same records into it
      if (bake !== 'ts') {
        writeBlankPng(root, rel, W, H);
        try {
          await replayStrokes(root, layer, (layer.strokes ?? fieldStrokeRecords(plan)) as Array<Record<string, unknown>>, 0);
        } catch (e) {
          if (bake !== 'native') throw e;
          throw new Error(`fieldStrokes: bake 'native' needs the native paint engine — build it once with \`cd engine-rs && cargo build --release\`, or pass bake: 'ts' to rasterize through the shared TS brush engine instead (${e instanceof Error ? e.message : String(e)})`);
        }
      }
      console.error(`fieldStrokes ${op.id}: ${plan.strokes.length} strokes ${bake ? `baked (${bake})` : 'as records'} from ${plan.seeds} seeds, ${plan.stops.length} palette stops ${plan.stops.map((s) => s.color.join(',')).join(' | ')}`);
      break;
    }
    case 'portraitDetail': {
      // the eyes' detail — strokes designed on what the photo measures (src/ops-portrait.ts).
      // Laid as a strokes-as-data layer: baked through the shared brush, or its records
      // kept on the layer for the paint engine to replay (as `fieldStrokes` is)
      const { planPortraitDetail } = await import('./ops-portrait.js');
      const { fieldStrokeRecords, rasterizeFieldStrokes } = await import('./paint/field-strokes.js');
      const { layer, plan, notes, bake } = await planPortraitDetail(m, root, op);
      const rel = layer.imageFile!;
      const W = m.canvas.width, H = m.canvas.height;
      mkdirSync(dirname(resolve(root, rel)), { recursive: true });
      if (bake === 'ts') {
        const cv = createCanvas(W, H);
        const ctx = cv.getContext('2d');
        const image = ctx.createImageData(W, H);
        image.data.set(rasterizeFieldStrokes(plan, W, H));
        ctx.putImageData(image, 0, 0);
        writeProjectFile(root, rel, cv.toBuffer('image/png'));
      } else {
        layer.strokes = stampRecords(fieldStrokeRecords(plan));
        if (m.version < 13) m.version = 13;
      }
      m.layers.splice(op.above != null ? findIndex(m, op.above) + 1 : m.layers.length, 0, layer);
      // the bake wrote its pixels above; the two ways that keep the records start from a blank
      // layer and paint the same records into it
      if (bake !== 'ts') {
        writeBlankPng(root, rel, W, H);
        try {
          await replayStrokes(root, layer, layer.strokes as Array<Record<string, unknown>>, 0);
        } catch (e) {
          if (bake !== 'native') throw e;
          throw new Error(`portraitDetail: bake 'native' needs the native paint engine — build it once with \`cd engine-rs && cargo build --release\`, or pass bake: 'ts' to rasterize through the shared TS brush engine instead (${e instanceof Error ? e.message : String(e)})`);
        }
      }
      console.error(`portraitDetail ${op.id}: ${plan.strokes.length} strokes ${bake ? `baked (${bake})` : 'as records'}`);
      for (const line of notes) console.error(`portraitDetail   ${line}`);
      break;
    }
    case 'portraitTone': case 'portraitGlaze': case 'portraitFeatures': case 'portraitInk': {
      // the painted portrait (the iteration list's §5) — src/ops-portrait.ts
      const { applyPortraitTone, applyPortraitGlaze, applyPortraitFeatures, applyPortraitInk } = await import('./ops-portrait.js');
      if (op.op === 'portraitTone') await applyPortraitTone(m, root, op);
      else if (op.op === 'portraitGlaze') await applyPortraitGlaze(m, root, op);
      else if (op.op === 'portraitFeatures') await applyPortraitFeatures(m, root, op);
      else await applyPortraitInk(m, root, op);
      break;
    }
    case 'removeLayer':
      // the layer, and with a folder everything under it; what was clipped to
      // a layer taken, or cut off by the gap it leaves, is released — and
      // nothing else is touched; the editor's delete runs this same function
      removeLayers(m.layers, [op.id]);
      break;
    case 'reorderLayer': {
      const was = heldClips(m.layers);
      const i = findIndex(m, op.id);
      const [layer] = m.layers.splice(i, 1);
      const at = op.above == null ? 0 : findIndex(m, op.above) + 1;
      m.layers.splice(at, 0, layer);
      // dropped inside a clipping stack it joins that stack; a clip the move
      // cut off from its base is released (src/clip-stack.ts)
      adoptClipping(m.layers, op.id);
      settleClipping(m.layers, was);
      break;
    }
    case 'setLayerStyle': {
      const layer = m.layers[findIndex(m, op.id)];
      if (layer.kind !== 'image') throw new Error('setLayerStyle: styles apply to pixel layers (effects do not render on adjustment layers)');
      const lib = parseAsl(new Uint8Array(readFileSync(resolve(op.file))));
      const style = typeof op.style === 'number'
        ? lib.styles[op.style]
        : lib.styles.find((x) => x.name === op.style || x.name.endsWith('=' + op.style) || (x.id && x.id === op.style));
      if (!style) throw new Error(`setLayerStyle: style ${JSON.stringify(op.style)} not found in ${op.file} (${lib.styles.length} styles)`);
      if (Object.keys(style.effects).length === 0) throw new Error(`setLayerStyle: style "${style.name}" mapped to no effects this engine can render`);
      let k = 0;
      const effects = resolveStyleEffects(style, lib.patterns, (pat) => {
        // pattern rows arrive mirrored (ag-psd reads channels in file order)
        // — flip at the asset, the measured rule from src/psd.ts
        const flipped = new Uint8ClampedArray(pat.data.length);
        for (let y = 0; y < pat.height; y++) {
          flipped.set(pat.data.subarray(y * pat.width * 4, (y + 1) * pat.width * 4), (pat.height - 1 - y) * pat.width * 4);
        }
        const rel = `images/${op.id}.style-pattern-${k++}.png`;
        const cv = createCanvas(pat.width, pat.height);
        const ctx = cv.getContext('2d');
        const id2 = ctx.createImageData(pat.width, pat.height);
        id2.data.set(flipped);
        ctx.putImageData(id2 as never, 0, 0);
        const abs = resolve(root, rel);
        mkdirSync(dirname(abs), { recursive: true });
        writeProjectPath(root, abs, cv.toBuffer('image/png'));
        return rel;
      });
      layer.effects = { ...effects };
      if (op.blend === 'apply' && style.blend) {
        if (style.blend.mode) layer.blendMode = style.blend.mode as never;
        if (style.blend.opacity !== undefined) layer.opacity = style.blend.opacity;
        if (style.blend.fillOpacity !== undefined) layer.fillOpacity = style.blend.fillOpacity;
      }
      break;
    }
    case 'exportStyles': {
      // the .asl round-trip's write half (D3 stage ③): layers' effects → a
      // Photoshop-loadable library. Mirrors setLayerStyle's file convention
      // (a plain filesystem path, not the project jail).
      const ids = op.layers ?? m.layers
        .filter((l) => l.kind === 'image' && l.effects && Object.keys(l.effects).length > 0)
        .map((l) => l.id);
      if (ids.length === 0) throw new Error('exportStyles: no layers carry effects (pass layers or set effects first)');
      const styles = ids.map((id) => {
        const layer = m.layers[findIndex(m, id)];
        if (layer.kind !== 'image' || !layer.effects || Object.keys(layer.effects).length === 0) {
          throw new Error(`exportStyles: layer ${id} carries no effects`);
        }
        return { name: layer.name ?? layer.id, id: layer.id, effects: layer.effects };
      });
      if (dry) break; // the library is written outside the project — a dry run writes nothing
      // patterns pre-load synchronously-ordered (writeAsl's loader is sync):
      // compo stores top-down 8-bit RGBA PNGs (the import flipped at the asset)
      const pixels = new Map<string, { name: string; data: Uint8Array; width: number; height: number }>();
      for (const s of styles) {
        const pf = (s.effects.patternOverlay as { patternFile?: string } | undefined)?.patternFile;
        if (!pf || pixels.has(pf)) continue;
        const abs = resolve(root, pf);
        const png = new Uint8Array(readFileSync(abs));
        if (pngInfo(png)?.bitDepth === 16) throw new Error(`exportStyles: pattern ${pf} is 16-bit — patterns export as 8-bit`);
        const { loadImage } = await import('@napi-rs/canvas');
        const img = await loadImage(Buffer.from(png));
        const cv = createCanvas(img.width, img.height);
        const ctx = cv.getContext('2d');
        ctx.drawImage(img, 0, 0);
        const d = ctx.getImageData(0, 0, img.width, img.height);
        pixels.set(pf, {
          name: basename(pf).replace(/\.png$/i, ''),
          data: new Uint8Array(d.data),
          width: img.width,
          height: img.height,
        });
      }
      const bytes = writeAsl(styles, (file) => {
        const p = pixels.get(file);
        if (!p) throw new Error(`exportStyles: pattern ${file} failed to load`);
        return p;
      });
      const out = resolve(op.file);
      mkdirSync(dirname(out), { recursive: true });
      writeFileSync(out, bytes);
      break;
    }
    case 'definePattern': {
      // PS Edit › Define Pattern: the layer's pixels within the rect (layer
      // px; default = the opaque bounding box) bake to a project PNG the
      // pattern stamp / pattern overlay reference by path
      const layer = m.layers[findIndex(m, op.id)];
      if (layer.kind !== 'image' || !layer.imageFile)
        throw new Error('definePattern: needs an image layer with pixels');
      if (pngInfo(new Uint8Array(readFileSync(resolve(root, layer.imageFile))))?.bitDepth === 16)
        throw new Error('definePattern: deep layers refused — patterns are 8-bit');
      const { loadImage } = await import('@napi-rs/canvas');
      const img = await loadImage(resolve(root, layer.imageFile));
      const W = img.width, H = img.height;
      const cv = createCanvas(W, H);
      const cx = cv.getContext('2d');
      cx.drawImage(img, 0, 0);
      const px = cx.getImageData(0, 0, W, H).data;
      let r = op.rect;
      if (!r) {
        let minX = W, minY = H, maxX = -1, maxY = -1;
        for (let y = 0; y < H; y++) {
          for (let x = 0; x < W; x++) {
            if (px[(y * W + x) * 4 + 3] > 12) {
              if (x < minX) minX = x;
              if (x > maxX) maxX = x;
              if (y < minY) minY = y;
              if (y > maxY) maxY = y;
            }
          }
        }
        if (maxX < 0) throw new Error('definePattern: the layer has no opaque pixels');
        r = { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
      }
      if (r.w < 1 || r.h < 1 || r.x < 0 || r.y < 0 || r.x + r.w > W || r.y + r.h > H)
        throw new Error(`definePattern: rect ${r.x},${r.y} ${r.w}×${r.h} is outside the ${W}×${H} layer`);
      const tile = createCanvas(r.w, r.h);
      tile.getContext('2d').drawImage(cv, r.x, r.y, r.w, r.h, 0, 0, r.w, r.h);
      let file = op.file;
      if (!file) {
        // images/<id>.pattern-N.png — N counts the layer's existing patterns
        let n = 0;
        try {
          for (const f of readdirSync(resolve(root, 'images'))) {
            const mt = f.match(new RegExp(`^${op.id}\\.pattern-(\\d+)\\.png$`));
            if (mt) n = Math.max(n, Number(mt[1]));
          }
        } catch { /* no images dir yet */ }
        n += 1;
        file = `images/${op.id}.pattern-${n}.png`;
      } else if (!file.startsWith('images/') || file.includes('..')) {
        throw new Error('definePattern: file must be a project-relative images/ path');
      }
      const abs = resolve(root, file);
      mkdirSync(dirname(abs), { recursive: true });
      writeProjectPath(root, abs, tile.toBuffer('image/png'));
      break;
    }
    case 'setMask': {
      const layer = m.layers[findIndex(m, op.id)];
      const given = [op.file, op.source, op.fill, op.region, op.keyColor, op.colorRange, op.luminosity, op.subject, op.faceParse].filter((v) => v !== undefined).length;
      if (given !== 1) throw new Error('setMask: needs exactly one of file / source / fill / region / keyColor / colorRange / luminosity / subject / faceParse');
      let file = op.file;
      if (op.source) {
        const staged = await importExternal(root, `${op.id}.mask`, op.source);
        if (staged.deep) throw new Error('setMask: masks are 8-bit grayscale PNG — downsample/deep-convert the source first');
        file = staged.rel;
      }
      if (op.fill) {
        // mask canvas = document canvas, black hides; shape luma = reveal strength
        op.fill.forEach((s, i) => checkShape(s, `setMask.fill[${i}]`));
        const rel = `images/${op.id}.mask.png`;
        synthesizePng(root, resolve(root, rel), {
          width: m.canvas.width, height: m.canvas.height,
          background: '#000000',
          shapes: op.fill,
        });
        file = rel;
      }
      if (op.region) {
        if (layer.kind !== 'image' || !layer.imageFile) {
          throw new Error('setMask region: needs an image layer with pixels to snap/erase against');
        }
        const r = op.region;
        const c = op.contract ?? 0;
        if (r.w <= 2 * c || r.h <= 2 * c) throw new Error('setMask region: contract eats the whole rect');
        const rel = `images/${op.id}.mask.png`;
        await regionMaskPng(root, resolve(root, rel), resolve(root, layer.imageFile), m.canvas, r, c, op.snap ?? false, op.invert ?? false);
        file = rel;
      }
      if (op.keyColor) {
        // F4, the agent-surface magic wand: px within Chebyshev tolerance of
        // the key color conceal, everything else reveals — the uniform-bg
        // one-click cutout. The mask raster is baked from the layer's own
        // pixels; refinement (debris, fringe) rides the usual downstream ops.
        if (layer.kind !== 'image' || !layer.imageFile)
          throw new Error('setMask keyColor: needs an image layer with pixels to key against');
        const { loadImage } = await import('@napi-rs/canvas');
        const img = await loadImage(resolve(root, layer.imageFile));
        const cv = createCanvas(img.width, img.height);
        const cx = cv.getContext('2d');
        cx.drawImage(img, 0, 0);
        const px = cx.getImageData(0, 0, img.width, img.height).data;
        const tol = Math.max(0, Math.min(255, op.keyTolerance ?? 40));
        const [kr, kg, kb] = op.keyColor;
        const rel = `images/${op.id}.mask.png`;
        const mid = cx.createImageData(img.width, img.height);
        for (let p = 0; p < px.length; p += 4) {
          const onKey = Math.abs(px[p] - kr) <= tol && Math.abs(px[p + 1] - kg) <= tol && Math.abs(px[p + 2] - kb) <= tol;
          const v = (onKey !== (op.invert ?? false)) ? 0 : 255; // keyed-out conceals
          mid.data[p] = v; mid.data[p + 1] = v; mid.data[p + 2] = v; mid.data[p + 3] = 255;
        }
        cx.putImageData(mid, 0, 0);
        writeProjectFile(root, rel, cv.encodeSync('png'));
        file = rel;
      }
      if (op.colorRange) {
        // PS Select > Color Range: the shared falloff (the editor's dialog
        // runs the same function), baked from the layer's own pixels
        if (layer.kind !== 'image' || !layer.imageFile)
          throw new Error('setMask colorRange: needs an image layer with pixels to sample');
        const cr = op.colorRange;
        if (!!cr.color === !!cr.sampleAt)
          throw new Error('setMask colorRange: give exactly one of color / sampleAt');
        const fuzz = Math.max(0, Math.min(100, cr.fuzziness ?? 40));
        const { loadImage } = await import('@napi-rs/canvas');
        const img = await loadImage(resolve(root, layer.imageFile));
        const cv = createCanvas(img.width, img.height);
        const cx = cv.getContext('2d');
        cx.drawImage(img, 0, 0);
        const px = cx.getImageData(0, 0, img.width, img.height).data;
        let sample = cr.color;
        if (cr.sampleAt) {
          const sx = Math.round(cr.sampleAt.x), sy = Math.round(cr.sampleAt.y);
          if (sx < 0 || sy < 0 || sx >= img.width || sy >= img.height)
            throw new Error(`setMask colorRange: sampleAt (${sx}, ${sy}) is outside the ${img.width}×${img.height} layer`);
          const si = (sy * img.width + sx) * 4;
          sample = [px[si], px[si + 1], px[si + 2]];
        }
        const mask = colorRangeMask(px, img.width, img.height, sample!, fuzz);
        const rel = `images/${op.id}.mask.png`;
        const mid = cx.createImageData(img.width, img.height);
        for (let p = 0, q = 0; p < px.length; p += 4, q++) {
          // soft reveal as-is; invert flips the soft selection (255 − v)
          const v = (op.invert ?? false) ? 255 - mask[q] : mask[q];
          mid.data[p] = v; mid.data[p + 1] = v; mid.data[p + 2] = v; mid.data[p + 3] = 255;
        }
        cx.putImageData(mid, 0, 0);
        writeProjectFile(root, rel, cv.encodeSync('png'));
        file = rel;
      }
      if (op.luminosity) {
        // the ⌘⌥2 semantic: the layer's own luma is the mask (shared
        // luminosityMask — the editor's 亮度蒙版 action runs the same)
        if (layer.kind !== 'image' || !layer.imageFile)
          throw new Error('setMask luminosity: needs an image layer with pixels to read');
        const lum = op.luminosity;
        if (lum.black !== undefined && (lum.black < 0 || lum.black > 250)) throw new Error('setMask luminosity: black must be 0..250');
        if (lum.white !== undefined && (lum.white < 5 || lum.white > 255)) throw new Error('setMask luminosity: white must be 5..255');
        const { loadImage } = await import('@napi-rs/canvas');
        const img = await loadImage(resolve(root, layer.imageFile));
        const cv = createCanvas(img.width, img.height);
        const cx = cv.getContext('2d');
        cx.drawImage(img, 0, 0);
        const px = cx.getImageData(0, 0, img.width, img.height).data;
        const mask = luminosityMask(px, img.width, img.height, lum);
        const rel = `images/${op.id}.mask.png`;
        const mid = cx.createImageData(img.width, img.height);
        for (let p = 0, q = 0; p < px.length; p += 4, q++) {
          const v = (op.invert ?? false) ? 255 - mask[q] : mask[q];
          mid.data[p] = v; mid.data[p + 1] = v; mid.data[p + 2] = v; mid.data[p + 3] = 255;
        }
        cx.putImageData(mid, 0, 0);
        writeProjectFile(root, rel, cv.encodeSync('png'));
        file = rel;
      }
      if (op.subject) {
        // PS 选择主体 as a SESSION: the ML matte (u2net family via
        // onnxruntime-node — the same engine the editor's 选择主体 and
        // probe --subject ride) becomes the layer's reveal mask, then the
        // matte sharpens (threshold), softens (feather), and COMBINES with
        // the layer's existing mask (add = union, subtract = carve the
        // subject out of it) — a selection session, not just a one-shot
        if (layer.kind !== 'image' || !layer.imageFile)
          throw new Error('setMask subject: needs an image layer with pixels to matte');
        if (pngInfo(new Uint8Array(readFileSync(resolve(root, layer.imageFile))))?.bitDepth === 16)
          throw new Error('setMask subject: deep layers refused — convert to 8-bit first');
        const subj = op.subject;
        if (subj.feather !== undefined && (subj.feather < 0 || subj.feather > 60))
          throw new Error('setMask subject: feather must be in [0, 60] px');
        if (subj.threshold !== undefined && (subj.threshold < 0 || subj.threshold > 1))
          throw new Error('setMask subject: threshold must be in [0, 1]');
        if (subj.mode && subj.mode !== 'replace' && subj.mode !== 'add' && subj.mode !== 'subtract')
          throw new Error('setMask subject: mode must be replace / add / subtract');
        if ((subj.mode === 'add' || subj.mode === 'subtract') && !layer.mask?.file)
          throw new Error(`setMask subject ${subj.mode}: the layer has no mask to combine with (add/subtract fold into the existing mask)`);
        const { mlSubjectMatte } = await import('./ml-matte.js');
        const modelRoot = process.env.COMPO_MODELS ?? resolve('models');
        const res = await mlSubjectMatte(new Uint8Array(readFileSync(resolve(root, layer.imageFile))), modelRoot, subj.model);
        if (!res) throw new Error('setMask subject: no usable model (models/ missing, or the image too small)');
        const { loadImage } = await import('@napi-rs/canvas');
        const img = await loadImage(Buffer.from(res.matte));
        const cv = createCanvas(img.width, img.height);
        const cx = cv.getContext('2d');
        cx.drawImage(img, 0, 0);
        const mid = cx.getImageData(0, 0, img.width, img.height);
        // ALL mutations run on `mid` in memory — the canvas only receives the
        // final state (an intermediate putImageData here silently dropped the
        // invert flip once: the encode read the stale canvas)
        // sharpen: binarize at the threshold fraction of white
        const thr = Math.round((Math.max(0, Math.min(1, subj.threshold ?? 0)) * 255));
        if (thr > 0) {
          for (let i = 0; i < mid.data.length; i += 4) mid.data[i] = mid.data[i] >= thr ? 255 : 0;
        }
        // soften: a box blur of `feather` px, 3 passes ≈ one gaussian —
        // reading the in-memory state so it composes with the threshold
        const feather = Math.max(0, Math.min(60, subj.feather ?? 0));
        if (feather >= 1) {
          const W = img.width, Hh = img.height;
          for (let pass = 0; pass < 3; pass++) {
            const src = new Uint8ClampedArray(mid.data);
            const r = Math.max(1, Math.round(feather / 3));
            for (let y = 0; y < Hh; y++) {
              const a = Math.max(0, y - r), b = Math.min(Hh - 1, y + r);
              for (let x = 0; x < W; x++) {
                const l = Math.max(0, x - r), rr = Math.min(W - 1, x + r);
                let sum = 0, n = 0;
                for (let yy = a; yy <= b; yy++) for (let xx = l; xx <= rr; xx++) { sum += src[(yy * W + xx) * 4]; n++; }
                const di = (y * W + x) * 4;
                mid.data[di] = mid.data[di + 1] = mid.data[di + 2] = sum / n;
                mid.data[di + 3] = 255;
              }
            }
            src.set(mid.data);
          }
        }
        if (op.invert) {
          for (let i = 0; i < mid.data.length; i += 4) mid.data[i] = 255 - mid.data[i];
        }
        cx.putImageData(mid, 0, 0); // the single hand-off: memory → canvas → encode
        // the combine: add/subtract fold the matte into the layer's EXISTING
        // mask (union / carve); replace just writes it
        const rel = `images/${op.id}.mask.png`;
        const mode = subj.mode ?? 'replace';
        if (mode !== 'replace' && layer.mask?.file) {
          const existing = await loadImage(resolve(root, layer.mask.file));
          if (existing.width !== img.width || existing.height !== img.height)
            throw new Error(`setMask subject ${mode}: the existing mask is ${existing.width}×${existing.height}, the matte is ${img.width}×${img.height} — sizes must match`);
          const ex = cx.getImageData(0, 0, img.width, img.height);
          const old = await (async () => {
            const ocv = createCanvas(existing.width, existing.height);
            const ocx = ocv.getContext('2d');
            ocx.drawImage(existing, 0, 0);
            return ocx.getImageData(0, 0, existing.width, existing.height);
          })();
          for (let i = 0; i < ex.data.length; i += 4) {
            const v = mode === 'add' ? Math.max(ex.data[i], mid.data[i]) : Math.max(0, ex.data[i] - mid.data[i]);
            ex.data[i] = v; ex.data[i + 1] = v; ex.data[i + 2] = v;
          }
          cx.putImageData(ex, 0, 0);
        }
        writeProjectFile(root, rel, cv.encodeSync('png'));
        file = rel;
      }
      if (op.faceParse) file = await faceParseMaskPng(root, m, layer, op.id, op.faceParse);
      if (op.maskPlacement) {
        const p = op.maskPlacement;
        if (![p.x, p.y, p.width, p.height].every((n) => typeof n === 'number' && Number.isFinite(n)) || p.width <= 0 || p.height <= 0)
          throw new Error('setMask maskPlacement: {x, y, width, height} with width/height > 0');
      }
      layer.mask = {
        file: file!,
        enabled: op.enabled ?? true,
        linked: true,
        ...(op.maskPlacement ? { maskLinked: false, maskPlacement: op.maskPlacement } : {}),
      };
      // folder masks are the v3 addition — a masked group bumps the file so
      // v2 readers reject it loudly instead of misrendering; unlink fields
      // get the same guard (a v2 reader ignores maskLinked and stretches the
      // mask back into the layer box)
      if ((layer.isGroup === true || op.maskPlacement) && m.version < 3) m.version = 3;
      break;
    }
    case 'clearMask': {
      delete m.layers[findIndex(m, op.id)].mask;
      break;
    }
    case 'refineMask': {
      const layer = m.layers[findIndex(m, op.id)];
      if (layer.isGroup === true) throw new Error('refineMask: a group carries no raster — setMask the group instead');
      if ([op.expand, op.smooth, op.shiftEdge, op.contrast, op.feather, op.guided, op.snap, op.invert].every((v) => v === undefined || v === false)) {
        throw new Error('refineMask: nothing to do — give expand, smooth, shiftEdge, contrast, feather, guided, snap or invert');
      }
      const range = (v: number | undefined, lo: number, hi: number, name: string): void => {
        if (v !== undefined && (!Number.isFinite(v) || v < lo || v > hi)) throw new Error(`refineMask ${name}: expected ${lo}..${hi}, got ${v}`);
      };
      range(op.expand, -500, 500, 'expand');
      range(op.smooth, 0, 100, 'smooth');
      range(op.shiftEdge, -500, 500, 'shiftEdge');
      range(op.contrast, 1, 20, 'contrast');
      range(op.feather, 0, 200, 'feather');
      if (op.guided || op.snap) {
        // a pass without its radius used to run on NaN and write an empty mask
        for (const [name, pass, hi] of [['guided', op.guided, 200], ['snap', op.snap, 100]] as const) {
          if (!pass) continue;
          const radius = (pass as { radius?: number }).radius;
          if (radius === undefined || !Number.isFinite(radius)) {
            throw new Error(`refineMask ${name}.radius: expected 1..${hi}`);
          }
        }
      }
      if (op.guided) {
        range(op.guided.radius, 1, 200, 'guided.radius');
        range(op.guided.edgeThreshold, 0, 4000, 'guided.edgeThreshold');
      }
      if (op.snap) {
        range(op.snap.radius, 1, 100, 'snap.radius');
        range(op.snap.edgeThreshold, 0, 4000, 'snap.edgeThreshold');
      }
      // the start: the layer's mask, or its own transparency when it has none
      const hasMask = Boolean(layer.mask?.file);
      const srcFile = layer.mask?.file ?? layer.imageFile;
      if (!srcFile) throw new Error('refineMask: an adjustment layer without a mask has nothing to refine');
      const { loadImage } = await import('@napi-rs/canvas');
      const img = await loadImage(resolve(root, srcFile));
      const W = img.width, H = img.height;
      const cv = createCanvas(W, H);
      const cx = cv.getContext('2d');
      cx.drawImage(img, 0, 0);
      const d = cx.getImageData(0, 0, W, H).data;
      let mask: Uint8Array = new Uint8Array(W * H);
      for (let i = 0, q = 0; i < d.length; i += 4, q++) mask[q] = hasMask ? d[i] : d[i + 3];
      let rgba: Uint8ClampedArray | null = null;
      const pixels = async (): Promise<Uint8ClampedArray> => {
        if (rgba) return rgba;
        if (layer.kind !== 'image' || !layer.imageFile) throw new Error('refineMask guided/snap: needs an image layer with pixels to read edges from');
        if (layer.transform?.rotation) throw new Error('refineMask guided/snap: layer rotation must be 0');
        rgba = await pixelsInMaskSpace(root, layer, W, H);
        return rgba;
      };
      // Select › Modify, then 选择并遮住's chain, then Select › 羽化, then
      // the edge-aware pass, then the snap
      if (op.expand) mask = expandContractMask(mask, W, H, op.expand);
      if (op.smooth !== undefined || op.shiftEdge !== undefined || op.contrast !== undefined) {
        mask = refineSelectionMask(mask, W, H, { smooth: op.smooth, shiftEdge: op.shiftEdge, contrast: op.contrast });
      }
      if (op.feather !== undefined && op.feather >= 1) mask = featherMask(mask, W, H, op.feather);
      if (op.guided) mask = guidedFeatherMask(mask, await pixels(), W, H, op.guided.radius, op.guided.edgeThreshold);
      if (op.snap) mask = snapMaskToEdges(mask, await pixels(), W, H, op.snap.radius, op.snap.edgeThreshold);
      if (op.invert) for (let i = 0; i < mask.length; i++) mask[i] = 255 - mask[i];
      const id = cx.createImageData(W, H);
      for (let i = 0, q = 0; i < id.data.length; i += 4, q++) {
        id.data[i] = id.data[i + 1] = id.data[i + 2] = mask[q];
        id.data[i + 3] = 255;
      }
      cx.putImageData(id, 0, 0);
      const rel = layer.mask?.file ?? `images/${op.id}.mask.png`;
      mkdirSync(dirname(resolve(root, rel)), { recursive: true });
      writeProjectFile(root, rel, cv.encodeSync('png'));
      layer.mask = layer.mask ? { ...layer.mask } : { file: rel, enabled: true, linked: true };
      break;
    }
    case 'addPath': {
      checkDocPath(op.path, m.paths ?? [], 'addPath.path');
      m.paths = [...(m.paths ?? []), structuredClone(op.path)];
      // document paths are the v10 form — readers ≤9 reject loudly
      if (m.version < 10) m.version = 10;
      break;
    }
    case 'updatePath': {
      const list = m.paths ?? [];
      const i = list.findIndex((p) => p.id === op.id);
      if (i < 0) throw new Error(`updatePath: no path "${op.id}"`);
      const next: DocPath = {
        ...list[i],
        ...(op.name !== undefined ? { name: op.name } : {}),
        ...(op.subpaths !== undefined ? { subpaths: structuredClone(op.subpaths) } : {}),
      };
      checkDocPath(next, list.filter((_, k) => k !== i), `updatePath "${op.id}"`);
      list[i] = next;
      break;
    }
    case 'deletePath': {
      if (!(m.paths ?? []).some((p) => p.id === op.id)) {
        throw new Error(`deletePath: no path "${op.id}"`);
      }
      const rider = m.layers.find((l) => l.keyframes?.some((k) => k.along === op.id));
      if (rider) {
        throw new Error(`deletePath: "${op.id}" is a motion path for layer "${rider.id}" — setKeyframes null first`);
      }
      m.paths = m.paths!.filter((p) => p.id !== op.id);
      if (m.paths.length === 0) delete m.paths;
      break;
    }
    case 'pathToMask': {
      const path = (m.paths ?? []).find((p) => p.id === op.pathId);
      if (!path) throw new Error(`pathToMask: no path "${op.pathId}"`);
      const layer = m.layers[findIndex(m, op.layerId)];
      if (layer.kind !== 'image') throw new Error('pathToMask: needs an image layer');
      const W = m.canvas.width;
      const H = m.canvas.height;
      // coverage is binary (the shared kernel's scanline fill); luma = reveal
      const cov = rasterizeSubpathsCoverage(path.subpaths, W, H);
      if (!cov) throw new Error(`pathToMask: path "${op.pathId}" paints no area`);
      const rel = `images/${layer.id}.mask.png`;
      const cv = createCanvas(W, H);
      const idata = cv.getContext('2d').createImageData(W, H);
      const d = idata.data;
      for (let p = 0; p < W * H; p++) {
        const v = op.invert ? 255 - Math.round(cov[p] * 255) : Math.round(cov[p] * 255);
        d[p * 4] = v; d[p * 4 + 1] = v; d[p * 4 + 2] = v; d[p * 4 + 3] = 255;
      }
      cv.getContext('2d').putImageData(idata, 0, 0);
      mkdirSync(dirname(resolve(root, rel)), { recursive: true });
      writeProjectFile(root, rel, cv.encodeSync('png'));
      layer.mask = { file: rel, enabled: true, linked: true };
      // a masked group is the v3 addition — same loud-bump rule as setMask
      if (layer.isGroup === true && m.version < 3) m.version = 3;
      break;
    }
    case 'pathFromImage': {
      // the image must be a project asset the loader already validates
      if (!op.image.startsWith('images/') || /[\\/]/.test(op.image.slice(7)) || op.image.includes('..') || !op.image.endsWith('.png')) {
        throw new Error('pathFromImage: image must be an images/*.png project path');
      }
      const abs = resolve(root, op.image);
      if (!existsSync(abs)) throw new Error(`pathFromImage: ${op.image} not found`);
      const threshold = op.threshold ?? 128;
      if (!Number.isInteger(threshold) || threshold < 1 || threshold > 254) {
        throw new Error('pathFromImage: threshold must be an integer in 1..254');
      }
      const tolerance = op.tolerance ?? 2;
      if (!(tolerance >= 0.5 && tolerance <= 20)) {
        throw new Error('pathFromImage: tolerance must be in 0.5..20 px');
      }
      const { loadImage } = await import('@napi-rs/canvas');
      const img = await loadImage(abs);
      if (img.width !== m.canvas.width || img.height !== m.canvas.height) {
        throw new Error(`pathFromImage: image is ${img.width}×${img.height} but the canvas is ${m.canvas.width}×${m.canvas.height} (trace from a canvas-sized alpha)`);
      }
      const cv = createCanvas(img.width, img.height);
      const ctx = cv.getContext('2d');
      ctx.drawImage(img, 0, 0);
      const d = ctx.getImageData(0, 0, img.width, img.height).data;
      const alpha = new Uint8Array(img.width * img.height);
      for (let p = 0; p < alpha.length; p++) alpha[p] = d[p * 4 + 3];
      const subpaths = traceMaskToSubpaths(alpha, img.width, img.height, threshold, tolerance);
      if (!subpaths.length) throw new Error(`pathFromImage: no area above threshold ${threshold}`);
      const used = new Set((m.paths ?? []).map((p) => p.id));
      let n = (m.paths?.length ?? 0) + 1;
      while (used.has(`trace-${n}`)) n++;
      const entry: DocPath = { id: `trace-${n}`, name: op.name ?? `描摹 ${n}`, subpaths };
      checkDocPath(entry, m.paths ?? [], 'pathFromImage');
      m.paths = [...(m.paths ?? []), entry];
      if (m.version < 10) m.version = 10;
      break;
    }
    case 'applyImage':
    case 'calculations': {
      // PS Apply Image / Calculations (v1): channel planes blended into the
      // layer's MASK through the grayscale mode — the shared channelPlane +
      // grayBlend run in both engines
      const isCalc = op.op === 'calculations';
      const sources = isCalc ? [op.source1, op.source2] : [op.source];
      const inverts = isCalc ? [op.invert1 ?? false, op.invert2 ?? false] : [op.invert ?? false];
      const layer = m.layers[findIndex(m, op.id)];
      if (layer.kind !== 'image' || !layer.imageFile) throw new Error(`${op.op}: needs an image layer`);
      if (layer.isGroup === true) throw new Error(`${op.op}: groups are not a channel target`);
      const blendMode = (op.blendMode ?? 'multiply') as GrayBlendMode;
      if (!GRAY_BLEND_MODES.includes(blendMode)) throw new Error(`${op.op}: blendMode must be one of ${GRAY_BLEND_MODES.join(', ')}`);
      const opacity = Math.min(1, Math.max(0, op.opacity ?? 1));
      const { loadImage } = await import('@napi-rs/canvas');
      const tImg = await loadImage(resolve(root, layer.imageFile));
      const W = tImg.width, H = tImg.height;
      const planes: Uint8Array[] = [];
      for (let k = 0; k < sources.length; k++) {
        const srcL = m.layers[findIndex(m, sources[k].layerId)];
        if (srcL.kind !== 'image' || !srcL.imageFile) throw new Error(`${op.op}: source layer "${sources[k].layerId}" must be an image layer`);
        const channel = (sources[k].channel ?? 'luminosity') as ChannelId;
        const sImg = await loadImage(resolve(root, srcL.imageFile));
        if (sImg.width !== W || sImg.height !== H)
          throw new Error(`${op.op}: source size ${sImg.width}×${sImg.height} must match the target's ${W}×${H}`);
        const scv = createCanvas(W, H);
        const sctx = scv.getContext('2d');
        sctx.drawImage(sImg, 0, 0);
        planes.push(channelPlane(sctx.getImageData(0, 0, W, H).data, W, H, channel));
      }
      // the existing mask (if any) is the destination; with none, the first
      // source lands alone and the second blends onto it
      const rel = `images/${op.id}.mask.png`;
      const out = new Uint8ClampedArray(W * H);
      if (layer.mask?.file) {
        const mImg = await loadImage(resolve(root, layer.mask.file));
        if (mImg.width !== W || mImg.height !== H) throw new Error(`${op.op}: the existing mask size must match the layer`);
        const mcv = createCanvas(W, H);
        const mctx = mcv.getContext('2d');
        mctx.drawImage(mImg, 0, 0);
        const md = mctx.getImageData(0, 0, W, H).data;
        for (let q = 0; q < out.length; q++) out[q] = md[q * 4];
      }
      const hasDst = !!layer.mask?.file;
      for (let k = 0; k < planes.length; k++) {
        const inv = inverts[k];
        const plane = planes[k];
        const dstReady = hasDst || k > 0;
        for (let q = 0; q < out.length; q++) {
          const srcV = inv ? 255 - plane[q] : plane[q];
          if (!dstReady) {
            out[q] = srcV; // no destination yet: the first source lands alone
            continue;
          }
          const dstV = out[q];
          const blended = grayBlend(blendMode, dstV, srcV);
          out[q] = Math.round(dstV + (blended - dstV) * opacity);
        }
      }
      const outCv = createCanvas(W, H);
      const outCtx = outCv.getContext('2d');
      const oid = outCtx.createImageData(W, H);
      for (let q = 0; q < out.length; q++) {
        oid.data[q * 4] = out[q]; oid.data[q * 4 + 1] = out[q]; oid.data[q * 4 + 2] = out[q]; oid.data[q * 4 + 3] = 255;
      }
      outCtx.putImageData(oid as never, 0, 0);
      writeProjectFile(root, rel, outCv.encodeSync('png'));
      layer.mask = { file: rel, enabled: true, linked: true };
      break;
    }
    case 'puppetWarp': {
      // PS Puppet Warp — the ARAP mesh deformation baked into the layer PNG
      const layer = m.layers[findIndex(m, op.id)];
      if (layer.kind !== 'image' || !layer.imageFile) throw new Error('puppetWarp: needs an image layer');
      if ((layer.blendMode ?? 'normal') !== 'normal' || layer.effects || layer.clipTo || layer.maskSourceId || layer.animation)
        throw new Error('puppetWarp: flatten first — the layer must be a plain Normal-blend pixel layer');
      await rasterTransform(root, layer, op);
      break;
    }
    case 'frequencySeparate': {
      // PS Frequency Separation — the split is self-consistent by
      // construction (the same blur makes both the low PNG and the high
      // pass), so the pair reconstructs through the Linear Light blend.
      const layer = m.layers[findIndex(m, op.id)];
      if (layer.kind !== 'image' || !layer.imageFile) throw new Error('frequencySeparate: needs an image layer');
      if ((layer.blendMode ?? 'normal') !== 'normal' || layer.effects || layer.clipTo || layer.maskSourceId || layer.text || layer.shape || layer.animation)
        throw new Error('frequencySeparate: flatten first — the layer must be a plain Normal-blend pixel layer (no effects/clip/live-mask/text/timeline)');
      const fsAbs = resolve(root, layer.imageFile);
      const { pngInfo } = await import('./png16.js');
      if (pngInfo(new Uint8Array(readFileSync(fsAbs)))?.bitDepth === 16)
        throw new Error('frequencySeparate: deep layers refused — convert to 8-bit first');
      const radius = op.radius;
      if (typeof radius !== 'number' || !Number.isFinite(radius) || radius < 0.5 || radius > 250)
        throw new Error('frequencySeparate: radius must be a number in 0.5..250');
      const { loadImage } = await import('@napi-rs/canvas');
      const img = await loadImage(fsAbs);
      const cv = createCanvas(img.width, img.height);
      const ctx = cv.getContext('2d');
      ctx.drawImage(img, 0, 0);
      const src = ctx.getImageData(0, 0, img.width, img.height);
      const low = new Uint8ClampedArray(src.data);
      boxBlur3(low, img.width, img.height, radius);
      const high = new Uint8ClampedArray(src.data.length);
      for (let i = 0; i < low.length; i += 4) {
        // the high pass rides Linear Light: d + 2s − 1 reconstructs orig
        // (Uint8ClampedArray stores the half-even rounding + clamp)
        high[i] = (src.data[i] - low[i]) / 2 + 128;
        high[i + 1] = (src.data[i + 1] - low[i + 1]) / 2 + 128;
        high[i + 2] = (src.data[i + 2] - low[i + 2]) / 2 + 128;
        high[i + 3] = src.data[i + 3]; // the original alpha rides both layers
      }
      const writeSplit = (data: Uint8ClampedArray, rel: string): void => {
        const out = ctx.createImageData(img.width, img.height);
        out.data.set(data);
        ctx.putImageData(out as never, 0, 0);
        writeProjectFile(root, rel, cv.encodeSync('png'));
      };
      const lowRel = `images/${op.id}-low.png`;
      const highRel = `images/${op.id}-high.png`;
      writeSplit(low, lowRel);
      writeSplit(high, highRel);
      const idx = findIndex(m, op.id);
      const baseName = layer.name ?? op.id;
      const lowLayer: Layer = { ...layer, name: `${baseName} 低频`, imageFile: lowRel };
      const highLayer: Layer = { ...layer, id: `${op.id}-high`, name: `${baseName} 高频`, imageFile: highRel, blendMode: 'linear-light' };
      m.layers.splice(idx, 1, lowLayer, highLayer);
      break;
    }
    case 'cleanMatte': {
      // pixel-level matte cleanup, baked into the layer's PNG in place —
      // the shared step (the editor's 清理蒙版 runs the same kernel)
      const layer = m.layers[findIndex(m, op.id)];
      if (layer.kind !== 'image' || !layer.imageFile) throw new Error('cleanMatte: needs an image layer');
      const out = await rasterTransform(root, layer, op);
      console.error(`cleanMatte ${op.id}: ${out.counts?.killed} shadow px dropped, ${out.counts?.defringed} fringe px recolored`);
      break;
    }
    case 'heal': {
      // content-aware fill baked into the layer PNG in place — the same
      // engines the editor's spot-heal brush uses (patchfill.ts / heal.ts)
      const layer = m.layers[findIndex(m, op.id)];
      if (layer.kind !== 'image' || !layer.imageFile) throw new Error('heal: needs an image layer');
      const { loadImage } = await import('@napi-rs/canvas');
      const img = await loadImage(resolve(root, layer.imageFile));
      const cv = createCanvas(img.width, img.height);
      const ctx = cv.getContext('2d');
      ctx.drawImage(img, 0, 0);
      const id = ctx.getImageData(0, 0, img.width, img.height);
      const d = id.data;
      const W = img.width, H = img.height;
      const x0 = Math.max(0, Math.round(op.region.x)), y0 = Math.max(0, Math.round(op.region.y));
      const x1 = Math.min(W, Math.round(op.region.x + op.region.w)), y1 = Math.min(H, Math.round(op.region.y + op.region.h));
      if (x1 <= x0 || y1 <= y0) throw new Error('heal: region does not intersect the layer');
      const seed = op.seed ?? 7;
      const coverage = new Uint8Array(W * H);
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) coverage[y * W + x] = 255;
      const n = (x1 - x0) * (y1 - y0);
      const mode = op.mode ?? 'content-aware';
      let healed = false;
      if (mode === 'content-aware') {
        const { patchFill } = await import('../editor/src/patchfill.js');
        healed = patchFill(d, W, H, coverage, seed);
      }
      if (!healed) {
        // Create Texture / Proximity Match — and Content-Aware's fallback when
        // its fill had no image around to rebuild from. heal.ts is
        // premultiplied; coverage carries the full-strength rect.
        const { spotHeal } = await import('../editor/src/heal.js');
        const prem = new Uint8ClampedArray(W * H * 4);
        for (let i = 0, px = W * H; i < px; i++) {
          const a = d[i * 4 + 3] / 255;
          prem[i * 4] = d[i * 4] * a;
          prem[i * 4 + 1] = d[i * 4 + 1] * a;
          prem[i * 4 + 2] = d[i * 4 + 2] * a;
          prem[i * 4 + 3] = d[i * 4 + 3];
        }
        const sm = mode === 'texture' ? 1 : mode === 'proximity' ? 2 : 0;
        if (spotHeal(prem, coverage, W, H, 1, sm, seed)) {
          for (let i = 0, px = W * H; i < px; i++) {
            const a = prem[i * 4 + 3];
            d[i * 4] = a > 0 ? Math.min(255, prem[i * 4] * 255 / a) : 0;
            d[i * 4 + 1] = a > 0 ? Math.min(255, prem[i * 4 + 1] * 255 / a) : 0;
            d[i * 4 + 2] = a > 0 ? Math.min(255, prem[i * 4 + 2] * 255 / a) : 0;
            d[i * 4 + 3] = a;
          }
          healed = true;
        }
      }
      if (!healed) {
        throw new Error('heal: no usable context around the region (nothing opaque to rebuild from) — erase instead');
      }
      ctx.putImageData(id, 0, 0);
      writeProjectFile(root, layer.imageFile, cv.encodeSync('png'));
      console.error(`heal ${op.id}: rebuilt ${n} px (${mode})`);
      break;
    }
    case 'strokePath': {
      // v2 (`brush` spec — the paint/ engine, stylus channels, strokes-as-data):
      // P0.2 forwards to the native paint engine (compo-rs paint-stroke — the
      // ONE shared v2 core the native `apply` path also runs); without the
      // engine present the error carries the build one-liner.
      if ((op as Record<string, unknown>).brush !== undefined) {
        const layer0 = m.layers[findIndex(m, op.id)];
        if (layer0.kind !== 'image') throw new Error('strokePath: needs an image layer');
        await forwardStrokeV2(root, m, op as Record<string, unknown>, layer0);
        break;
      }
      const layer = m.layers[findIndex(m, op.id)];
      if (layer.kind !== 'image') throw new Error('strokePath: needs an image layer');
      // the density tools have no canvas grain — refusing beats painting a stroke that silently dropped it
      if (op.grain !== undefined && op.grain !== null) throw new Error('strokePath: grain goes with the `brush` spec (the paint engine v2) — the density tools have no canvas grain');
      const target = op.target ?? 'pixels';
      if (target !== 'pixels' && target !== 'mask') throw new Error('strokePath: target must be "pixels" or "mask"');
      // polyline source: the stored path's flattened subpaths (描边路径 — each
      // subpath is its own stroke, holes never connect), or the raw points
      let polys: Array<Array<{ x: number; y: number }>>;
      if (op.pathId) {
        const p = m.paths?.find((q) => q.id === op.pathId);
        if (!p) throw new Error(`strokePath: no path "${op.pathId}"`);
        const { flattenPathAnchors } = await import('./paint/pathfill.js');
        polys = p.subpaths.map((s) => flattenPathAnchors(s.points).map((q) => ({ x: q.x, y: q.y })));
      } else {
        if (!op.points?.length) throw new Error('strokePath: needs points or pathId');
        polys = [op.points];
      }
      if (!polys.length || polys.some((q) => q.length < 1)) throw new Error('strokePath: empty polyline');
      // a malformed point silently paints NaN-nothing (the stroke integrates
      // density, touched stays empty) — refuse loudly instead
      const bad = polys.findIndex((q) => q.some((p) => !Number.isFinite(p?.x) || !Number.isFinite(p?.y)));
      if (bad >= 0)
        throw new Error(`strokePath: points[${bad}] has a non-finite coordinate — points is Array<{x, y}> (objects, not [x, y] pairs), and the values must be numbers`);
      if (target === 'mask' && op.tool !== 'brush' && op.tool !== 'eraser')
        throw new Error('strokePath: target "mask" accepts brush/eraser only — the editor routes the same two');
      if (op.tool === 'clone' && (!op.source || !Number.isFinite(op.source.x) || !Number.isFinite(op.source.y)))
        throw new Error('strokePath clone: needs source {x, y} — the sampling anchor in doc px (PS Alt+click)');
      const size = op.size ?? 40;
      if (!(size >= 1 && size <= 5000)) throw new Error('strokePath: size must be in [1, 5000]');
      // selection clip: doc-space rect → 0/255 mask (the interactive brush's
      // selection rule — every engine entry multiplies it in layer-local px)
      let selDoc: Uint8Array | null = null;
      if (op.selection) {
        const r = op.selection;
        if (![r.x, r.y, r.w, r.h].every((n) => typeof n === 'number' && Number.isFinite(n)) || r.w <= 0 || r.h <= 0)
          throw new Error('strokePath selection: {x, y, w, h} with w/h > 0');
        const W = m.canvas.width, H = m.canvas.height;
        selDoc = new Uint8Array(W * H);
        const rx0 = Math.max(0, Math.floor(r.x));
        const ry0 = Math.max(0, Math.floor(r.y));
        const rx1 = Math.min(W, Math.ceil(r.x + r.w));
        const ry1 = Math.min(H, Math.ceil(r.y + r.h));
        for (let y = ry0; y < ry1; y++) selDoc.fill(255, y * W + rx0, y * W + rx1);
      }
      // which raster takes the stroke: the layer's pixels, or its mask
      // (created full-white on first paint — the editor's getMaskRaster
      // contract). Folder masks are allowed: a mask does not need pixels.
      let relFile: string;
      if (target === 'mask') {
        if (layer.mask) {
          relFile = layer.mask.file;
        } else {
          relFile = `images/${op.id}.mask.png`;
          synthesizePng(root, resolve(root, relFile), {
            width: m.canvas.width, height: m.canvas.height,
            background: '#ffffff', shapes: [],
          });
          layer.mask = { file: relFile, enabled: true, linked: true };
          // folder masks are the v3 addition — same guard as setMask
          if (layer.isGroup === true && m.version < 3) m.version = 3;
        }
      } else {
        if (!layer.imageFile) throw new Error('strokePath: needs an image layer');
        relFile = layer.imageFile;
      }
      const { loadImage } = await import('@napi-rs/canvas');
      const img = await loadImage(resolve(root, relFile));
      const cv = createCanvas(img.width, img.height);
      const ctx = cv.getContext('2d');
      ctx.drawImage(img, 0, 0);
      const id = ctx.getImageData(0, 0, img.width, img.height);
      const nw = img.width;
      const nh = img.height;
      // doc→local mapping — pixels only: the editor's paint-target rule
      // (uniform scale + flips); anisotropic layers are refused rather than
      // painted skewed. A canvas-sized mask paints doc-space (the raster IS
      // the canvas); a native-size mask is LINKED — it stretches with the
      // layer — so doc strokes map through the layer transform exactly like
      // pixel strokes (run #1 corpus attribution: cut-subject produces
      // source-sized masks, and hole cleanup paints them in place).
      const t = layer.transform;
      let sx = 1;
      let sy = 1;
      const maskDocSpace = target === 'mask' && nw === m.canvas.width && nh === m.canvas.height;
      const toLocal = (p: { x: number; y: number }): { x: number; y: number } => {
        let lx = (p.x - (t?.x ?? 0)) / sx;
        let ly = (p.y - (t?.y ?? 0)) / sy;
        if (t?.flipX) lx = nw - lx;
        if (t?.flipY) ly = nh - ly;
        return { x: lx, y: ly };
      };
      let selLocal: Uint8Array | null = null;
      let localSize = size;
      let localSource: { x: number; y: number } | null = null;
      let firstLocal: { x: number; y: number };
      if (target === 'mask' && maskDocSpace) {
        selLocal = selDoc; // doc-space; the raster IS canvas-size
        firstLocal = polys[0][0];
      } else {
        if (t?.rotation) throw new Error('strokePath: rotated layers are not stroke-targetable (same rule as the editor)');
        sx = (t?.width ?? nw) / nw;
        sy = (t?.height ?? nh) / nh;
        if (target === 'mask') {
          // agent fit transforms round width/height independently — sub-0.1%
          // anisotropy is rounding, not intent (1690/1200 vs 1127/800): paint
          // with the mean scale; beyond that, refused like the editor's rule
          if (Math.abs(sx / sy - 1) > 1e-3)
            throw new Error('strokePath: anisotropic transform — not stroke-targetable (same rule as the editor)');
          const s = (sx + sy) / 2;
          sx = s; sy = s;
        } else if (Math.abs(sx - sy) > 1e-6) {
          throw new Error('strokePath: anisotropic transform — not stroke-targetable (same rule as the editor)');
        }
        localSize = size / sx;
        if (op.source) localSource = toLocal(op.source);
        firstLocal = toLocal(polys[0][0]);
        if (selDoc) {
          // localSelectionFor's remap: each local pixel center maps back to
          // doc space and samples the selection mask (nearest)
          const W = m.canvas.width, H = m.canvas.height;
          selLocal = new Uint8Array(nw * nh);
          for (let y = 0; y < nh; y++) {
            for (let x = 0; x < nw; x++) {
              const dx = (t?.flipX ? nw - (x + 0.5) : x + 0.5) * sx + (t?.x ?? 0);
              const dy = (t?.flipY ? nh - (y + 0.5) : y + 0.5) * sy + (t?.y ?? 0);
              if (dx < 0 || dy < 0 || dx >= W || dy >= H) continue;
              selLocal[y * nw + x] = selDoc[(dy | 0) * W + (dx | 0)];
            }
          }
        }
      }
      for (const poly of polys) {
        const local = maskDocSpace ? poly : poly.map(toLocal);
        if (op.tool === 'brush' || op.tool === 'eraser') {
          const { RasterStore } = await import('./paint/tiles.js');
          const store = new RasterStore(nw, nh);
          store.loadFrom(id.data, nw);
          // the shared density-integration engine — the interactive brush's own
          let color = op.color ?? [0, 0, 0];
          if (target === 'mask') {
            // masks are grayscale: the colour's luma is the reveal strength
            const luma = Math.round(0.2126 * color[0] + 0.7152 * color[1] + 0.0722 * color[2]);
            color = [luma, luma, luma];
          }
          const { Stroke } = await import('./paint/stroke.js');
          const stroke = new Stroke(store, {
            opacity: Math.min(1, Math.max(0, op.opacity ?? 1)),
            eraser: op.tool === 'eraser',
            color: color as [number, number, number],
            selection: selLocal,
            ...(selLocal ? { selectionWidth: nw } : {}),
            ...(op.dynamics ? {
              dynamics: {
                sizeJitter: Math.min(1, Math.max(0, op.dynamics.sizeJitter ?? 0)),
                minSize: Math.min(1, Math.max(0, op.dynamics.minSize ?? 0)),
                opacityJitter: Math.min(1, Math.max(0, op.dynamics.opacityJitter ?? 0)),
                seed: op.dynamics.seed ?? 0,
              },
            } : {}),
          }, { diameter: localSize, hardness: Math.min(1, Math.max(0, op.hardness ?? 0.65)) });
          if (op.discrete === true) {
            for (const p of local) stroke.stampAt(p.x, p.y);
          } else {
            for (const p of local) stroke.lineTo(p.x, p.y);
          }
          stroke.commit();
          if (layer.lockAlpha) {
            // 锁定透明像素 (T14): pixels that were transparent stay so —
            // id.data still holds the PRE-stroke raster here
            const pre = new Uint8ClampedArray(id.data);
            store.exportTo(id.data, nw);
            for (let i = 0; i < id.data.length; i += 4) {
              if (pre[i + 3] === 0 && id.data[i + 3] !== 0) {
                id.data[i] = pre[i];
                id.data[i + 1] = pre[i + 1];
                id.data[i + 2] = pre[i + 2];
                id.data[i + 3] = pre[i + 3];
              }
            }
          } else {
            store.exportTo(id.data, nw);
          }
        } else if (op.tool === 'clone') {
          // PS's aligned clone stamp: the offset anchors at source − the
          // FIRST polyline's start and every stamp samples the PRE-stroke
          // pixels (the editor reads the untouched store until pointer-up;
          // frozen here), compositing sampled colour through the
          // hardness/opacity coverage
          const orig = new Uint8ClampedArray(id.data);
          const buf = id.data;
          const r = localSize / 2;
          const core = Math.min(1, Math.max(0, op.hardness ?? 0.65)) * r;
          const opacity = Math.min(1, Math.max(0, op.opacity ?? 1));
          const offX = localSource!.x - firstLocal.x;
          const offY = localSource!.y - firstLocal.y;
          const stamp = (cx: number, cy: number): void => {
            const x0 = Math.max(0, Math.floor(cx - r));
            const x1 = Math.min(nw, Math.ceil(cx + r));
            const y0 = Math.max(0, Math.floor(cy - r));
            const y1 = Math.min(nh, Math.ceil(cy + r));
            for (let yy = y0; yy < y1; yy++) {
              for (let xx = x0; xx < x1; xx++) {
                const d = Math.hypot(xx + 0.5 - cx, yy + 0.5 - cy);
                if (d >= r) continue;
                let a = d <= core ? 1 : 1 - (d - core) / Math.max(r - core, 0.5);
                a *= opacity;
                if (a <= 0.004) continue;
                // the editor stamp's selection rule: below 8/255 the pixel is
                // outside the clip entirely
                if (selLocal && selLocal[yy * nw + xx] < 8) continue;
                const sxp = Math.round(xx + offX);
                const syp = Math.round(yy + offY);
                if (sxp < 0 || syp < 0 || sxp >= nw || syp >= nh) continue;
                const si = (syp * nw + sxp) * 4;
                const di = (yy * nw + xx) * 4;
                const ba = buf[di + 3] / 255;
                const na = a + ba * (1 - a);
                if (na > 0) {
                  buf[di] = (orig[si] * a + buf[di] * ba * (1 - a)) / na;
                  buf[di + 1] = (orig[si + 1] * a + buf[di + 1] * ba * (1 - a)) / na;
                  buf[di + 2] = (orig[si + 2] * a + buf[di + 2] * ba * (1 - a)) / na;
                }
                buf[di + 3] = na * 255;
              }
            }
          };
          const spacing = Math.max(1, localSize * 0.15);
          stamp(local[0].x, local[0].y);
          if (op.discrete === true) {
            for (let i = 1; i < local.length; i++) stamp(local[i].x, local[i].y);
          } else {
            for (let i = 1; i < local.length; i++) {
              const a = local[i - 1];
              const b = local[i];
              const steps = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / spacing));
              for (let k = 1; k <= steps; k++) {
                stamp(a.x + ((b.x - a.x) * k) / steps, a.y + ((b.y - a.y) * k) / steps);
              }
            }
          }
        } else if (op.tool === 'color-replace') {
          const { RasterStore } = await import('./paint/tiles.js');
          const store = new RasterStore(nw, nh);
          store.loadFrom(id.data, nw);
          // the shared kernel — the editor's interactive tool stamps through
          // the same dab math (src/paint/replace.ts)
          const { replaceStamp } = await import('./paint/replace.js');
          const st: import('./paint/replace.js').ReplaceStroke = {
            settings: {
              mode: op.mode ?? 'color',
              sampling: op.sampling ?? 'continuous',
              limits: op.limits ?? 'contiguous',
              tolerance: Math.min(1, Math.max(0, op.tolerance ?? 0.3)),
              antiAlias: true,
              color: op.color ?? [255, 0, 0],
              background: op.background ?? [255, 255, 255],
            },
            pre: new Uint8ClampedArray(id.data), // matching reads pre-stroke pixels
            preW: nw,
            once: null,
            radius: localSize / 2,
            hardness: Math.min(1, Math.max(0, op.hardness ?? 0.65)),
            alphaScale: Math.min(1, Math.max(0, op.opacity ?? 1)),
            selLocal,
          };
          const crSpacing = Math.max(1, localSize * 0.15);
          replaceStamp(store, st, local[0].x, local[0].y);
          if (op.discrete === true) {
            for (let i = 1; i < local.length; i++) replaceStamp(store, st, local[i].x, local[i].y);
          } else {
            for (let i = 1; i < local.length; i++) {
              const a = local[i - 1];
              const b = local[i];
              const steps = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / crSpacing));
              for (let k = 1; k <= steps; k++) {
                replaceStamp(store, st, a.x + ((b.x - a.x) * k) / steps, a.y + ((b.y - a.y) * k) / steps);
              }
            }
          }
          store.exportTo(id.data, nw);
        } else if (op.tool === 'stamp') {
          if (op.image !== undefined && op.pattern !== undefined)
            throw new Error('strokePath stamp: takes `image` (1:1 aligned source) or `pattern` (repeating tile), not both');
          if (op.pattern !== undefined && typeof op.pattern !== 'string')
            throw new Error('strokePath stamp: pattern must be a project-relative tile path');
          if (op.pattern === undefined && (typeof op.image !== 'string' || !op.image))
            throw new Error('strokePath stamp: needs image (1:1 aligned source) or pattern (repeating tile) — stage one with importImage');
          const srcRel = (op.pattern ?? op.image)!;
          const abs = resolve(root, srcRel);
          if (!(abs + '').startsWith(resolve(root) + sep))
            throw new Error('strokePath stamp: source must live inside the project (the loader path-jails outside files)');
          if (!existsSync(abs)) throw new Error(`strokePath stamp: no such image "${srcRel}"`);
          const { RasterStore } = await import('./paint/tiles.js');
          const store = new RasterStore(nw, nh);
          store.loadFrom(id.data, nw);
          const { loadImage: loadSrc } = await import('@napi-rs/canvas');
          const { restoreStamp } = await import('./paint/restore.js');
          const simg = await loadSrc(abs);
          const scv = createCanvas(simg.width, simg.height);
          const sctx = scv.getContext('2d');
          sctx.drawImage(simg, 0, 0);
          const sid = sctx.getImageData(0, 0, simg.width, simg.height);
          const srcBuf = new Uint8ClampedArray(nw * nh * 4);
          if (op.pattern !== undefined) {
            // the pattern stamp: the tile repeats in DOC space — the layer
            // transform maps local px to doc (flips included; rotation and
            // anisotropic scales are rejected above). Aligned anchors the
            // grid at the doc origin; unaligned at the stroke's first point
            // (the doc px of local[0]). Nearest doc px samples the tile.
            const tw = simg.width;
            const th = simg.height;
            const toDocX = (lx: number): number => (t?.flipX ? nw - (lx + 0.5) : lx + 0.5) * sx + (t?.x ?? 0);
            const toDocY = (ly: number): number => (t?.flipY ? nh - (ly + 0.5) : ly + 0.5) * sy + (t?.y ?? 0);
            let ax = 0;
            let ay = 0;
            if (op.aligned === false) {
              ax = Math.round(toDocX(local[0].x));
              ay = Math.round(toDocY(local[0].y));
            }
            for (let y = 0; y < nh; y++) {
              const row = (((Math.round(toDocY(y)) - ay) % th) + th) % th;
              for (let x = 0; x < nw; x++) {
                const col = (((Math.round(toDocX(x)) - ax) % tw) + tw) % tw;
                srcBuf.set(sid.data.subarray((row * tw + col) * 4, (row * tw + col) * 4 + 4), (y * nw + x) * 4);
              }
            }
          } else {
            // the headless history brush — the source keeps its own origin;
            // pixels outside it stay transparent
            const cw = Math.min(nw, simg.width);
            const ch = Math.min(nh, simg.height);
            for (let y = 0; y < ch; y++) {
              srcBuf.set(sid.data.subarray(y * simg.width * 4, (y * simg.width + cw) * 4), y * nw * 4);
            }
          }
          const tol = op.tolerance;
          const st: import('./paint/restore.js').RestoreStroke = {
            src: srcBuf,
            srcW: nw,
            mode: op.stampMode ?? 'normal',
            radius: localSize / 2,
            hardness: Math.min(1, Math.max(0, op.hardness ?? 0.65)),
            alphaScale: Math.min(1, Math.max(0, op.opacity ?? 1)),
            selLocal,
            ...(typeof tol === 'number' && Number.isFinite(tol) && tol > 0 ? { tolerance: Math.min(1, tol) } : {}),
          };
          const stampSpacing = Math.max(1, localSize * 0.15);
          restoreStamp(store, st, local[0].x, local[0].y);
          for (let i = 1; i < local.length; i++) {
            const a = local[i - 1];
            const b = local[i];
            const steps = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / stampSpacing));
            for (let k = 1; k <= steps; k++) {
              restoreStamp(store, st, a.x + ((b.x - a.x) * k) / steps, a.y + ((b.y - a.y) * k) / steps);
            }
          }
          store.exportTo(id.data, nw);
        } else if (op.tool === 'background-eraser') {
          if (op.limits === 'find-edges')
            throw new Error("strokePath background-eraser: limits 'find-edges' is the color-replace edge preview — accepts contiguous/discontiguous");
          const { RasterStore } = await import('./paint/tiles.js');
          const store = new RasterStore(nw, nh);
          store.loadFrom(id.data, nw);
          // the shared kernel — the editor's interactive tool stamps through
          // the same dab math (src/paint/erase.ts)
          const { eraseStamp } = await import('./paint/erase.js');
          const st: import('./paint/erase.js').EraseStroke = {
            settings: {
              sampling: op.sampling === 'once' || op.sampling === 'background' ? op.sampling : 'continuous',
              limits: op.limits === 'discontiguous' ? 'discontiguous' : 'contiguous',
              tolerance: Math.min(1, Math.max(0, op.tolerance ?? 0.5)),
              antiAlias: true,
              color: op.color ?? [0, 0, 0],
              protectForeground: op.protectForeground === true,
              background: op.background ?? [255, 255, 255],
            },
            pre: new Uint8ClampedArray(id.data), // matching reads pre-stroke pixels
            preW: nw,
            once: null,
            radius: localSize / 2,
            hardness: Math.min(1, Math.max(0, op.hardness ?? 0.65)),
            alphaScale: Math.min(1, Math.max(0, op.opacity ?? 1)),
            selLocal,
          };
          const beSpacing = Math.max(1, localSize * 0.15);
          eraseStamp(store, st, local[0].x, local[0].y);
          for (let i = 1; i < local.length; i++) {
            const a = local[i - 1];
            const b = local[i];
            const steps = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / beSpacing));
            for (let k = 1; k <= steps; k++) {
              eraseStamp(store, st, a.x + ((b.x - a.x) * k) / steps, a.y + ((b.y - a.y) * k) / steps);
            }
          }
          store.exportTo(id.data, nw);
        } else {
          const { RasterStore } = await import('./paint/tiles.js');
          const store = new RasterStore(nw, nh);
          store.loadFrom(id.data, nw);
          // convolution family — the same kernels the editor's brush calls
          const { convStamp } = await import('./paint/conv.js');
          const strength = Math.min(1, Math.max(0, op.strength ?? 0.5));
          const st: import('./paint/conv.js').ConvStroke = {
            // v2 brush specs never reach here (they forward above), so the
            // legacy tool is always present on this path
            kind: op.tool as NonNullable<typeof op.tool>,
            radius: Math.max(1, localSize / 2),
            strength,
            spacing: Math.max(2, localSize * 0.15),
            last: null, selLocal,
            before: new Map(), touched: new Set(),
            tip: null, tipW: 0, tipH: 0,
          };
          convStamp(store, st, local[0].x, local[0].y);
          for (let i = 1; i < local.length; i++) {
            const a = local[i - 1];
            const b = local[i];
            const steps = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / st.spacing));
            for (let k = 1; k <= steps; k++) {
              convStamp(store, st, a.x + ((b.x - a.x) * k) / steps, a.y + ((b.y - a.y) * k) / steps);
            }
          }
          store.exportTo(id.data, nw);
        }
      }
      ctx.putImageData(id, 0, 0);
      writeProjectFile(root, relFile, cv.encodeSync('png'));
      console.error(`strokePath ${op.id}: ${op.tool}${target === 'mask' ? '→mask' : ''} over ${polys.reduce((s, q) => s + q.length, 0)} pts (${polys.length} 子路径)`);
      break;
    }
    case 'paintGradient': {
      const layer = m.layers[findIndex(m, op.id)];
      if (layer.kind !== 'image' || !layer.imageFile) throw new Error('paintGradient: needs an image layer');
      if (layer.transform?.rotation) throw new Error('paintGradient: rotated layers are not paint-targetable');
      const [c0, c1] = op.colors ?? [[0, 0, 0], [255, 255, 255]];
      const { loadImage } = await import('@napi-rs/canvas');
      const img = await loadImage(resolve(root, layer.imageFile));
      const cv = createCanvas(img.width, img.height);
      const ctx = cv.getContext('2d');
      ctx.drawImage(img, 0, 0);
      const id = ctx.getImageData(0, 0, img.width, img.height);
      const d = id.data;
      const t = layer.transform;
      const nw = img.width, nh = img.height;
      const sx = (t?.width ?? nw) / nw;
      const sy = (t?.height ?? nh) / nh;
      if (Math.abs(sx - sy) > 1e-6) throw new Error('paintGradient: anisotropic transform — not paint-targetable');
      const toLocal = (p: { x: number; y: number }): { x: number; y: number } => {
        let lx = (p.x - (t?.x ?? 0)) / sx;
        let ly = (p.y - (t?.y ?? 0)) / sy;
        if (t?.flipX) lx = nw - lx;
        if (t?.flipY) ly = nh - ly;
        return { x: lx, y: ly };
      };
      const a = toLocal(op.from);
      const b = toLocal(op.to);
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const len2 = dx * dx + dy * dy || 1;
      const rlen = Math.sqrt(len2);
      const radial = op.type === 'radial';
      const rev = op.reverse === true;
      // the gradient tool's own math (fg→bg ramp; transparent pixels the
      // ramp touches become opaque, exactly like the interactive drag) —
      // or its multi-stop twin when `stops` is given
      const stops = op.stops?.length
        ? (await import('./paint/ramp.js')).sortStops(
          op.stops.map((st) => {
            if (typeof st.pos !== 'number' || !Number.isFinite(st.pos) || st.pos < 0 || st.pos > 1)
              throw new Error('paintGradient stops: pos must be in 0..1');
            if (st.alpha !== undefined && (typeof st.alpha !== 'number' || st.alpha < 0 || st.alpha > 1))
              throw new Error('paintGradient stops: alpha must be in 0..1');
            return st;
          }),
        )
        : null;
      const { evalRamp } = await import('./paint/ramp.js');
      for (let y = 0; y < nh; y++) {
        for (let x = 0; x < nw; x++) {
          const i = (y * nw + x) * 4;
          let tt = radial
            ? Math.min(1, Math.max(0, Math.hypot(x + 0.5 - a.x, y + 0.5 - a.y) / rlen))
            : Math.min(1, Math.max(0, ((x + 0.5 - a.x) * dx + (y + 0.5 - a.y) * dy) / len2));
          if (rev) tt = 1 - tt;
          if (stops) {
            const [rr, gg, bb, aa] = evalRamp(stops, tt);
            d[i] = rr;
            d[i + 1] = gg;
            d[i + 2] = bb;
            d[i + 3] = aa;
          } else {
            d[i] = Math.round(c0[0] + (c1[0] - c0[0]) * tt);
            d[i + 1] = Math.round(c0[1] + (c1[1] - c0[1]) * tt);
            d[i + 2] = Math.round(c0[2] + (c1[2] - c0[2]) * tt);
            if (d[i + 3] === 0) d[i + 3] = 255;
          }
        }
      }
      ctx.putImageData(id, 0, 0);
      writeProjectFile(root, layer.imageFile, cv.encodeSync('png'));
      console.error(`paintGradient ${op.id}: ${op.type ?? 'linear'} ramp applied`);
      break;
    }
    case 'paintBucket': {
      const layer = m.layers[findIndex(m, op.id)];
      if (layer.kind !== 'image' || !layer.imageFile) throw new Error('paintBucket: needs an image layer');
      if (layer.transform?.rotation) throw new Error('paintBucket: rotated layers are not paint-targetable');
      const { loadImage } = await import('@napi-rs/canvas');
      const img = await loadImage(resolve(root, layer.imageFile));
      const cv = createCanvas(img.width, img.height);
      const ctx = cv.getContext('2d');
      ctx.drawImage(img, 0, 0);
      const id = ctx.getImageData(0, 0, img.width, img.height);
      const d = id.data;
      const t = layer.transform;
      const nw = img.width, nh = img.height;
      const sx = (t?.width ?? nw) / nw;
      const sy = (t?.height ?? nh) / nh;
      if (Math.abs(sx - sy) > 1e-6) throw new Error('paintBucket: anisotropic transform — not paint-targetable');
      // doc px → layer-local (the same mapping rules as paintGradient)
      let lx = (op.at.x - (t?.x ?? 0)) / sx;
      let ly = (op.at.y - (t?.y ?? 0)) / sy;
      if (t?.flipX) lx = nw - lx;
      if (t?.flipY) ly = nh - ly;
      const seedX = Math.floor(lx);
      const seedY = Math.floor(ly);
      if (seedX < 0 || seedY < 0 || seedX >= nw || seedY >= nh) throw new Error('paintBucket: at is outside the layer');
      const { bucketRegion, applyBucket } = await import('./paint/bucket.js');
      const region = bucketRegion(d, nw, nh, seedY * nw + seedX, {
        tolerance: op.tolerance ?? 32 / 255,
        contiguous: op.contiguous ?? true,
        gapClose: op.gapClose ?? 0,
        expand: op.expand ?? 0,
      });
      const color = op.color ?? [d[(seedY * nw + seedX) * 4], d[(seedY * nw + seedX) * 4 + 1], d[(seedY * nw + seedX) * 4 + 2]];
      if (layer.lockAlpha) {
        // 锁定透明像素 (T14): transparent pixels stay untouched
        const pre = new Uint8ClampedArray(d);
        applyBucket(d, nw, nh, region, color);
        for (let i = 0; i < d.length; i += 4) {
          if (pre[i + 3] === 0 && d[i + 3] !== 0) {
            d[i] = pre[i];
            d[i + 1] = pre[i + 1];
            d[i + 2] = pre[i + 2];
            d[i + 3] = pre[i + 3];
          }
        }
      } else {
        applyBucket(d, nw, nh, region, color);
      }
      ctx.putImageData(id, 0, 0);
      writeProjectFile(root, layer.imageFile, cv.encodeSync('png'));
      console.error(`paintBucket ${op.id}: filled at ${op.at.x},${op.at.y}`);
      break;
    }
    case 'lassoFill': {
      const layer = m.layers[findIndex(m, op.id)];
      if (layer.kind !== 'image' || !layer.imageFile) throw new Error('lassoFill: needs an image layer');
      if (layer.transform?.rotation) throw new Error('lassoFill: rotated layers are not paint-targetable');
      if (!op.points?.length || op.points.length < 3) throw new Error('lassoFill: needs a polygon (≥3 points)');
      const { loadImage } = await import('@napi-rs/canvas');
      const img = await loadImage(resolve(root, layer.imageFile));
      const cv = createCanvas(img.width, img.height);
      const ctx = cv.getContext('2d');
      ctx.drawImage(img, 0, 0);
      const id = ctx.getImageData(0, 0, img.width, img.height);
      const d = id.data;
      const t = layer.transform;
      const nw = img.width, nh = img.height;
      const sx = (t?.width ?? nw) / nw;
      const sy = (t?.height ?? nh) / nh;
      if (Math.abs(sx - sy) > 1e-6) throw new Error('lassoFill: anisotropic transform — not paint-targetable');
      const { rasterizeSubpathsCoverage } = await import('./paint/pathfill.js');
      const localPts = op.points.map((q) => {
        let lx = (q.x - (t?.x ?? 0)) / sx;
        let ly = (q.y - (t?.y ?? 0)) / sy;
        if (t?.flipX) lx = nw - lx;
        if (t?.flipY) ly = nh - ly;
        return { x: lx, y: ly };
      });
      const cov = rasterizeSubpathsCoverage([{ op: 'combine', points: localPts }], nw, nh);
      if (!cov) throw new Error('lassoFill: the polygon rasterizes to nothing');
      const [r, g, b] = op.color ?? [0, 0, 0];
      const lockAlpha = layer.lockAlpha === true;
      for (let i = 0, q = 0; i < cov.length; i++, q += 4) {
        if (cov[i] <= 0) continue;
        if (lockAlpha && d[q + 3] === 0) continue;
        d[q] = r;
        d[q + 1] = g;
        d[q + 2] = b;
        d[q + 3] = 255;
      }
      ctx.putImageData(id, 0, 0);
      writeProjectFile(root, layer.imageFile, cv.encodeSync('png'));
      console.error(`lassoFill ${op.id}: ${op.points.length}-point polygon filled`);
      break;
    }
    case 'erasePathAt': {
      const p = m.paths?.find((q) => q.id === op.pathId);
      if (!p) throw new Error(`erasePathAt: no path "${op.pathId}"`);
      if (!(op.radius >= 0) || !Number.isFinite(op.radius)) throw new Error('erasePathAt: radius must be a finite number ≥ 0');
      const { splitSubpathAtRadius } = await import('./paint/pathfill.js');
      let hit = false;
      const next: Array<{ op: PathOp; points: Array<{ x: number; y: number; width?: number }> }> = [];
      for (const sp of p.subpaths) {
        const runs = splitSubpathAtRadius(sp.points as Array<{ x: number; y: number; width?: number }>, op.at, op.radius);
        if (runs === null) {
          next.push(sp as { op: PathOp; points: Array<{ x: number; y: number; width?: number }> });
          continue;
        }
        hit = true;
        for (const run of runs) next.push({ op: 'combine', points: run });
      }
      if (!hit) break; // nothing inside the circle: an honest no-op
      if (next.length > 0) p.subpaths = next as typeof p.subpaths;
      else if (m.paths) m.paths = m.paths.filter((q) => q.id !== op.pathId);
      console.error(`erasePathAt ${op.pathId}: split at ${op.at.x},${op.at.y}`);
      break;
    }
    case 'paintPowerStroke': {
      const layer = m.layers[findIndex(m, op.id)];
      if (layer.kind !== 'image' || !layer.imageFile) throw new Error('paintPowerStroke: needs an image layer');
      if (layer.transform?.rotation) throw new Error('paintPowerStroke: rotated layers are not paint-targetable');
      const { loadImage } = await import('@napi-rs/canvas');
      const img = await loadImage(resolve(root, layer.imageFile));
      const cv = createCanvas(img.width, img.height);
      const ctx = cv.getContext('2d');
      ctx.drawImage(img, 0, 0);
      const id = ctx.getImageData(0, 0, img.width, img.height);
      const d = id.data;
      const t = layer.transform;
      const nw = img.width, nh = img.height;
      const sx = (t?.width ?? nw) / nw;
      const sy = (t?.height ?? nh) / nh;
      if (Math.abs(sx - sy) > 1e-6) throw new Error('paintPowerStroke: anisotropic transform — not paint-targetable');
      const toLocal = (q: { x: number; y: number }): { x: number; y: number; width?: number } => {
        let lx = (q.x - (t?.x ?? 0)) / sx;
        let ly = (q.y - (t?.y ?? 0)) / sy;
        if (t?.flipX) lx = nw - lx;
        if (t?.flipY) ly = nh - ly;
        return { x: lx, y: ly, ...(q as { width?: number }).width !== undefined ? { width: (q as { width?: number }).width } : {} };
      };
      // the ribbons: inline points, or the stored path's subpaths (each
      // stroked separately, 描边路径 semantics)
      const size = op.size ?? 8;
      let polys: Array<Array<{ x: number; y: number; width?: number }>>;
      if (op.pathId) {
        const p = m.paths?.find((q) => q.id === op.pathId);
        if (!p) throw new Error(`paintPowerStroke: no path "${op.pathId}"`);
        polys = p.subpaths.map((sp) => sp.points.map(toLocal));
      } else {
        if (!op.points?.length) throw new Error('paintPowerStroke: needs points or pathId');
        polys = [op.points.map(toLocal)];
      }
      const { powerStrokeCoverage } = await import('./paint/pathfill.js');
      const acc = new Float32Array(nw * nh);
      for (const poly of polys) {
        if (poly.length === 0) continue;
        const cov = powerStrokeCoverage(poly, nw, nh, size);
        if (!cov) continue;
        for (let i = 0; i < acc.length; i++) {
          if (cov[i] > acc[i]) acc[i] = cov[i];
        }
      }
      const [r, g, b] = op.color ?? [0, 0, 0];
      const opa = Math.min(1, Math.max(0, op.opacity ?? 1));
      const lockAlpha = layer.lockAlpha === true;
      for (let i = 0, q = 0; i < acc.length; i++, q += 4) {
        const c = acc[i] * opa;
        if (c <= 0) continue;
        if (lockAlpha && d[q + 3] === 0) continue;
        // normal (over) composite of the colour at coverage×opacity
        const sa = c;
        const da = d[q + 3] / 255;
        const oa = sa + da * (1 - sa);
        if (oa <= 0) continue;
        d[q] = Math.round((r * sa + d[q] * da * (1 - sa)) / oa);
        d[q + 1] = Math.round((g * sa + d[q + 1] * da * (1 - sa)) / oa);
        d[q + 2] = Math.round((b * sa + d[q + 2] * da * (1 - sa)) / oa);
        d[q + 3] = Math.round(oa * 255);
      }
      ctx.putImageData(id, 0, 0);
      writeProjectFile(root, layer.imageFile, cv.encodeSync('png'));
      console.error(`paintPowerStroke ${op.id}: ${polys.length} ribbon(s) stroked`);
      break;
    }
    case 'faceFit': {
      // P4.3: the dense read + fit — matte, field, palette, light grid,
      // geometry — stored as the layer's `faceFit` parameters (v14)
      const layer = m.layers[findIndex(m, op.id)];
      if (layer.kind !== 'image' || !layer.imageFile) throw new Error('faceFit: needs an image layer with pixels');
      const { fitFace } = await import('./paint/face-fit.js');
      const modelRoot = op.modelRoot ?? process.env.COMPO_MODELS ?? resolve('models');
      // the matte: PNG bytes → a raw W*H map (the fit module is canvas-free)
      const matteRaw = await (async () => {
        const { mlSubjectMatte } = await import('./ml-matte.js');
        const { loadImage: loadImg } = await import('@napi-rs/canvas');
        const res = await mlSubjectMatte(new Uint8Array(readFileSync(resolve(root, layer.imageFile!))), modelRoot, 'u2net');
        if (!res) return null;
        const mImg = await loadImg(res.matte as unknown as Buffer);
        const mc = createCanvas(mImg.width, mImg.height);
        mc.getContext('2d').drawImage(mImg, 0, 0);
        const md = mc.getContext('2d').getImageData(0, 0, mImg.width, mImg.height).data;
        const raw = new Uint8Array(mImg.width * mImg.height);
        for (let i = 0; i < raw.length; i++) raw[i] = md[i * 4];
        return raw;
      })();
      // landmarks: the native CLI when present (best geometry), else the
      // pure-TS fallback rows
      let landmarks: Array<[number, number]> | undefined;
      const engine = findNativeEngine();
      if (engine) {
        try {
          const tmpPng = resolve(root, layer.imageFile!);
          const res = spawnSync(engine, ['facelandmarks', tmpPng], { encoding: 'utf8' });
          if (res.status === 0) {
            const faces = JSON.parse(res.stdout) as Array<{ landmarks: number[][] }>;
            if (faces[0]?.landmarks?.length >= 5) {
              const l = faces[0].landmarks;
              landmarks = [[l[0][0], l[0][1]], [l[1][0], l[1][1]], [l[2][0], l[2][1]], [l[3][0], l[3][1]], [l[4][0], l[4][1]]];
            }
          }
        } catch { /* the pure-TS rows serve */ }
      }
      const { loadImage: loadImg2 } = await import('@napi-rs/canvas');
      const pimg = await loadImg2(resolve(root, layer.imageFile!));
      const pcv = createCanvas(pimg.width, pimg.height);
      pcv.getContext('2d').drawImage(pimg, 0, 0);
      const pix = { W: pimg.width, H: pimg.height, data: pcv.getContext('2d').getImageData(0, 0, pimg.width, pimg.height).data };
      // the face-parsing label map: once per fit (~120ms CPU), null when
      // the model is absent — the walks then serve (see the manual ledger)
      let parse: { W: number; H: number; labels: Uint8Array } | undefined;
      try {
        const { parseFaceLabels } = await import('./ml-parse.js');
        parse = (await parseFaceLabels(pix, modelRoot)) ?? undefined;
      } catch { /* the walks serve */ }
      const data = fitFace(pix, matteRaw, { modelRoot, landmarks, parse });
      layer.faceFit = data as unknown as Record<string, unknown>;
      if (m.version < 24) m.version = 24;
      console.error(`faceFit ${op.id}: fitted (palette + ${data.gcols}×${data.grows} grid, ${data.landmarksUsed ? 'YuNet rows' : 'measured rows'}, ${data.outline?.length ?? 0} outline anchors)`);
      break;
    }
    case 'faceParse': {
      const layer = m.layers[findIndex(m, op.id)];
      if (layer.kind !== 'image' || !layer.imageFile) throw new Error('faceParse: needs an image layer with pixels');
      const modelRoot = op.modelRoot ?? process.env.COMPO_MODELS ?? resolve('models');
      const { loadImage: loadImg3 } = await import('@napi-rs/canvas');
      const pimg = await loadImg3(resolve(root, layer.imageFile));
      const pcv = createCanvas(pimg.width, pimg.height);
      const pcx = pcv.getContext('2d');
      pcx.drawImage(pimg, 0, 0);
      const { parseFaceLabels, FACE_PARSE_MODEL } = await import('./ml-parse.js');
      if (!existsSync(resolve(modelRoot, FACE_PARSE_MODEL))) {
        throw new Error(`faceParse: the parsing model is not installed (${resolve(modelRoot, FACE_PARSE_MODEL)}). Fetch it: curl -sL https://huggingface.co/thedemons/mirayu-models/resolve/main/bisenet-resnet18-celebamask/bisenet_resnet18.onnx -o models/face-parse-r18.onnx (the model is tracked in the repo and ships in the installer; where huggingface.co does not answer, the same path on hf-mirror.com serves it)`);
      }
      let W = pimg.width, H = pimg.height, x0 = 0, y0 = 0;
      let pixels = pcx.getImageData(0, 0, W, H).data;
      if (op.rect) {
        [x0, y0, W, H] = op.rect;
        if (![x0, y0, W, H].every(Number.isInteger) || x0 < 0 || y0 < 0 || W < 1 || H < 1 || x0 + W > pimg.width || y0 + H > pimg.height) {
          throw new Error(`faceParse: rect must be [x0, y0, w, h] whole pixels inside the ${pimg.width}×${pimg.height} layer (got ${JSON.stringify(op.rect)})`);
        }
        pixels = pcx.getImageData(x0, y0, W, H).data;
      }
      const box = await parseFaceLabels({ W, H, data: pixels }, modelRoot);
      if (!box) throw new Error('faceParse: the model did not serve a label map');
      // the stored map always covers the whole layer: a parse of a box is
      // set back in place, background around it
      const labels = op.rect ? new Uint8Array(pimg.width * pimg.height) : box.labels;
      if (op.rect) for (let y = 0; y < H; y++) labels.set(box.labels.subarray(y * W, (y + 1) * W), (y0 + y) * pimg.width + x0);
      const { rleEncodeFaceParse, faceParseCensus } = await import('./paint/face-parse-core.js');
      const rle = rleEncodeFaceParse(labels);
      layer.faceParse = { W: pimg.width, H: pimg.height, rle };
      if (m.version < 20) m.version = 20;
      const census = faceParseCensus(labels).slice(0, 5).map((c) => `c${c.cls}:${c.pct}%`).join(' ');
      console.error(`faceParse ${op.id}: parsed ${op.rect ? `the box ${x0},${y0} ${W}×${H} of` : ''} (${pimg.width}×${pimg.height}, ${rle.length / 2} runs; top: ${census})`);
      break;
    }
    case 'faceRender': {
      // P4.3: render the fitted face into `into`'s raster — the pixels are
      // generated by the analytic pipeline × the fitted parameters
      const src = m.layers[findIndex(m, op.id)];
      if (!src.faceFit) throw new Error('faceRender: the source layer carries no faceFit (faceFit first)');
      const into = m.layers[findIndex(m, op.into)];
      if (into.kind !== 'image') throw new Error('faceRender: into must be an image layer');
      const fit = src.faceFit as unknown as import('./paint/face-fit.js').FaceFitData;
      const w = op.w ?? fit.W;
      const h = op.h ?? fit.H;
      if (!into.imageFile) {
        const rel = `images/${op.into}.png`;
        writeBlankPng(root, rel, w, h);
        into.imageFile = rel;
      }
      const { loadImage } = await import('@napi-rs/canvas');
      const img = await loadImage(resolve(root, into.imageFile));
      const nw = Math.max(img.width, w), nh = Math.max(img.height, h);
      const cv = createCanvas(nw, nh);
      const ctx = cv.getContext('2d');
      ctx.clearRect(0, 0, nw, nh);
      const rid = ctx.getImageData(0, 0, nw, nh);
      const { renderHead } = await import('./paint/facetemplate.js');
      const { scaleFit } = await import('./paint/face-fit.js');
      const sfit = scaleFit(fit, nw, nh);
      const { headSpecFromFit } = await import('./paint/face-fit.js');
      renderHead(rid.data, nw, nh, {
        w: nw, h: nh, mode: 'render', turn: 0, lightDeg: 90, elev: 25, ambient: 0.62,
        ...headSpecFromFit(sfit),
      });
      ctx.putImageData(rid, 0, 0);
      writeProjectFile(root, into.imageFile, cv.encodeSync('png'));
      console.error(`faceRender ${op.into}: the fitted face rendered (${nw}×${nh})`);
      break;
    }
    case 'faceOutline': {
      // the master workflow's L1: the measured geometry as the LINE ART
      // layer — the same fitted tables the renderer consumes, drawn as
      // two-weight ink (light guides, dark contours) over the photo's own
      // paper tone. The geometry gate: over the photo at ~0.55 opacity,
      // lines hugging the edges = colour may proceed.
      const src = m.layers[findIndex(m, op.id)];
      if (!src.faceFit) throw new Error('faceOutline: the source layer carries no faceFit (faceFit first)');
      const into = m.layers[findIndex(m, op.into)];
      if (into.kind !== 'image') throw new Error('faceOutline: into must be an image layer');
      const fit = src.faceFit as unknown as import('./paint/face-fit.js').FaceFitData;
      const w = op.w ?? fit.W;
      const h = op.h ?? fit.H;
      if (!into.imageFile) {
        const rel = `images/${op.into}.png`;
        writeBlankPng(root, rel, w, h);
        into.imageFile = rel;
      }
      const { loadImage } = await import('@napi-rs/canvas');
      const img = await loadImage(resolve(root, into.imageFile));
      const nw = Math.max(img.width, w), nh = Math.max(img.height, h);
      const cv = createCanvas(nw, nh);
      const ctx = cv.getContext('2d');
      ctx.clearRect(0, 0, nw, nh);
      const rid = ctx.getImageData(0, 0, nw, nh);
      const { scaleFit } = await import('./paint/face-fit.js');
      const sfit = scaleFit(fit, nw, nh);
      const { headSpecFromFit } = await import('./paint/face-fit.js');
      const { drawFaceOutline } = await import('./paint/face-outline.js');
      drawFaceOutline(rid.data, nw, nh, {
        w: nw, h: nh, ...headSpecFromFit(sfit),
        paper: fit.paper ?? [244, 241, 236], guides: op.guides,
      });
      ctx.putImageData(rid, 0, 0);
      writeProjectFile(root, into.imageFile, cv.encodeSync('png'));
      console.error(`faceOutline ${op.into}: the line-art layer drawn (${nw}×${nh}, guides=${op.guides !== false})`);
      break;
    }
    case 'planStrokes': {
      // P4.3: plan the face-detail strokes from `id`'s faceFit — strokes as
      // data on `into`, materialized through the shared v2 core
      const src = m.layers[findIndex(m, op.id)];
      if (!src.faceFit) throw new Error('planStrokes: the source layer carries no faceFit (faceFit first)');
      const into = m.layers[findIndex(m, op.into)];
      if (into.kind !== 'image') throw new Error('planStrokes: into must be an image layer');
      const fit = src.faceFit as unknown as import('./paint/face-fit.js').FaceFitData;
      const { planStrokesForFace, scaleFit } = await import('./paint/face-fit.js');
      // the plan lands in canvas space — scale the fit to the canvas first
      const sfit = scaleFit(fit, m.canvas.width, m.canvas.height);
      const strokes = planStrokesForFace(sfit, op.seed ?? 20261117, {
        hairStrands: op.hairStrands, hairLocks: op.hairLocks, flyaways: op.flyaways, glints: op.glints,
      });
      const existing = (into.strokes ?? []) as Array<Record<string, unknown>>;
      if (existing.length + strokes.length > 10_000) throw new Error('planStrokes: the combined strokes exceed the 10_000 cap');
      into.strokes = [...existing, ...stampRecords(strokes as unknown as Array<Record<string, unknown>>)];
      if (m.version < 13) m.version = 13;
      if (!into.imageFile) {
        const rel = `images/${op.into}.png`;
        writeBlankPng(root, rel, m.canvas.width, m.canvas.height);
        into.imageFile = rel;
      }
      await replayStrokes(root, into, into.strokes as Array<Record<string, unknown>>, existing.length);
      console.error(`planStrokes ${op.into}: ${strokes.length} strokes planned + replayed`);
      break;
    }
    case 'faceDetail': {
      // LOCAL HIGH-RESOLUTION REPAINT: the fitted frame re-rendered at
      // scale×, the named regions box-averaged back onto `into`'s raster
      const src = m.layers[findIndex(m, op.id)];
      if (!src.faceFit) throw new Error('faceDetail: the source layer carries no faceFit (faceFit first)');
      const into = m.layers[findIndex(m, op.into)];
      if (into.kind !== 'image' || !into.imageFile) throw new Error('faceDetail: into must be an image layer with pixels (faceRender first)');
      const fit = src.faceFit as unknown as import('./paint/face-fit.js').FaceFitData;
      const { loadImage } = await import('@napi-rs/canvas');
      const img = await loadImage(resolve(root, into.imageFile));
      const cv = createCanvas(img.width, img.height);
      const ctx = cv.getContext('2d');
      ctx.drawImage(img, 0, 0);
      const rid = ctx.getImageData(0, 0, img.width, img.height);
      const { faceDetailRender } = await import('./paint/face-fit.js');
      const regions = op.regions ?? ['eyeL', 'eyeR', 'earL', 'earR', 'mouth', 'nose'];
      faceDetailRender(rid.data, img.width, img.height, fit, regions, op.scale ?? 3);
      ctx.putImageData(rid, 0, 0);
      writeProjectFile(root, into.imageFile, cv.encodeSync('png'));
      console.error(`faceDetail ${op.into}: ${regions.join(',')} re-rendered at ${op.scale ?? 3}×`);
      break;
    }
    case 'convStrokes': {
      // v16 convolution-as-data: append the records to the layer's `conv`
      // AND materialize them in list order through the shared TS kernels —
      // the layer PNG is the rasterization of the list, the same contract
      // as layer.strokes (paint engine v2). smudge carries its colour
      // buffer dab-to-dab, so order IS the semantics.
      const layer = m.layers[findIndex(m, op.id)];
      if (layer.kind !== 'image' || !layer.imageFile) throw new Error('convStrokes: needs an image layer with pixels');
      if (layer.transform?.rotation) throw new Error('convStrokes: rotated layers are not paint-targetable');
      if (!Array.isArray(op.strokes) || op.strokes.length === 0) throw new Error('convStrokes: strokes must be a non-empty array');
      const TOOLS = ['blur', 'smudge', 'warp', 'dodge', 'burn', 'sponge'];
      for (const cr of op.strokes) {
        if (!TOOLS.includes(cr.tool)) throw new Error(`convStrokes: tool must be one of ${TOOLS.join('|')}`);
        if (!Array.isArray(cr.points) || cr.points.length === 0 || cr.points.length > LIMITS.maxConvPoints) {
          throw new Error(`convStrokes: points must be 1..${LIMITS.maxConvPoints}`);
        }
        if (typeof cr.size !== 'number' || !isFinite(cr.size) || cr.size < 1 || cr.size > 1000) throw new Error('convStrokes: size must be 1..1000 px');
        if (typeof cr.strength !== 'number' || !isFinite(cr.strength) || cr.strength < 0 || cr.strength > 1) throw new Error('convStrokes: strength must be 0..1');
      }
      if ((layer.conv?.length ?? 0) + op.strokes.length > LIMITS.maxConvRecords) {
        throw new Error(`convStrokes: the combined conv records exceed ${LIMITS.maxConvRecords}`);
      }
      await convMaterialize(root, layer, op.strokes);
      layer.conv = [...(layer.conv ?? []), ...op.strokes.map((cr) => ({ kind: 'conv' as const, ...cr })) as unknown as Array<Record<string, unknown>>];
      if (m.version < 16) m.version = 16;
      console.error(`convStrokes ${op.id}: +${op.strokes.length} conv records (${op.strokes.map((cr) => cr.tool).join(',')}) materialized`);
      break;
    }
    case 'softenBoundary': {
      // the face line's wall-1 pass: blur records walking the fit's
      // MEASURED silhouette edges — the crisp paint edge gains the
      // reference's soft-focus read, and the records persist like strokes
      const layer = m.layers[findIndex(m, op.id)];
      if (layer.kind !== 'image' || !layer.imageFile) throw new Error('softenBoundary: needs an image layer with pixels');
      const fitLayer = op.from ? m.layers[findIndex(m, op.from)] : layer;
      const fit = (fitLayer.faceFit ?? (op.from ? undefined : layer.faceFit)) as unknown as import('./paint/face-fit.js').FaceFitData | undefined;
      if (!fit) throw new Error('softenBoundary: no faceFit found (faceFit first, or name the fit layer with `from`)');
      const { planBoundarySoften } = await import('./paint/face-fit.js');
      const records = planBoundarySoften(fit, { size: op.size, strength: op.strength });
      if (!records.length) throw new Error('softenBoundary: the fit yielded no boundary walk (degenerate silhouette)');
      if ((layer.conv?.length ?? 0) + records.length > LIMITS.maxConvRecords) {
        throw new Error(`softenBoundary: the combined conv records exceed ${LIMITS.maxConvRecords}`);
      }
      await convMaterialize(root, layer, records);
      layer.conv = [...(layer.conv ?? []), ...records.map((cr) => ({ kind: 'conv' as const, ...cr })) as unknown as Array<Record<string, unknown>>];
      if (m.version < 16) m.version = 16;
      const pts = records.reduce((s, r) => s + r.points.length, 0);
      console.error(`softenBoundary ${op.id}: ${records.length} records / ${pts} boundary points materialized`);
      break;
    }
    case 'paintProcedural': {
      const layer = m.layers[findIndex(m, op.id)];
      if (layer.kind !== 'image' || !layer.imageFile) throw new Error('paintProcedural: needs an image layer');
      if (layer.transform?.rotation) throw new Error('paintProcedural: rotated layers are not paint-targetable');
      const { loadImage } = await import('@napi-rs/canvas');
      const img = await loadImage(resolve(root, layer.imageFile));
      const cv = createCanvas(img.width, img.height);
      const ctx = cv.getContext('2d');
      ctx.drawImage(img, 0, 0);
      const id = ctx.getImageData(0, 0, img.width, img.height);
      const d = id.data;
      const t = layer.transform;
      const nw = img.width, nh = img.height;
      const sx = (t?.width ?? nw) / nw;
      const sy = (t?.height ?? nh) / nh;
      if (Math.abs(sx - sy) > 1e-6) throw new Error('paintProcedural: anisotropic transform — not paint-targetable');
      const { proceduralRgba, compositeInto, validateSpec } = await import('./procedural.js');
      const spec = validateSpec(op);
      const rx = op.rect ? Math.max(0, Math.floor(op.rect.x / sx)) : 0;
      const ry = op.rect ? Math.max(0, Math.floor(op.rect.y / sy)) : 0;
      const rw = op.rect ? Math.min(nw - rx, Math.ceil(op.rect.w / sx)) : nw;
      const rh = op.rect ? Math.min(nh - ry, Math.ceil(op.rect.h / sy)) : nh;
      if (rw <= 0 || rh <= 0) throw new Error('paintProcedural: rect is empty after mapping into the layer');
      if ((spec.blend ?? 'paint') === 'paint') {
        // source-over the ramp into the existing pixels (subtle overlays keep
        // the underlying alpha — see compositeInto)
        compositeInto(d, nw, nh, spec, { x: rx, y: ry, w: rw, h: rh });
      } else {
        const { rgba } = proceduralRgba(rw, rh, spec);
        const preserve = (spec.alpha ?? 'preserve') === 'preserve';
        for (let y = 0; y < rh; y++) {
          for (let x = 0; x < rw; x++) {
            const si = (y * rw + x) * 4;
            const di = ((y + ry) * nw + (x + rx)) * 4;
            const da = d[di + 3] / 255;
            if (preserve && da <= 0) continue; // transparent stays transparent
            const pa = rgba[si + 3] / 255 * (preserve ? da : 1);
            d[di] = rgba[si];
            d[di + 1] = rgba[si + 1];
            d[di + 2] = rgba[si + 2];
            d[di + 3] = Math.round(pa * 255);
          }
        }
      }
      ctx.putImageData(id, 0, 0);
      writeProjectFile(root, layer.imageFile, cv.encodeSync('png'));
      console.error(`paintProcedural ${op.id}: ${op.kind} applied`);
      break;
    }
    case 'faceTemplate': {
      const { drawFaceTemplate, validateFaceSpec } = await import('./paint/facetemplate.js');
      const spec = validateFaceSpec({ w: op.w, h: op.h, turn: op.turn, lightDeg: op.lightDeg, mode: op.mode, ambient: op.ambient, contrast: op.contrast, elev: op.elev });
      const fcv = createCanvas(spec.w, spec.h);
      const fctx = fcv.getContext('2d');
      const idata = fctx.getImageData(0, 0, spec.w, spec.h);
      if (spec.mode === 'render') {
        const { renderHead } = await import('./paint/facetemplate.js');
        renderHead(idata.data, spec.w, spec.h, spec);
      } else {
        drawFaceTemplate(idata.data, spec.w, spec.h, spec);
      }
      fctx.putImageData(idata, 0, 0);
      const n = m.layers.filter((l) => l.id.startsWith('face-')).length;
      const fid = `face-${n + 1}`;
      const rel = `images/${fid}.png`;
      mkdirSync(dirname(resolve(root, rel)), { recursive: true });
      writeProjectFile(root, rel, fcv.encodeSync('png'));
      m.layers.push({ id: fid, kind: 'image', name: op.name ?? fid, imageFile: rel, transform: { x: op.x, y: op.y } });
      console.error(`faceTemplate ${fid}: ${spec.w}x${spec.h} turn=${spec.turn ?? 0} light=${spec.lightDeg ?? 0}`);
      break;
    }
    case 'applyLensProfile': {
      const layer = m.layers[findIndex(m, op.id)];
      if (layer.kind !== 'image' || !layer.imageFile) throw new Error('applyLensProfile: needs an image layer');
      const out = await rasterTransform(root, layer, op);
      console.error(`applyLensProfile ${op.id}: ${out.note}`);
      break;
    }
    case 'liquify': {
      const layer = m.layers[findIndex(m, op.id)];
      if (layer.kind !== 'image' || !layer.imageFile) throw new Error('liquify: needs an image layer');
      if (!Array.isArray(op.strokes) || !op.strokes.length) throw new Error('liquify: needs at least one stroke');
      const { loadImage } = await import('@napi-rs/canvas');
      const img = await loadImage(resolve(root, layer.imageFile));
      const cv = createCanvas(img.width, img.height);
      const ctx = cv.getContext('2d');
      ctx.drawImage(img, 0, 0);
      const id = ctx.getImageData(0, 0, img.width, img.height);
      const { LiquifyField, applyLiquifyToRGBA, autoCell } = await import('./paint/liquify.js');
      const cell = op.cell ?? autoCell(img.width, img.height);
      const field = new LiquifyField(0, 0, img.width, img.height, cell);
      for (const st of op.strokes) {
        if (!st || typeof st.tool !== 'string') throw new Error('liquify: every stroke needs a tool');
        if (!Number.isFinite(st.size) || st.size <= 0) throw new Error('liquify: stroke size must be > 0');
        field.applyStroke(st);
      }
      if (field.isIdentity()) {
        console.error(`liquify ${op.id}: identity field — nothing written`);
        break;
      }
      const out = applyLiquifyToRGBA(id.data, img.width, img.height, field);
      id.data.set(out);
      ctx.putImageData(id, 0, 0);
      writeProjectFile(root, layer.imageFile, cv.encodeSync('png'));
      console.error(`liquify ${op.id}: ${op.strokes.length} strokes, max shift ${field.maxDisplacement().toFixed(1)}px`);
      break;
    }
    case 'warp': {
      // four-corner free distortion, baked into a new layer PNG beside the
      // old one (same warp the editor's Ctrl-drag transform-box corner runs,
      // editor/src/distort.ts)
      const layer = m.layers[findIndex(m, op.id)];
      if (layer.kind !== 'image' || !layer.imageFile) throw new Error('warp: needs an image layer');
      if (layer.transform?.rotation) throw new Error('warp: layer rotation must be 0 — bake the rotation first');
      if (/\.(exr|hdr)$/i.test(layer.imageFile)) throw new Error('warp: deep layers are not supported');
      const out = await rasterTransform(root, layer, op);
      console.error(`warp ${op.id}: ${out.note}`);
      break;
    }
    case 'contentAwareScale': {
      // seam carving (Avidan-Shamir): low-energy seams removed/duplicated to
      // reach the target size — the placed scale resets (the new pixels ARE
      // the natural size at the same x/y). Same guards as warp.
      const layer = m.layers[findIndex(m, op.id)];
      if (layer.kind !== 'image' || !layer.imageFile) throw new Error('contentAwareScale: needs an image layer');
      if (layer.transform?.rotation) throw new Error('contentAwareScale: layer rotation must be 0 — bake the rotation first');
      if (/\.(exr|hdr)$/i.test(layer.imageFile)) throw new Error('contentAwareScale: deep layers are not supported');
      await rasterTransform(root, layer, op);
      break;
    }
    case 'contentAwareMove': {
      // PS's Content-Aware Move: the region's pixels paste at the destination
      // and the source hole content-aware fills — the fill runs BEFORE the
      // paste, so it never samples the moved object. Layer-pixel coordinates
      // (the transform stays untouched). Same guards as warp.
      const layer = m.layers[findIndex(m, op.id)];
      if (layer.kind !== 'image' || !layer.imageFile) throw new Error('contentAwareMove: needs an image layer');
      if (layer.transform?.rotation) throw new Error('contentAwareMove: layer rotation must be 0 — bake the rotation first');
      if (/\.(exr|hdr|dpx)$/i.test(layer.imageFile)) throw new Error('contentAwareMove: deep layers are not supported');
      await rasterTransform(root, layer, op);
      break;
    }
    case 'setMaskSource': {
      // live mask (v4): another layer's pixels gate this layer's alpha
      const layer = m.layers[findIndex(m, op.id)];
      if (layer.isGroup === true) throw new Error('setMaskSource: group layers cannot carry a live mask');
      if (op.sourceLayerId === null || op.sourceLayerId === undefined) {
        delete layer.maskSourceId;
        break;
      }
      if (op.sourceLayerId === op.id) throw new Error('setMaskSource: a layer cannot mask itself');
      const source = m.layers.find((l) => l.id === op.sourceLayerId);
      if (!source) throw new Error(`setMaskSource: unknown source layer "${op.sourceLayerId}"`);
      if (source.isGroup === true || source.kind !== 'image') {
        throw new Error('setMaskSource: the source must be a pixel layer');
      }
      // break any chain that would close a cycle through this link
      let cur = source;
      for (let hop = 0; hop < 256; hop++) {
        if (cur.maskSourceId === op.id) throw new Error('setMaskSource: this link would form a mask cycle');
        const next = cur.maskSourceId ? m.layers.find((l) => l.id === cur.maskSourceId) : undefined;
        if (!next) break;
        cur = next;
      }
      layer.maskSourceId = op.sourceLayerId;
      if (m.version < 4) m.version = 4; // live masks are the v4 addition
      break;
    }
    case 'importImage': {
      if (!op.as || /[\\/]/.test(op.as) || op.as.includes('..')) {
        throw new Error('importImage: "as" must be a bare file name — no path separators or ".."');
      }
      if ((op.source ? 1 : 0) + (op.fill ? 1 : 0) !== 1) {
        throw new Error('importImage: needs exactly one of source (external file to copy) or fill (procedural)');
      }
      if (op.fill) {
        checkFill(op.fill, 'importImage.fill');
        synthesizePng(root, resolve(root, `images/${op.as}.png`), op.fill);
      } else {
        const staged = await importExternal(root, op.as, op.source!);
        if (staged.deep) bumpDeep(m);
      }
      break;
    }
    case 'replaceImage': {
      const layer = m.layers[findIndex(m, op.id)];
      if (layer.kind !== 'image' || !layer.imageFile) {
        throw new Error(`replaceImage: "${op.id}" is not an image layer carrying pixels`);
      }
      if ((op.source ? 1 : 0) + (op.fill ? 1 : 0) !== 1) {
        throw new Error('replaceImage: needs exactly one of source or fill');
      }
      // overwrites the file in place — every layer sharing it picks up the new pixels
      const abs = resolve(root, layer.imageFile);
      if (op.fill) {
        checkFill(op.fill, 'replaceImage.fill');
        synthesizePng(root, abs, op.fill);
      } else {
        const ext = extname(op.source!).toLowerCase();
        const bytes = new Uint8Array(readFileSync(resolve(op.source!)));
        const info = pngInfo(bytes);
        const deep = ext === '.exr' || ext === '.hdr' || ext === '.dpx' || (info?.bitDepth === 16);
        if (deep) {
          if (ext === '.exr') await readExr(bytes);
          else if (ext === '.dpx') readDpx(bytes);
          else if (ext === '.hdr') readHdr(bytes);
          else await (await import('./png16.js')).decodePng16(bytes); // validate before writing
          // keep the file stem; the container may change with the depth
          const dir = layer.imageFile.slice(0, layer.imageFile.lastIndexOf('/') + 1);
          const base = layer.imageFile.slice(dir.length).replace(/\.[^.]+$/, '');
          const rel = `${dir}${base}${ext === '.exr' || ext === '.hdr' ? ext : '.png'}`;
          if (rel !== layer.imageFile) {
            // container changed: repoint every layer sharing the old asset, drop the old file
            for (const l of m.layers) {
              if (l.kind === 'image' && l.imageFile === layer.imageFile) l.imageFile = rel;
            }
            keepForSnapshotsAt(root, abs);
            rmSync(abs, { force: true });
          }
          mkdirSync(dirname(resolve(root, rel)), { recursive: true });
          writeProjectFile(root, rel, bytes);
          bumpDeep(m);
        } else if (isDecodedExt(ext)) {
          const { png, deep } = await decodeToPng(bytes, ext);
          writeProjectPath(root, abs, png);
          if (deep) bumpDeep(m);
        } else if (COPYABLE_IMAGE_EXTS.includes(ext)) {
          keepForSnapshotsAt(root, abs);
          copyFileSync(resolve(op.source!), abs);
        } else {
          throw new Error(`replaceImage.source must be .png/.jpg/.jpeg/.webp/.svg/.exr/.hdr or ${DECODED_EXTS_DOC} (got "${op.source}")`);
        }
      }
      break;
    }
    default:
      throw new Error(`unknown op: ${(op as { op: string }).op}`);
  }
  // every layer this op made is the agent's, and every layer it wrote is touched by the agent
  for (const l of m.layers) {
    if (!known.has(l.id)) stampMade(l);
  }
  for (const { id } of written) {
    const l = m.layers.find((x) => x.id === id);
    if (l && known.has(l.id)) stampTouched(l, 'agent');
  }
  if (BAKING_OPS.has(op.op)) {
    // what made these pixels, so they can be made again (the iteration list's
    // 3.10): the op and its parameters, detached — a record's brush object is
    // shared with the stroke list, which a replay normalizes in place
    const { op: _name, force: _force, ...params } = op as Record<string, unknown>;
    const made = new Set(m.layers.filter((l) => !known.has(l.id)).map((l) => l.id));
    for (const id of new Set([...written.map((w) => w.id), ...made])) {
      const l = m.layers.find((x) => x.id === id);
      if (!l) continue;
      l.recipe = { op: op.op, by: 'agent', at: Date.now(), params: structuredClone(params), ...(made.size > 1 && made.has(id) ? { part: l.id } : {}), ...(read ? { input: read } : {}) };
      if (read && m.version < 26) m.version = 26; // recipe.input is the v26 addition
    }
  }
}

/** Ops that make a layer's pixels from their parameters alone — the whole
 *  raster is their output, so the layer carries their recipe (`compo recipe`
 *  reads it back). These are the guard's wholesale pixel ops, plus the two
 *  that fill a layer from a fit. Not in here: the brush-type ops (a stroke
 *  adds to a layer), `paintProcedural` (it lands inside the layer's existing
 *  alpha unless told otherwise), `faceDetail` (named regions of it), and the
 *  ops that write a richer recipe of their own (`toneBands`, `fieldStrokes`
 *  and the three portrait ops).
 *  For an op that transforms a layer's own pixels the recipe names the
 *  transform; its input is the project's earlier state. */
const BAKING_OPS = new Set([
  'replaceImage', 'importImage', 'setStrokes', 'setLayerAnimation',
  'warp', 'contentAwareScale', 'contentAwareMove', 'puppetWarp',
  'frequencySeparate', 'cleanMatte', 'softenBoundary', 'applyLensProfile',
  'applyImage', 'calculations', 'faceRender', 'faceOutline',
]);

const PREVIEW_MAX_SIDE = 1024;

/** A scratch copy of the project for a dry run: the manifest plus the pixels
 *  a batch can read or overwrite. The whole `images/` while it is small (the
 *  common case — then nothing can be missing); past DRY_RUN_FULL_COPY only
 *  the files the manifest references and any `images/…` path the ops name.
 *  A file the copy lacks fails the dry run loudly; the project is never touched. */
const DRY_RUN_FULL_COPY = Number(process.env.COMPO_DRY_RUN_FULL_COPY) || 256 * 1024 * 1024;

function stageDryRun(root: string, manifest: Manifest, ops: Op[], to: string): void {
  copyFileSync(resolve(root, 'manifest.json'), resolve(to, 'manifest.json'));
  const images = resolve(root, 'images');
  if (!existsSync(images)) return;
  let total = 0;
  const walk = (abs: string): void => {
    for (const name of readdirSync(abs)) {
      const a = join(abs, name);
      const st = statSync(a);
      if (st.isDirectory()) walk(a);
      else total += st.size;
    }
  };
  walk(images);
  if (total <= DRY_RUN_FULL_COPY) {
    cpSync(images, resolve(to, 'images'), { recursive: true });
    return;
  }
  const wanted = new Set(renderInputFiles(manifest));
  const scan = (v: unknown): void => {
    if (typeof v === 'string') {
      if (v.startsWith('images/') && !v.includes('..')) wanted.add(v);
    } else if (Array.isArray(v)) {
      v.forEach(scan);
    } else if (v && typeof v === 'object') {
      Object.values(v).forEach(scan);
    }
  };
  scan(ops);
  for (const rel of wanted) {
    const src = resolve(root, rel);
    if (!existsSync(src) || !statSync(src).isFile()) continue;
    const dst = resolve(to, rel);
    mkdirSync(dirname(dst), { recursive: true });
    copyFileSync(src, dst);
  }
}

/** The result's composite at ≤ 1024 px a side: JPEG when fully opaque
 *  (small to send), PNG when anything shows through. */
async function previewOf(root: string, cone?: string[]): Promise<NonNullable<ApplyReport['preview']>> {
  const { renderProjectCanvas } = await import('./render.js');
  // nothing to narrow: the whole document
  if (!cone?.length) {
    const full = await renderProjectCanvas(loadProject(root));
    return imageReply(full, PREVIEW_MAX_SIDE);
  }
  const { dependencyCone } = await import('./dependents.js');
  const { renderSubset } = await import('./render-view.js');
  const project = loadProject(root);
  const ids = dependencyCone(project.manifest, cone);
  if (ids.length >= project.manifest.layers.length) {
    const full = await renderProjectCanvas(project);
    return imageReply(full, PREVIEW_MAX_SIDE);
  }
  const { canvas, layers } = await renderSubset(project, ids);
  return { ...await imageReply(canvas, PREVIEW_MAX_SIDE), scope: 'cone', layers };
}

/** Applies a batch of ops to the project on disk, atomically. Throws on any validation failure (nothing is written).
 *  Async because RAW/HEIF imports decode through wasm before the batch is validated.
 *  The report names the layers the batch touched and the image files it
 *  wrote, and carries a receipt per touched layer. `dryRun` runs the whole
 *  thing on a scratch copy; `preview` adds the result's composite. */
export async function applyOps(root: string, ops: Op[], opts: ApplyOptions = {}): Promise<ApplyReport> {
  const dry = opts.dryRun === true;
  if (opts.dryRun) {
    const scratch = mkdtempSync(join(tmpdir(), 'compo-dryrun-'));
    try {
      stageDryRun(root, loadProject(root).manifest, ops, scratch);
      const report = await applyOps(scratch, ops, { ...opts, dryRun: false });
      return { ...report, root: resolve(root), dryRun: true };
    } finally {
      // fresh files can still be held by the AV scanner on Windows
      rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  }
  // Another hand may save the document while this batch runs — the editor
  // autosaves every three seconds. The batch is applied to the manifest as
  // it was read; committed onto a file that moved meanwhile, it would drop
  // that save without a word. So the commit is a compare: a moved file sends
  // the whole batch round again on what landed (an image file is rewritten
  // to the same bytes; the manifest is only ever replaced by a validated one).
  const manifestPath = resolve(root, 'manifest.json');
  const manifestText = (): string | null => {
    try {
      return readFileSync(manifestPath, 'utf8');
    } catch {
      return null;
    }
  };
  /** one pass of the batch on the manifest as it is now; null when the file moved meanwhile */
  const pass = async (): Promise<{ project: ReturnType<typeof loadProject>; draft: Manifest; before: Map<string, Layer>; stamps: ReturnType<typeof stampTree> } | null> => {
    const asRead = manifestText();
    const project = loadProject(root);
    if (manifestText() !== asRead) return null;
    const before = new Map(project.manifest.layers.map((l) => [l.id, l]));
    const stamps = stampTree(resolve(project.root, 'images'), 'images');
    const draft: Manifest = structuredClone(project.manifest);
    // read before any rule of the batch runs: the guard asks whether the
    // owner's corrections have been seen, and the batch answers up front
    stampRead(draft, opts.read);
    for (const op of ops) await applyOne(draft, op, project.root, dry);

    validateProject(project.root, draft); // throws → disk state untouched
    return manifestText() === asRead ? { project, draft, before, stamps } : null;
  };
  let landed: Awaited<ReturnType<typeof pass>> = null;
  for (let attempt = 0; landed === null; attempt++) {
    if (attempt >= 3) throw new Error('applyOps: manifest.json kept changing under the batch — another hand is saving this project; run the batch again');
    landed = await pass();
  }
  const { project, draft, before, stamps } = landed;
  const imagesDir = resolve(project.root, 'images');

  const tmpPath = manifestPath + '.tmp';
  writeFileSync(tmpPath, JSON.stringify(draft, null, 2) + '\n', 'utf8');
  renameSync(tmpPath, manifestPath);

  const after = new Map(draft.layers.map((l) => [l.id, l]));
  const touched = draft.layers
    .filter((l) => { const p = before.get(l.id); return !p || JSON.stringify(p) !== JSON.stringify(l); })
    .map((l) => l.id);
  const report: ApplyReport = {
    root: project.root,
    applied: ops.length,
    layerIds: draft.layers.map((l) => l.id),
    touched,
    removed: project.manifest.layers.filter((l) => !after.has(l.id)).map((l) => l.id),
    written: writtenBetween(stamps, stampTree(imagesDir, 'images')),
  };
  // the review state, on every report: a correction or a question must not
  // go unnoticed by a client that only reads the apply reply
  const unread = (draft.revisions ?? []).filter((r) => !r.read);
  const openMarks = (draft.marks ?? []).filter((k) => !k.resolved).length;
  if (unread.length || openMarks) {
    report.review = {
      unread: unread.map((r) => ({ id: r.id, name: r.name, layer: r.layer, strokes: r.strokes.length, marks: r.marks.length })),
      openMarks,
    };
  }
  // readings of a batch that already landed — a failure here is reported, never thrown
  try {
    report.receipts = await layerReceipts(project.root, draft, touched, {
      written: report.written, maps: opts.maps, thumbs: opts.thumbs,
    });
  } catch (e) {
    report.receiptError = e instanceof Error ? e.message : String(e);
  }
  if (opts.preview) {
    try {
      // the cone is seeded with every layer the batch can have changed: the
      // layers whose record differs, and the layers whose files it wrote
      // (a pixel-only write to a layer already recorded as the agent's
      // leaves its record identical)
      const seeds = new Set(report.touched);
      if (report.written.length) {
        for (const l of draft.layers) {
          if ((l.imageFile !== undefined && report.written.includes(l.imageFile)) || (l.mask !== undefined && report.written.includes(l.mask.file))) seeds.add(l.id);
        }
      }
      report.preview = await previewOf(project.root, opts.preview === 'cone' ? [...seeds] : undefined);
    } catch (e) {
      report.previewError = e instanceof Error ? e.message : String(e);
    }
  }
  return report;
}
