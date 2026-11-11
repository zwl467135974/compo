/**
 * .atn parser — Photoshop Actions files (versions 12 and 16), ported from
 * photocraft's crates/psd/src/atn.rs + descriptor.rs + atn/legacy.rs (the
 * reference spec).
 *
 * Binary layout: u32 version (12|16) → set name (UTF-16BE, u32 length) →
 * expanded flag → action count → actions. Each action: function key (u16),
 * shift/command flags (u8), colour (u16), name, expanded, item count, steps.
 * Each step: 4 flags, the event (TEXT name | long 4-char code), the panel
 * name (length-prefixed 8-bit, legacy-encoded), then the parameters as
 * Photoshop's descriptor dialect (OSType-tagged key/value trees), prefixed
 * by -1 (present) or 0 (absent). Version 12 uses the LEGACY descriptor
 * dialect: bare 4-char codes, no Unicode names anywhere.
 *
 * 8-bit names are kept as latin-1 strings; the Unicode class name stored in
 * the descriptor is what localised step names actually display, so the
 * readable label prefers it. A codepage module (GBK/Shift_JIS) for classless
 * legacy names is future work (the Actions-panel display only).
 */

// dual-target: this module is bundled into the browser too — no `process`
const ATN_TRACE = typeof process !== 'undefined' && !!process.env.COMPO_ATN_TRACE;

export interface AtnFile {
  name: string;
  expanded: boolean;
  actions: AtnAction[];
  warnings: string[];
}

export interface AtnAction {
  functionKey: number;
  shift: boolean;
  command: boolean;
  color: number;
  name: string;
  expanded: boolean;
  items: AtnItem[];
}

export interface AtnItem {
  enabled: boolean;
  withDialog: boolean;
  /** The event: a 4-char code (`GsnB`) or a string name (`gaussianBlur`). */
  event: string;
  /** The Actions-panel name as stored (latin-1). */
  dictionary: string;
  /** The descriptor's class name (Unicode) — the readable step name (v16). */
  className: string;
  /** The parameters as a JSON-friendly tree, or null. */
  descriptor: DescriptorValue | null;
}

export type DescriptorValue =
  | { type: 'desc'; name: string; classId: string; items: Array<[string, DescriptorValue]> }
  | { type: 'list'; items: DescriptorValue[] }
  | { type: 'ref'; items: Array<Record<string, unknown>> }
  | { type: 'double'; value: number }
  | { type: 'unitDouble'; unit: string; value: number }
  | { type: 'unitDoubles'; unit: string; values: number[] }
  | { type: 'text'; value: string }
  | { type: 'enum'; typeId: string; value: string }
  | { type: 'integer'; value: number }
  | { type: 'largeInteger'; value: number }
  | { type: 'boolean'; value: boolean }
  | { type: 'class'; name: string; classId: string }
  | { type: 'alias' | 'path' | 'raw'; base64: string }
  | { type: 'objectArray'; prefix: number; descriptor: DescriptorValue };

class Reader {
  b: Uint8Array;
  p = 0;
  constructor(b: Uint8Array) {
    this.b = b;
  }
  u8(): number {
    if (this.p >= this.b.length) throw new Error('atn: unexpected end of file');
    return this.b[this.p++];
  }
  u16(): number {
    if (this.p + 2 > this.b.length) throw new Error('atn: unexpected end of file');
    const v = (this.b[this.p] << 8) | this.b[this.p + 1];
    this.p += 2;
    return v;
  }
  u32(): number {
    if (this.p + 4 > this.b.length) throw new Error('atn: unexpected end of file');
    const v = ((this.b[this.p] << 24) | (this.b[this.p + 1] << 16) | (this.b[this.p + 2] << 8) | this.b[this.p + 3]) >>> 0;
    this.p += 4;
    return v;
  }
  i32(): number {
    return this.u32() | 0;
  }
  i64(): number {
    const hi = BigInt(this.i32());
    const lo = BigInt(this.u32());
    return Number((hi << 32n) | lo);
  }
  f64(): number {
    if (this.p + 8 > this.b.length) throw new Error('atn: unexpected end of file');
    const v = new DataView(this.b.buffer, this.b.byteOffset + this.p).getFloat64(0);
    this.p += 8;
    return v;
  }
  bytes(n: number): Uint8Array {
    if (n < 0 || this.p + n > this.b.length) throw new Error('atn: read past end');
    const out = this.b.subarray(this.p, this.p + n);
    this.p += n;
    return out;
  }
  four(): string {
    const at = this.p;
    const v = String.fromCharCode(...this.bytes(4));
    if (ATN_TRACE) console.log(`trace: four ${JSON.stringify(v)} at ${at}`);
    return v;
  }
  get remaining(): number {
    return this.b.length - this.p;
  }
}

/** u32-length UTF-16BE text (a trailing NUL is dropped, Photoshop pads with one). */
function unicode(r: Reader): string {
  const n = r.u32();
  let s = '';
  for (let i = 0; i < n; i++) s += String.fromCharCode(r.u16());
  return s.endsWith('\x00') ? s.slice(0, -1) : s;
}

/** A key/id: u32 length + bytes — length 0 means the 4-char code follows. */
function id(r: Reader): string {
  const at = r.p;
  const n = r.u32();
  if (ATN_TRACE) console.log(`trace: id ${JSON.stringify(String.fromCharCode(...r.b.slice(r.p - n === r.p - 0 ? r.p - 4 : r.p - n, r.p)))} at ${at}`);
  if (n === 0) return r.four();
  return String.fromCharCode(...r.bytes(n)).replace(/\x00+$/, '');
}

function latin1(b: Uint8Array): string {
  return Array.from(b, (x) => String.fromCharCode(x)).join('');
}

// ---- the modern (v16) descriptor dialect ---------------------------------

function readDescriptor(r: Reader, depth: number): DescriptorValue {
  if (depth > 32) throw new Error('atn: descriptor nesting too deep');
  const name = unicode(r);
  const classId = id(r);
  const n = r.u32();
  const items: Array<[string, DescriptorValue]> = [];
  for (let i = 0; i < n; i++) {
    const key = id(r);
    items.push([key, readValue(r, depth + 1, false)]);
  }
  return { type: 'desc', name, classId, items };
}

function readClass(r: Reader): { name: string; classId: string } {
  const name = unicode(r);
  return { name, classId: id(r) };
}

function readReferenceModern(r: Reader): Record<string, unknown> {
  const it = r.four();
  if (it === 'prop') {
    const cl = readClass(r);
    return { type: 'prop', class: cl.name, key: id(r) };
  }
  if (it === 'Clss') {
    const cl = readClass(r);
    return { type: 'class', class: cl.name };
  }
  if (it === 'Enmr') {
    const cl = readClass(r);
    const typeId = id(r);
    return { type: 'enum', class: cl.name, typeId, value: id(r) };
  }
  if (it === 'rele') {
    readClass(r);
    return { type: 'offset', offset: r.i32() };
  }
  if (it === 'Idnt') {
    readClass(r);
    return { type: 'identifier', id: r.u32() };
  }
  if (it === 'indx') {
    readClass(r);
    return { type: 'index', index: r.u32() };
  }
  if (it === 'name') {
    const cl = readClass(r);
    return { type: 'name', class: cl.name, name: unicode(r) };
  }
  throw new Error(`atn: unknown reference item ${it}`);
}

function readValueModern(r: Reader, depth: number, ty: string): DescriptorValue {
  if (depth > 32) throw new Error('atn: value nesting too deep');
  if (ATN_TRACE) console.log(`trace: OSType ${JSON.stringify(ty)} at ${r.p}`);
  switch (ty) {
    case 'obj ': {
      const n = r.u32();
      const items = [];
      for (let i = 0; i < n; i++) items.push(readReferenceModern(r));
      return { type: 'ref', items };
    }
    case 'Objc':
    case 'GlbO':
      return readDescriptor(r, depth + 1);
    case 'VlLs': {
      const n = r.u32();
      const items: DescriptorValue[] = [];
      for (let i = 0; i < n; i++) items.push(readValue(r, depth + 1, false));
      return { type: 'list', items };
    }
    case 'doub':
      return { type: 'double', value: r.f64() };
    case 'UntF': {
      const unit = r.four();
      return { type: 'unitDouble', unit, value: r.f64() };
    }
    case 'UnFl': {
      const unit = r.four();
      const n = r.u32();
      const values: number[] = [];
      for (let i = 0; i < n; i++) values.push(r.f64());
      return { type: 'unitDoubles', unit, values };
    }
    case 'TEXT':
      return { type: 'text', value: unicode(r) };
    case 'enum': {
      const typeId = id(r);
      return { type: 'enum', typeId, value: id(r) };
    }
    case 'long':
      return { type: 'integer', value: r.i32() };
    case 'comp': {
      const hi = BigInt(r.i32());
      const lo = BigInt(r.u32());
      return { type: 'largeInteger', value: Number((hi << 32n) | lo) };
    }
    case 'bool':
      return { type: 'boolean', value: r.u8() !== 0 };
    case 'type':
    case 'GlbC': {
      const name = unicode(r);
      return { type: 'class', name, classId: id(r) };
    }
    case 'alis':
    case 'Pth ':
    case 'tdta': {
      const n = r.u32();
      const kind = ty === 'alis' ? 'alias' : ty === 'Pth ' ? 'path' : 'raw';
      return { type: kind, base64: Buffer.from(r.bytes(n)).toString('base64') } as DescriptorValue;
    }
    case 'ObAr': {
      const prefix = r.u32();
      return { type: 'objectArray', prefix, descriptor: readDescriptor(r, depth + 1) };
    }
    default:
      throw new Error(`atn: unsupported descriptor OSType ${JSON.stringify(ty)} at ${r.p - 4}`);
  }
}

// ---- the legacy (v12) descriptor dialect ---------------------------------
// Bare 4-char codes and class ids, no Unicode names anywhere.

function readLegacyDescriptor(r: Reader, depth: number, classId: string): DescriptorValue {
  if (depth > 32) throw new Error('atn: descriptor nesting too deep');
  const n = r.u32();
  const items: Array<[string, DescriptorValue]> = [];
  for (let i = 0; i < n; i++) {
    const key = r.four();
    items.push([key, readValue(r, depth + 1, true)]);
  }
  return { type: 'desc', name: '', classId, items };
}

function readLegacyReference(r: Reader): Record<string, unknown> {
  const it = r.four();
  const cl = r.four();
  if (it === 'prop') return { type: 'prop', class: cl, key: r.four() };
  if (it === 'Clss') return { type: 'class', class: cl };
  if (it === 'Enmr') return { type: 'enum', class: cl, typeId: r.four(), value: r.four() };
  if (it === 'rele') return { type: 'offset', offset: r.i32() };
  if (it === 'Idnt') return { type: 'identifier', id: r.u32() };
  if (it === 'indx') return { type: 'index', index: r.u32() };
  if (it === 'name') return { type: 'name', class: cl, name: unicode(r) };
  throw new Error(`atn: unknown legacy reference item ${it}`);
}

function readValue(r: Reader, depth: number, legacy: boolean): DescriptorValue {
  if (depth > 32) throw new Error('atn: value nesting too deep');
  // the OSType is consumed ONCE here — readValueModern receives it (a
  // double read skews every value 4 bytes and breaks on real files:
  // Adobe's shipped presets all failed with "unsupported OSType")
  const ty = r.four();
  if (legacy) {
    switch (ty) {
      case 'obj ': {
        const n = r.u32();
        const items = [];
        for (let i = 0; i < n; i++) items.push(readLegacyReference(r));
        return { type: 'ref', items };
      }
      case 'Objc':
      case 'GlbO': {
        const classId = r.four();
        return readLegacyDescriptor(r, depth + 1, classId);
      }
      case 'VlLs': {
        const n = r.u32();
        const items: DescriptorValue[] = [];
        for (let i = 0; i < n; i++) items.push(readValue(r, depth + 1, true));
        return { type: 'list', items };
      }
      case 'doub':
        return { type: 'double', value: r.f64() };
      case 'UntF': {
        const unit = r.four();
        return { type: 'unitDouble', unit, value: r.f64() };
      }
      case 'UnFl': {
        const unit = r.four();
        const n = r.u32();
        const values: number[] = [];
        for (let i = 0; i < n; i++) values.push(r.f64());
        return { type: 'unitDoubles', unit, values };
      }
      case 'TEXT':
        return { type: 'text', value: unicode(r) };
      case 'enum':
        return { type: 'enum', typeId: r.four(), value: r.four() };
      case 'long':
        return { type: 'integer', value: r.i32() };
      case 'comp':
        return { type: 'largeInteger', value: r.i64() };
      case 'bool':
        return { type: 'boolean', value: r.u8() !== 0 };
      case 'type':
      case 'GlbC':
        return { type: 'class', name: '', classId: r.four() };
      case 'alis':
      case 'Pth ':
      case 'tdta': {
        const n = r.u32();
        const kind = ty === 'alis' ? 'alias' : ty === 'Pth ' ? 'path' : 'raw';
        return { type: kind, base64: Buffer.from(r.bytes(n)).toString('base64') } as DescriptorValue;
      }
      case 'ObAr': {
        const classId = r.four();
        const prefix = r.u32();
        return { type: 'objectArray', prefix, descriptor: readLegacyDescriptor(r, depth + 1, classId) };
      }
      default:
        throw new Error(`atn: unsupported legacy descriptor OSType ${JSON.stringify(ty)} at ${r.p - 4}`);
    }
  }
  return readValueModern(r, depth, ty);
}

// ---- the file layout ------------------------------------------------------

function readItem(r: Reader, legacy: boolean): AtnItem {
  const expanded = r.u8() !== 0;
  const enabled = r.u8() !== 0;
  const withDialog = r.u8() !== 0;
  r.u8(); // dialog options
  if (ATN_TRACE) console.log(`trace: item flags at ${r.p}`);
  let event: string;
  const kindAt = r.p;
  const kind = r.four();
  if (ATN_TRACE) console.log(`trace: item event kind ${JSON.stringify(kind)} at ${kindAt}`);
  if (kind === 'TEXT') {
    const n = r.u32();
    event = String.fromCharCode(...r.bytes(n));
  } else if (kind === 'long') {
    event = r.four();
  } else {
    throw new Error(`atn: unknown event kind ${kind}`);
  }
  const dictLen = r.u32();
  const dictionary = latin1(r.bytes(dictLen));
  const flag = r.i32();
  let descriptor: DescriptorValue | null = null;
  if (flag === -1) {
    descriptor = legacy ? readLegacyDescriptor(r, 1, 'null') : readDescriptor(r, 1);
  } else if (flag !== 0) {
    throw new Error(`atn: bad descriptor flag ${flag}`);
  }
  const className = !legacy && descriptor && descriptor.type === 'desc' ? descriptor.name : '';
  return { enabled, withDialog, event, dictionary, className, descriptor };
}

function readAction(r: Reader, legacy: boolean): AtnAction {
  const functionKey = r.u16();
  const shift = r.u8() !== 0;
  const command = r.u8() !== 0;
  const color = r.u16();
  const name = unicode(r);
  const expanded = r.u8() !== 0;
  const n = r.u32();
  if (n > 4096) throw new Error('atn: too many steps in one action');
  const items: AtnItem[] = [];
  for (let i = 0; i < n; i++) items.push(readItem(r, legacy));
  return { functionKey, shift, command, color, name, expanded, items };
}

/** Parses a version 12 or 16 `.atn` file. 8-bit names read as latin-1 (the
 * Unicode class name is what localised steps display; see the module docs). */
export function parseAtn(data: Uint8Array): AtnFile {
  const r = new Reader(data);
  const version = r.u32();
  if (version !== 12 && version !== 16) {
    throw new Error(`atn: actions file version ${version} (supported: 12 and 16)`);
  }
  const name = unicode(r);
  const expanded = r.u8() !== 0;
  const n = r.u32();
  if (n > 1024) throw new Error('atn: too many actions in one set');
  const actions: AtnAction[] = [];
  for (let i = 0; i < n; i++) actions.push(readAction(r, version === 12));
  const warnings: string[] = [];
  if (r.remaining > 0) warnings.push(`${r.remaining} trailing bytes ignored`);
  return { name, expanded, actions, warnings };
}

/** The step's readable name: the class name (Unicode) else the panel name else the event id. */
export function itemLabel(item: AtnItem): string {
  return item.className || item.dictionary || item.event;
}

/** The first descriptor item's value by key, or undefined. */
export function descGet(d: DescriptorValue | null, key: string): DescriptorValue | undefined {
  if (!d || d.type !== 'desc') return undefined;
  return d.items.find(([k]) => k === key)?.[1];
}

/** The descriptor's numeric value for a key (integer, double or unitDouble). */
export function descNum(d: DescriptorValue | null, key: string): number | undefined {
  const v = descGet(d, key);
  if (!v) return undefined;
  if (v.type === 'integer' || v.type === 'double') return v.value;
  if (v.type === 'unitDouble') return v.value;
  return undefined;
}

export function descList(d: DescriptorValue | null, key: string): DescriptorValue[] | undefined {
  const v = descGet(d, key);
  return v && v.type === 'list' ? v.items : undefined;
}

export function descText(d: DescriptorValue | null, key: string): string | undefined {
  const v = descGet(d, key);
  return v && v.type === 'text' ? v.value : undefined;
}

export function descBool(d: DescriptorValue | null, key: string): boolean | undefined {
  const v = descGet(d, key);
  return v && v.type === 'boolean' ? v.value : undefined;
}

export function descEnum(d: DescriptorValue | null, key: string): string | undefined {
  const v = descGet(d, key);
  return v && v.type === 'enum' ? v.value : undefined;
}
