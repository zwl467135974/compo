/**
 * compo CLI — the agent loop's hands.
 *
 *   compo new <dir> --width W --height H      scaffold a project
 *   compo validate <dir>                      full validation report
 *   compo render <dir> [-o out.png]           composite to PNG
 *   compo export-psd <dir> [-o out.psd]       write a Photoshop PSD
 *   compo probe  <dir> --at x,y [--at ...] [--region x,y,w,h ...] [--subject]
 *   compo apply  <dir> <ops.json | ->         apply a JSON ops batch atomically
 *   compo batch  <script.json>                in-process pipeline: [{new},{apply},{render}...]
 *   compo cut-subject <dir> [--layer id]      ML subject matte → layer mask (u2net, falls back to u2netp)
 *   compo watch  <dir> [--port 3987]          live view: file-watch hot reload (one per project; --force takes it over)
 *   compo revisions <dir>                      the owner's corrections + review marks — read before a rule
 *   compo prune <dir> [--delete]              the image files the manifest does not name (delete only when asked)
 *   compo recipe <dir> <layer>                what made a layer, as the op batch that re-runs it
 *   compo painted-portrait <dir> [params]    photo → painted portrait: the portrait line as one op batch
 *   compo snapshots <dir>                     the editor's history snapshots, newest first
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { FORMAT_ID, FORMAT_VERSION } from './types.js';
import { CancelledError, setCancelCheck } from './cancel.js';
import { CompoValidationError, loadProject, validateProject } from './loader.js';
import { renderProjectPng, renderProjectPdf, renderProjectExr, renderProjectHdr, renderProjectDpx, renderProjectGif, renderProjectJpg, renderProjectApng } from './render.js';
import { probeProject } from './probe.js';
import { applyOps, previewMeta, type ApplyReport, type Op } from './ops.js';
import { listReview } from './review.js';
import { deleteUnreferenced, listSnapshots, unreferencedFiles } from './hygiene-node.js';
import { recipeOf } from './recipe.js';
import { packProject, unpackProject } from './pack.js';
import { parseAsl } from './asl.js';
import { startWatch } from './watch.js';
import { paintedPortraitOps, type PaintedPortraitParams } from './painted-portrait.js';
import { mlModelAvailable, mlSubjectMatte, mlResolveModel, layerPngBytes } from './ml-matte.js';
import { ML_MODELS } from './ml-matte-core.js';
import { parseAtn, itemLabel, type AtnItem } from './atn.js';
import { planAction, summarize } from './atn-map.js';

/** Where bundled models live: beside the package root (repo dev + installed). */
function modelsRoot(): string {
  return process.env.COMPO_MODELS ?? resolve('models');
}

// ── cut-subject matte post-processing (F13/F15 fix round, 2026-11-11) ──
// rect args are "x0,y0,x1,y1;..." in LAYER pixel space (the matte's own
// coordinate frame — the same space --protect used in the corpus tools).
const parseRects = (v: string | undefined): Array<[number, number, number, number]> =>
  v ? v.split(';').map((r) => r.split(',').map(Number) as [number, number, number, number]) : [];

// F13: semantic protection without a model — the task card declares the
// product region(s); the matte inside a keep rect is forced back to FULL
// reveal, so same-family-color erase misfires can never eat the product
// (the corpus tools' --protect, promoted into the engine CLI)
async function postProcessMatte(dir: string, layer: { imageFile?: string }, matte: Uint8Array, rest: string[]): Promise<Uint8Array> {
  const keepIdx = rest.indexOf('--keep');
  const keepRects = parseRects(keepIdx >= 0 ? rest[keepIdx + 1] : undefined);
  if (!keepRects.length || !layer.imageFile) return matte;
  const { createCanvas, loadImage } = await import('@napi-rs/canvas');
  const img = await loadImage(matte);
  const cv = createCanvas(img.width, img.height);
  const x = cv.getContext('2d');
  x.drawImage(img, 0, 0);
  const d = x.getImageData(0, 0, img.width, img.height);
  for (const [x0, y0, x1, y1] of keepRects) {
    for (let yy = Math.max(0, y0); yy < Math.min(img.height, y1); yy++) {
      for (let xx = Math.max(0, x0); xx < Math.min(img.width, x1); xx++) {
        d.data[(yy * img.width + xx) * 4] = 255; // R = luma reveal, full
      }
    }
  }
  x.putImageData(d, 0, 0);
  const buf = cv.toBuffer('image/png');
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}

// F3: region-of-interest hint, NO new model — crop the layer raster to the
// declared rect before inference, run the matte on the isolated subject,
// then paste the matte back at the crop offset (the model sees a clean
// window instead of a cluttered scene; u2net picked pavement over the shoe
// precisely because the scene was cluttered). Zero model downloads.
async function maybeCrop(dir: string, layer: { imageFile?: string }, rest: string[]): Promise<Uint8Array> {
  const cropIdx = rest.indexOf('--crop');
  const cropRects = parseRects(cropIdx >= 0 ? rest[cropIdx + 1] : undefined);
  if (!cropRects.length || !layer.imageFile) return layerPngBytes(dir, layer.imageFile!);
  const [x0, y0, x1, y1] = cropRects[0]; // one rect: the subject's bounding box
  const { createCanvas, loadImage } = await import('@napi-rs/canvas');
  const img = await loadImage(layerPngBytes(dir, layer.imageFile));
  const w = Math.min(x1, img.width) - x0, h = Math.min(y1, img.height) - y0;
  if (w <= 0 || h <= 0) throw new Error(`--crop rect [${x0},${y0},${x1},${y1}] is empty for ${img.width}x${img.height} layer raster`);
  const cv = createCanvas(w, h);
  cv.getContext('2d').drawImage(img, x0, y0, w, h, 0, 0, w, h);
  const buf = cv.toBuffer('image/png');
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}

// paste a cropped matte back into the full layer frame at the crop offset
async function pasteMatteBack(dir: string, layer: { imageFile?: string }, matte: Uint8Array, rest: string[]): Promise<Uint8Array> {
  const cropIdx = rest.indexOf('--crop');
  const cropRects = parseRects(cropIdx >= 0 ? rest[cropIdx + 1] : undefined);
  if (!cropRects.length || !layer.imageFile) return matte;
  const [x0, y0] = cropRects[0];
  const { createCanvas, loadImage } = await import('@napi-rs/canvas');
  const full = await loadImage(layerPngBytes(dir, layer.imageFile));
  const m = await loadImage(matte);
  const cv = createCanvas(full.width, full.height);
  const x = cv.getContext('2d');
  x.fillStyle = '#000';
  x.fillRect(0, 0, full.width, full.height); // outside the crop: fully concealed
  x.drawImage(m, x0, y0);
  const buf = cv.toBuffer('image/png');
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}

function usage(): never {
  console.log(`compo — agent-native image editor (engine v${FORMAT_VERSION})

  compo new <dir> --width W --height H       create an empty project
  compo validate <dir>                       validate manifest + assets
  compo render <dir> [-o out] [--depth 16] [--exr | --hdr | --dpx | --cmyk [profile]]
                    | --cmyk-jpeg [profile] | --pdf-cmyk [profile]] [--quality 1-100]
                    [--rect x,y,w,h] [--scale N] [--layers a,b] [--channel mask|alpha]
                    [--backdrop none|checker|white|black|grey]
                                             composite (8-bit PNG default; --depth 16 = PNG-16,
                                             --exr = linear half-float EXR, --hdr = Radiance HDR,
                                             --cmyk = flattened CMYK TIFF through the output profile,
                                             --cmyk-jpeg / --pdf-cmyk = the same inks as an Adobe
                                             CMYK JPEG / a print PDF; -o out.pdf = RGB PDF;
                                             -o out.jpg = RGB JPEG, alpha over white, --quality)
                                             a VIEW with --rect / --scale / --layers / --channel:
                                             a crop at pixel zoom, some layers alone, or one
                                             layer's mask / transparency as grey (needs
                                             --layers with one id); transparent pixels go
                                             over a checkerboard unless --backdrop none
  compo probe  <dir> --at x,y [--at ...] [--region x,y,w,h ...] [--subject] [--deep] [--cmyk [profile]]
                                             exact pixels / region stats of the render
                                             (--subject: bbox, feet anchor, core height, color;
                                             --deep: float composite, 0..1, HDR > 1;
                                             --cmyk: also the ink percentages at each point)
                                             measuring asks (any number; --layer / --mask
                                             id[,mask|alpha] / --ref / --bins / --channel
                                             qualify the ask before them):
                    [--stats [x,y,w,h]]        percentiles, mean, spread, clipping, a luma
                                             histogram; with --ref the signed / absolute
                                             difference against that layer
                    [--profile x,y,w,h,x|y]    the mean along every column / row of a rect
                    [--track axis,start,from,to,window[,min|max|edge][,band]]
                                             a line followed through the picture
                    [--field [x,y,w,h[,step[,radius]]]]
                                             the direction field as arrows and numbers
  compo cmyk [list]                          CMYK output profiles installed on this machine
  compo export-psd <dir> [-o out.psd]        write a Photoshop PSD (pixel layers keep their
                                             transform/mask/clip/effects baked in, groups stay
                                             groups, the merged composite is our own render;
                                             adjustment layers affect the composite only)
  compo apply <dir> <ops.json | ->        apply a JSON ops batch atomically; the reply is a
                    [--dry-run] [--preview [out.png]]  receipt per touched layer (bounds, coverage,
                    [--read r1,r2]
                    [--cone] [--thumbs N] [--maps N] mean colour, a written mask as an ASCII map).
                                             --dry-run runs on a scratch copy and saves nothing;
                                             --preview renders the result (returned, or written
                                             when a path is given); --cone renders only the touched
                                             layers and what their look depends on; --thumbs/--maps
                                             cap the per-layer images (default 4 each, 0 = none);
                                             --read marks the owner's correction revisions as
                                             read (a rule over a protected layer needs it)
  compo revisions <dir> [--strokes]          the owner's corrections as revisions (every stroke a
                                             record, summarised; --strokes prints them; a note, the
                                             overlay picture's path) and the review marks, unread
                                             first — what compo_revisions answers
  compo prune <dir> [--delete] [--json]       project hygiene: the image files under images/ that no
                                             manifest field names, largest first. The listing is the
                                             command — a file the manifest does not name may be an
                                             input another stage reads; --delete removes them
  compo recipe <dir> <layer>                  what made a layer: its recipe, and the op batch that
                                             re-runs it — what compo_recipe answers
  compo snapshots <dir>                       the editor's history snapshots, newest first (read-only here:
                                             the editor restores them)
  compo pack <dir> [-o out.compozst]         the project folder as one zstd artifact
  compo unpack <archive> <dir>               recreate the folder from a pack
  compo asl <file.asl>                       list a Photoshop styles library (setLayerStyle applies one)
  compo batch <script.json>                  in-process pipeline: JSON array of
                                             {new:{width,height}} | {apply:[ops]} | {render:"out.png"}
  compo cut-subject <dir> [--layer id] [--model id]  ML matte → layer mask (default u2net, fallback u2netp)
                    [--crop x0,y0,x1,y1]  ROI hint: matte the isolated region (F3, no new model)
                    [--keep x0,y0,x1,y1;...]  rects the mask must reveal fully (F13 semantic protect)
  compo watch <dir> [--port 3987] [--force]  live view in the browser (file-watch hot reload). One watcher per
                                             project: a second is refused with the first one's address;
                                             --force takes the lock over (a pid reused by another process)
  compo painted-portrait <dir> [params.json] [--source id] [--ink id] [--id painted] [--parse-rect x,y,w,h]
                                             photo → painted portrait (the iteration list's §5): the portrait
                                             line as ONE op batch — the parse, the regions' tone layers and their
                                             glazes (the photo's own values and colour as flat layers: nearly the
                                             photo), three stroke layers; the features and the line art only where
                                             a region is left for them (glaze: false is the line of 11-27); and over
                                             the glazed skin the eyes' detail (portraitDetail: the lid's line and its
                                             lashes, the fold, the lower lid, the iris with its ring, fibres, pupil
                                             and reflections — strokes designed on what the photo measures, plainer
                                             than the photo).
                                             params.json holds what is specific to one photo (parseRect, glaze,
                                             stages, detail, seed; jewellery and the line-art boxes only off the glaze).
                                             --print writes the batch without running it; --dry-run / --preview [out.png]
                                             as for apply
  compo atn <file.atn>                       list a Photoshop Actions file: sets, actions,
                                             steps, and what compo can play (agent-only)
  compo atn-run <file.atn> <action> <dir>    play an action's mapped steps onto a project
                                             (adjustment layers + filters; unsupported steps
                                             fail loudly and are listed)`);
  process.exit(1);
}

/** The apply report for a terminal: the JSON without base64, then each
 *  written mask's ASCII reveal (a terminal has no thumbnails). */
function printApplyReport(report: ApplyReport): void {
  const { preview, receipts, ...rest } = report;
  console.log(JSON.stringify({
    ...rest,
    ...(preview ? { preview: previewMeta(preview) } : {}),
    receipts: receipts?.map(({ thumb, mask, ...r }) => (mask?.ascii ? { ...r, mask: { ...mask, ascii: '(printed below)' } } : r)),
  }, null, 2));
  for (const r of receipts ?? []) {
    if (!r.mask?.ascii) continue;
    console.log(`\n# ${r.id} — mask ${r.mask.width}×${r.mask.height}, ${(r.mask.reveal * 100).toFixed(1)}% revealed (# dense, . sparse)`);
    console.log(r.mask.ascii.join('\n'));
  }
}

function fail(e: unknown): never {
  if (e instanceof CompoValidationError) {
    console.error(e.message);
  } else if (e instanceof CancelledError) {
    console.error('cancelled');
    process.exit(130);
  } else {
    console.error(e instanceof Error ? e.message : String(e));
  }
  process.exit(1);
}

const [cmd, ...rest] = process.argv.slice(2);

// Ctrl+C stops the long walks at the next scanline check; a sync kernel
// blocks signal delivery, so the SECOND Ctrl+C force-exits (the Rust CLI's
// ctrlc runs on its own thread and never needs this). Watch mode has no
// cancellable kernel, so its first Ctrl+C closes the server and lock directly.
let interrupts = 0;
let activeWatch: Awaited<ReturnType<typeof startWatch>> | null = null;
process.on('SIGINT', () => {
  interrupts += 1;
  if (activeWatch) {
    if (interrupts >= 2) {
      console.error('interrupted');
      process.exit(130);
    }
    void activeWatch.close().then(() => process.exit(130));
    return;
  }
  setCancelCheck(() => true);
  if (interrupts >= 2) {
    console.error('interrupted');
    process.exit(130);
  }
});

try {
  switch (cmd) {
    case 'atn': {
      const file = rest[0] ?? usage();
      const f = parseAtn(new Uint8Array(readFileSync(resolve(file))));
      console.log(`set "${f.name}" — ${f.actions.length} action(s)`);
      for (const s of summarize(f)) {
        const playable = s.steps.filter((x) => x.playable).length;
        console.log(`  action "${s.action}": ${s.steps.length} step(s), ${playable} playable`);
        for (const st of s.steps) console.log(`    ${st.playable ? '✓' : '✗'} ${st.label}`);
      }
      if (f.warnings.length) console.log('warnings:', f.warnings.join('; '));
      break;
    }
    case 'atn-run': {
      const [file, actionName, dir] = rest;
      if (!file || !actionName || !dir) usage();
      const f = parseAtn(new Uint8Array(readFileSync(resolve(file))));
      const plan = planAction(f, actionName);
      if (!plan) {
        console.error(`action "${actionName}" not found; actions: ${f.actions.map((a) => a.name).join(', ')}`);
        process.exit(1);
      }
      const steps: Array<Record<string, unknown>> = [];
      let i = 0;
      for (const st of plan.steps) {
        const params: Record<string, unknown> = { ...(st.params as Record<string, unknown>), name: `${st.params.name ?? actionName}-${++i}` };
        steps.push({ op: st.op, ...params } as Record<string, unknown>);
      }
      if (!steps.length) {
        console.log('nothing to play (all steps unsupported or switched off)');
        if (plan.unsupported.length) {
          console.log('unsupported steps:');
          for (const u of plan.unsupported) console.log(`  ${u.action} / ${u.step} (${u.event}): ${u.reason}`);
        }
        break;
      }
      const opsPath = resolve(dir, '.atn-ops.json');
      writeFileSync(opsPath, JSON.stringify(steps, null, 1));
      // replay through the normal apply path (validated, atomic — applyOps
      // takes the project dir and writes the manifest itself)
      const report = await applyOps(resolve(dir), steps as Op[]);
      console.log(`played ${steps.length} step(s) from "${actionName}" onto ${resolve(dir)} (${report.applied} applied)`);
      if (plan.unsupported.length) {
        console.log(`unsupported steps NOT played (${plan.unsupported.length}):`);
        for (const u of plan.unsupported) console.log(`  ${u.step} (${u.event}): ${u.reason}`);
      }
      break;
    }
    case 'new': {
      const dir = rest[0] ?? usage();
      const w = Number(rest.includes('--width') ? rest[rest.indexOf('--width') + 1] : 512);
      const h = Number(rest.includes('--height') ? rest[rest.indexOf('--height') + 1] : 512);
      const manifest = { format: FORMAT_ID, version: FORMAT_VERSION, canvas: { width: w, height: h }, layers: [] };
      mkdirSync(resolve(dir, 'images'), { recursive: true });
      writeFileSync(resolve(dir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');
      console.log(`created ${resolve(dir)} (${w}×${h})`);
      break;
    }
    case 'validate': {
      const p = loadProject(rest[0] ?? usage());
      console.log(`OK ${p.manifest.canvas.width}×${p.manifest.canvas.height}, ${p.manifest.layers.length} layers`);
      break;
    }
    case 'render': {
      const p = loadProject(rest[0] ?? usage());
      const oIdx = rest.indexOf('-o');
      const deep16 = rest.includes('--depth') && rest[rest.indexOf('--depth') + 1] === '16';
      const asDpx = rest.includes('--dpx');
      const asExr = rest.includes('--exr');
      const asHdr = rest.includes('--hdr');
      const cmykIdx = rest.indexOf('--cmyk');
      const cmykJpegIdx = rest.indexOf('--cmyk-jpeg');
      const pdfCmykIdx = rest.indexOf('--pdf-cmyk');
      const asCmyk = cmykIdx >= 0;
      const asCmykJpeg = cmykJpegIdx >= 0;
      const asPdfCmyk = pdfCmykIdx >= 0;
      const profileFlagIdx = cmykIdx >= 0 ? cmykIdx : cmykJpegIdx >= 0 ? cmykJpegIdx : pdfCmykIdx;
      const cmykProfile = profileFlagIdx >= 0 && rest[profileFlagIdx + 1] && !/^-/.test(rest[profileFlagIdx + 1])
        ? rest[profileFlagIdx + 1]
        : undefined;
      const qualityIdx = rest.indexOf('--quality');
      const quality = qualityIdx >= 0 ? Number(rest[qualityIdx + 1]) || 90 : 90;
      const defaultName = asExr ? 'out.exr' : asHdr ? 'out.hdr'
        : asDpx ? 'out.dpx' : asPdfCmyk ? 'out-cmyk.pdf' : asCmykJpeg ? 'out-cmyk.jpg' : asCmyk ? 'out-cmyk.tif'
        : deep16 ? 'out-16.png' : 'out.png';
      const out = oIdx >= 0 ? resolve(rest[oIdx + 1]) : resolve(p.root, '..', defaultName);
      // a view — a crop at a scale, a layer subset, a mask or alpha plane:
      // the look a person gets from the navigator and Alt+click, as a file
      const rectIdx = rest.indexOf('--rect');
      const scaleIdx = rest.indexOf('--scale');
      const layersIdx = rest.indexOf('--layers');
      const channelIdx = rest.indexOf('--channel');
      const backdropIdx = rest.indexOf('--backdrop');
      if (rectIdx >= 0 || scaleIdx >= 0 || layersIdx >= 0 || channelIdx >= 0) {
        const [rx, ry, rw, rh] = rectIdx >= 0 ? String(rest[rectIdx + 1]).split(',').map(Number) : [0, 0, p.manifest.canvas.width, p.manifest.canvas.height];
        const view = {
          rect: { x: rx, y: ry, w: rw, h: rh },
          ...(scaleIdx >= 0 ? { scale: Number(rest[scaleIdx + 1]) } : {}),
          ...(layersIdx >= 0 ? { layers: String(rest[layersIdx + 1]).split(',').map((s) => s.trim()).filter(Boolean) } : {}),
          ...(channelIdx >= 0 ? { channel: rest[channelIdx + 1] } : {}),
          ...(backdropIdx >= 0 ? { backdrop: rest[backdropIdx + 1] } : {}),
        };
        const { renderViewCanvas } = await import('./render-view.js');
        const v = await renderViewCanvas(p, view as never);
        const target = oIdx >= 0 ? out : resolve(p.root, '..', 'out-view.png');
        writeFileSync(target, /\.jpe?g$/i.test(target) ? await v.canvas.encode('jpeg', quality) : v.canvas.toBuffer('image/png'));
        console.log(`${target} — view ${v.canvas.width}×${v.canvas.height}px, rect [${v.rect.x}, ${v.rect.y}, ${v.rect.w}, ${v.rect.h}] × ${v.scale}${v.layers.length < p.manifest.layers.length ? `, ${v.layers.length} layer(s)` : ''}${channelIdx >= 0 ? `, ${view.channel}` : ''} (${v.path})`);
        break;
      }
      if (asCmyk || asCmykJpeg || asPdfCmyk) {
        const { renderProjectCmyk, renderProjectCmykJpeg, renderProjectPdfCmyk } = await import('./render.js');
        const { listCmykProfiles } = await import('./cmyk-node.js');
        const which = cmykProfile ?? listCmykProfiles()[0]?.name;
        if (!which) throw new Error('no CMYK profiles found (compo cmyk list shows what is installed)');
        const { bytes, profile } = asCmyk ? await renderProjectCmyk(p, which)
          : asCmykJpeg ? await renderProjectCmykJpeg(p, which, quality)
          : await renderProjectPdfCmyk(p, which, quality);
        writeFileSync(out, bytes);
        console.log(`${out} (${bytes.byteLength} bytes, profile: ${profile}${asCmyk ? '' : `, quality ${quality}`})`);
        break;
      }
      // P3.5: --timelapse <layerId> walks the paint layer's stroke records —
      // the composite after each stroke, encoded GIF/APNG (the document is
      // the timeline; no screen recording)
      const tlIdx = rest.indexOf('--timelapse');
      if (tlIdx >= 0) {
        const layerId = rest[tlIdx + 1];
        if (!layerId || layerId.startsWith('--')) throw new Error('render --timelapse: a layer id is required');
        if (!out.toLowerCase().endsWith('.gif') && !out.toLowerCase().endsWith('.apng')) {
          throw new Error('render --timelapse: the output must be .gif or .apng');
        }
        const fpsIdx = rest.indexOf('--fps');
        const strideIdx = rest.indexOf('--stride');
        const { renderTimelapse } = await import('./timelapse.js');
        const { bytes, frames } = await renderTimelapse(p.root, layerId, {
          fps: fpsIdx >= 0 ? Number(rest[fpsIdx + 1]) || 8 : 8,
          stride: strideIdx >= 0 ? Number(rest[strideIdx + 1]) || 1 : 1,
          apng: out.toLowerCase().endsWith('.apng'),
        });
        writeFileSync(out, bytes);
        console.log(`${out} (${bytes.byteLength} bytes, ${frames} frames @ ${rest[fpsIdx + 1] ?? 8} fps)`);
        break;
      }
      // v12: --frame <k> poses the document timeline at frame k for still
      // exports (GIF/APNG ignore it — they render all frames)
      const frameIdx = rest.indexOf('--frame');
      const frameAt = frameIdx >= 0 ? Number(rest[frameIdx + 1]) : undefined;
      if (frameAt !== undefined && !p.manifest.timeline) {
        throw new Error('render --frame: the document has no timeline (setTimeline first)');
      }
      if (frameAt !== undefined && !Number.isInteger(frameAt)) {
        throw new Error('render --frame: frame index must be an integer');
      }
      if (frameAt !== undefined && p.manifest.timeline && (frameAt < 0 || frameAt >= p.manifest.timeline.frameCount)) {
        throw new Error(`render --frame: frame must be in [0, ${p.manifest.timeline.frameCount - 1}]`);
      }
      const bytes = out.toLowerCase().endsWith('.pdf') ? await renderProjectPdf(p)
        : out.toLowerCase().endsWith('.gif') ? await renderProjectGif(p)
        : out.toLowerCase().endsWith('.apng') || out.toLowerCase().endsWith('.png.anim') ? await renderProjectApng(p)
        : out.toLowerCase().match(/\.jpe?g$/) ? await renderProjectJpg(p, quality, frameAt)
        : asDpx ? await renderProjectDpx(p)
        : asExr ? await renderProjectExr(p)
        : asHdr ? await renderProjectHdr(p)
        : await renderProjectPng(p, deep16 ? 16 : 8, frameAt);
      writeFileSync(out, bytes);
      console.log(`${out} (${bytes.byteLength} bytes${out.toLowerCase().match(/\.jpe?g$/) ? `, quality ${quality}` : ''})`);
      break;
    }
    case 'export-psd': {
      const p = loadProject(rest[0] ?? usage());
      const oIdx = rest.indexOf('-o');
      const out = oIdx >= 0 ? resolve(rest[oIdx + 1]) : resolve(p.root, '..', 'out.psd');
      const { exportPsd } = await import('./psd-write.js');
      const { preloadAssetsDeep } = await import('./render.js');
      const { createCanvas } = await import('@napi-rs/canvas');
      const { assets } = await preloadAssetsDeep(p);
      const { bytes, report } = exportPsd(p.manifest, assets, { createCanvas } as never);
      writeFileSync(out, bytes);
      const baked = report.bakedAdjustments.length
        ? `, ${report.bakedAdjustments.length} adjustment layer(s) baked into the composite`
        : '';
      const skipped = report.skipped.length ? `, skipped (no pixels): ${report.skipped.join(', ')}` : '';
      console.log(`${out} (${bytes.byteLength} bytes, ${report.layersWritten} layer(s)${baked}${skipped})`);
      break;
    }
    case 'cmyk': {
      const { listCmykProfiles } = await import('./cmyk-node.js');
      const list = listCmykProfiles();
      if (list.length === 0) {
        console.log('no CMYK output profiles found (Windows ships them in System32/spool/drivers/color; add folders via COMPO_CMYK_PROFILES)');
        break;
      }
      for (const p of list) {
        console.log(`${p.name}${p.description ? ` — ${p.description}` : ''}\n    ${p.path}`);
      }
      break;
    }
    case 'probe': {
      const dir = rest[0] ?? usage();
      const points: Array<{ x: number; y: number }> = [];
      const regions: Array<{ x: number; y: number; w: number; h: number }> = [];
      for (let i = 1; i < rest.length; i++) {
        if (rest[i] === '--at') {
          const [x, y] = rest[i + 1].split(',').map(Number);
          points.push({ x, y });
        } else if (rest[i] === '--region') {
          const [x, y, w, h] = rest[i + 1].split(',').map(Number);
          regions.push({ x, y, w, h });
        }
      }
      // the measuring asks: each flag opens one, and --layer / --mask / --ref
      // / --bins / --channel qualify the ask opened before them
      const asks: { stats: Array<Record<string, unknown>>; profiles: Array<Record<string, unknown>>; tracks: Array<Record<string, unknown>>; fields: Array<Record<string, unknown>> } = { stats: [], profiles: [], tracks: [], fields: [] };
      const rectOf = (text: string): { x: number; y: number; w: number; h: number } | undefined => {
        const n = text.split(',').map(Number);
        return n.length === 4 && n.every(Number.isFinite) ? { x: n[0], y: n[1], w: n[2], h: n[3] } : undefined;
      };
      let current: Record<string, unknown> | null = null;
      for (let i = 1; i < rest.length; i++) {
        const arg = rest[i];
        const next = rest[i + 1];
        const takesArg = next !== undefined && !next.startsWith('--');
        const qualify = (): boolean => {
          if (!current || !takesArg) return false;
          if (arg === '--layer') current.layer = next;
          else if (arg === '--ref') current.reference = next;
          else if (arg === '--channel') current.channel = next;
          else if (arg === '--bins') current.bins = Number(next);
          else if (arg === '--mask') {
            const [layer, channel] = next.split(',');
            current.mask = { layer, ...(channel === 'alpha' ? { channel: 'alpha' } : {}) };
          } else return false;
          return true;
        };
        if (qualify()) {
          i++;
        } else if (arg === '--stats') {
          // the rect may be left out (the whole canvas): --stats --layer photo
          const rect = takesArg ? rectOf(next) : undefined;
          current = { ...(rect ?? {}) };
          asks.stats.push(current);
          if (rect) i++;
        } else if (arg === '--profile' && takesArg && rectOf(next.split(',').slice(0, 4).join(','))) {
          const parts = next.split(',');
          if (parts[4] !== 'x' && parts[4] !== 'y') throw new Error('--profile takes x,y,w,h,x|y');
          current = { rect: rectOf(parts.slice(0, 4).join(',')), axis: parts[4] };
          asks.profiles.push(current);
          i++;
        } else if (arg === '--track' && takesArg) {
          // axis,start,from,to,window[,find][,band]
          const parts = next.split(',').map(Number);
          const words = next.split(',');
          if (parts.slice(1, 5).some((n) => !Number.isFinite(n))) throw new Error('--track takes axis,start,from,to,window[,min|max|edge][,band]');
          current = { axis: words[0] === 'y' ? 'y' : 'x', start: parts[1], from: parts[2], to: parts[3], window: parts[4], ...(words[5] ? { find: words[5] } : {}), ...(words[6] !== undefined ? { band: Number(words[6]) } : {}) };
          asks.tracks.push(current);
          i++;
        } else if (arg === '--field' && takesArg && rectOf(next.split(',').slice(0, 4).join(','))) {
          const parts = next.split(',');
          current = { rect: rectOf(parts.slice(0, 4).join(',')), ...(parts[4] !== undefined ? { step: Number(parts[4]) } : {}), ...(parts[5] !== undefined ? { radius: Number(parts[5]) } : {}) };
          asks.fields.push(current);
          i++;
        }
      }
      const result = await probeProject(dir, { points, regions, deep: rest.includes('--deep'), subject: rest.includes('--subject') });
      if (asks.stats.length || asks.profiles.length || asks.tracks.length || asks.fields.length) {
        const { measureProject } = await import('./measure.js');
        Object.assign(result, await measureProject(dir, asks as never));
      }
      // --cmyk [profile]: ink percentages at each probe point
      const cmykIdx = rest.indexOf('--cmyk');
      if (cmykIdx >= 0 && points.length > 0) {
        const { loadCmykProfile } = await import('./cmyk-node.js');
        const { rgbToInks } = await import('./cmyk.js');
        const which = rest[cmykIdx + 1] && !/^-/.test(rest[cmykIdx + 1]) ? rest[cmykIdx + 1] : undefined;
        const { listCmykProfiles } = await import('./cmyk-node.js');
        const name = which ?? listCmykProfiles()[0]?.name;
        if (!name) throw new Error('no CMYK profiles found (compo cmyk list shows what is installed)');
        const { profile, name: loadedName } = loadCmykProfile(name);
        for (const pt of result.points as Array<{ x: number; y: number; r: number; g: number; b: number }>) {
          const [c, m, y, k] = rgbToInks(profile, pt.r, pt.g, pt.b);
          (pt as Record<string, unknown>).cmyk = {
            profile: loadedName,
            c: Math.round(c * 10) / 10, m: Math.round(m * 10) / 10,
            y: Math.round(y * 10) / 10, k: Math.round(k * 10) / 10,
          };
        }
      }
      console.log(JSON.stringify(result, null, 2));
      break;
    }
    case 'apply': {
      const dir = rest[0] ?? usage();
      const src = rest[1] ?? usage();
      const raw = src === '-' ? readFileSync(0, 'utf8') : readFileSync(resolve(src), 'utf8');
      const ops = JSON.parse(raw) as Op[];
      const num = (flag: string, dflt: number): number => {
        const i = rest.indexOf(flag);
        return i >= 0 ? Number(rest[i + 1]) : dflt;
      };
      const pIdx = rest.indexOf('--preview');
      const report = await applyOps(dir, ops, {
        dryRun: rest.includes('--dry-run'),
        preview: pIdx >= 0 ? (rest.includes('--cone') ? 'cone' : true) : false,
        thumbs: num('--thumbs', 4),
        maps: num('--maps', 4),
        // --read r1,r2: the corrections this batch has read
        read: (() => {
          const i = rest.indexOf('--read');
          return i >= 0 && rest[i + 1] ? rest[i + 1].split(',').map((s) => s.trim()).filter(Boolean) : undefined;
        })(),
      });
      if (report.preview && pIdx >= 0 && rest[pIdx + 1] && !rest[pIdx + 1].startsWith('--')) {
        // the bytes follow their codec: a JPEG never lands under a .png name
        const jpeg = report.preview.mimeType === 'image/jpeg';
        let out = resolve(rest[pIdx + 1]);
        if (jpeg && !/\.jpe?g$/i.test(out)) out = out.replace(/\.[^.]*$/, '') + '.jpg';
        if (!jpeg && !/\.png$/i.test(out)) out = out.replace(/\.[^.]*$/, '') + '.png';
        mkdirSync(dirname(out), { recursive: true });
        writeFileSync(out, Buffer.from(report.preview.data, 'base64'));
        console.error(`preview written: ${out}`); // stderr keeps stdout the JSON report
      }
      printApplyReport(report);
      break;
    }
    case 'painted-portrait': {
      // photo → painted portrait (the iteration list's §5): the portrait line
      // as ONE op batch — printed for the agent to read and edit, or applied
      // like any other batch (and so dry-runnable and reviewable)
      const valued = new Set(['--source', '--ink', '--id', '--parse-rect', '--thumbs', '--maps']);
      const positional: string[] = [];
      for (let i = 0; i < rest.length; i++) {
        if (rest[i] === '--preview') { if (rest[i + 1] && !rest[i + 1].startsWith('--')) i++; continue; }
        if (valued.has(rest[i])) { i++; continue; }
        if (!rest[i].startsWith('--')) positional.push(rest[i]);
      }
      const dir = positional[0] ?? usage();
      const opt = (flag: string): string | undefined => { const i = rest.indexOf(flag); return i >= 0 ? rest[i + 1] : undefined; };
      const given: PaintedPortraitParams = positional[1] ? JSON.parse(readFileSync(resolve(positional[1]), 'utf8')) : {};
      const rectText = opt('--parse-rect');
      const parseRect = rectText ? rectText.split(',').map(Number) : undefined;
      if (parseRect && (parseRect.length !== 4 || !parseRect.every(Number.isInteger))) throw new Error('--parse-rect must be x,y,w,h whole pixels');
      const params: PaintedPortraitParams = {
        ...given,
        ...(opt('--source') ? { source: opt('--source') } : {}),
        ...(opt('--ink') ? { ink: opt('--ink') } : {}),
        ...(opt('--id') ? { id: opt('--id') } : {}),
        ...(parseRect ? { parseRect: parseRect as [number, number, number, number] } : {}),
      };
      const ops = paintedPortraitOps(params, loadProject(dir).manifest.layers);
      if (rest.includes('--print')) {
        console.log(JSON.stringify(ops, null, 2));
        break;
      }
      const pIdx = rest.indexOf('--preview');
      const report = await applyOps(dir, ops, {
        dryRun: rest.includes('--dry-run'),
        preview: pIdx >= 0 ? (rest.includes('--cone') ? 'cone' : true) : false,
        thumbs: Number(opt('--thumbs') ?? 4),
        maps: Number(opt('--maps') ?? 4),
      });
      if (report.preview && pIdx >= 0 && rest[pIdx + 1] && !rest[pIdx + 1].startsWith('--')) {
        const jpeg = report.preview.mimeType === 'image/jpeg';
        let out = resolve(rest[pIdx + 1]);
        if (jpeg && !/\.jpe?g$/i.test(out)) out = out.replace(/\.[^.]*$/, '') + '.jpg';
        if (!jpeg && !/\.png$/i.test(out)) out = out.replace(/\.[^.]*$/, '') + '.png';
        mkdirSync(dirname(out), { recursive: true });
        writeFileSync(out, Buffer.from(report.preview.data, 'base64'));
        console.error(`preview written: ${out}`);
      }
      printApplyReport(report);
      break;
    }
    case 'cut-subject': {
      const dir = resolve(rest[0] ?? usage());
      const p = loadProject(dir);
      const engineIdx = rest.indexOf('--engine');
      const engine = engineIdx >= 0 ? rest[engineIdx + 1] : undefined;
      if (engine === 'rembg') {
        // F3a: the alternative matte source — the installed rembg (Python)
        // generates the alpha; composited as [rembg alpha, original RGB] it
        // sidesteps the white-on-light matte failures (watch/urban/soft sole)
        const lIdx2 = rest.indexOf('--layer');
        const wanted = lIdx2 >= 0 ? rest[lIdx2 + 1] : undefined;
        const rIdx = rest.indexOf('--model');
        const rembgModel = rIdx >= 0 ? rest[rIdx + 1] : 'u2net';
        const layer = wanted
          ? p.manifest.layers.find((l) => l.id === wanted)
          : [...p.manifest.layers].reverse().find((l) => l.kind === 'image' && !l.isGroup && l.imageFile);
        if (!layer || layer.kind !== 'image' || !layer.imageFile) {
          throw new Error(wanted ? `layer "${wanted}" is not a pixel layer` : 'no pixel layer to matte');
        }
        // rembg silently downloads models on first use (GBs, over the user's
        // network). Only run models that are already on disk — the u2net
        // family's flat legacy layout is ~/.u2net/<model>.onnx; newer rembg
        // keeps per-model dirs under $REMBG_HOME/models/<model>/.
        const home = process.env.REMBG_HOME
          ? resolve(process.env.REMBG_HOME)
          : join(homedir(), '.rembg');
        const legacy = process.env.U2NET_HOME ? resolve(process.env.U2NET_HOME) : join(homedir(), '.u2net');
        const candidates = [
          join(legacy, `${rembgModel}.onnx`),
          join(home, 'models', rembgModel, `${rembgModel}.onnx`),
          join(home, 'models', rembgModel, 'model.onnx'),
        ];
        if (!candidates.some((c) => existsSync(c))) {
          throw new Error(
            `rembg model "${rembgModel}" is not on disk (looked in ${candidates.join(', ')}) — ` +
            `fetch it once yourself, e.g. python -c "from rembg import new_session; new_session('${rembgModel}')", then re-run`
          );
        }
        const { execFileSync } = await import('node:child_process');
        // unique per run — leftover temp from a killed run must not collide
        const tag = `${Date.now()}-${process.pid}`;
        const tmpIn = join(tmpdir(), `compo-rembg-in-${tag}.png`);
        writeFileSync(tmpIn, await maybeCrop(dir, layer, rest));
        const tmpOut = join(tmpdir(), `compo-rembg-out-${tag}.png`);
        const py = 'import sys, io\n' +
          'from rembg import new_session, remove\n' +
          'from PIL import Image\n' +
          `session = new_session("${rembgModel}")\n` +
          'raw = remove(open(sys.argv[1], "rb").read(), session=session)\n' +
          // masks are grayscale: the cutout's alpha plane IS the matte
          'Image.open(io.BytesIO(raw)).getchannel("A").save(sys.argv[2])\n';
        const pyFile = join(tmpdir(), 'compo-rembg-run.py');
        writeFileSync(pyFile, py);
        execFileSync('python', [pyFile, tmpIn, tmpOut], { stdio: 'inherit' });
        const tmpPost = join(tmpdir(), `compo-rembg-post-${tag}.png`);
        writeFileSync(tmpPost, await postProcessMatte(dir, layer, await pasteMatteBack(dir, layer, readFileSync(tmpOut), rest), rest));
        const ops: Op[] = [{ op: 'setMask', id: layer.id, source: tmpPost }];
        await applyOps(dir, ops);
        // fresh temp files can still be held by the AV scanner on Windows —
        // a plain rmSync EPERMs even though the work already landed
        const { rmSync } = await import('node:fs');
        rmSync(pyFile, { force: true });
        rmSync(tmpIn, { force: true, maxRetries: 10, retryDelay: 100 });
        rmSync(tmpOut, { force: true, maxRetries: 10, retryDelay: 100 });
        rmSync(tmpPost, { force: true, maxRetries: 10, retryDelay: 100 });
        console.log(JSON.stringify({ layer: layer.id, engine: 'rembg', model: rembgModel }));
        break;
      }
      if (!mlModelAvailable(modelsRoot())) {
        throw new Error(`no bundled model at ${modelsRoot()} — expected models/u2net.onnx or models/u2netp.onnx`);
      }
      const lIdx = rest.indexOf('--layer');
      const wanted = lIdx >= 0 ? rest[lIdx + 1] : undefined;
      const mIdx = rest.indexOf('--model');
      const modelId = mIdx >= 0 ? rest[mIdx + 1] : undefined;
      if (modelId && mlResolveModel(modelsRoot(), modelId) === null) {
        throw new Error(`unknown or missing model "${modelId}" — known ids: ${Object.keys(ML_MODELS).join(', ')} (file must exist at models/<id>.onnx)`);
      }
      const layer = wanted
        ? p.manifest.layers.find((l) => l.id === wanted)
        : [...p.manifest.layers].reverse().find((l) => l.kind === 'image' && !l.isGroup && l.imageFile);
      if (!layer || layer.kind !== 'image' || !layer.imageFile) {
        throw new Error(wanted ? `layer "${wanted}" is not a pixel layer` : 'no pixel layer to matte');
      }
      const res = await mlSubjectMatte(await maybeCrop(dir, layer, rest), modelsRoot(), modelId);
      if (!res) throw new Error('matte inference failed');
      const tmp = join(tmpdir(), `compo-ml-${layer.id}.png`);
      writeFileSync(tmp, await postProcessMatte(dir, layer, await pasteMatteBack(dir, layer, res.matte, rest), rest));
      const ops: Op[] = [{ op: 'setMask', id: layer.id, source: tmp }];
      await applyOps(dir, ops); // copies into images/<id>.mask.png, validates, saves
      const { rmSync } = await import('node:fs');
      rmSync(tmp, { force: true });
      const after = loadProject(dir);
      console.log(JSON.stringify({ layer: layer.id, mask: after.manifest.layers.find((l) => l.id === layer.id)?.mask?.file, model: res.model }));
      break;
    }
    case 'batch': {
      // One process, many steps: a JSON array of {new|apply|render} commands
      // against a single project — the sprite-pipeline fast path (no per-step
      // process spawn / tsx warmup).
      const file = rest[0] ?? usage();
      const script = JSON.parse(readFileSync(resolve(file), 'utf8')) as Array<{
        new?: { width: number; height: number };
        apply?: Op[];
        render?: string;
      }>;
      let dir: string = '';
      const outs: string[] = [];
      for (const step of script) {
        if (step.new) {
          dir = resolve(file, '..', `.compo-batch-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`);
          const manifest = { format: FORMAT_ID, version: FORMAT_VERSION, canvas: { width: step.new.width, height: step.new.height }, layers: [] };
          mkdirSync(resolve(dir, 'images'), { recursive: true });
          writeFileSync(resolve(dir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');
        } else if (step.apply) {
          if (!dir) throw new Error('batch: apply before new');
          await applyOps(dir, step.apply);
        } else if (step.render) {
          if (!dir) throw new Error('batch: render before new');
          const p = loadProject(dir);
          const bytes = await renderProjectPng(p, 8);
          const out = resolve(step.render);
          writeFileSync(out, bytes);
          outs.push(out);
        } else {
          throw new Error('batch step must be { new } | { apply } | { render }');
        }
      }
      if (dir) rmSync(dir, { recursive: true, force: true });
      console.log(JSON.stringify({ steps: script.length, rendered: outs.length, outs }, null, 1));
      break;
    }
    case 'watch': {
      const dir = rest[0] ?? usage();
      const pIdx = rest.indexOf('--port');
      const port = pIdx >= 0 ? Number(rest[pIdx + 1]) : 3987;
      // one watcher per project (the iteration list's 3.11): a second is
      // refused with the first one's address — said plainly, not as a stack
      activeWatch = await startWatch(dir, { port, force: rest.includes('--force') }).catch((e: unknown) => {
        const msg = e instanceof Error ? e.message : String(e);
        console.error(msg.startsWith('compo watch:') ? msg : `compo watch: ${msg}`);
        process.exit(2);
      });
      console.log(`compo watch — live view at http://127.0.0.1:${activeWatch.port} (Ctrl+C to stop)`);
      break;
    }
    case 'revisions': {
      // the owner's hand: corrections as revisions, and the review marks; --strokes prints the records, not only the summary
      const dir = rest.find((a) => !a.startsWith('-')) ?? usage();
      console.log(JSON.stringify(listReview(dir, { includeStrokes: rest.includes('--strokes') }), null, 2));
      break;
    }
    case 'prune': {
      // project hygiene (the iteration list's 3.10). A file the manifest does
      // not name may be an input another stage reads as a file — so the
      // listing is the command, and deleting is a second, explicit step
      const dir = rest.find((a) => !a.startsWith('-')) ?? usage();
      const files = unreferencedFiles(dir, loadProject(dir).manifest);
      if (rest.includes('--json')) {
        console.log(JSON.stringify({ dir, files, ...(rest.includes('--delete') ? { deleted: files.map((f) => f.rel) } : {}) }, null, 2));
      } else {
        const kb = (n: number): string => (n / 1024).toFixed(1).padStart(9) + ' KB';
        console.log(`compo prune ${dir}`);
        if (!files.length) console.log('  every file under images/ is named by the manifest');
        for (const f of files) console.log(`  ${kb(f.size)}  ${new Date(f.mtimeMs).toISOString().slice(0, 16).replace('T', ' ')}  ${f.rel}`);
        console.log(`  ${files.length} file${files.length === 1 ? '' : 's'}, ${(files.reduce((s, f) => s + f.size, 0) / 1048576).toFixed(2)} MB${rest.includes('--delete') ? ' — deleted' : ' not named by the manifest (nothing deleted: that is --delete)'}`);
      }
      if (rest.includes('--delete') && files.length) deleteUnreferenced(dir, files);
      break;
    }
    case 'recipe': {
      // what made a layer (the iteration list's 3.10), as the batch that re-runs it
      const dir = rest[0] ?? usage();
      const id = rest[1] ?? usage();
      const layer = loadProject(dir).manifest.layers.find((l) => l.id === id);
      if (!layer) { console.error(`compo recipe: no layer "${id}" in ${dir}`); process.exit(2); }
      if (!layer.recipe) { console.error(`compo recipe: layer "${id}" carries no recipe — made by hand, or by an operation that left no record`); process.exit(3); }
      console.log(JSON.stringify(recipeOf(layer), null, 2));
      break;
    }
    case 'snapshots': {
      const dir = rest[0] ?? usage();
      console.log(JSON.stringify(listSnapshots(dir), null, 2));
      break;
    }
    case 'asl': {
      const file = rest[0] ?? usage();
      const lib = parseAsl(new Uint8Array(readFileSync(resolve(file))));
      console.log(`${lib.styles.length} styles, ${lib.patterns.length} patterns${lib.note ? ` (${lib.note})` : ''}`);
      for (const [i, st] of lib.styles.entries()) {
        const kinds = Object.keys(st.effects).join('+') || '—';
        const shown = st.name.includes('=') ? st.name.split('=').pop() : st.name;
        console.log(`  [${i}] ${shown || st.id || '(unnamed)'}  (${kinds})`);
      }
      break;
    }
    case 'pack': {
      const dir = rest[0] ?? usage();
      const oIdx = rest.indexOf('-o');
      console.log(await packProject(dir, oIdx >= 0 ? rest[oIdx + 1] : undefined));
      break;
    }
    case 'unpack': {
      const archive = rest[0] ?? usage();
      const dir = rest[1] ?? usage();
      console.log(await unpackProject(archive, dir));
      break;
    }
    default:
      usage();
  }
} catch (e) {
  fail(e);
}
