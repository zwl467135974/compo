/**
 * Core data model for the `.compo` project format (version 1).
 * This file is the single source of truth mirrored by docs/format.md.
 */

import type { RevisionStroke } from './paint/hand-strokes.js';

export const FORMAT_ID = 'compo-project' as const;
/** v2 adds groups, clipping masks and layer effects (all optional fields).
 *  v1 documents remain readable; v1 readers reject v2 loudly. */
export const FORMAT_VERSION = 30 as const; // v30:: a stroke record's grain — the canvas texture the stroke was painted under, as a top-level `grain`; a reader before it would replay the stroke untextured, so a record that carries it takes the document to 30; v29:: a stroke record's zlib-compressed selection — a reader before it would not know how to decode the plane; v28:: a stroke record's target "mask" — the stroke painted a layer mask (its colour is the mask's luma, its eraser a black brush); a reader that ignored it would paint the stroke onto the layer's pixels, so a record that carries it takes the document to 28; v27:: a stroke record's lockAlpha / selection — what a v2 stroke was painted under; a reader that ignored them would replay it unclipped, so a record that carries either takes the document to 27; v25:: layer.kind "solid" (a flat colour with an optional mask is a number, not a full-size image — the iteration list's 3.8) and layer.recipe (what made a layer, so it can be re-run — 3.10; both fields are additive, only the kind needs the version); v24:: layer.faceFit curtainInnerL/curtainInnerR (the FACE CONTOUR from the parse skin-class span per row + the soft-edge compensation — the photo's own visible face; the walk-based tables mixed curtain edge/crease/ear outer; the line art draws this, the raised tables serve the render); v23: layer.faceFit earBands.contour (the parse mask's own ear segmentation, per row [t, dxInner, dxOuter] faceH fractions — dxInner is the cheek|ear crease, dxOuter the helix; the line art traces it and the silhouette raise follows it — no parametric ear guesses); v22: layer.faceFit earBands.poke (the measured visible-ear poke past the cheek line, faceH fraction — the slab cut caps to it, the photo shows slivers of 2-5px where the trend heuristic opened 26-30px windows); v21: layer.faceFit per-side brow shapes (browShape { left, right } — the mask spans; the analytic brow band sat up to 9px inward and one row short); v20: layer.faceParse (the face-parsing label map as RLE pairs [count, class, …] summing to W*H — the semantic regions the measured upgrade reads; v19: layer.faceFit per-side ear bands (earBands { left, right } with the measured earring flag — a photo may show BOTH ears; the window fade opens the full band); v18: layer.faceFit per-side hair tables (hairHalfL/hairHalfR — the crown lean, measured by the per-side centre-out crown walk); v17: layer.faceFit per-side outlines (outlineL/outlineR — the photo's real asymmetry) + the per-column hairline (hairlineCols — the real fringe/part shape); v16: layer.conv (the convolution tools as persisted records — blur/smudge/warp/dodge/burn/sponge strokes as data, materialized through the shared TS kernels); v15: layer.faceFit measured silhouette tables (outline / hairHalf / earBand — the fit carries THIS person's geometry, not the canon template); v14: layer.faceFit (the face-paint fit parameters — the Genesis face line); v13: layer.strokes (paint engine v2 — strokes as data); v10: shape.subpaths (boolean ops) + doc paths (v9: text.warp/underline/strike, v8 layer.locked, v7 layer.animation, v6 effects.patternOverlay.blend, v4 text, v5 deep pixels); writers bump on first use: v11 gradient stop alpha, v12 timeline/keyframes/swatches (Genesis)

/** Camera RAW extensions, decoded to PNG at import time (LibRaw). These files
 *  never live inside a project — images/ only ever holds decodable rasters. */
export const RAW_EXTS = [
  '.cr2', '.cr3', '.nef', '.arw', '.dng', '.orf', '.rw2', '.raf', '.pef',
  '.srw', '.x3f', '.erf', '.mrw', '.kdc', '.dcr', '.iiq', '.rwl', '.gpr', '.3fr',
] as const;
/** HEIF container extensions, decoded to PNG at import time (libheif). */
export const HEIF_EXTS = ['.heic', '.heif', '.hif'] as const;

/** Limits — validate() rejects anything beyond these before render. */
export const LIMITS = {
  canvasSide: 30_000,
  /** whole-surface cap: 30k × 30k would be 900 MP — 200 MP keeps a raster
   *  inside a browser tab's memory while still covering A0 @ 300dpi */
  canvasPixels: 200_000_000,
  maxLayers: 10_000,
  manifestBytes: 4 * 1024 * 1024,
  maxCurvePoints: 32,
  /** animation frames per layer (GIF import refuses beyond) */
  animMaxFrames: 1024,
  /** total pixels across one layer's animation frames (~1 GiB RGBA) */
  animMaxFramePixels: 268_435_456,
  /** convolution records on one layer (layer.conv, v16 — the softening/
   *  smudging trail; each record walks its points at 0.15×size spacing) */
  maxConvRecords: 2000,
  maxFaceParseRle: 200000,
  maxConvPoints: 2000,
} as const;

/** GIF stores delays in centiseconds; ours stay in ms with the same bounds
 *  (Compositor's 0.02..655.35 s). */
export const ANIM_DELAY_MS = { min: 20, max: 655_350 } as const;

export type BlendMode =
  | 'normal'
  | 'dissolve'
  | 'darken'
  | 'darker-color'
  | 'multiply'
  | 'color-burn'
  | 'linear-burn'
  | 'lighten'
  | 'lighter-color'
  | 'screen'
  | 'color-dodge'
  | 'linear-dodge'
  | 'overlay'
  | 'soft-light'
  | 'hard-light'
  | 'vivid-light'
  | 'linear-light'
  | 'pin-light'
  | 'hard-mix'
  | 'difference'
  | 'exclusion'
  | 'subtract'
  | 'divide'
  | 'hue'
  | 'saturation'
  | 'color'
  | 'luminosity';

export const BLEND_MODES: readonly BlendMode[] = [
  'normal', 'dissolve', 'darken', 'darker-color', 'multiply', 'color-burn', 'linear-burn', 'lighten',
  'lighter-color',
  'screen', 'color-dodge', 'linear-dodge', 'overlay', 'soft-light',
  'hard-light', 'vivid-light', 'linear-light', 'pin-light', 'hard-mix',
  'difference', 'exclusion', 'subtract', 'divide', 'hue', 'saturation',
  'color', 'luminosity',
];

/** Document-space placement of a layer's source rectangle. */
export interface Transform {
  /** Top-left of the layer rect in canvas pixels, before rotation. Default 0. */
  x?: number;
  y?: number;
  /** Placement size. Default = the source's natural size. */
  width?: number;
  height?: number;
  /** Clockwise degrees around the rect center. Default 0. */
  rotation?: number;
  flipX?: boolean;
  flipY?: boolean;
}

export interface LayerMask {
  /** Path relative to the project root, forward slashes. Grayscale: white = reveal. */
  file: string;
  enabled: boolean;
  /** v1: masks always follow the layer transform (linked). */
  linked: true;
  /** Additive: an unlinked mask keeps its own transform (document-space rect)
   *  and no longer follows the layer. Requires maskLinked === false. */
  maskLinked?: boolean;
  maskPlacement?: { x: number; y: number; width: number; height: number };
}

/** Editable text (additive metadata): the layer's pixels are a rasterization
 *  of this spec; editing re-rasterizes. */
export interface TextSpec {
  content: string;
  /** CSS font family */
  font: string;
  /** px in document space */
  size: number;
  color: [number, number, number];
  align: 'left' | 'center' | 'right';
  /** paragraph box in document px (wraps); omitted = wrap at canvas edge */
  boxW?: number;
  boxH?: number;
  /** line spacing ratio (×size); default 1.25 — the PS "leading" */
  lineHeight?: number;
  /** extra px between glyphs (PS "tracking"); may be negative */
  letterSpacing?: number;
  /** text direction: horizontal (default) or vertical (直排 — columns of
   *  upright glyphs flowing top-to-bottom, columns right-to-left, CJK
   *  convention; leading becomes the column pitch) */
  direction?: 'horizontal' | 'vertical';
  /** faux weight/style (canvas font shorthand bold/italic) */
  bold?: boolean;
  italic?: boolean;
  /** faux underline / strikethrough lines drawn with the glyphs */
  underline?: boolean;
  strike?: boolean;
  /** Warp Text (v9): one of Photoshop's fifteen preset envelopes applied to
   *  the laid-out glyphs (horizontal text only — path/vertical text ignores
   *  it). bend/hDistort/vDistort are -100..100; every style is the identity
   *  at all-zero. */
  warp?: {
    style: TextWarpStyle;
    bend?: number;
    hDistort?: number;
    vDistort?: number;
  };
  /** text-on-path: a doc-space polyline the glyphs flow along (each char
   *  rotated to the local tangent). When present it governs layout —
   *  align/box/leading are ignored. */
  path?: Array<{ x: number; y: number }>;
  /** styled segments; concatenated they must equal `content`. Omitted fields
   *  inherit the spec-level value. Pixels are the rasterization — readers
   *  without run support degrade to the spec-level style. */
  runs?: TextRun[];
  /** where the text block starts (doc px); written on commit so re-editing
   *  re-rasterizes at the same spot */
  originX?: number;
  originY?: number;
}

/** Photoshop's fifteen Warp Text presets (menu order ids). */
export type TextWarpStyle =
  | 'arc' | 'arcLower' | 'arcUpper' | 'arch' | 'bulge'
  | 'shellLower' | 'shellUpper' | 'flag' | 'wave' | 'fish'
  | 'rise' | 'fisheye' | 'inflate' | 'squeeze' | 'twist';

/** One styled text segment (additive, any version). */
export interface TextRun {
  text: string;
  color?: [number, number, number];
  font?: string;
  size?: number;
}

/** Per-layer effects (v2, additive metadata). Each is independent and optional;
 *  hidden effects keep their parameters. */
export interface LayerEffects {
  stroke?: {
    size: number; color: [number, number, number]; opacity: number; inside: boolean; enabled?: boolean; // size 0..500 layer px
    position?: 'inside' | 'center' | 'outside'; // PS stroke alignment; `inside` reflects position 'inside'
  };
  shadow?: { angle: number; distance: number; blur: number; color: [number, number, number]; opacity: number; enabled?: boolean };
  colorOverlay?: { color: [number, number, number]; opacity: number; enabled?: boolean };
  gradientOverlay?: {
    angle: number; // 0° = left→right, PS-style clockwise from the +x axis
    // pos 0..1 ascending, ≥2 stops (gradient-map convention); `a` (v11) is
    // the per-stop opacity 0..1 — PS's gradient opacityStops, default 1
    stops: Array<{ pos: number; color: [number, number, number]; a?: number }>;
    opacity: number;
    enabled?: boolean;
  };
  patternOverlay?: {
    patternFile: string; // project-relative PNG (path jail), tiled in document space
    scale: number; // percent of the pattern's native pixel size, 1..1000
    opacity: number;
    blend?: BlendMode; // Photoshop blend for the tile (v4; default source-over)
    enabled?: boolean;
  };
  innerShadow?: { angle: number; distance: number; blur: number; color: [number, number, number]; opacity: number; enabled?: boolean };
  outerGlow?: {
    size: number; // 0..500
    color: [number, number, number];
    opacity: number;
    enabled?: boolean;
    technique?: 'softer' | 'precise'; // default softer
    spread?: number; // 0..1 — PS Spread % (choke)
    range?: number; // 0..1, default 0.5 — the contour's Range
    contour?: Array<{ x: number; y: number }>; // 0..255 curve applied through the Range
    gradient?: { stops: Array<{ pos: number; color: [number, number, number] }> }; // the glow's colour runs along its strength (1st stop hugs the edge)
    blend?: 'normal' | 'screen'; // PS glow blend mode (screen default)
  };
  innerGlow?: {
    size: number; // 0..500
    color: [number, number, number];
    opacity: number;
    enabled?: boolean;
    technique?: 'softer' | 'precise';
    spread?: number; // PS Choke %
    range?: number;
    contour?: Array<{ x: number; y: number }>;
    gradient?: { stops: Array<{ pos: number; color: [number, number, number] }> };
    blend?: 'normal' | 'screen';
    source?: 'edge' | 'center'; // default edge; center glows from the shape's interior
  };
  satin?: {
    color: [number, number, number]; opacity: number; angle: number; distance: number; blur: number; enabled?: boolean;
    contour?: Array<{ x: number; y: number }>; // 0..255 curve, read from its far end (|c(1−v) − c(1)|)
    invert?: boolean;
    blend?: 'normal' | 'multiply' | 'screen';
  };
  bevelEmboss?: {
    style: 'outer' | 'inner' | 'emboss' | 'pillow' | 'stroke';
    size: number; // 0..500 — bevel edge width
    depth: number; // 0..1000 — PS "Depth" %
    angle: number; // light azimuth
    altitude?: number; // light elevation degrees (PS Altitude; default 30)
    technique?: 'smooth' | 'chiselHard' | 'chiselSoft'; // default smooth
    direction?: 'up' | 'down'; // default up
    soften?: number; // extra tent blur on the height field, px
    contour?: Array<{ x: number; y: number }>; // the Contour element's curve in 0..255 space — the height profile runs through it
    contourRange?: number; // 0.01..1, default 0.5 — the contour's input window on the height (0.5 → 2h−1, 1.0 → h)
    glossContour?: Array<{ x: number; y: number }>; // the Shading section's curve — applied to the highlight/shadow maps
    highlightColor: [number, number, number];
    shadowColor: [number, number, number];
    opacity: number; // fallback for both sides when the per-side values are absent
    highlightBlend?: BlendMode; // PS "Highlight Mode" (default screen)
    shadowBlend?: BlendMode; // PS "Shadow Mode" (default multiply)
    highlightOpacity?: number; // PS "Highlight Opacity"
    shadowOpacity?: number; // PS "Shadow Opacity"
    enabled?: boolean;
  };
}

/** PS Blur-gallery Bokeh Effects (散景): highlights above the threshold
 *  keep their light and chroma through the blur instead of dulling — the
 *  energy passes screens back over the blurred plane. All 0..1. */
export interface BlurGalleryBokeh {
  /** how much of the highlight's brightness survives (0 = off, 1 = full) */
  brightness?: number;
  /** chroma boost on the surviving highlights (0 = keep, 1 = double the
   *  saturation) */
  saturation?: number;
  /** the highlight floor as a fraction of white (default 0.5) */
  threshold?: number;
}

export type Adjustment =
  | { type: 'exposure'; exposure: number; offset?: number; gamma?: number } // stops -10..10; offset/gamma as PS's Exposure sliders
  | {
      type: 'levels';
      inBlack: number; // 0..254
      inWhite: number; // 1..255, > inBlack
      gamma: number; // 0.01..10
      outBlack: number; // 0..255
      outWhite: number; // 0..255, >= outBlack
    }
  | {
      type: 'curves';
      points: Array<{ x: number; y: number }>; // composite curve, 0..255, 2..32 points
      /** per-channel curves, applied BEFORE the composite one (PS's order) */
      channels?: { red?: Array<{ x: number; y: number }>; green?: Array<{ x: number; y: number }>; blue?: Array<{ x: number; y: number }> };
    }
  | {
      type: 'hue-saturation';
      hue: number; // -180..180 degrees
      saturation: number; // -100..100
      lightness: number; // -100..100
      colorize?: boolean; // PS's 着色: hue/sat become ABSOLUTE, lightness stays additive
    }
  | { type: 'threshold'; level: number } // 1..255; below→black, at/above→white (PS's grayscale luma)
  | { type: 'posterize'; levels: number } // 2..255 tonal steps per channel
  | {
      type: 'channel-mixer';
      monochrome?: boolean; // one gray output
      red?: { red: number; green: number; blue: number; const: number }; // % weights, -200..200
      green?: { red: number; green: number; blue: number; const: number };
      blue?: { red: number; green: number; blue: number; const: number };
      gray?: { red: number; green: number; blue: number; const: number }; // used when monochrome
    }
  | {
      type: 'selective-color';
      /** PS's Relative mode (scales by the ink present); false = Absolute */
      relative: boolean;
      /** cyan / magenta / yellow / black percentages (−100..100) per range */
      ranges: {
        reds: [number, number, number, number];
        yellows: [number, number, number, number];
        greens: [number, number, number, number];
        cyans: [number, number, number, number];
        blues: [number, number, number, number];
        magentas: [number, number, number, number];
        whites: [number, number, number, number];
        neutrals: [number, number, number, number];
        blacks: [number, number, number, number];
      };
    }
  | { type: 'photo-filter'; color: [number, number, number]; density: number; preserveLuminosity?: boolean } // density 0..100
  | { type: 'vibrance'; vibrance: number; saturation?: number } // -100..100; boosts low-saturation pixels most; saturation is PS's paired slider
  | { type: 'brightness-contrast'; brightness: number; contrast: number; legacy?: boolean } // -150..150, -50..100
  | { type: 'invert' }
  | {
      type: 'gradient-map';
      stops: Array<{ pos: number; color: [number, number, number] }>; // pos 0..1 ascending
      reversed?: boolean;
      // Photoshop's gradient interpolation (2023+). Absent = the pre-2023
      // behaviour (straight sRGB lines), so older manifests keep their look.
      midpoints?: number[]; // per segment, 0.5 = even progress
      smoothness?: number; // 0..1: straight line ↔ Catmull-Rom spline
      method?: 'classic' | 'perceptual' | 'linear' | 'smooth';
    }
  | { type: 'black-white'; red: number; green: number; blue: number; tintColor?: [number, number, number]; // channel weights 0..2; tintColor = PS 调色 (uniform luma shift at the tint's hue)
      reds?: number; yellows?: number; greens?: number; cyans?: number; blues?: number; magentas?: number } // PS's 6 hue-band weights -200..300 (%); present = the 6-band kernel, absent = the 3-weight kernel
  | {
      type: 'color-balance';
      shadow: [number, number, number]; // cyan-red, magenta-green, yellow-blue, -100..100
      mid: [number, number, number];
      highlight: [number, number, number];
      preserveLuminosity?: boolean;
    }
  | { type: 'gaussian-blur'; radius: number } // 0.1..250 document px
  | { type: 'motion-blur'; angle: number; distance: number } // -90..90 deg, 1..2000 px
  | {
      type: 'progressive-blur';
      from: number; // blur px at the line's start, 0..250
      to: number; // blur px at the end and past it, 0..250
      startX?: number; startY?: number; endX?: number; endY?: number; // the ramp line, document px; default 35% down → foot of the canvas
      radial?: boolean; // ramp outwards from the start to the circle through the end
      inverted?: boolean; // From and To the other way round
    }
  | { type: 'wave';
      /** PS Wave (distort): N seeded generators; each destination pixel's x
       *  displaces by the wave driven along y, its y along x, averaged. The
       *  integer hash is identical across engines, so a seed displaces the
       *  same everywhere */
      generators?: number; // 1..64 (default 4)
      wavelength: [number, number]; // min..max px, both >= 1
      amplitude: [number, number]; // min..max px, 0..999
      shape?: 'sine' | 'triangle' | 'square'; // default sine
      undefinedAreas?: 'clamp' | 'wrap' | 'transparent'; // default clamp
      seed?: number; // default 7
    }
  
  | { type: 'iris-blur'; cx: number; cy: number; rx: number; ry: number; blur: number; angle?: number; feather?: number; bokeh?: BlurGalleryBokeh } // PS 光圈模糊 (Blur gallery Iris): an elliptical sharp core (semi-axes rx/ry around cx/cy, rotated by angle) ringed by a feather ramp (0..1 of the smaller semi-axis) out to the full blur (0..250 px) — the whole-canvas radius map rides the same variable-radius sampler as the other gallery blurs
  | { type: 'field-blur'; pins: Array<{ x: number; y: number; blur: number }>; bokeh?: BlurGalleryBokeh } // blur-gallery Field Blur: inverse-distance-squared weighting over the pins (one pin = uniform), 0..250 px each
  | { type: 'tilt-shift'; blur: number; angle?: number; center?: number; band?: number; falloff?: number; bokeh?: BlurGalleryBokeh } // a fully sharp band across the rotated axis; blur ramps linearly from the band's edges out to the falloff distance (0..250 px; angle 0 = horizontal band; center/band/falloff 0..1, defaults 0.5/0.2/0.3)
  | { type: 'radial-blur'; amount: number; mode: 'spin' | 'zoom'; centerX?: number; centerY?: number } // the classic Radial Blur — 16 samples averaged (the coarse sampling is the look); spin = arc in degrees 0..360, zoom = radial spread in percent 0..200; center defaults to the canvas's
  | { type: 'halftone'; size: number; shape: 'circle' | 'dot' | 'line'; contrast?: number; color?: [number, number, number]; background?: [number, number, number] } // the Halftone Pattern generator: cell grid, each mark sized by its cell's mean luminance (contrast reshapes around mid, -100..100); color on background, defaults black/white
  | {
      /** Photoshop's Camera Raw slider colors, from the measured tables
       *  (assets/camera-raw-tables.gz). All optional; 0/absent = off. */
      type: 'camera-raw';
      exposure?: number; // stops, -5..5
      contrast?: number; highlights?: number; shadows?: number; // -100..100, adaptive by image brightness
      whites?: number; blacks?: number; // -100..100
      temperature?: number; tint?: number; saturation?: number; vibrance?: number; // ±100
      calibration?: { redHue?: number; redSaturation?: number; greenHue?: number; greenSaturation?: number; blueHue?: number; blueSaturation?: number }; // ±100 each
      mixer?: { hue?: number[]; saturation?: number[]; luminance?: number[] }; // 8 bands each (Reds..Magentas), -100..100
      parametric?: { shadows?: number; darks?: number; lights?: number; highlights?: number }; // -100..100
      grading?: {
        shadows?: { hue?: number; saturation?: number; luminance?: number };
        midtones?: { hue?: number; saturation?: number; luminance?: number };
        highlights?: { hue?: number; saturation?: number; luminance?: number };
        global?: { hue?: number; saturation?: number; luminance?: number };
        blending?: number; // 0..100
        balance?: number; // -100..100
      };
    }
  | { type: 'add-noise'; amount: number; gaussian?: boolean; monochromatic?: boolean; seed?: number } // 0.1..400
  | { type: 'grain'; amount: number; size: number; seed?: number } // amount 0..400, size 1..10 cell px
  | { type: 'vignette'; amount: number; feather: number } // amount 0..1 strength, feather 0..1
  | { type: 'bloom'; size: number; threshold: number; intensity: number } // size 1..100, threshold 0..255, intensity 0..1
  | { type: 'dither'; matrix: 'bayer2' | 'bayer4' | 'bayer8'; strength: number } // strength 0..1
  | { type: 'scanlines'; spacing: number; thickness: number; opacity: number } // spacing 1..16 px
  | { type: 'tonal-contrast'; highlight: number; mid: number; shadow: number } // -100..100 each
  | { type: 'rgb-split'; amount: number; radial: boolean; blur: number } // amount 0..200 px split; radial = fan from center (linear = horizontal); blur 0..100 px streaks (Compositor 1.5.5's spectral dispersion)
  | { type: 'sharpen'; amount: number; radius: number } // unsharp mask; amount 0..100, radius 1..10 px
  | { type: 'denoise'; strength: number } // 3x3 median; 0..100
  | { type: 'denoise-nlm'; strength: number; preserveDetails?: number; colorNoise?: number } // fast non-local means (7×7 search / 5×5 patch, integral images); 0..100 each, defaults 50/50
  | { type: 'lens-correction'; distortion: number } // -100..100; ±100 moves corners 35% of their center distance (barrel ↔ pincushion), a port of Compositor's lens_distort
  | { type: 'chromatic-aberration'; amount: number } // 0..100; red samples radially inward, blue outward (port of Compositor's optics_chromatic)
  | { type: 'defringe'; purpleAmount: number; purpleHueLow: number; purpleHueHigh: number; greenAmount: number; greenHueLow: number; greenHueHigh: number } // amounts 0..100, hue ranges 0..360 deg (low > high wraps through red)
  | { type: 'lens-vignette'; amount: number; midpoint: number } // correction, -100..100 = ∓1.98 exposure stops at the corners; midpoint 0..100 pulls the falloff inward
  | { type: 'calibration'; shadowTint: number; redHue: number; redSaturation: number; greenHue: number; greenSaturation: number; blueHue: number; blueSaturation: number } // all -100..100 (port of Compositor's adjust_camera_raw_calibration)
  | import('./lens-effects.js').LensEffectAdjustment // additive — the five lens effects (anamorphic/starburst/mist/prism/bokeh), a CPU port of Compositor's LensOptics; one settings struct, `effect` picks the optic

/**
 * A layer record. `layers` in the manifest is ordered bottom-to-top.
 * - image layers carry pixels in `imageFile`
 * - adjustment layers carry a per-pixel operation in `adjustment`
 * - solid layers (v25) carry a flat colour in `solid` — no image file. They
 *   cover the canvas, or `transform`'s rectangle when there is one, and take
 *   a mask, a clip, opacity and a blend mode like any pixel layer
 * - group layers (v2) carry `isGroup`; their children form a contiguous
 *   subtree directly above them in the array and composite into the group's
 *   opacity (groups are pass-through for blend mode)
 * On an adjustment layer, `opacity` doubles as adjustment strength (0..1).
 */
/** How a layer was made, when an op made it (the iteration list's 3.10):
 *  enough to run it again. `op` is the op surface's name; `params` is what
 *  it was given; `seed` what fixed its randomness; `part` tells layers that
 *  came out of one run apart (the bands of a tone split). */
export interface LayerRecipe {
  op: string;
  params: Record<string, unknown>;
  seed?: number;
  /** which piece of the run this layer is, when one run made several */
  part?: string;
  by?: 'owner' | 'agent';
  at?: number;
  /** v26: what a raster transform read (warp, contentAwareScale,
   *  contentAwareMove, puppetWarp, cleanMatte, applyLensProfile) — its
   *  layer's file by the stamp it had, and the layer's placement as it was.
   *  With a file that still answers to the stamp the recipe is re-run in
   *  place (the editor's 配方…); never rendered. */
  input?: RecipeInput;
}

/** What a raster transform read when it ran (`LayerRecipe.input`). */
export interface RecipeInput {
  /** the layer's file as the op read it, relative to the project root */
  file: string;
  /** "size:mtimeMs" of that file as it read it, or "missing" */
  stamp: string;
  /** the layer's placement as it read it */
  transform?: Transform;
}

export interface Layer {
  id: string;
  name?: string;
  kind: 'image' | 'adjustment' | 'solid';
  /** Image layers only. Path relative to project root. */
  imageFile?: string;
  /** Adjustment layers only. */
  adjustment?: Adjustment;
  /** Solid layers only (v25): the flat colour, 0..255 sRGB. */
  solid?: { color: [number, number, number] };
  /** What made this layer (the iteration list's 3.10; additive, any
   *  version): the op, its parameters and its seed, so a baked layer can be
   *  re-run. Never rendered. */
  recipe?: LayerRecipe;
  visible?: boolean; // default true
  opacity?: number; // 0..1, default 1
  /** v8: layer lock (PS 全部锁定) — an EDITOR guard, not a compositor
   *  input: painting, transform, move, nudge and delete are refused while
   *  true. The ops bind the same way: an op that changes its pixels, mask,
   *  placement or existence refuses without `force: true` (properties stay
   *  free, so the lock itself can be cleared). */
  locked?: boolean;
  /** Provenance (additive, any version): who created this layer. The editor
   *  stamps `owner` on a layer made in it, ops stamp `agent` on a layer they
   *  create. Absent is no record — every layer of a document older than
   *  provenance — and no record is protected like the owner's work. */
  madeBy?: 'owner' | 'agent';
  /** Provenance: who has written the layer's pixels or mask since it was
   *  made (the editor stamps `owner` at save, ops stamp `agent`). An
   *  `owner` here, or `madeBy === 'owner'`, means the layer holds the
   *  owner's work: ops that would rewrite it wholesale refuse unless the op
   *  says `force: true`. Painting onto it stays allowed. */
  touchedBy?: Array<'owner' | 'agent'>;
  /** 锁定透明像素 (T14, additive): painting lands only on pixels that are
   *  already opaque (alpha > 0) — PS's transparency lock. Render-identical
   *  metadata; the editor and the paint ops gate on it. */
  lockAlpha?: boolean;
  /** v13 strokes-as-data (paint engine v2): the layer's painted strokes are
   *  recorded as data — the imageFile pixels are the rasterization of the
   *  list, so an agent replays the same strokes bit-identically (items
   *  36–38). A record may carry `by: 'owner' | 'agent'` — ops stamp
   *  `agent` on records they add. Each record: { brush: BrushSettings-shaped, points:
   *  [{x, y, pressure?, tiltX?, tiltY?, rotation?, wheel?, timeMs?}],
   *  seed: number }. Written by strokePath `record: true` / the native
   *  engine; the frozen TS engine reads and validates but does not render. */
  strokes?: Array<Record<string, unknown>>;
  /** v16 convolution-as-data: the layer's softening/smudging strokes recorded
   *  as data — the imageFile pixels are the rasterization of the list (the
   *  op materializes immediately), so the finishing pass is replayable and
   *  inspectable like paint strokes. Each record: { kind: 'conv', tool:
   *  'blur'|'smudge'|'warp'|'dodge'|'burn'|'sponge', points: [{x, y,
   *  pressure}], size, strength, seed? }. Written by `convStrokes` and the
   *  editor's convolution tools; materialized through the shared TS kernels
   *  (src/paint/conv.ts) — smudge carries its colour buffer dab-to-dab, so
   *  records replay in list order. */
  conv?: Array<Record<string, unknown>>;
  /** v14 face-paint fit (the Genesis face line): the fitted parameters the
   *  face renderer and the stroke planner consume — palette, light grid,
   *  geometry, the planning field. Written by `faceFit`. */
  faceFit?: Record<string, unknown>;
  /** v20 face-parsing label map (the Genesis face line): the semantic
   *  regions (19 classes — skin, per-side ears, brows, eyes, nose, lips,
   *  hair, neck, cloth) of the photo layer as run-length pairs [count,
   *  class, …] summing to W*H. Written by `faceParse` (needs
   *  models/face-parse-r18.onnx); consumed by the measured-upgrade reads
   *  (per-side ear bands, feature shapes). */
  faceParse?: Record<string, unknown>;
  /** PS "Fill Opacity" (0..1, default 1): scales the layer's own pixels only —
   *  layer effects keep their full strength. A solid-colour fill at 0 shows
   *  nothing but its effects, which is exactly how PS uses it as a shadow/
   *  glow carrier. Ignoring this field painted such layers solid. */
  fillOpacity?: number;
  blendMode?: BlendMode;
  /** PS Blend If (混合颜色带, additive, agent-only v1): per-pixel gray-range
   *  gates — `this` gates the layer's own luminance, `under` gates the
   *  backdrop's luminance under each pixel; both multiply into the layer's
   *  effective alpha. Each range reveals [black, white] with `feather`
   *  softening both edges (luma units); `channel` picks the gating channel
   *  (gray default, or red/green/blue). Blend-if layers composite per-pixel
   *  (separable modes only — non-separable refused). */
  blendIf?: {
    this?: { black?: number; white?: number; feather?: number };
    under?: { black?: number; white?: number; feather?: number };
    channel?: 'gray' | 'red' | 'green' | 'blue';
  };
  /** PS Puppet Warp (操控变形, additive, agent-only v1): baked-on-bake —
   *  the pixels already carry the ARAP deformed result; this metadata
   *  records what was done (the pins, mode, density). */
  puppetWarp?: {
    pins: Array<{ src: [number, number]; dst: [number, number] }>;
    mode?: 'rigid' | 'normal' | 'distort';
    density?: 'fewer' | 'normal' | 'more';
    expansion?: number;
  }; // default 'normal'; rejected on adjustment layers
  transform?: Transform; // image layers; default = natural size at (0,0)
  mask?: LayerMask;
  /** v2: group layer (no imageFile/adjustment). */
  isGroup?: boolean;
  /** v2: parent group id; children sit contiguously above their group. */
  parentId?: string;
  /** smart-object import: the embedded original staged at images/<id>.original.<ext>
   *  (PSD import — additive; the layer's own pixels stay the placed composite) */
  smartSource?: string;
  /** v2: clipping mask — alpha of the referenced non-group layer multiplies
   *  this layer's coverage in document coordinates. */
  clipTo?: string;
  /** PSD import: the clip child renders folded into its base's source (the
   *  child's ink replaces the base color inside the base's own alpha) — the
   *  engine mirrors of engine-rs tree.rs's fold. Plain image children only:
   *  effects, masks or a non-normal blend keep the alpha-multiply path. */
  clipFold?: boolean;
  /** v4: live mask — the referenced image layer's document-space pixels
   *  (premultiplied luma, white = reveal) gate this layer's alpha. The gate
   *  re-evaluates whenever the source layer changes. Not on group layers;
   *  no cycles (loader-checked). */
  maskSourceId?: string;
  /** v2: non-destructive layer effects (image layers only). */
  effects?: LayerEffects;
  /** additive: editable text spec (image layers whose pixels are its raster) */
  text?: TextSpec;
  /** additive: shape-layer metadata — the pixels are a rasterization of this
   *  spec (geometry in LAYER-LOCAL px), re-rasterized on edit */
  shape?: LayerShape;
  /** v7: frame animation (GIF timeline); requires version 7, image layers
   *  only, imageFile === frames[0].file */
  animation?: LayerAnimation;
  /** v12: keyframe poses (Genesis 时间维); requires doc.timeline, image
   *  layers only, not on groups */
  keyframes?: Keyframe[];
}

/** v12 (Genesis): a named palette entry — the project's color system as
 *  data. `paletteApply` stamps colors onto shape fills / strokes / text. */
export interface Swatch {
  /** 1..80 chars, unique within the doc */
  name: string;
  /** hex colors: #rgb or #rrggbb */
  colors: string[];
}

/** Editable shape metadata (additive, any version — text-spec precedent). */
export interface LayerShape {
  kind: 'rect' | 'roundrect' | 'ellipse' | 'line' | 'path';
  /** geometry in layer-local px — the rasterizer fills inside this.
   *  For 'path' this stays the vertex bbox (0,0,w,h) for consistency;
   *  the geometry itself is `points`. */
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  color: [number, number, number];
  /** roundrect corner radius (local px); default 12 */
  radius?: number;
  /** 'line' only: stroke width in local px, 1..5000; default 2 */
  lineWidth?: number;
  /** 'line' only: stroke pattern; default solid */
  lineStyle?: 'solid' | 'dashed' | 'dotted';
  /** 'line' only: end caps (dotted forces round); default butt */
  lineCap?: 'butt' | 'round' | 'square';
  /** roundrect only (additive): 60% smoothed corners — Figma's cubic–arc–cubic
   *  squircle construction (Compositor 1.5.3); nil/false = circular corners */
  smooth?: boolean;
  /** 'path' only (additive): closed-polygon vertices in layer-local px —
   *  filled with the even–odd rule (the pen tool's output). Each vertex may
   *  carry cubic handles in the same local space: h2 steers the segment
   *  toward the NEXT vertex, h1 arrives from the PREVIOUS one; absent =
   *  straight segment (corner anchor) */
  points?: PathAnchor[];
  /** v10 'path' only: the full multi-subpath form — each subpath combines
   *  by its op (PS 合并形状/减去/相交/排除). When present it is the
   *  geometry of record; `points` above stays as the single-subpath
   *  shorthand older files (and simple pen paths) use. */
  subpaths?: ShapeSubpath[];
  /** (additive) PS's shape stroke. On 'path' shapes it is drawn around the
   *  geometry's boundary ON TOP of the fill (`align` picks the side; joins
   *  render round, distance metric; dash phase runs along the flattened
   *  boundary). On rect / roundrect / ellipse it is an inside stroke,
   *  `width` wide along the fill's own edge — the box never grows, `align`
   *  is ignored, and a width past half the shorter side is capped there.
   *  A line ignores it. */
  stroke?: ShapeStrokeSpec;
  /** (additive) Align Edges: rendered, the box the shape paints — the
   *  fill's, or the stroke's outer edge — is fitted to whole layer pixels
   *  (left/top to the nearer pixel, a half up; the geometry translated and
   *  scaled into it, the stroke keeping its width). The stored geometry is
   *  never changed; absent renders it where it is. */
  alignEdges?: boolean;
}

/** A pen-path vertex: position plus optional cubic control handles
 *  (layer-local px, same frame as the anchor). */
export interface PathAnchor {
  x: number;
  y: number;
  /** PowerStroke 逐节点宽度 (T16, additive): px DIAMETER at this anchor for
   *  ribbon rendering (`paintPowerStroke`; 描边路径's PowerStroke mode).
   *  Absent = the stroke's uniform size. */
  width?: number;
  /** incoming handle (shapes the segment FROM the previous anchor) */
  h1?: { x: number; y: number };
  /** outgoing handle (shapes the segment TO the next anchor) */
  h2?: { x: number; y: number };
}

/** PS's shape-stroke options (图层 › 描边), for path shapes. */
export interface ShapeStrokeSpec {
  /** stroke width in layer-LOCAL px, 1..500 */
  width: number;
  color: [number, number, number];
  /** which side of the boundary the stroke sits on (default 'center') */
  align?: 'center' | 'inside' | 'outside';
  /** dash pattern along the boundary (default 'solid') */
  style?: 'solid' | 'dashed' | 'dotted';
}

/** Frame animation on an image layer (v7, the GIF timeline). Every frame is
 *  a full-canvas PNG in images/ — the decoder composites GIF deltas at
 *  import, so frames are independent. `imageFile` mirrors frames[0].file
 *  (loader-enforced): a reader without animation support renders the still
 *  first frame, and CLI renders stay deterministic at frame 0. */
export interface LayerAnimation {
  frames: Array<{ file: string; delayMs: number }>;
  /** 0 = loop forever (GIF NETSCAPE semantics), 1 = play once */
  loopCount: number;
}

/** v12: the document timeline (Genesis track — docs/genesis.zh-CN.md, gap 2:
 *  animation as a function of t instead of frame-as-asset). When present,
 *  GIF/APNG export renders `frameCount` frames at t = k/(frameCount−1);
 *  still renders pose frame 0 (the v7 determinism convention). Layers with
 *  keyframes evaluate poses per frame; layers with v7 frame-swap animation
 *  advance linearly along the same timeline. Deep documents refuse it at
 *  render time. */
export interface DocTimeline {
  /** export fps, integer 1..120 — frame delayMs = round(1000/fps) */
  fps: number;
  /** frames to render, integer 1..LIMITS.animMaxFrames */
  frameCount: number;
  /** GIF/APNG loop count, ≥0 (0 = loop forever) */
  loopCount: number;
}

export type EasingName = 'linear' | 'hold' | 'easeIn' | 'easeOut' | 'easeInOut';

/** v12: keyframe poses on an image layer (requires doc.timeline). A property
 *  animates between the keyframes that define it (carry-forward within the
 *  keyframe list); properties no keyframe defines keep the layer's manifest
 *  values. t is the normalized timeline position 0..1, strictly ascending. */
export interface Keyframe {
  t: number;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  /** clockwise degrees — the transform's rotation semantics */
  rotation?: number;
  /** layer opacity 0..1 */
  opacity?: number;
  /** easing INTO this keyframe (the segment arriving here); default linear */
  easing?: EasingName;
  /** DocPath id: (x,y) sampled along the path at the eased segment position
   *  (path-u = the keyframe's own t) — overrides x/y keyframe props; every
   *  along on the layer must name the same path */
  along?: string;
}

/** Alignment guide — optional additive field, session-editable. */
export interface Guide {
  id: string;
  axis: 'horizontal' | 'vertical';
  position: number;
}

/** 透视助手 (T13, painting aid — additive like guides, never rendered):
 *  one/two/three-point perspective. The editor's stroke snap and the canvas
 *  overlay read this; agents set it through `setPerspective`. */
export interface PerspectiveAssist {
  /** 一点/两点/三点透视 */
  mode: 'one' | 'two' | 'three';
  /** 视平线 y（文档 px） */
  horizon: number;
  /** 消失点（mode 决定 1/2/3 个；三点透视的第三个可离地平线，天点/地点） */
  vanishingPoints: Array<{ x: number; y: number }>;
}

/** A review mark: a region of the document and a sentence, from either hand
 *  (the iteration list's 3.7). It reaches the other side as structured
 *  input — an op lists it, the editor draws it. Additive, any version. */
export interface ReviewMark {
  id: string;
  /** document space: [x, y, w, h] */
  rect: [number, number, number, number];
  text: string;
  by: 'owner' | 'agent';
  /** epoch ms */
  at: number;
  /** the layer it is about, when it is about one */
  layerId?: string;
  /** absent while the mark is open */
  resolved?: { by: 'owner' | 'agent'; at: number; note?: string };
}

/** A correction submitted as a named revision (the iteration list's 3.7).
 *  The owner paints a correction on a layer; the editor commits that layer
 *  as a revision: the strokes as data, and an overlay picture of them on
 *  the photo for the agent to READ before it applies any rule. A rule that
 *  would rewrite a protected layer is refused while a revision is unread.
 *  Additive, any version — nothing here is rendered. */
export interface Revision {
  id: string;
  name: string;
  by: 'owner';
  /** epoch ms */
  at: number;
  note?: string;
  /** the layer that holds the correction — its pixels are the correction */
  layer: string;
  /** the correction's strokes: every stroke of the owner's hand on the layer
   *  as a record — `kind` says which engine painted it and what replays it
   *  (absent: the paint engine's own record). See src/paint/hand-strokes.ts */
  strokes: RevisionStroke[];
  /** revisions written before 2026-11-30: strokes that had no data form and
   *  are only in the picture (since then every stroke is a record) */
  unrecorded?: number;
  /** the correction drawn over `over`: a project-relative PNG at document size */
  overlay: string;
  /** the layer the overlay shows the correction on (the photo) */
  over?: string;
  /** the review marks submitted with it */
  marks: string[];
  /** set when the agent has read it (applyOps with `read`) */
  read?: { by: 'agent'; at: number; note?: string };
}

export interface Manifest {
  format: typeof FORMAT_ID;
  /** 1 = legacy (no groups/clipping/effects), 2 = groups/effects,
   *  3 = group masks, 4 = live masks, 5 = deep pixels (16-bit PNG / EXR
   *  layer images — detected from the files themselves, not manifest
   *  fields). All readable; writers bump on first use of a feature. */
  version: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 | 13 | 14 | 15 | 16 | 17 | 18 | 19 | 20 | 21 | 22 | 23 | 24 | 25 | 26 | 27 | 28 | 29 | 30;
  /** `linear: true` marks a document whose samples are LINEAR light (a 32-bit
   *  PSD import): adjustments then evaluate in linear, unclipped, as Photoshop
   *  does on 32-bit documents. */
  /** `gray: true` marks a GRAYSCALE document: its samples live in the gray
   *  working space (Dot Gain 20%), whose tone curve is a ~1.73 power rather
   *  than 2.2 — Exposure linearizes through it. */
  canvas: { width: number; height: number; linear?: boolean; gray?: boolean };
  /** Bottom-to-top render order. */
  layers: Layer[];
  /** Optional alignment guides (additive, not gated on version). */
  guides?: Guide[];
  /** 透视助手 (T13): the perspective painting assistant (additive, not
   *  gated on version — aids never affect rendering). */
  perspective?: PerspectiveAssist;
  /** v10: the document's saved paths (the 路径 panel) — geometry in DOC px,
   *  independent of any layer. Writers bump to 10 on first use. */
  paths?: DocPath[];
  /** v12: the document timeline (Genesis 时间维) — GIF/APNG export renders
   *  frameCount frames of the keyframed layer tree; writers bump to 12 on
   *  first use. */
  timeline?: DocTimeline;
  /** v12 (Genesis): named palettes — the color system as data; writers
   *  bump to 12 on first use. */
  swatches?: Swatch[];
  /** Spot channels carried out of a PSD/TIFF import (additive, not gated on
   *  version): the ink channel's name and its grayscale plane as a
   *  project-relative 8-bit PNG (opaque, gray in RGB). v1 preserves the
   *  data — the composite render does not paint spot inks yet. */
  /** Preserved spot channels (additive, any version): each file an opaque
   *  8-bit gray PNG (white = full ink). `color` is the ink's display color —
   *  the composite OVERPRINTS ink×density in that color; absent = the ink is
   *  preserved but not painted. */
  spotChannels?: Array<{ name: string; file: string; color?: [number, number, number] }>;
  /** Corrections as named revisions (the iteration list's 3.7; additive,
   *  any version — see Revision). */
  revisions?: Revision[];
  /** Review marks — a region and a sentence (additive, any version). */
  marks?: ReviewMark[];
}

/** Photoshop's path operations — how a subpath combines with the ones
 *  before it at fill time (the first subpath always combines). */
export type PathOp = 'combine' | 'subtract' | 'intersect' | 'exclude';

/** One subpath of a shape or document path: a closed pen path plus its op. */
export interface ShapeSubpath {
  op: PathOp;
  /** layer-local px (on a LayerShape) or doc px (on a DocPath) */
  points: PathAnchor[];
}

/** A named document path (路径面板 entry; PS "NamedPath"). */
export interface DocPath {
  id: string;
  name: string;
  subpaths: ShapeSubpath[];
}
