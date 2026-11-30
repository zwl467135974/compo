/**
 * "Photo → painted portrait" (the iteration list's §5): the portrait line
 * as ONE op batch. The replication line that made `demo/portrait.compo` ran
 * for eleven days through scripts that painted on raw canvases and pushed
 * the results into the project; this is what they did, as ops:
 *
 *   faceParse        the semantic regions of the photo
 *   portraitTone     the painting regions and each one's tone layers
 *   portraitGlaze    the fine painting of a region — the photo's own
 *                    luminance (features included) as grey value layers,
 *                    the colour as glazes
 *   fieldStrokes     three stroke layers along the measured flow
 *   portraitFeatures the brows, eyes, lips and nose from measured shapes
 *                    (off where a glaze paints them), and the jewellery
 *   portraitInk      the line art reconciled with the paint — laid while
 *                    anything is left for it to describe: with every region
 *                    glazed each edge and strand is painted, and an outline
 *                    round the hair only reads as a cut-out
 *   portraitDetail   the eyes' detail: strokes designed on what the photo
 *                    measures — the lid's line and its lashes, the crease, the
 *                    lower lid, the iris with its ring, fibres, pupil and
 *                    reflections, the corners. The photo has no more to give
 *                    at this scale; the detail may be plainer than the photo.
 *                    It is laid over the glazed skin by default, and not over
 *                    a face rebuilt from shapes (the glaze paints a continuous
 *                    face for it to sit on)
 *
 * Nothing here measures or draws: it lays the batch out — which op reads
 * which layer, where each layer goes in the stack — so that a client (the
 * CLI's `compo painted-portrait`, the MCP tool) hands one batch to
 * `applyOps`, and the owner reads it, dry-runs it, or reviews it layer by
 * layer.
 *
 * Every region is glazed by default (2026-11-29): a face rebuilt from
 * measured shapes sat where hers sits and was still another face — the
 * cold judges stopped it at 60 on likeness — while the glaze paints what
 * the photo measures, and the strokes and the line art keep the hand in
 * it. Without the glaze (`glaze: false`) the batch is the line as it stood
 * on 11-27, without the detail.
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
import type { PortraitGlazeParams } from './paint/portrait-glaze.js';
import type { PortraitDetailOp } from './ops-portrait.js';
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

type Region = 'cloth' | 'hair' | 'skin';
const REGIONS: Region[] = ['cloth', 'hair', 'skin'];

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
  /** the layers take the ids `<id>-cloth`, `<id>-hair`, `<id>-skin`, `<id>-features`, `<id>-ink`, `<id>-detail` (default "painted") */
  id?: string;
  /** where the painting goes (default: above the photo, or above the line art when there is one) */
  above?: string | null;
  /** the titles of the three regions in the layer names (default 上衣 / 头发 / 肤色) */
  names?: { cloth?: string; hair?: string; skin?: string };
  regions?: PortraitRegionParams;
  /** which stages run (default: all; the detail only over the glazed skin) */
  stages?: Partial<Record<'strokes' | 'features' | 'ink' | 'detail', boolean>>;
  /** the eyes' detail (portraitDetail): the op's own knobs — strength, lashes, liner, iris, … — and its seed is the batch's */
  detail?: false | Omit<PortraitDetailOp, 'source' | 'id' | 'above' | 'bake' | 'force'>;
  /** the fine painting of a region (portraitGlaze): which regions it paints (default: all three)
   *  and the kernel's knobs; false: none — the features are rebuilt from measured shapes instead */
  glaze?: false | ({ regions?: Region[] } & PortraitGlazeParams);
  /** the one seed of the three stroke layers (default 7) */
  seed?: number;
  /** what the painter read off the photo by eye: no measurement finds it. Where a glaze paints the
   *  region, the photo's own jewellery is painted already — pass what lies on a region it does not */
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

export const PORTRAIT_STROKES: Record<Region, StrokeAsk> = {
  cloth: { radius: 9, spacing: 6.5, length: 35, width: pair(3, 5.5), opacity: pair(0.22, 0.4), step: 2.2, minCoherence: 0, erode: 4, hardness: 1, taper: 0, jitter: 5, shift: 0, toneBelow: 0, layerOpacity: 0.5 },
  hair: { radius: 12, spacing: 3.6, length: pair(20, 33), width: pair(1, 2.5), opacity: pair(0.3, 0.75), step: 1.5, minCoherence: 0.04, erode: 2, hardness: 1, taper: 0, jitter: 6, shift: 0.38, toneBelow: 0, layerOpacity: 0.8 },
  // the skin takes no stroke in a crease (a dark stroke there is a smear), nor on the features (painted
  // shapes of their own) — `portraitTone` keeps where it does as `<id>-skin-dabs`
  skin: { radius: 7, spacing: 5, length: pair(22, 40), width: pair(6, 24), opacity: pair(0.35, 0.55), step: 2, minCoherence: 0, erode: 4, hardness: 0, taper: 0, jitter: 6, shift: 0.1, toneBelow: 150, layerOpacity: 0.65 },
};

/** How a glazed region's strokes differ. Their palette is the photo's own
 *  tones, measured where they land, at `bands` stops — fine, so a stroke
 *  that takes a neighbouring level still lies close to the tone under it.
 *  The skin's dabs stand apart and keep clear of the features: over the
 *  tone layers a coat of them came out 95% opaque, its darkest stops 15-30
 *  levels above the photo — a light halo round every feature. They are
 *  broad: a thin stroke on smooth skin reads as a wrinkle (cold judges,
 *  2026-11-29), a broad one as paint. And `slope`: a broad stroke has one
 *  colour for its whole path, so where the shading turns fast (a form
 *  shadow) it lays the mean of light and shade over both — the chin read
 *  round. There the skin takes no stroke. */
export const PORTRAIT_STROKES_GLAZED: Partial<Record<Region, Partial<StrokeAsk> & { bands: number; margin?: number; slope?: number }>> = {
  // `erode`: a strand within a few px of the region's edge runs along it
  // and reads as an outline; the edge itself is the glaze's to paint
  cloth: { bands: 5, erode: 6 },
  hair: { bands: 12, erode: 6 },
  skin: { spacing: 14, length: pair(40, 70), width: pair(22, 44), opacity: pair(0.35, 0.6), erode: 24, jitter: 4, shift: 0.15, bands: 12, margin: 26, slope: 1 },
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
  const detail = params.detail === false ? {} : params.detail ?? {};
  // the glaze: which regions it paints, and the kernel's knobs
  const glazed: Region[] = params.glaze === false ? [] : (params.glaze?.regions ?? ['cloth', 'hair', 'skin']);
  const { regions: _asked, ...glaze } = params.glaze === false ? {} : params.glaze ?? {};
  if (!Array.isArray(glazed) || glazed.some((r) => !REGIONS.includes(r))) throw new Error(`painted-portrait: glaze.regions must name cloth, hair and/or skin (got ${Array.isArray(glazed) ? glazed.join(', ') : String(_asked)})`);
  if (glazed.length > 1 && glaze.levels !== undefined) throw new Error('painted-portrait: glaze.levels names the stops of ONE region — give them with a single region in glaze.regions');
  // where the glaze paints the skin, the measured features are painted already: the features op then
  // carries only what no measurement finds
  const featuresOn = stages.features && (!glazed.includes('skin') || params.jewellery !== undefined || params.hueTint !== undefined);
  const seed = params.seed ?? 7;
  const ops: Op[] = [];
  // the parse: run when the photo carries none, or when a box is asked for
  if (params.parseRect !== undefined || !photo.faceParse) ops.push({ op: 'faceParse', id: source, ...(params.parseRect ? { rect: params.parseRect } : {}) });
  const anchor = params.above === undefined ? (params.ink ?? source) : params.above;
  const names = params.names ?? {};
  const skinGlazed = glazed.includes('skin');
  // the detail is laid over the glazed skin by default, and not otherwise
  if (stages.detail === undefined) stages.detail = skinGlazed && params.detail !== false;
  if (stages.detail && !skinGlazed) throw new Error('painted-portrait: the eyes\' detail is laid over the glazed skin — it has no continuous face to sit on without the glaze (glaze: false, or a glaze.regions without skin); pass stages: { detail: false } for the line as it stood');
  // a glazed region's tone layers are its base and one stop (the glaze covers
  // them), and the skin lays no blush under its glaze
  ops.push({
    op: 'portraitTone', source, id, ...(anchor !== null ? { above: anchor } : { above: null }), ...(params.regions ? { regions: params.regions } : {}), names,
    ...(glazed.length ? { levels: Object.fromEntries(glazed.map((r) => [r, [PORTRAIT_LEVELS[r][0], PORTRAIT_LEVELS[r][PORTRAIT_LEVELS[r].length - 1]]])) } : {}),
    ...(skinGlazed ? { blush: false, skinDabs: { margin: PORTRAIT_STROKES_GLAZED.skin!.margin, slope: PORTRAIT_STROKES_GLAZED.skin!.slope } } : {}),
  });
  // the last visible tone layer of a region: its last stop, or the blush on
  // the skin — a stroke layer, the features and the line art hang after it
  const topOf = (region: Region): string => {
    if (region === 'skin' && !skinGlazed) return `${id}-skin-blush`;
    const stops = glazed.includes(region) ? 1 : PORTRAIT_LEVELS[region].length - 1;
    return `${id}-${region}-t${stops}`;
  };
  if (stages.strokes) {
    const stroke = (region: Region): void => {
      const { layerOpacity, ...asked } = PORTRAIT_STROKES[region];
      const { bands, margin: _margin, ...over } = PORTRAIT_STROKES_GLAZED[region] ?? {};
      const askedStroke = glazed.includes(region) ? { ...asked, ...over } : asked;
      const base = `${id}-${region}`;
      ops.push({
        op: 'fieldStrokes', id: `${base}-strokes`, name: region === 'cloth' ? `${names?.cloth ?? '上衣'}·笔触` : region === 'hair' ? `${names?.hair ?? '头发'}·发丝笔触（顺发流）` : `${names?.skin ?? '肤色'}·笔触（顺形体）`,
        source: `${base}-field`, above: topOf(region),
        // the skin strokes land where the skin takes them; the others in the region itself
        mask: region === 'skin' ? { layer: `${base}-dabs`, channel: 'alpha' } : { layer: base, channel: 'mask' },
        // over a glaze the strokes take the photo's own tones, measured where
        // they land; else the curve the tone layers under them were cut from
        palette: glazed.includes(region) ? { from: source, bands: bands ?? 6 } : { curve: base },
        // the ink is the paint engine's: the plan's own records replayed, in one
        // pass — the ink of strokes-as-data and of the editor's v2 brush, and
        // the bake the Rust engine runs too. (The owner's decision, 2026-11-30.
        // Until then the batch baked through the shared TS brush, another
        // rasterizer: on this card it laid 46% less ink in the hair; that bake
        // stays for the recipes recorded before.)
        ...askedStroke, seed, bake: 'native',
      });
      ops.push({ op: 'updateLayer', id: `${base}-strokes`, patch: { clipTo: base, opacity: layerOpacity } });
    };
    stroke('cloth');
    stroke('hair');
    stroke('skin');
  }
  // the line art is laid while a region is left for it to describe
  const inkOn = stages.ink && glazed.length < REGIONS.length;
  // the top of the skin's group, as far as it is laid yet
  const skinTop = (): string => (stages.strokes ? `${id}-skin-strokes` : topOf('skin'));
  if (featuresOn) {
    ops.push({
      op: 'portraitFeatures', source, id: `${id}-features`, above: skinTop(),
      ...(skinGlazed ? { features: { brows: false, eyes: false, lips: false, nose: false }, ears: false } : {}),
      ...(params.jewellery ? { jewellery: params.jewellery } : {}), ...(params.hueTint ? { hueTint: params.hueTint } : {}),
    });
  }
  if (inkOn) {
    const rules = params.inkRules ?? {};
    // where the glaze paints the skin, every edge of it is painted: a line
    // on a painted edge reads as a mask's, so the skin takes no ink — unless
    // the caller names where the jaw line runs, and asks for it that way
    ops.push({ op: 'portraitInk', source, ink: params.ink!, id: `${id}-ink`, above: featuresOn ? `${id}-features` : skinTop(), ...(params.regions ? { regions: params.regions } : {}),
      ...(rules.keep ? { keep: rules.keep } : {}), ...(rules.remove ? { remove: rules.remove } : {}),
      ...(rules.jaw ? { jaw: rules.jaw } : skinGlazed ? { overSkin: false, neckline: false } : {}) });
  }
  // the original line art shows through nothing: the painting covers it, and
  // it is hidden under the reconciled lines when there are any
  if (stages.ink && params.keepInkVisible !== true) ops.push({ op: 'updateLayer', id: params.ink!, patch: { visible: false } });
  // last, over everything painted: the eyes' detail. Its strokes are baked
  // through the paint engine like the batch's other strokes — and, as the op
  // lays an engine bake, the layer keeps their records (1,246 on the card:
  // under strokes-as-data's 10,000)
  if (stages.detail) {
    const { seed: _detailSeed, ...asked } = detail;
    ops.push({ op: 'portraitDetail', source, id: `${id}-detail`, name: '眼睛细部', above: inkOn ? `${id}-ink` : featuresOn ? `${id}-features` : skinTop(), ...asked, seed, bake: 'native' });
  }
  // last the glaze, slipped UNDER the first layer that must show over it —
  // its strokes, else the features, else the line art — because which glaze
  // layer comes out last is the region's to say; with none above it, it
  // takes its place after the region's tone layers
  for (const region of REGIONS) {
    if (!glazed.includes(region)) continue;
    const under = stages.strokes ? `${id}-${region}-strokes`
      : region === 'skin' ? (featuresOn ? `${id}-features` : inkOn ? `${id}-ink` : null) : null;
    ops.push({
      op: 'portraitGlaze', source, id: `${id}-${region}-glaze`, region, ...(names[region] ? { name: names[region] } : {}),
      ...(params.regions ? { regions: params.regions } : {}),
      ...(under !== null ? { below: under } : { above: topOf(region) }),
      ...glaze,
    });
  }
  return ops;
}
