/**
 * "Photo → painted portrait" (the iteration list's §5): the portrait line
 * as ONE op batch. The replication line that made `demo/portrait.compo` ran
 * for eleven days through scripts that painted on raw canvases and pushed
 * the results into the project; this is what they did, as five ops:
 *
 *   faceParse        the semantic regions of the photo
 *   portraitTone     the painting regions and each one's tone layers
 *   fieldStrokes     three stroke layers along the measured flow, painted
 *                    in the very colours of the tone layers under them
 *   portraitFeatures the brows, eyes, lips and nose
 *   portraitInk      the line art reconciled with the paint
 *
 * Nothing here measures or draws: it lays the batch out — which op reads
 * which layer, where each layer goes in the stack — so that a client (the
 * CLI's `compo painted-portrait`, the editor's 图层 › 手绘肖像…) hands one
 * batch to `applyOps`, and the owner reads it, dry-runs it, or reviews it
 * layer by layer.
 *
 * What is specific to one photograph is a parameter and never a default:
 * the box round the subject that parses cleanly, the points of jewellery
 * read off the photo by eye, the boxes the line-art rules skip. The rest —
 * how wide a stroke, how far a boundary may move — is the kernel's own
 * default, measured on the portrait line.
 */
import type { Op } from './ops.js';
import type { PortraitRegionParams } from './paint/portrait-regions.js';
import type { PortraitJewellery } from './paint/portrait-features.js';
import type { Box } from './paint/portrait-ink.js';
import { PORTRAIT_LEVELS } from './paint/portrait-tone.js';
import type { FieldStrokeAsk } from './paint/field-strokes.js';

export interface PaintedPortraitInkRules {
  /** boxes [x0, y0, x1, y1] where no rule removes ink (an ear's outline lies on the subject's edge) */
  keep?: Box[];
  /** boxes of ink that goes whole — shapes the paint replaced (an old collar, a nose stroke) */
  remove?: Box[];
  /** where the jaw line is looked for: its box and the column under the chin to track outward from */
  jaw?: { box: Box; x: number };
}

export interface PaintedPortraitParams {
  /** the photo layer. It carries the parse, or the batch runs one */
  source: string;
  /** the box [x0, y0, w, h] of the photo to parse (layer pixels). The model sees one 512² picture whatever
   *  the layer's size, so a box round the subject parses cleaner; run when the photo carries no parse yet,
   *  or whenever it is given */
  parseRect?: [number, number, number, number];
  /** the line art to reconcile with the paint — a drawing of the owner's (an editor session's), a
   *  generator's. Without it only the silhouette and the neckline are inked. It is read, never written:
   *  the batch hides it (the reconciled lines take its place) unless `keepInkVisible` */
  ink?: string;
  keepInkVisible?: boolean;
  /** the layers take the ids `<id>-cloth`, `<id>-hair`, `<id>-skin`, `<id>-features`, `<id>-ink` (default "painted") */
  id?: string;
  /** where the painting goes (default: above the photo, or above the line art when there is one) */
  above?: string | null;
  /** the titles of the three regions in the layer names (default 上衣 / 头发 / 肤色) */
  names?: { cloth?: string; hair?: string; skin?: string };
  regions?: PortraitRegionParams;
  /** which stages run (default: all) */
  stages?: Partial<Record<'strokes' | 'features' | 'ink', boolean>>;
  /** the one seed of the three stroke layers (default 7) */
  seed?: number;
  /** what the painter read off the photo by eye: no measurement finds it */
  jewellery?: PortraitJewellery;
  /** a garment of its own hue under the neckline: the box [x0, y0, w, h] to look in */
  hueTint?: [number, number, number, number];
  /** the line-art rules' boxes */
  inkRules?: PaintedPortraitInkRules;
}

/** The portrait's stroke layers as the line painted them — what the stroke
 *  round measured (demo/paint/h-strokes.ts): fine strands along the hair's
 *  flow, dabs along the form of the skin, long strokes on the cloth. */
type StrokeAsk = FieldStrokeAsk & { layerOpacity: number };
const pair = (a: number, b: number): [number, number] => [a, b];

export const PORTRAIT_STROKES: Record<'cloth' | 'hair' | 'skin', StrokeAsk> = {
  cloth: { radius: 9, spacing: 6.5, length: 35, width: pair(3, 5.5), opacity: pair(0.22, 0.4), step: 2.2, minCoherence: 0, erode: 4, hardness: 1, taper: 0, jitter: 5, shift: 0, toneBelow: 0, layerOpacity: 0.5 },
  hair: { radius: 12, spacing: 3.6, length: pair(20, 33), width: pair(1, 2.5), opacity: pair(0.3, 0.75), step: 1.5, minCoherence: 0.04, erode: 2, hardness: 1, taper: 0, jitter: 6, shift: 0.38, toneBelow: 0, layerOpacity: 0.8 },
  // the skin takes no stroke in a crease (a dark stroke there is a smear), nor on the features (painted
  // shapes of their own) — `portraitTone` keeps where it does as `<id>-skin-dabs`
  skin: { radius: 7, spacing: 5, length: pair(22, 40), width: pair(6, 24), opacity: pair(0.35, 0.55), step: 2, minCoherence: 0, erode: 4, hardness: 0, taper: 0, jitter: 6, shift: 0.1, toneBelow: 150, layerOpacity: 0.65 },
};

/** The batch that paints a portrait. `layers` is the project's layer list
 *  (ids, and which carry a parse): it decides whether a parse is run, and
 *  it names a line-art layer that is not there. */
export function paintedPortraitOps(params: PaintedPortraitParams, layers: ReadonlyArray<{ id: string; faceParse?: unknown }>): Op[] {
  const { source } = params;
  if (!source) throw new Error('painted-portrait: name the photo layer (source)');
  const photo = layers.find((l) => l.id === source);
  if (!photo) throw new Error(`painted-portrait: no layer "${source}"`);
  if (params.ink !== undefined && !layers.some((l) => l.id === params.ink)) throw new Error(`painted-portrait: no layer "${params.ink}" for the line art`);
  if (params.above != null && !layers.some((l) => l.id === params.above)) throw new Error(`painted-portrait: no layer "${params.above}" for above`);
  if (params.id !== undefined && !/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(params.id)) throw new Error('painted-portrait: id must be letters, digits, "-" and "_"');
  const id = params.id ?? 'painted';
  const stages = { strokes: true, features: true, ink: true, ...params.stages };
  if (params.ink === undefined) stages.ink = false;
  const seed = params.seed ?? 7;
  const ops: Op[] = [];
  // the parse: run when the photo carries none, or when a box is asked for
  if (params.parseRect !== undefined || !photo.faceParse) ops.push({ op: 'faceParse', id: source, ...(params.parseRect ? { rect: params.parseRect } : {}) });
  const anchor = params.above === undefined ? (params.ink ?? source) : params.above;
  const names = params.names ?? {};
  ops.push({ op: 'portraitTone', source, id, ...(anchor !== null ? { above: anchor } : { above: null }), ...(params.regions ? { regions: params.regions } : {}), names });
  // a stroke layer hangs after the last visible layer of its region — its
  // last tone stop, or the blush on the skin — so it sits with its own group
  // in the stack (the hidden helper layers lie under the painting)
  const topOf = (region: 'cloth' | 'hair' | 'skin'): string => (region === 'skin' ? `${id}-skin-blush` : `${id}-${region}-t${PORTRAIT_LEVELS[region].length - 1}`);
  if (stages.strokes) {
    const stroke = (region: 'cloth' | 'hair' | 'skin'): void => {
      const { layerOpacity, ...asked } = PORTRAIT_STROKES[region];
      const base = `${id}-${region}`;
      ops.push({
        op: 'fieldStrokes', id: `${base}-strokes`, name: region === 'cloth' ? `${names?.cloth ?? '上衣'}·笔触` : region === 'hair' ? `${names?.hair ?? '头发'}·发丝笔触（顺发流）` : `${names?.skin ?? '肤色'}·笔触（顺形体）`,
        source: `${base}-field`, above: topOf(region),
        // the skin strokes land where the skin takes them; the others in the region itself
        mask: region === 'skin' ? { layer: `${base}-dabs`, channel: 'alpha' } : { layer: base, channel: 'mask' },
        // the curve the tone layers under these strokes were cut from
        palette: { curve: base },
        ...asked, seed, bake: true,
      });
      ops.push({ op: 'updateLayer', id: `${base}-strokes`, patch: { clipTo: base, opacity: layerOpacity } });
    };
    stroke('cloth');
    stroke('hair');
    stroke('skin');
  }
  // the top of the skin's group: its strokes when there are any, else its
  // blush, else its field
  const skinTop = stages.strokes ? `${id}-skin-strokes` : `${id}-skin-blush`;
  if (stages.features) {
    ops.push({ op: 'portraitFeatures', source, id: `${id}-features`, above: skinTop, ...(params.jewellery ? { jewellery: params.jewellery } : {}), ...(params.hueTint ? { hueTint: params.hueTint } : {}) });
  }
  if (stages.ink) {
    const rules = params.inkRules ?? {};
    ops.push({ op: 'portraitInk', source, ink: params.ink!, id: `${id}-ink`, above: stages.features ? `${id}-features` : skinTop, ...(params.regions ? { regions: params.regions } : {}),
      ...(rules.keep ? { keep: rules.keep } : {}), ...(rules.remove ? { remove: rules.remove } : {}), ...(rules.jaw ? { jaw: rules.jaw } : {}) });
    if (params.keepInkVisible !== true) ops.push({ op: 'updateLayer', id: params.ink!, patch: { visible: false } });
  }
  return ops;
}
