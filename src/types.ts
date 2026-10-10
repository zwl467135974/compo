/**
 * Core data model for the `.compo` project format (version 1).
 * This file is the single source of truth mirrored by docs/format.md.
 */

export const FORMAT_ID = 'compo-project' as const;
export const FORMAT_VERSION = 1 as const;

/** Limits — validate() rejects anything beyond these before render. */
export const LIMITS = {
  canvasSide: 30_000,
  maxLayers: 10_000,
  manifestBytes: 4 * 1024 * 1024,
  maxCurvePoints: 32,
} as const;

export type BlendMode =
  | 'normal'
  | 'multiply'
  | 'screen'
  | 'overlay'
  | 'darken'
  | 'lighten'
  | 'difference'
  | 'color-dodge'
  | 'color-burn';

export const BLEND_MODES: readonly BlendMode[] = [
  'normal', 'multiply', 'screen', 'overlay', 'darken', 'lighten',
  'difference', 'color-dodge', 'color-burn',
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
}

export type Adjustment =
  | { type: 'exposure'; exposure: number } // stops, -10..10
  | {
      type: 'levels';
      inBlack: number; // 0..254
      inWhite: number; // 1..255, > inBlack
      gamma: number; // 0.01..10
      outBlack: number; // 0..255
      outWhite: number; // 0..255, >= outBlack
    }
  | { type: 'curves'; points: Array<{ x: number; y: number }> } // 0..255, 2..32 points
  | {
      type: 'hue-saturation';
      hue: number; // -180..180 degrees
      saturation: number; // -100..100
      lightness: number; // -100..100
    }
  | { type: 'invert' };

/**
 * A layer record. `layers` in the manifest is ordered bottom-to-top.
 * - image layers carry pixels in `imageFile`
 * - adjustment layers carry a per-pixel operation in `adjustment`
 * On an adjustment layer, `opacity` doubles as adjustment strength (0..1).
 */
export interface Layer {
  id: string;
  name?: string;
  kind: 'image' | 'adjustment';
  /** Image layers only. Path relative to project root. */
  imageFile?: string;
  /** Adjustment layers only. */
  adjustment?: Adjustment;
  visible?: boolean; // default true
  opacity?: number; // 0..1, default 1
  blendMode?: BlendMode; // default 'normal'; rejected on adjustment layers
  transform?: Transform; // image layers; default = natural size at (0,0)
  mask?: LayerMask;
}

export interface Manifest {
  format: typeof FORMAT_ID;
  version: typeof FORMAT_VERSION;
  canvas: { width: number; height: number };
  /** Bottom-to-top render order. */
  layers: Layer[];
}
