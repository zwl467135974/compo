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
import { parseEffects, readVersionAndDescriptor } from 'ag-psd/dist/descriptor.js';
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
