/**
 * Photoshop style libraries (.asl / .ln — the Styles panel's Import Styles…
 * / Export Styles…). Container per the clean-room spec (photocraft
 * crates/psd asl.rs): u16 version 2, "8BSL", u16 sub-version 3, u32 pattern
 * section length + Patt block records (the same records a PSD's global
 * pattern sections carry), u32 style count, then per style a u32 record
 * length with TWO versioned descriptors — identity (class `null`: `Nm  `
 * name, `Idnt` id) and the style descriptor (class `Styl`: `Lefx`,
 * `blendOptions`, `documentMode`) — and zero padding up to the next 4-byte
 * line (the length may or may not count it; the reader skips at most 3
 * bytes after each record either way).
 *
 * Effects map through ag-psd's own parseEffects into our corpus-verified
 * mapEffects (the exact path the PSD import rides). Pattern overlays are
 * mapped separately against the library's own patterns — their pixel rows
 * arrive mirrored exactly like PSD patterns, so staging flips once at the
 * asset (measured against PS, same as src/psd.ts).
 */
import { createReader, readPattern } from 'ag-psd/dist/psdReader.js';
import { parseEffects, readVersionAndDescriptor, writeVersionAndDescriptor, serializeEffects, writeDescriptorStructure } from 'ag-psd/dist/descriptor.js';
import { writeInt32, writeSignature, writeUint32, writeUint8, writeUnicodeStringWithPadding } from 'ag-psd/dist/psdWriter.js';
import { createWriter, writePattern, getWriterBuffer } from 'ag-psd/dist/psdWriter.js';
import type { PsdWriter } from 'ag-psd/dist/psdWriter.js';
import { BlnM, FStl, FrFl, BESl, BESs, bvlT, BETE, IGSr } from 'ag-psd/dist/descriptor.js';
import { mapEffects, BLEND_MAP } from './psd.js';
import type { LayerEffects } from './types.js';

const MAX_STYLES = 10_000;

export interface AslPattern { id: string; name: string; data: Uint8Array; width: number; height: number }

/** One resolved pattern overlay use: the pattern to stage and the overlay
 *  settings that go with it. */
export interface AslPatternUse { patternId: string; scale: number; opacity: number; blend?: string }

export interface AslStyle {
  name: string;
  id: string;
  /** compo effects (the corpus-verified mapping). Pattern overlays carry
   *  `patternFile: "asl-pattern:<id>"` placeholders — resolveStyleEffects
   *  rewrites them once the caller stages the pattern pixels. */
  effects: LayerEffects;
  patterns: AslPatternUse[];
  /** the style's own blend settings, when the library carries them */
  blend?: { mode?: string; opacity?: number; fillOpacity?: number };
}

export interface AslFile {
  styles: AslStyle[];
  patterns: AslPattern[];
  /** why the pattern section was skipped, if it didn't decode (its length
   *  is known, so the styles still load) */
  note?: string;
}

interface Cursor { p: number }

function u16(d: Uint8Array, c: Cursor): number {
  const v = (d[c.p] << 8) | d[c.p + 1];
  c.p += 2;
  return v;
}
function u32(d: Uint8Array, c: Cursor): number {
  const v = ((d[c.p] << 24) | (d[c.p + 1] << 16) | (d[c.p + 2] << 8) | d[c.p + 3]) >>> 0;
  c.p += 4;
  return v;
}
function take(d: Uint8Array, c: Cursor, n: number): Uint8Array {
  const s = d.subarray(c.p, c.p + n);
  c.p += n;
  return s;
}

export function parseAsl(data: Uint8Array): AslFile {
  const c: Cursor = { p: 0 };
  const version = u16(data, c);
  const sig = Buffer.from(take(data, c, 4)).toString('latin1');
  const sub = u16(data, c);
  if (sig !== '8BSL') throw new Error(`not a style library (found "${sig}", expected 8BSL)`);
  if (version !== 2 || sub !== 3) throw new Error(`unsupported style library version ${version}.${sub} (only 2.3, Photoshop 6 and later)`);
  const plen = u32(data, c);

  // the pattern section: Patt block records back to back until it ends
  const patterns: AslPattern[] = [];
  let note: string | undefined;
  const sectionEnd = c.p + plen;
  if (plen > 0) {
    // per-record tolerance: a record is length-prefixed, so one malformed
    // entry is skipped by its own length word and the rest still load
    let failures = 0;
    while (c.p + 4 <= sectionEnd) {
      const len = ((data[c.p] << 24) | (data[c.p + 1] << 16) | (data[c.p + 2] << 8) | data[c.p + 3]) >>> 0;
      if (len === 0) break;
      const padded = len + ((4 - (len % 4)) % 4);
      const viewEnd = Math.min(sectionEnd, c.p + 4 + padded);
      try {
        const reader = createReader(data.buffer, data.byteOffset + c.p, viewEnd - c.p);
        const pat = readPattern(reader);
        const w = pat.bounds?.w ?? 0;
        const h = pat.bounds?.h ?? 0;
        if (pat.id && pat.data?.length && w > 0 && h > 0) {
          patterns.push({ id: pat.id, name: pat.name ?? '', data: pat.data, width: w, height: h });
        }
        c.p = viewEnd;
      } catch (e) {
        failures++;
        note = `pattern record skipped: ${e instanceof Error ? e.message : String(e)}`;
        c.p = viewEnd;
      }
    }
    if (failures > 0) note = `${note} (${failures} record${failures > 1 ? 's' : ''})`;
  }
  c.p = sectionEnd;

  const count = u32(data, c);
  if (count > (data.length - c.p) / 4) throw new Error(`${count} styles cannot fit in the remaining ${data.length - c.p} bytes`);
  if (count > MAX_STYLES) throw new Error(`too many styles in one library (${count})`);

  const styles: AslStyle[] = [];
  for (let i = 0; i < count; i++) {
    const len = u32(data, c);
    const body = take(data, c, len);
    try {
      const idReader = createReader(body.buffer, body.byteOffset, body.byteLength);
      const identity = readVersionAndDescriptor(idReader) as Record<string, unknown>;
      const styleReader = createReader(body.buffer, body.byteOffset + idReader.offset, body.byteLength - idReader.offset);
      const styleDesc = readVersionAndDescriptor(styleReader) as Record<string, unknown>;
      const dropped = { count: 0 };
      const lefx = styleDesc['Lefx'] as Record<string, unknown> | undefined;
      const agEffects = lefx ? parseEffects(lefx, false) as { patternOverlay?: unknown } : undefined;
      const effects = agEffects ? (mapEffects({ effects: agEffects } as never, dropped) ?? {}) : {};
      // pattern overlays: mapEffects skips them (the PSD import stages pixels
      // separately) — collect the uses here against the library's patterns
      const poRaw = agEffects?.patternOverlay;
      const list = Array.isArray(poRaw) ? poRaw : poRaw ? [poRaw] : [];
      const uses: AslPatternUse[] = [];
      for (const e of list) {
        const po = e as { enabled?: boolean; scale?: { value?: number } | number; opacity?: number; blendMode?: string; pattern?: { id?: string } };
        if (po.enabled === false || !po.pattern?.id) continue;
        const rawScale = typeof po.scale === 'number' ? po.scale : po.scale?.value ?? 1;
        const blend = (BLEND_MAP as Record<string, string | undefined>)[po.blendMode ?? 'normal'];
        uses.push({
          patternId: po.pattern.id,
          scale: Math.max(1, Math.min(1000, Math.round(rawScale * 100) || 100)),
          opacity: po.opacity ?? 1,
          ...(blend && blend !== 'normal' ? { blend } : {}),
        });
        effects.patternOverlay = {
          patternFile: `asl-pattern:${po.pattern.id}`,
          scale: Math.max(1, Math.min(1000, Math.round(rawScale * 100) || 100)),
          opacity: po.opacity ?? 1,
          ...(blend && blend !== 'normal' ? { blend } : {}),
        } as never;
      }
      const blendOpts = styleDesc['blendOptions'] as Record<string, unknown> | undefined;
      const blend: AslStyle['blend'] = {};
      const mode = blendOpts?.['Md  '] as { value?: string } | string | undefined;
      const mapped = (BLEND_MAP as Record<string, string | undefined>)[(typeof mode === 'string' ? mode : mode?.value) ?? 'normal'];
      if (mapped && mapped !== 'normal') blend.mode = mapped;
      const opct = blendOpts?.['Opct'] as { value?: number } | number | undefined;
      const opacity = typeof opct === 'number' ? opct : opct?.value;
      if (opacity !== undefined && opacity < 100) blend.opacity = Math.max(0, Math.min(1, opacity / 100));
      const fill = blendOpts?.['fillOpacity'] as { value?: number } | number | undefined;
      const fillOpacity = typeof fill === 'number' ? fill : fill?.value;
      if (fillOpacity !== undefined && fillOpacity < 100) blend.fillOpacity = Math.max(0, Math.min(1, fillOpacity / 100));

      styles.push({
        name: (identity['Nm  '] as string) ?? '',
        id: (identity['Idnt'] as string) ?? '',
        effects,
        patterns: uses,
        ...(Object.keys(blend).length ? { blend } : {}),
      });
    } catch {
      // one malformed style record must not take the library down — the
      // length words keep the walk aligned regardless
      styles.push({ name: `(unreadable style #${i})`, id: '', effects: {}, patterns: [] });
    }
    const pad = (4 - (len % 4)) % 4;
    c.p = Math.min(data.length, c.p + Math.min(pad, 3));
  }
  return { styles, patterns, ...(note ? { note } : {}) };
}


/** Rewrites a style's `asl-pattern:<id>` placeholder into a real project
 *  path once the caller stages the pattern pixels — `stage` writes one
 *  library pattern (rows flipped, exactly like src/psd.ts stages PSD
 *  patterns) and returns the project-relative file. A pattern the library
 *  doesn't carry with pixels is an error (the overlay would silently
 *  disappear otherwise). */
export function resolveStyleEffects(
  style: AslStyle,
  patterns: AslPattern[],
  stage: (pattern: AslPattern) => string,
): LayerEffects {
  const effects = style.effects;
  const po = effects.patternOverlay as { patternFile?: string } | undefined;
  if (!po?.patternFile?.startsWith('asl-pattern:')) return effects;
  const id = po.patternFile.slice('asl-pattern:'.length);
  const libPattern = patterns.find((p) => p.id === id);
  if (!libPattern) throw new Error(`style "${style.name}" needs pattern ${id}, which the library does not carry with pixels`);
  effects.patternOverlay = { ...po, patternFile: stage(libPattern) } as never;
  return effects;
}

// ---- the writer (D3 stage ③: the .asl round-trip) -------------------------
// The reverse of the read path: compo's effects vocabulary → Photoshop's
// versioned descriptors (the same serializeEffects route ag-psd's PSD writer
// uses, which Photoshop itself consumes), assembled into the 8BSL 2.3
// container. Verified against our own reader + Adobe's shipped library.

/** One style to export. `effects` is compo's vocabulary (only ENABLED
 *  effects export — a style is what the layer shows); pattern overlays
 *  reference project-relative PNGs, fetched through `load`. */
export interface AslExportStyle {
  name: string;
  id?: string;
  effects: LayerEffects;
  /** the style's own blend settings (what setLayerStyle's blend:apply takes) */
  blend?: { mode?: string; opacity?: number; fillOpacity?: number };
}

const psBlendOf = (() => {
  const m: Record<string, string> = {};
  for (const [ps, compo] of Object.entries(BLEND_MAP)) {
    if (m[compo] === undefined) m[compo] = ps;
  }
  return m;
})();

const col = (c: [number, number, number]): Record<string, number> => ({ r: c[0], g: c[1], b: c[2] });
const pct = (v: number): Record<string, unknown> => ({ units: 'Percent', value: Math.round(v * 100) });
const pctF = (v: number): Record<string, unknown> => ({ units: 'Percent', value: v * 100 });
const ang = (v: number): Record<string, unknown> => ({ units: 'Angle', value: v });
const px = (v: number): Record<string, unknown> => ({ units: 'Pixels', value: v });
type CurvePt = { x: number; y: number };
const curveDesc = (pts: CurvePt[]): Record<string, unknown> => ({
  'Nm  ': '',
  'Crv ': pts.map((p) => ({ Hrzn: p.x, Vrtc: p.y })),
});
// ag-psd's contour shape (what serializeEffectObject's 'contour' case and
// mapEffects's curveOf both read)
const contourOf = (pts: CurvePt[]): Record<string, unknown> => ({ name: '', curve: pts });
const gradStops = (stops: Array<{ pos: number; color: [number, number, number]; a?: number }>): Record<string, unknown> => ({
  type: 'solid',
  name: '',
  smoothness: 1,
  colorStops: stops.map((s) => ({ color: col(s.color), location: s.pos, midpoint: 0.5 })),
  // PS keeps gradient alpha on a separate ramp — per-stop `a` lands there
  opacityStops: stops.map((s) => ({ opacity: s.a ?? 1, location: s.pos })),
});

/** compo effects → ag-psd's effects info (the serializeEffects input). */
function toAgEffects(
  e: LayerEffects,
  patternFor: (file: string) => { id: string; name: string },
): { info: Record<string, unknown>; gloss?: CurvePt[] } {
  const info: Record<string, unknown> = {};
  const on = (x: unknown): boolean => !!x && (x as { enabled?: boolean }).enabled !== false;
  const shadow = (s: NonNullable<LayerEffects['shadow']>): Record<string, unknown> => ({
    enabled: true,
    useGlobalLight: false,
    color: col(s.color),
    opacity: s.opacity,
    angle: s.angle,
    distance: px(s.distance),
    size: px(s.blur),
  });
  if (on(e.shadow)) info.dropShadow = [shadow(e.shadow!)];
  if (on(e.innerShadow)) info.innerShadow = [shadow(e.innerShadow!)];
  if (on(e.stroke)) {
    const s = e.stroke!;
    info.stroke = [{
      enabled: true,
      position: s.position ?? (s.inside ? 'inside' : 'outside'),
      fillType: 'color',
      blendMode: 'normal',
      color: col(s.color),
      opacity: s.opacity,
      size: px(s.size),
    }];
  }
  if (on(e.colorOverlay)) {
    const o = e.colorOverlay!;
    info.solidFill = [{ enabled: true, blendMode: 'normal', color: col(o.color), opacity: o.opacity }];
  }
  if (on(e.gradientOverlay)) {
    const o = e.gradientOverlay!;
    info.gradientOverlay = [{
      enabled: true,
      blendMode: 'normal',
      angle: o.angle,
      opacity: o.opacity,
      gradient: gradStops(o.stops), // the gradient's own `type: 'solid'`
    }];
  }
  if (on(e.patternOverlay)) {
    const o = e.patternOverlay!;
    const pat = patternFor(o.patternFile);
    info.patternOverlay = {
      enabled: true,
      blendMode: o.blend ?? 'normal',
      opacity: o.opacity,
      scale: o.scale / 100, // PS carries the scale as a fraction (1 = 100%)
      pattern: { id: pat.id, name: pat.name },
      phase: { x: 0, y: 0 },
    };
  }
  const glow = (g: NonNullable<LayerEffects['outerGlow']>): Record<string, unknown> => ({
    enabled: true,
    blendMode: g.blend ?? 'screen',
    color: col(g.color),
    opacity: g.opacity,
    size: px(g.size),
    choke: px(Math.round((g.spread ?? 0) * 100)),
    range: g.range ?? 0.5, // serializeEffectObject wraps percent fields itself
    technique: g.technique ?? 'softer',
    ...(g.contour && g.contour.length >= 2 ? { contour: contourOf(g.contour) } : {}),
    ...(g.gradient ? { gradient: gradStops(g.gradient.stops) } : {}),
  });
  if (on(e.outerGlow)) info.outerGlow = glow(e.outerGlow!);
  if (on(e.innerGlow)) {
    const g = e.innerGlow!;
    info.innerGlow = { ...glow(g), source: g.source ?? 'edge' };
  }
  if (on(e.satin)) {
    const s = e.satin!;
    info.satin = {
      enabled: true,
      blendMode: s.blend ?? 'multiply',
      color: col(s.color),
      opacity: s.opacity,
      angle: s.angle,
      distance: px(s.distance),
      size: px(s.blur),
      invert: !!s.invert,
      ...(s.contour && s.contour.length >= 2 ? { contour: contourOf(s.contour) } : {}),
    };
  }
  let gloss: CurvePt[] | undefined;
  if (on(e.bevelEmboss)) {
    const b = e.bevelEmboss!;
    const psStyle: Record<string, string> = {
      inner: 'inner bevel', outer: 'outer bevel', emboss: 'emboss',
      pillow: 'pillow emboss', stroke: 'stroke emboss',
    };
    const psTech: Record<string, string> = { smooth: 'smooth', chiselHard: 'chisel hard', chiselSoft: 'chisel soft' };
    // ag-psd merges the two bevel curves into one `contour` field with
    // useShape distinguishing them (TrnS vs MpgS on the wire); when BOTH are
    // set, `gloss` rides separately and is injected into the descriptor
    // below — Photoshop reads both keys independently (ag-psd's own parse
    // keeps only the last key, so our read path sees one curve; the
    // descriptor is what PS consumes and it carries both)
    const hasContour = b.contour && b.contour.length >= 2;
    const hasGloss = b.glossContour && b.glossContour.length >= 2;
    gloss = hasContour && hasGloss ? b.glossContour : undefined;
    info.bevel = {
      enabled: true,
      style: psStyle[b.style] ?? 'inner bevel',
      technique: psTech[b.technique ?? 'smooth'],
      size: px(b.size),
      strength: b.depth / 100, // PS Depth % as a fraction (ag-psd convention)
      angle: b.angle,
      altitude: b.altitude ?? 30,
      direction: b.direction ?? 'up',
      soften: px(b.soften ?? 0),
      highlightColor: col(b.highlightColor),
      shadowColor: col(b.shadowColor),
      highlightBlendMode: b.highlightBlend ?? 'screen',
      shadowBlendMode: b.shadowBlend ?? 'multiply',
      highlightOpacity: b.highlightOpacity ?? b.opacity,
      shadowOpacity: b.shadowOpacity ?? b.opacity,
      ...(hasContour ? { contour: contourOf(b.contour!), useShape: true, range: b.contourRange ?? 0.5 }
        : gloss ? { contour: contourOf(gloss), useShape: false } : {}),
    };
  }
  return { info, gloss };
}

const flipRows = (data: Uint8Array, w: number, h: number): Uint8Array => {
  // compo stores patterns top-down (the import flips once at the asset);
  // the library stores them in file order — flip back on the way out
  const out = new Uint8Array(data.length);
  for (let y = 0; y < h; y++) {
    out.set(data.subarray(y * w * 4, (y + 1) * w * 4), (h - 1 - y) * w * 4);
  }
  return out;
};

const patternRecord = (p: { id: string; name: string; data: Uint8Array; width: number; height: number }): Uint8Array => {
  const w: PsdWriter = createWriter();
  writePattern(w, {
    id: p.id,
    name: p.name,
    x: 0,
    y: 0,
    bounds: { x: 0, y: 0, w: p.width, h: p.height },
    data: flipRows(p.data, p.width, p.height),
  });
  return new Uint8Array(getWriterBuffer(w), 0, w.offset);
};

/** Writes a Photoshop style library (.asl 2.3, what PS's Styles panel loads
 *  via Import Styles). Pattern overlay files are fetched through `load`
 *  (project-relative path → RGBA pixels, top-down, 8-bit) and embedded in
 *  the pattern section with deterministic `cpt-<hash>` ids. */
export function writeAsl(
  styles: AslExportStyle[],
  load: (file: string) => { name: string; data: Uint8Array; width: number; height: number; id?: string },
): Uint8Array {
  const hash8 = (s: string): string => {
    let h = 5381;
    for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
    return h.toString(16).padStart(8, '0');
  };
  const patternById = new Map<string, { id: string; name: string }>();
  const patternFor = (file: string): { id: string; name: string } => {
    let p = patternById.get(file);
    if (!p) {
      const img = load(file);
      p = { id: img.id ?? `cpt-${hash8(file)}`, name: img.name || file.split(/[\\/]/).pop() || file };
      patternById.set(file, p);
    }
    return p;
  };
  const randId = (): string => {
    let s = '';
    for (let i = 0; i < 32; i++) s += Math.floor(Math.random() * 16).toString(16);
    return s;
  };

  const records: Uint8Array[] = [];
  for (const s of styles) {
    const { info, gloss } = toAgEffects(s.effects, patternFor);
    const w: PsdWriter = createWriter();
    writeVersionAndDescriptor(w, '', 'null', { 'Nm  ': s.name, Idnt: s.id || randId() });
    const lefx = serializeEffects({ disabled: false, scale: 1, ...info } as never, false, false) as Record<string, unknown>;
    if (gloss) lefx.ebbl = { ...(lefx.ebbl as Record<string, unknown>), MpgS: curveDesc(gloss) };
    // PS's style loader rejects the library when a contour curve is EMPTY —
    // ag-psd's serializeEffectObject hard-codes `TrnS: {Crv: []}` on every
    // dropShadow, and PS 23.0 answers "无法载入样式 因为程序错误" while
    // Adobe's own libraries (every contour a real 2-point curve) load.
    // Substitute PS's default linear contour; and the Lefx classID must be
    // 'Lefx' — ag-psd leaves it null, Adobe's own libraries carry 'Lefx'.
    lefx._classID = 'Lefx';
    const fixContour = (obj: Record<string, unknown> | null): void => {
      if (!obj || typeof obj !== 'object') return;
      for (const [k, v] of Object.entries(obj)) {
        if ((k === 'TrnS' || k === 'MpgS') && v && typeof v === 'object') {
          const c = (v as { 'Crv '?: unknown[] })['Crv '];
          if (Array.isArray(c) && c.length === 0) {
            (v as { 'Crv ': unknown[] })['Crv '] = [{ Hrzn: 0, Vrtc: 0 }, { Hrzn: 255, Vrtc: 255 }];
          }
        } else if (v && typeof v === 'object') fixContour(v as Record<string, unknown>);
      }
    };
    fixContour(lefx);
    // Adobe's Styl descriptor: documentMode FIRST as an Objc descriptor
    // (ours wrote a plain 'long' and PS's loader answers with the same
    // 程序错误), then Lefx, then blendOptions carrying ONLY non-default
    // fields (Adobe writes an empty blendOptions for default styles).
    // Written with raw primitives: ag-psd's field map pins 'documentMode'
    // to 'long' inside writeDescriptorStructure, so no descriptor helper
    // can emit the Objc form.
    const blend: Record<string, unknown> = {};
    if (s.blend?.mode && psBlendOf[s.blend.mode] && s.blend.mode !== 'normal')
      blend['Md  '] = BlnM.encode(psBlendOf[s.blend.mode] as never);
    if ((s.blend?.opacity ?? 1) < 1) blend['Opct'] = pct(s.blend?.opacity ?? 1);
    if ((s.blend?.fillOpacity ?? 1) < 1)
      blend.fillOpacity = Math.round((s.blend?.fillOpacity ?? 1) * 100); // ag-psd types fillOpacity 'long'
    const writeKey = (key: string): void => {
      if (key.length === 4 && !['warp', 'time', 'hold', 'list'].includes(key)) {
        writeInt32(w, 0);
        writeSignature(w, key);
      } else {
        writeInt32(w, key.length);
        for (let i = 0; i < key.length; i++) writeUint8(w, key.charCodeAt(i));
      }
    };
    writeUint32(w, 16); // descriptor version
    writeUnicodeStringWithPadding(w, ''); // class name ''
    writeInt32(w, 0); writeSignature(w, 'Styl'); // class id
    writeUint32(w, 3); // 3 items
    writeInt32(w, 11);
    for (let i = 0; i < 11; i++) writeUint8(w, 'documentMode'.charCodeAt(i));
    writeSignature(w, 'Objc');
    writeDescriptorStructure(w, '', 'documentMode', {}, '');
    writeInt32(w, 0); writeSignature(w, 'Lefx'); writeSignature(w, 'Objc');
    writeDescriptorStructure(w, '', 'Lefx', lefx, '');
    writeInt32(w, 12);
    for (let i = 0; i < 12; i++) writeUint8(w, 'blendOptions'.charCodeAt(i));
    writeSignature(w, 'Objc');
    writeDescriptorStructure(w, '', 'blendOptions', blend, '');
    records.push(new Uint8Array(getWriterBuffer(w), 0, w.offset));
  }

  const patRecords = Array.from(patternById.keys()).map((file) => {
    const img = load(file);
    const p = patternById.get(file)!;
    return patternRecord({ id: p.id, name: p.name, data: img.data, width: img.width, height: img.height });
  });
  const patternSection = patRecords.reduce((acc, r) => {
    const next = new Uint8Array(acc.length + r.length);
    next.set(acc);
    next.set(r, acc.length);
    return next;
  }, new Uint8Array(0));

  const head = new Uint8Array(12 + patternSection.length + 4);
  const dv = new DataView(head.buffer);
  dv.setUint16(0, 2, false); // version
  for (let i = 0; i < 4; i++) head[2 + i] = '8BSL'.charCodeAt(i);
  dv.setUint16(6, 3, false); // sub-version
  dv.setUint32(8, patternSection.length, false);
  head.set(patternSection, 12);
  dv.setUint32(12 + patternSection.length, records.length, false);
  const tail: Uint8Array[] = records.map((r) => {
    const pad = (4 - (r.length % 4)) % 4;
    const rec = new Uint8Array(4 + r.length + pad);
    new DataView(rec.buffer).setUint32(0, r.length, false);
    rec.set(r, 4);
    return rec;
  });
  const total = [head, ...tail].reduce((a, u) => a + u.length, 0);
  const out = new Uint8Array(total);
  let at = 0;
  for (const u of [head, ...tail]) {
    out.set(u, at);
    at += u.length;
  }
  return out;
}
