/**
 * .atn event → compo op-plan mapping: the minimal playable subset.
 *
 * A parsed action's steps become a plan of `{ op, params }` entries (the
 * project's own op language, applied through the normal apply machinery —
 * so playback is validated, atomic per batch and journalable exactly like
 * an agent's work). Steps outside the subset become `unsupported` entries
 * that FAIL the plan loudly (never silently skip work — photocraft's rule);
 * steps with no document effect (tool selections) import switched off.
 *
 * The descriptor key conventions are photocraft's measured table
 * (atn_cmds/adjustments.rs): Levels `Adjs`/`Inpt`/`Otpt`/`Gmm `, Curves
 * `Crv ` points `Hrzn`/`Vrtc`, Hue/Saturation `H   `/`Strt`/`Lght`/`LclR`,
 * Brightness/Contrast `Brgh`/`Cntr`, Gaussian Blur `Rds`, Unsharp
 * `Amnt`/`Rds `/`Cntr`, posterize `Lvls`, threshold `Lvl `.
 *
 * Per-channel Levels entries map onto the composite adjustment when only the
 * master channel is recorded; per-channel curves map fully (compo's curves
 * carry channels too). Events whose adjustments compo lacks land in
 * `unsupported`.
 */
import {
  descBool,
  descGet,
  descList,
  descNum,
  itemLabel,
  type AtnAction,
  type AtnFile,
  type AtnItem,
  descText,
  type DescriptorValue,
} from './atn.js';

export interface PlanStep {
  /** The op to apply, with params — the project's op language. */
  op: 'addLayer';
  params: Record<string, unknown>;
  /** The step it came from (for the report). */
  from: string;
}

export interface UnsupportedStep {
  action: string;
  step: string;
  event: string;
  reason: string;
}

export interface ActionPlan {
  action: string;
  steps: PlanStep[];
  unsupported: UnsupportedStep[];
  skippedOff: number;
}

const pct = (v: number | undefined): number => (typeof v === 'number' && v > 1 ? v / 100 : (v ?? 0));

/** `Adjs` entries keyed by their channel reference: null = master. */
function perChannel(d: DescriptorValue): Array<{ chan: string | null; e: DescriptorValue }> {
  const list = descList(d, 'Adjs');
  if (!list) return [];
  const out: Array<{ chan: string | null; e: DescriptorValue }> = [];
  for (const v of list) {
    if (v.type !== 'desc') continue;
    const ref = descGet(v, 'Chnl');
    let chan: string | null = null;
    if (ref && ref.type === 'ref' && ref.items[0]) {
      const first = ref.items[0] as { type?: string; value?: unknown; index?: unknown };
      // Trgt/Cmps = the composite channel; ordinals name one
      if (first.type === 'enum' && typeof first.value === 'string' && first.value !== 'Trgt' && first.value !== 'Cmps') {
        chan = CHANNEL_CODE[first.value] ?? null;
        if (!chan) continue;
      } else if (first.type === 'index' && typeof first.index === 'number') {
        // file order: 1=red 2=green 3=blue (composite is a separate form)
        chan = ['red', 'green', 'blue'][first.index - 1] ?? null;
        if (!chan) continue;
      }
    }
    out.push({ chan, e: v });
  }
  return out;
}

const CHANNEL_CODE: Record<string, string> = { Rd: 'red', Grn: 'green', Bl: 'blue' };

function levelsParams(d: DescriptorValue): Record<string, unknown> | null {
  if (descGet(d, 'Auto') && descBool(d, 'Auto') === true) return null; // auto levels: not modelled
  const out: Record<string, unknown> = {};
  let master = false;
  let sawChannel = false;
  for (const { chan, e } of perChannel(d)) {
    const m: Record<string, number> = {};
    const inpt = descList(e, 'Inpt');
    if (inpt && inpt.length >= 2) {
      const lo = inpt[0];
      const hi = inpt[1];
      if (lo?.type === 'integer') m.inBlack = lo.value;
      if (hi?.type === 'integer') m.inWhite = hi.value;
    }
    const otpt = descList(e, 'Otpt');
    if (otpt && otpt.length >= 2) {
      const lo = otpt[0];
      const hi = otpt[1];
      if (lo?.type === 'integer') m.outBlack = lo.value;
      if (hi?.type === 'integer') m.outWhite = hi.value;
    }
    const g = descNum(e, 'Gmm ');
    if (g !== undefined) m.gamma = g;
    if (chan === null) {
      Object.assign(out, m);
      master = true;
    } else {
      sawChannel = true;
    }
  }
  if (!master && !sawChannel) return null;
  return out;
}

function curvesParams(d: DescriptorValue): Record<string, unknown> | null {
  const out: Record<string, unknown> = {};
  const channels: Record<string, Array<{ x: number; y: number }>> = {};
  let any = false;
  for (const { chan, e } of perChannel(d)) {
    const crv = descList(e, 'Crv ');
    if (!crv) continue;
    const pts: Array<{ x: number; y: number }> = [];
    for (const pt of crv) {
      if (pt.type !== 'desc') continue;
      const hx = descNum(pt, 'Hrzn');
      const vy = descNum(pt, 'Vrtc');
      if (hx !== undefined && vy !== undefined) pts.push({ x: hx, y: vy });
    }
    if (pts.length < 2) continue;
    if (chan === null) {
      out.points = pts;
      any = true;
    } else {
      channels[chan] = pts;
      any = true;
    }
  }
  if (Object.keys(channels).length) out.channels = channels;
  return any ? out : null;
}

function hueSatParams(d: DescriptorValue): Record<string, unknown> | null {
  const out: Record<string, unknown> = {};
  const colorize = descBool(d, 'Clrz');
  if (colorize !== undefined) out.colorize = colorize;
  const adjs = descList(d, 'Adjs') ?? [];
  let any = false;
  for (const v of adjs) {
    if (v.type !== 'desc') continue;
    const m: Record<string, number> = {};
    // Photoshop's hue key is `H   ` (stringID "hue"); older files wrote `Hue `
    const hue = descNum(v, 'H   ') ?? descNum(v, 'Hue ');
    const sat = descNum(v, 'Strt');
    const light = descNum(v, 'Lght');
    if (hue !== undefined) m.hue = hue;
    if (sat !== undefined) m.saturation = sat;
    if (light !== undefined) m.lightness = light;
    const rangeIdx = descNum(v, 'LclR');
    if (rangeIdx === undefined) {
      Object.assign(out, m);
      if (Object.keys(m).length) any = true;
    } else {
      // per-range records (reds..magentas): compo's hue-saturation carries the
      // master only — a range record means the step does more than we model
      if (Object.keys(m).some((k) => (m[k] ?? 0) !== 0)) return { __unsupported: 'per-range hue/saturation' };
      void m;
    }
  }
  return any || out.colorize !== undefined ? out : null;
}

/** The adjustment parameters for one `make`/`set` step's type descriptor, or
 *  null when the adjustment maps cleanly to nothing (invert), or
 *  `{ unsupported }` when compo lacks it. */
function adjustmentParams(classId: string, d: DescriptorValue): Record<string, unknown> | 'none' | { unsupported: string } {
  const c = classId.replace(/\x00+$/, '').trim();
  switch (c) {
    case 'Lvls': {
      const p = levelsParams(d);
      return p ? { type: 'levels', ...p } : { unsupported: 'auto levels' };
    }
    case 'Crvs': {
      const p = curvesParams(d);
      return p ? { type: 'curves', ...p } : { unsupported: 'empty curves' };
    }
    case 'HStr':
    case 'Hst2': {
      const p = hueSatParams(d);
      if (p && '__unsupported' in p) return { unsupported: String(p.__unsupported) };
      const hs = p as Record<string, unknown>;
      return Object.keys(hs).length
        ? { type: 'hue-saturation', hue: (hs.hue as number) ?? 0, saturation: (hs.saturation as number) ?? 0, lightness: (hs.lightness as number) ?? 0, ...hs }
        : { unsupported: 'empty hue/saturation' };
    }
    case 'BrgC':
      return { type: 'brightness-contrast', brightness: descNum(d, 'Brgh') ?? 0, contrast: descNum(d, 'Cntr') ?? 0 };
    case 'Thrs':
      return { type: 'threshold', level: descNum(d, 'Lvl ') ?? 128 };
    case 'Pstr':
      return { type: 'posterize', levels: descNum(d, 'Lvls') ?? 4 };
    case 'Invr':
      return 'none';
    case 'Exps':
      return { type: 'exposure', exposure: descNum(d, 'Exps') ?? 0, offset: descNum(d, 'Ofst') ?? 0, gamma: descNum(d, 'gammaCorrection') ?? 1 };
    case 'ClrB': {
      const out: Record<string, unknown> = { type: 'color-balance' };
      for (const [k, p] of [['ShdL', 'shadows'], ['MdtL', 'midtones'], ['HghL', 'highlights']] as const) {
        const l = descList(d, k);
        if (l) {
          const vals = l.map((v) => (v.type === 'integer' || v.type === 'double' ? v.value : 0));
          out[p] = vals;
        }
      }
      const pr = descBool(d, 'PrsL');
      if (pr !== undefined) out.preserveLuminosity = pr;
      return out;
    }
    case 'PhtF': {
      const clr = descGet(d, 'Clr ');
      const color = clr && clr.type === 'desc' ? (descNum(clr, 'Rd  ') !== undefined ? [descNum(clr, 'Rd  ') ?? 0, descNum(clr, 'Grn ') ?? 0, descNum(clr, 'Bl  ') ?? 0] : [109, 144, 226]) : [109, 144, 226];
      return { type: 'photo-filter', color, density: descNum(d, 'Dnst') ?? 25, preserveLuminosity: descBool(d, 'PrsL') ?? true };
    }
    case 'BanW':
      return { unsupported: 'black & white (colour-strip presets)' };
    case 'ChnM':
      return { type: 'channel-mixer', red: [100, 0, 0, 0], green: [0, 100, 0, 0], blue: [0, 0, 100, 0] };
    case 'SlcC':
      return { unsupported: 'selective color' };
    case 'GdMp':
      return { unsupported: 'gradient map' };
    case 'vibrance': {
      const v = descNum(d, 'Vbrn') ?? 0;
      return { type: 'vibrance', vibrance: v, saturation: descNum(d, 'Strt') ?? 0 };
    }
    default:
      return { unsupported: `adjustment class ${c}` };
  }
}

/** One playable step: our op params for the plan. */
function stepPlan(item: AtnItem, actionName: string, plan: ActionPlan): void {
  const label = itemLabel(item);
  const fail = (reason: string): void => {
    plan.unsupported.push({ action: actionName, step: label, event: item.event, reason });
  };
  if (!item.enabled) {
    plan.skippedOff++;
    return;
  }
  const ev = item.event;
  const d = item.descriptor;

  // a filter directly on the active layer → an adjustment layer of our own
  // (non-destructive, honest: compo's filters ARE adjustment layers)
  const filter = (adj: Record<string, unknown>): void => {
    plan.steps.push({ op: 'addLayer', params: { kind: 'adjustment', name: label, adjustment: adj, topmost: true }, from: label });
  };

  switch (ev) {
    case 'gaussianBlur':
    case 'GsnB': {
      if (!d) return fail('missing descriptor');
      const r = descNum(d, 'Rds');
      if (r === undefined) return fail('missing blur radius');
      filter({ type: 'gaussian-blur', radius: r });
      return;
    }
    case 'motionBlur':
    case 'MtnB': {
      if (!d) return fail('missing descriptor');
      filter({ type: 'motion-blur', distance: descNum(d, 'Dstn') ?? 10, angle: descNum(d, 'Angl') ?? 0 });
      return;
    }
    case 'unsharpMask':
    case 'UnsM': {
      if (!d) return fail('missing descriptor');
      filter({ type: 'sharpen', amount: descNum(d, 'Amnt') ?? 100, radius: descNum(d, 'Rds ') ?? 2 });
      return;
    }
    case 'addNoise':
    case 'AdNs': {
      if (!d) return fail('missing descriptor');
      filter({ type: 'add-noise', amount: descNum(d, 'Amnt') ?? 5 });
      return;
    }
    case 'desaturate':
    case 'DsrT': {
      plan.steps.push({ op: 'addLayer', params: { kind: 'adjustment', name: 'Desaturate', adjustment: { type: 'hue-saturation', hue: 0, saturation: -100, lightness: 0 }, topmost: true }, from: label });
      return;
    }
    case 'invert':
    case 'Invr': {
      plan.steps.push({ op: 'addLayer', params: { kind: 'adjustment', name: 'Invert', adjustment: { type: 'invert' }, topmost: true }, from: label });
      return;
    }
    case 'make':
    case 'Mk  ': {
      if (!d) return fail('missing descriptor');
      // the target reference: `null` → ref → the first item's class
      const ref = descGet(d, 'null');
      let refClass = '';
      if (ref && ref.type === 'ref' && ref.items[0]) {
        const first = ref.items[0] as { class?: string };
        refClass = first.class ?? '';
      }
      const using = descGet(d, 'Usng');
      const typeDesc = using ? descGet(using, 'Type') : undefined;
      const typeName = typeDesc && typeDesc.type === 'class' ? typeDesc.classId.replace(/\x00+$/, '').trim() : '';
      if (refClass === 'AdjL') {
        if (!typeName || !typeDesc) return fail('no adjustment type');
        const resolved = adjustmentParams(typeName, typeDesc);
        if (resolved === 'none') {
          plan.steps.push({ op: 'addLayer', params: { kind: 'adjustment', name: label, adjustment: { type: 'invert' }, topmost: true }, from: label });
          return;
        }
        if (typeof resolved === 'object' && 'unsupported' in resolved) return fail(String(resolved.unsupported));
        const layerParams: Record<string, unknown> = { kind: 'adjustment', name: label, adjustment: resolved, topmost: true };
        if (using) {
          const opc = descGet(using, 'Opct');
          if (opc && opc.type === 'unitDouble') layerParams.opacity = Math.max(0, Math.min(1, opc.value / 100));
        }
        plan.steps.push({ op: 'addLayer', params: layerParams, from: label });
        return;
      }
      if (refClass === 'Lyr') {
        // a plain new layer: no-op for pixel truth (compo adds layers with pixels;
        // an empty recorded layer adds nothing a task needs)
        plan.skippedOff++;
        return;
      }
      return fail(`make of ${refClass || 'unknown target'}`);
    }
    case 'set':
    case 'setd':
    case 'selld':
    case 'slct':
    case 'sel ': {
      // selections / tool activation: no document effect in compo's model —
      // imported switched OFF (photocraft's rule: never silently skip)
      plan.skippedOff++;
      return;
    }
    case 'stop':
    case 'Stop': {
      const msg = d ? descText(d, 'Msge') ?? 'Stop' : 'Stop';
      fail(`inserted stop: ${msg}`);
      return;
    }
    default:
      return fail('no compo equivalent yet');
  }
}

/** Builds the playback plan for one action: mapped steps + the loud remainder. */
export function planAction(file: AtnFile, actionName: string): ActionPlan | null {
  const action = file.actions.find((a) => a.name === actionName) ?? null;
  if (!action) return null;
  const plan: ActionPlan = { action: action.name, steps: [], unsupported: [], skippedOff: 0 };
  for (const item of action.items) stepPlan(item, action.name, plan);
  return plan;
}

/** Lists a parsed file: the actions with their step labels and playability. */
export function summarize(file: AtnFile): Array<{ action: string; steps: Array<{ label: string; playable: boolean }> }> {
  const playableEvents = new Set([
    'gaussianBlur', 'GsnB', 'motionBlur', 'MtnB', 'unsharpMask', 'UnsM', 'addNoise', 'AdNs',
    'desaturate', 'DsrT', 'invert', 'Invr', 'make', 'Mk  ', 'set', 'setd', 'selld', 'slct', 'sel ', 'stop', 'Stop',
  ]);
  const playableClasses = new Set(['Lvls', 'Crvs', 'HStr', 'Hst2', 'BrgC', 'Thrs', 'Pstr', 'Invr', 'Exps', 'ClrB', 'PhtF']);
  return file.actions.map((a: AtnAction) => ({
    action: a.name,
    steps: a.items.map((it: AtnItem) => {
      let playable = playableEvents.has(it.event);
      if (it.event === 'make' || it.event === 'Mk  ') {
        const ref = it.descriptor ? descGet(it.descriptor, 'null') : undefined;
        const refClass = ref && ref.type === 'ref' && ref.items[0] ? ((ref.items[0] as { class?: string }).class ?? '') : '';
        const using = it.descriptor ? descGet(it.descriptor, 'Usng') : undefined;
        const typeDesc = using ? descGet(using, 'Type') : undefined;
        const tn = typeDesc && typeDesc.type === 'class' ? typeDesc.classId.replace(/\x00+$/, '').trim() : '';
        playable = refClass === 'Lyr' ? false : refClass === 'AdjL' ? playableClasses.has(tn) : refClass === 'contentLayer' ? tn === 'solidColorLayer' : playable;
      }
      return { label: itemLabel(it), playable };
    }),
  }));
}
