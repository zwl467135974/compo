/**
 * compo MCP server — the same engine exposed as agent tool calls.
 * Run: npx tsx src/mcp.ts  (stdio transport)
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Worker } from 'node:worker_threads';
import { FORMAT_ID, FORMAT_VERSION } from './types.js';
import { setCancelCheck, CancelledError } from './cancel.js';
import { loadProject } from './loader.js';
import { renderProjectPng, renderProjectExr, renderProjectHdr } from './render.js';
import { probeProject } from './probe.js';
import { applyOps, previewMeta, type ApplyReport, type Op } from './ops.js';
import { listReview, overlayImage } from './review.js';
import { deleteUnreferenced, unreferencedFiles } from './hygiene-node.js';
import { recipeOf } from './recipe.js';
import { paintedPortraitOps, type PaintedPortraitParams } from './painted-portrait.js';
import { searchAssets, importAsset, type SearchOpts } from './assets.js';
import { packProject, unpackProject } from './pack.js';
import type { ImageReply } from './image-reply.js';
import { mlModelAvailable, mlSubjectMatte, mlResolveModel, layerPngBytes } from './ml-matte.js';
import { ML_MODELS } from './ml-matte-core.js';
import { ensureAgentDir, mcpGateError } from './mcp-settings.js';

const server = new McpServer({ name: 'compo', version: '0.1.0' });
{
  // Dynamically honor Settings › AI / MCP allow switch on every tool call.
  const rawTool = server.tool.bind(server) as (...args: unknown[]) => unknown;
  (server as unknown as { tool: (...args: unknown[]) => unknown }).tool = (...args: unknown[]) => {
    const name = typeof args[0] === 'string' ? args[0] : '';
    const last = args.length - 1;
    if (last >= 1 && typeof args[last] === 'function' && name !== 'compo_agent_folders' && name !== 'compo_status') {
      const fn = args[last] as (...a: unknown[]) => Promise<unknown>;
      args[last] = async (...a: unknown[]) => {
        const blocked = mcpGateError();
        if (blocked) return fail(blocked);
        return fn(...a);
      };
    }
    return rawTool(...args);
  };
}

type ImageContent = { type: 'image'; data: string; mimeType: string };
/** a tool reply: its text (what the ledger records) plus image content —
 *  the images are pixels read at reply time and are never replayed */
type Reply = string | { text: string; images?: ImageContent[] };
const text = (t: string, images: ImageContent[] = []) => ({ content: [{ type: 'text' as const, text: t }, ...images] });
/** a FAILED reply is a tool error (isError), not a success-shaped string */
const fail = (t: string) => ({ content: [{ type: 'text' as const, text: t }], isError: true as const });

/** Timeout-idempotency ledger (the control-protocol lesson): a mutating call
 *  that outlives the CLIENT's read timeout may still have run — the agent
 *  cannot tell "never executed" from "executed, reply lost". Re-sending with
 *  the same opId replays the recorded outcome instead of executing again, so
 *  a completed edit is never applied twice; compo_status answers "did it
 *  run?" before re-sending. Read-only tools take no opId: they apply nothing,
 *  so retrying them is always safe. Never auto-resend an edit. */
interface OpRecord { tool: string; state: 'done' | 'failed'; at: number; summary: string; images: boolean }
const opLedger = new Map<string, OpRecord>();
const LEDGER_MAX = 256;
const recordOp = (opId: string, tool: string, state: 'done' | 'failed', summary: string, images: boolean): void => {
  if (opLedger.size >= LEDGER_MAX) opLedger.delete(opLedger.keys().next().value as string);
  opLedger.set(opId, { tool, state, at: Date.now(), summary, images });
};
const withLedger = async (tool: string, opId: string | undefined, signal: AbortSignal | undefined, run: () => Promise<Reply>): Promise<ReturnType<typeof text>> => {
  if (opId !== undefined) {
    const prior = opLedger.get(opId);
    if (prior) {
      const note = prior.images ? '\n(the images of the first outcome are not replayed — compo_render reads the pixels again)' : '';
      return text(`REPLAYED (not re-executed) opId=${opId} — ${prior.tool} ${prior.state} at ${new Date(prior.at).toISOString()}\n--- first outcome ---\n${prior.summary}${note}`);
    }
  }
  // the SDK aborts this signal on notifications/cancelled — the long walks
  // stop at the next scanline check (≤44 ms budget); applyOps stays atomic,
  // so a cancelled mutating call has applied nothing
  setCancelCheck(signal ? () => signal.aborted : null);
  let summary: string;
  let images: ImageContent[] = [];
  let state: 'done' | 'failed' = 'done';
  try {
    const reply = await run();
    if (typeof reply === 'string') {
      summary = reply;
    } else {
      summary = reply.text;
      images = reply.images ?? [];
    }
    if (summary.startsWith('FAILED')) state = 'failed';
  } catch (e) {
    summary = e instanceof Error && e.name === 'CancelledError'
      ? 'FAILED: cancelled by the caller (nothing applied)'
      : `FAILED: ${e instanceof Error ? e.message : String(e)}`;
    state = 'failed';
  } finally {
    setCancelCheck(null);
  }
  if (opId !== undefined) recordOp(opId, tool, state, summary, images.length > 0);
  return summary.startsWith('FAILED') ? fail(summary) : text(summary, images);
};
const OP_ID = z.string().optional().describe('timeout idempotency: re-sending a mutating call with the same opId replays the recorded outcome instead of executing again (query compo_status when unsure whether a timed-out call ran)');

server.tool(
  'compo_new',
  'Create an empty compo image project (folder with manifest.json + images/)',
  { projectDir: z.string(), width: z.number().int().min(1).max(30000).default(512), height: z.number().int().min(1).max(30000).default(512), opId: OP_ID },
  async ({ projectDir, width, height, opId }, extra) => withLedger('compo_new', opId, extra?.signal, async () => {
    mkdirSync(resolve(projectDir, 'images'), { recursive: true });
    writeFileSync(resolve(projectDir, 'manifest.json'), JSON.stringify({
      format: FORMAT_ID, version: FORMAT_VERSION, canvas: { width, height }, layers: [],
    }, null, 2) + '\n', 'utf8');
    return `created ${resolve(projectDir)} (${width}×${height})`;
  }),
);

server.tool(
  'compo_manifest',
  'Read a project manifest: canvas size and the bottom-to-top layer stack with ids/kinds/settings',
  { projectDir: z.string() },
  async ({ projectDir }) => {
    const p = loadProject(projectDir);
    return text(JSON.stringify(p.manifest, null, 2));
  },
);

server.tool(
  'compo_revisions',
  'The owner\'s hand, to READ before any rule: the correction revisions the owner submitted (every stroke a record — `kind` says which engine painted it and what replays it — summed up in `hand`, with a note and the review marks sent with them) and every review mark — a region and a sentence — open ones first. Each UNREAD revision\'s overlay (its strokes drawn on the photo) comes back as an image. While a revision is unread, compo_apply refuses a rule that would rewrite a protected layer, force or not: look, then pass read: [ids] with that batch. Marks are questions and remarks for you too — answer one with resolveMark (a note on what was done); only a mark you wrote may be removed.',
  { projectDir: z.string(), includeStrokes: z.boolean().optional().describe('also return every stroke record of each revision (the summary in `hand` always comes)') },
  async ({ projectDir, includeStrokes }) => {
    const listing = listReview(projectDir, { includeStrokes });
    const images: ImageContent[] = [];
    const listed: string[] = [];
    for (const r of listing.revisions) {
      if (!r.unread) continue;
      try {
        const img = await overlayImage(projectDir, r.id);
        images.push({ type: 'image', data: img.data, mimeType: img.mimeType });
        listed.push(`overlay of revision ${r.id} (${r.name})`);
      } catch (e) {
        r.overlayError = e instanceof Error ? e.message : String(e);
      }
    }
    const body = JSON.stringify({ ...listing, ...(listed.length ? { images: listed } : {}) }, null, 2);
    return text(body, images);
  },
);

server.tool(
  'compo_prune',
  'Project hygiene: the image files under images/ that no manifest field names — largest first, with size and date. The listing is the answer: a file the manifest does not name may be an input another stage reads as a file (the portrait\'s folder held nine leftovers and three such inputs). delete: true removes what is listed — that step cannot be undone, so look first. Only files inside images/ are ever touched. Run it when no batch is in flight: a batch writes its files before its manifest lands.',
  {
    projectDir: z.string(),
    delete: z.boolean().optional().describe('delete the listed files (default: list only) — a mutating call: pass opId'),
    opId: z.string().optional().describe('with delete: true — a delete that outlives the client timeout is replayed by this id, never run twice'),
  },
  // `delete` is a reserved word: the argument keeps its name, the binding does not
  async ({ projectDir, delete: doDelete, opId }, extra) => {
    if (!doDelete) {
      const listed = unreferencedFiles(projectDir, loadProject(projectDir).manifest);
      return text(pruneBody(projectDir, listed, false));
    }
    return withLedger('compo_prune', opId, extra?.signal, async () => {
      const listed = unreferencedFiles(projectDir, loadProject(projectDir).manifest);
      deleteUnreferenced(projectDir, listed);
      return pruneBody(projectDir, listed, true);
    });
  },
);

const pruneBody = (dir: string, files: ReturnType<typeof unreferencedFiles>, deleted: boolean): string =>
  JSON.stringify({
    dir, deleted: deleted ? files.length : 0,
    total: `${(files.reduce((s, f) => s + f.size, 0) / 1048576).toFixed(2)} MB`,
    files,
    note: deleted ? undefined : 'nothing deleted — a file the manifest does not name may be an input another stage reads; delete: true removes what is listed',
  }, null, 2);

server.tool(
  'compo_painted_portrait',
  "Photo → painted portrait: the portrait line as ONE op batch — the face parse (when the photo carries none, or when parseRect is given), the painting regions (portraitTone), each region's fine painting as flat grey value layers with multiply / screen colour glazes (portraitGlaze: the photo's own luminance and colour, features included, low-passed — the result is nearly the photo), three stroke layers over it in the photo's own tones (fieldStrokes), and — only where a region is left for them — the measured features with the jewellery (portraitFeatures) and the line art (portraitInk) — and over the glazed skin the eyes' detail (portraitDetail: the lid's line and its lashes, the fold, the lower lid, the iris with its ring, fibres, pupil and reflections, the corners — strokes designed on what the photo measures, and plainer than the photo, which has no more to give at this scale). Every layer carries its recipe. What is specific to ONE photo is yours to give: parseRect (a box round the subject — the model sees one 512² picture, a subject that fills it parses cleaner); jewellery, hueTint and the inkRules boxes, for what lies on a region the glaze does not paint. glaze: false is the line of 11-27 (flat tone bands, features rebuilt from measured shapes, line art on the paint); glaze.regions names a part of it, e.g. ['skin']. The photo's pixels are measured, never copied: every output pixel is a flat layer's colour under masks, or a stroke. The line art (ink) is hidden under the painting and read, never written; with every region glazed there is no line to reconcile, and none is laid. dryRun + preview is 'look before committing'; the owner reviews the result in the editor layer by layer, and corrects it there.",
  {
    projectDir: z.string(),
    source: z.string().describe('the photo layer (an image layer at document size)'),
    parseRect: z.tuple([z.number().int(), z.number().int(), z.number().int(), z.number().int()]).optional().describe('parse only this box of the photo [x0, y0, w, h] — the parse runs when this is given'),
    ink: z.string().optional().describe("the line art (the owner's drawing, a generator's): hidden under the painting, and reconciled with the paint where a region is left for it"),
    keepInkVisible: z.boolean().optional(),
    id: z.string().optional().describe('the layers take the ids <id>-cloth, <id>-hair, <id>-skin, each with its glaze <id>-<region>-glaze and its strokes (default "painted")'),
    above: z.string().nullable().optional(),
    stages: z.object({ strokes: z.boolean().optional(), features: z.boolean().optional(), ink: z.boolean().optional(), detail: z.boolean().optional() }).optional().describe('which stages run (default: all; the eyes\' detail only over the glazed skin)'),
    detail: z.union([z.literal(false), z.record(z.any())]).optional().describe('the eyes\' detail (portraitDetail): false for none; { strength, crease, band, liner, lashes, corner, lower, sclera, iris, pupil, eyes } — portraitDetail\'s own knobs, at its defaults when not given. Every length is a fraction of the iris\'s radius, every opacity is scaled by strength'),
    glaze: z.union([z.literal(false), z.record(z.any())]).optional().describe('the fine painting of a region (portraitGlaze): false for the line of 11-27; { regions: ["skin"], sigma, range, edge, step, levels, glazes: false } — default every region, at the kernel\'s own knobs'),
    seed: z.number().int().min(0).max(2147483647).optional().describe('the one seed of the stroke layers (default 7)'),
    jewellery: z.record(z.any()).optional().describe('what no measurement finds, on a region the glaze does not paint: { stones: [{ x, y, r }], dangles: [[[x0, y0], [x1, y1]]], chain: { left: [[x, y] ...], right: [[x, y] ...], pendant: [x, y] } }'),
    hueTint: z.tuple([z.number().int(), z.number().int(), z.number().int(), z.number().int()]).optional().describe('a garment of its own hue under the neckline: the box [x0, y0, w, h] to look in'),
    inkRules: z.record(z.any()).optional().describe('{ keep: [[x0, y0, x1, y1] ...], remove: [[...] ...], jaw: { box: [x0, y0, x1, y1], x } }'),
    regions: z.record(z.any()).optional().describe("the region measurement's knobs (portraitTone's regions)"),
    dryRun: z.boolean().optional().describe('apply the batch to a scratch copy and report the result without saving anything'),
    preview: z.union([z.boolean(), z.literal('cone')]).optional().describe('also return the composite of the result as an image'),
    opId: OP_ID,
  },
  async ({ projectDir, dryRun, preview, opId, ...asked }, extra) => withLedger('compo_painted_portrait', opId, extra?.signal, async () => {
    const project = loadProject(projectDir);
    const ops = paintedPortraitOps(asked as PaintedPortraitParams, project.manifest.layers);
    const report = await applyOps(projectDir, ops, { dryRun, preview });
    const reply = applyReply(report);
    // the batch first, one line an op: what this reply is the receipt of
    const lines = ops.map((o) => {
      if (o.op === 'updateLayer') return `  updateLayer ${o.id} ${JSON.stringify(o.patch)}`;
      if (o.op === 'faceParse') return `  faceParse ${o.id}${o.rect ? ` box ${o.rect.join(',')}` : ''}`;
      return 'id' in o ? `  ${o.op} → ${String(o.id)}` : `  ${o.op}`;
    });
    const head = [`painted-portrait ${projectDir}: ${ops.length} ops${dryRun ? ' (dry run — nothing saved)' : ''}`, ...lines].join('\n');
    return typeof reply === 'string' ? `${head}\n${reply}` : { text: `${head}\n${reply.text}`, images: reply.images };
  }),
);

server.tool(
  'compo_recipe',
  'What made a layer — its recipe (the op, its parameters as they were resolved, the seed, who ran it and when) and `rerun`, the op batch that makes it again. A layer with no recipe was made by hand, or by an operation that left no record. Re-running is exact for an op that reads other layers or files (toneBands, fieldStrokes, replaceImage, applyImage, paintProcedural); for an op that transforms a layer\'s own pixels (warp, cleanMatte, a lens profile) the recipe names the transform and its parameters, and the input is the project\'s earlier state — give the op a new id, or a copy of the layer, unless you mean to transform the transformed layer.',
  { projectDir: z.string(), layerId: z.string() },
  async ({ projectDir, layerId }) => {
    const layer = loadProject(projectDir).manifest.layers.find((l) => l.id === layerId);
    if (!layer) return fail(`no layer "${layerId}" in ${projectDir}`);
    if (!layer.recipe) return text(JSON.stringify({ id: layerId, name: layer.name, recipe: null, note: 'made by hand, or by an operation that left no record' }, null, 2));
    return text(JSON.stringify(recipeOf(layer), null, 2));
  },
);

/** The apply report as tool content: the numbers as text, the pixels as
 *  image content (`images` in the text lists them in order). Base64 never
 *  enters the text — an agent would only pay to read it. */
function applyReply(report: ApplyReport): Reply {
  const images: ImageContent[] = [];
  const listed: string[] = [];
  if (report.preview) {
    images.push({ type: 'image', data: report.preview.data, mimeType: report.preview.mimeType });
    listed.push('preview');
  }
  const receipts = report.receipts?.map(({ thumb, ...r }) => {
    if (thumb) {
      images.push({ type: 'image', data: thumb, mimeType: 'image/png' });
      listed.push(r.id);
      return { ...r, thumb: true };
    }
    return r;
  });
  const { preview, ...rest } = report;
  const body = JSON.stringify({
    ...rest,
    ...(preview ? { preview: previewMeta(preview) } : {}),
    ...(listed.length ? { images: listed } : {}),
    receipts,
  }, null, 2);
  return { text: body, images };
}

server.tool(
  'compo_apply',
  'Apply a batch of ops to a project atomically (addLayer/updateLayer/removeLayer/reorderLayer/setMask/clearMask/importImage/replaceImage and the rest of the op surface). Engine re-validates before saving; on failure nothing is written. The reply is a receipt: per layer the batch touched — its bounds, coverage and mean colour, the reveal share of its mask with an ASCII map of it, and a thumbnail for every layer whose pixels or mask were written. dryRun applies the batch to a scratch copy and saves nothing; preview also returns the composite of the result as an image — dryRun + preview is "look before committing". A patch value of null clears its optional field (updateLayer { clipTo: null } releases a clip). THE GUARD: a locked layer refuses any op that changes its pixels, mask, placement or existence, and a layer that is — or may be — the owner\'s (madeBy "owner", painted on by them, or carrying no record of who made it — every layer of a document that predates the record) refuses a whole rewrite — removal, replaced pixels, a swapped mask, a pass over all of it. The error names the layer, why it is protected and the ways out; force: true on that one op is the batch saying the rewrite is meant. Add it when it is meant, not to make the error go away: painting onto the layer is never refused. CORRECTIONS: the reply carries review — the owner\'s revisions still unread and the open marks. While a revision is unread, a rule that would rewrite a protected layer is refused, force or not: read it (compo_revisions shows its overlay), then pass read: [ids] with the batch.',
  {
    projectDir: z.string(),
    ops: z.array(z.record(z.any())),
    dryRun: z.boolean().optional().describe('apply to a scratch copy and report the result without saving anything'),
    preview: z.union([z.boolean(), z.literal('cone')]).optional().describe('also return the composite of the result as an image (at most 1024 px a side). true: the whole document. "cone": only the layers the batch touched and what their look depends on (their groups, clip bases, live-mask sources, and what is clipped to or masked by them) — the reply names them under preview.layers'),
    thumbs: z.number().int().min(0).max(16).optional().describe('thumbnails for layers whose pixels or mask were written (default 4; 0 = none)'),
    read: z.array(z.union([z.string(), z.object({ id: z.string(), note: z.string().optional() })])).optional().describe('revisions this batch has read (compo_revisions shows their overlay) — recorded on each; a rule over a protected layer needs the owner\'s corrections read first'),
    opId: OP_ID,
  },
  async ({ projectDir, ops, dryRun, preview, thumbs, read, opId }, extra) => withLedger('compo_apply', opId, extra?.signal, async () => {
    const report = await applyOps(projectDir, ops as Op[], { dryRun, preview, thumbs, read });
    return applyReply(report);
  }),
);

server.tool(
  'compo_asset_search',
  'Search the free web asset library (Genesis track, docs/genesis): Openverse + Wikimedia Commons, CC0/public-domain by default (ND/NC never — compositing is a derivative work). Returns direct file URLs with normalized license tags for compo_asset_import. Query craft matters: prefer "isolated white background" / "transparent png" phrasing for compositing-ready assets.',
  {
    query: z.string().min(1),
    license: z.enum(['cc0', 'pdm', 'by', 'any']).default('cc0'),
    source: z.enum(['openverse', 'wikimedia', 'all']).default('all'),
    minW: z.number().int().min(1).optional(),
    minH: z.number().int().min(1).optional(),
    count: z.number().int().min(1).max(24).default(8),
  },
  async ({ query, license, source, minW, minH, count }) => {
    const hits = await searchAssets({ query, license, source, minW, minH, count } as SearchOpts);
    return text(JSON.stringify(hits, null, 1));
  },
);

server.tool(
  'compo_asset_import',
  'Import a web asset (the direct file URL compo_asset_search returned) into a project as an image layer: downloads into the local cache library (~/.compo/assets, reuse is offline+free), normalizes to images/<id>.png, applies the atomic addLayer op, and records title/creator/license/source page in the project credits.json. Red lines: no watermark/paywall bypass, no redistribution of raw assets — the license travels with the asset. Follow with compo_cut_subject to matte the subject out.',
  {
    projectDir: z.string(),
    url: z.string().url(),
    title: z.string().optional(),
    creator: z.string().optional(),
    license: z.string().optional(),
    sourcePage: z.string().optional(),
    layerName: z.string().optional(),
    maxSide: z.number().int().min(64).max(20000).optional(),
    opId: OP_ID,
  },
  async ({ projectDir, url, title, creator, license, sourcePage, layerName, maxSide, opId }, extra) =>
    withLedger('compo_asset_import', opId, extra?.signal, async () => {
      const r = await importAsset({ projectDir, url, title, creator, license, sourcePage, layerName, maxSide });
      return JSON.stringify(r, null, 1);
    }),
);

server.tool(
  'compo_cut_subject',
  'ML subject matte (bundled u2net full by default, u2netp fallback, CPU): computes a model segmentation of the layer, refines it onto image edges with the guided filter, and installs it as the layer mask through the atomic setMask op. Defaults to the topmost pixel layer. model: explicit id override — u2net, u2netp, or birefnet_lite (GPU-class, opt-in: needs models/birefnet_lite.onnx dropped in; ~30 s+ on CPU). The mask replaces the layer\'s mask whole, so a locked layer is refused, and a layer that is — or may be — the owner\'s (made by them, painted on by them, or with no record of who made it — every layer of a document that predates the record) needs force: true. Combine with compo_probe to verify coverage.',
  {
    projectDir: z.string(), layerId: z.string().optional(), model: z.string().optional(),
    force: z.boolean().optional().describe('pass true when replacing this layer\'s mask is meant although the layer is (or may be) the owner\'s work'),
    opId: OP_ID,
  },
  async ({ projectDir, layerId, model, force, opId }, extra) => withLedger('compo_cut_subject', opId, extra?.signal, async () => {
    const dir = resolve(projectDir);
    const models = process.env.COMPO_MODELS ?? resolve('models');
    if (model && mlResolveModel(models, model) === null) {
      return `FAILED: unknown or missing model "${model}" — known ids: ${Object.keys(ML_MODELS).join(', ')} (file must exist at models/<id>.onnx)`;
    }
    if (!mlModelAvailable(models)) return `FAILED: no bundled model at ${models} — expected models/u2net.onnx or models/u2netp.onnx`;
    const p = loadProject(dir);
    const layer = layerId
      ? p.manifest.layers.find((l) => l.id === layerId)
      : [...p.manifest.layers].reverse().find((l) => l.kind === 'image' && !l.isGroup && l.imageFile);
    if (!layer || layer.kind !== 'image' || !layer.imageFile) {
      return `FAILED: ${layerId ? `layer "${layerId}" is not a pixel layer` : 'no pixel layer to matte'}`;
    }
    const res = await mlSubjectMatte(layerPngBytes(dir, layer.imageFile), models, model);
    if (!res) return 'FAILED: matte inference failed';
    const tmp = join(tmpdir(), `compo-ml-${layer.id}.png`);
    writeFileSync(tmp, res.matte);
    await applyOps(dir, [{ op: 'setMask', id: layer.id, source: tmp, ...(force ? { force: true } : {}) } as Op]);
    rmSync(tmp, { force: true });
    const after = loadProject(dir);
    return JSON.stringify({ layer: layer.id, mask: after.manifest.layers.find((l) => l.id === layer.id)?.mask?.file, model: res.model });
  }),
);

server.tool(
  'compo_render',
  'Composite the project and write a flattened image. Depth: 8 (default, dithered PNG) or 16 (PNG-16); format "exr" writes linear half-float EXR, "hdr" Radiance .hdr — both keep HDR values; "cmyk" writes a flattened CMYK TIFF through an ICC output profile (cmykProfile: name from compo cmyk list, default the first installed). A VIEW — rect, scale, layers, channel — is how you look before judging: a document-space crop at pixel zoom, one layer alone (solo: a named group brings its children, a clip base outside the set is not applied), or a layer\'s mask / transparency as grey (white = revealed). A view answers with the image itself (image content, at most 1024 px a side; PNG, pixels exact) and writes a full-resolution file when `out` is given. image: true returns any render as an image. Runs in a worker thread: cancelling the request (notifications/cancelled) stops the kernels within the ≤44 ms budget, and other tool calls stay responsive while it renders.',
  {
    projectDir: z.string(),
    out: z.string().optional(),
    depth: z.union([z.literal(8), z.literal(16)]).default(8),
    format: z.union([z.literal('png'), z.literal('exr'), z.literal('hdr'), z.literal('cmyk'), z.literal('cmyk-jpeg'), z.literal('pdf'), z.literal('pdf-cmyk')]).default('png'),
    quality: z.number().min(1).max(100).default(90),
    cmykProfile: z.string().optional(),
    rect: z.tuple([z.number(), z.number(), z.number(), z.number()]).optional().describe('a view: document-space crop [x, y, w, h] to render (default the whole canvas)'),
    scale: z.number().gt(0).max(16).optional().describe('a view: output px per document px (default 1) — 1 and above keep pixels crisp, below 1 averages down'),
    layers: z.array(z.string()).min(1).optional().describe('a view: render only these layers, bottom to top (solo semantics)'),
    channel: z.enum(['composite', 'mask', 'alpha']).optional().describe('a view with exactly one entry in `layers`: "mask" shows its mask as grey (white = revealed), "alpha" its own transparency as grey'),
    backdrop: z.enum(['none', 'checker', 'white', 'black', 'grey']).optional().describe('a view: what shows through transparent pixels — "checker" (default: the view is composited over a checkerboard, so what you see is what the composite contributes), "none" (raw straight-alpha pixels), or a flat white / black / grey'),
    image: z.boolean().optional().describe('return the rendered image as image content, at most 1024 px a side (default: true for a view, false otherwise; a view answers in PNG, its opaque pixels exact)'),
    opId: OP_ID,
  },
  async ({ projectDir, out, depth, format, quality, cmykProfile, rect, scale, layers, channel, backdrop, image, opId }, extra) => withLedger('compo_render', opId, extra?.signal, async () => {
    const view = rect || scale !== undefined || layers || (channel && channel !== 'composite')
      ? {
        ...(rect ? { rect: { x: rect[0], y: rect[1], w: rect[2], h: rect[3] } } : {}),
        ...(scale !== undefined ? { scale } : {}),
        ...(layers ? { layers } : {}),
        ...(channel ? { channel } : {}),
        ...(backdrop ? { backdrop } : {}),
      }
      : undefined;
    // the worker keeps this process's event loop free (cancelled requests
    // are observed, other calls stay live) and its SAB flag reaches the
    // kernels' throwIfCancelled checks through Atomics — sub-millisecond
    const flag = new Int32Array(new SharedArrayBuffer(4));
    const worker = new Worker(new URL('./render-worker-entry.mjs', import.meta.url), { workerData: { sab: flag.buffer } });
    const onAbort = (): void => { Atomics.store(flag, 0, 1); };
    extra?.signal?.addEventListener('abort', onAbort);
    try {
      const msg = await new Promise<{ summary?: string; cancelled?: boolean; image?: ImageReply }>((res) => {
        worker.on('message', res);
        worker.on('error', (e) => res({ summary: `FAILED: ${e.message}` }));
        worker.postMessage({ args: { projectDir, out, depth, format, quality, cmykProfile, view, image: view ? image !== false : image === true } });
      });
      if (msg.cancelled) throw new CancelledError();
      const summary = msg.summary ?? 'FAILED: render worker exited without a reply';
      if (msg.image && !summary.startsWith('FAILED')) {
        return { text: `${summary}\n(image: ${msg.image.mimeType}, ${msg.image.width}×${msg.image.height}px)`, images: [{ type: 'image', data: msg.image.data, mimeType: msg.image.mimeType }] };
      }
      return summary;
    } finally {
      extra?.signal?.removeEventListener('abort', onAbort);
      await worker.terminate();
    }
  }),
);

server.tool(
  'compo_export_psd',
  'Write the project as a Photoshop PSD: image layers become flattened pixel layers (transform, mask, clip chain and effects baked into the pixels, cropped to their ink bounds) keeping their name/opacity/blend mode, groups stay real groups, and the merged composite is our own render. Adjustment layers are not live in the PSD yet — they still affect the composite and are listed as baked.',
  { projectDir: z.string(), out: z.string().optional(), opId: OP_ID },
  async ({ projectDir, out, opId }, extra) => withLedger('compo_export_psd', opId, extra?.signal, async () => {
    const p = loadProject(projectDir);
    const name = p.root.split(/[\\/]/).pop() ?? 'export';
    const target = out ? resolve(out) : resolve(p.root, '..', `${name}.psd`);
    const { exportPsd } = await import('./psd-write.js');
    const { preloadAssetsDeep } = await import('./render.js');
    const { createCanvas } = await import('@napi-rs/canvas');
    const { assets } = await preloadAssetsDeep(p);
    const { bytes, report } = exportPsd(p.manifest, assets, { createCanvas } as never);
    writeFileSync(target, bytes);
    return JSON.stringify({ path: target, bytes: bytes.byteLength, ...report }, null, 2);
  }),
);

server.tool(
  'compo_status',
  'Recent MUTATING operations (the timeout-idempotency ledger): after a client-side timeout on a mutating call, check here before re-sending — a recorded opId already ran, and re-sending with the same opId replays the recorded outcome instead of executing again. With opId: that one entry; without: the most recent entries, newest first. Read-only tools never appear here (retrying them is always safe).',
  { opId: z.string().optional() },
  async ({ opId }) => {
    const row = ([id, r]: [string, OpRecord]) => ({ opId: id, tool: r.tool, state: r.state, at: new Date(r.at).toISOString(), summary: r.summary.slice(0, 160) });
    if (opId !== undefined) {
      const r = opLedger.get(opId);
      return text(JSON.stringify(r ? { found: true, ...row([opId, r]) } : { found: false, opId }, null, 2));
    }
    return text(JSON.stringify({ count: opLedger.size, ops: [...opLedger.entries()].reverse().map(row) }, null, 2));
  },
);

server.tool(
  'compo_pack',
  'Pack a project folder into one zstd artifact (.compozst) for transfer/storage — the folder stays the project format; unpack restores it exactly.',
  { projectDir: z.string(), out: z.string().optional(), opId: OP_ID },
  async ({ projectDir, out, opId }, extra) => withLedger('compo_pack', opId, extra?.signal, async () => {
    setCancelCheck(extra?.signal ? () => extra.signal!.aborted : null);
    try {
      return await packProject(projectDir, out);
    } finally {
      setCancelCheck(null);
    }
  }),
);

server.tool(
  'compo_unpack',
  'Unpack a .compozst artifact into a project folder (created; path-jailed).',
  { archive: z.string(), projectDir: z.string(), opId: OP_ID },
  async ({ archive, projectDir, opId }, extra) => withLedger('compo_unpack', opId, extra?.signal, async () => {
    setCancelCheck(extra?.signal ? () => extra.signal!.aborted : null);
    try {
      return await unpackProject(archive, projectDir);
    } finally {
      setCancelCheck(null);
    }
  }),
);

server.tool(
  'compo_stroke',
  '握笔驱动 (T22): paint ONE stylus stroke through the paint engine v2 — points carry the stylus channels (pressure/tiltX/tiltY/rotation/wheel/timeMs), so an agent draws with pressure just like a human. Runs atomically through compo_apply’s op pipeline (opId replay semantics). record: true appends the stroke to the layer’s strokes (strokes-as-data — replayable bit-identically). Same deterministic engine the human brush runs.',
  {
    projectDir: z.string(),
    layer: z.string(),
    points: z.array(z.object({
      x: z.number(),
      y: z.number(),
      pressure: z.number().min(0).max(1).default(1),
      tiltX: z.number().min(-90).max(90).optional(),
      tiltY: z.number().min(-90).max(90).optional(),
      rotation: z.number().min(0).max(360).optional(),
      wheel: z.number().min(0).max(1).optional(),
      timeMs: z.number().optional(),
    })).min(1),
    brush: z.record(z.any()).default({ size: 30, hardness: 0.65, spacing: 0.05 }),
    color: z.array(z.number()).length(3).default([0, 0, 0]),
    seed: z.number().optional(),
    record: z.boolean().default(true),
    opId: OP_ID,
  },
  async ({ projectDir, layer, points, brush, color, seed, record, opId }, extra) =>
    withLedger('compo_stroke', opId, extra?.signal, async () => {
      const op: Record<string, unknown> = {
        op: 'strokePath', id: layer, brush: { ...brush, color: [color[0] / 255, color[1] / 255, color[2] / 255, 1] },
        points, ...(seed !== undefined ? { seed } : {}), record,
      };
      const report = await applyOps(projectDir, [op as never]);
      return JSON.stringify(report, null, 2);
    }),
);

server.tool(
  'compo_face_paint',
  '面部绘画 (P4.3, the Genesis face line): the FULL face-paint loop in one atomic batch — faceFit (dense read of the photo: matte, field, palette, light fit, geometry, the measured silhouette tables — stored as layer.faceFit), faceRender (our own pipeline renders the fitted face onto the paint layer), optional faceDetail (local high-resolution repaint of the named regions), planStrokes (the stroke planner appends the detail strokes: hair strands or locks, brow hairs, lash clusters, iris accents, lip gloss — materialized through the native v2 engine), optional softenBoundary (blur records walking the MEASURED silhouette edges — the crisp paint edge gains the reference\'s soft-focus read, persisted as conv records). Photo pixels never enter the output — only fitted parameters do; the painting is generated by our pipeline.',
  {
    projectDir: z.string(),
    photoLayer: z.string().describe('the image layer holding the photo (fitted in place)'),
    paintLayer: z.string().describe('the image layer the fitted face renders into (created when missing)'),
    strokeLayer: z.string().optional().describe('the paint layer the detail strokes land on (default: paintLayer + "-strokes", created when missing)'),
    seed: z.number().default(20261117),
    hairStrands: z.number().default(64),
    hairLocks: z.number().optional().describe('plan the hair as LOCKS (one tone per lock, 2-4 strands each, some forking) instead of plain strands — e.g. 26'),
    flyaways: z.number().default(10),
    glints: z.number().default(22).describe('anisotropic hair-glint streaks: elongated lit strokes along the flow direction in the field lit band (Kajiya-Kay tangent alignment, as stroke data)'),
    detail: z.boolean().default(false).describe('after faceRender, re-render the named regions at detailScale× and box-average them back onto the base (local high-resolution repaint)'),
    detailRegions: z.array(z.enum(['eyeL', 'eyeR', 'earL', 'earR', 'mouth', 'nose'])).optional().describe('regions for detail (default: all six)'),
    detailScale: z.number().default(3),
    soften: z.boolean().default(false).describe('after planStrokes, soften the silhouette boundary: planBoundarySoften (blur records walking the MEASURED outline/curtain edges from the fit) + convStrokes — the crisp paint edge gains the reference\'s soft-focus read (format v16)'),
    parse: z.boolean().default(false).describe('also run faceParse on the photo layer: the 19-class face-parsing label map (skin / per-side ears / brows / eyes / nose / lips / hair / neck / cloth) stored as layer.faceParse RLE — the semantic regions for the measured upgrades. Needs models/face-parse-r18.onnx (50 MB, CPU ~120 ms; fetch one-liner in the error when absent)'),
    outlineInto: z.string().optional().describe("the master workflow's L1: also render the LINE ART layer (the measured geometry as ink lines on the photo's paper tone) into this layer — composite it over the photo at ~0.55 opacity for the geometry gate A/B; lines hugging the photo's edges = the green light for colour"),
    opId: OP_ID,
  },
  async ({ projectDir, photoLayer, paintLayer, strokeLayer, seed, hairStrands, hairLocks, flyaways, glints, detail, detailRegions, detailScale, soften, parse, outlineInto, opId }, extra) =>
    withLedger('compo_face_paint', opId, extra?.signal, async () => {
      const strokes = strokeLayer ?? `${paintLayer}-strokes`;
      const ops = [
        { op: 'faceFit', id: photoLayer },
        { op: 'faceRender', id: photoLayer, into: paintLayer },
        ...(detail ? [{ op: 'faceDetail', id: photoLayer, into: paintLayer, ...(detailRegions ? { regions: detailRegions } : {}), scale: detailScale }] : []),
        { op: 'addLayer', layer: { id: strokes, kind: 'image', name: 'face strokes' } },
        { op: 'planStrokes', id: photoLayer, into: strokes, seed, hairStrands, flyaways, glints, ...(hairLocks ? { hairLocks } : {}) },
        ...(soften ? [{ op: 'softenBoundary', id: paintLayer, from: photoLayer }] : []),
        ...(parse ? [{ op: 'faceParse', id: photoLayer }] : []),
      ];
      const report = await applyOps(projectDir, ops as never);
      return JSON.stringify(report, null, 2);
    }),
);

const RECT = z.tuple([z.number(), z.number(), z.number(), z.number()]);
const MASK = z.object({ layer: z.string(), channel: z.enum(['mask', 'alpha']).optional() });
const CHANNEL = z.enum(['luma', 'r', 'g', 'b', 'a']);
const SOURCE = {
  rect: RECT.optional().describe('document-space rect [x, y, w, h] (default the whole canvas)'),
  layer: z.string().optional().describe('this layer alone instead of the composite — hidden layers are fine'),
  mask: MASK.optional().describe('count only pixels under this plane: a layer\'s mask (default) or its alpha'),
};

server.tool(
  'compo_probe',
  'Objective verification without a vision model: exact RGBA at points, and region stats (mean/min/max/coverage) for any number of regions of the render. deep: true reads the float composite instead of the dithered 8-bit view — 0..1 floats, HDR above 1. The measuring asks read at document resolution over a rect: `stats` — percentiles, mean, spread, clipping and a luma histogram, of the composite or of one layer, only under a mask, and the signed / absolute difference against a reference layer; `profiles` — the mean along every column or row of a rect; `tracks` — a line followed through the picture; `fields` — the direction field the strokes should follow.',
  {
    projectDir: z.string(),
    points: z.array(z.tuple([z.number(), z.number()])).optional(),
    regions: z.array(z.tuple([z.number(), z.number(), z.number(), z.number()])).optional(),
    deep: z.boolean().default(false),
    stats: z.array(z.object({
      ...SOURCE,
      reference: z.string().optional().describe('a layer whose own pixels are subtracted from the measured picture, pixel for pixel: render − reference'),
      bins: z.number().int().min(8).max(256).optional().describe('histogram bins (default 32)'),
    })).optional().describe('statistics over a rect: luma and per-channel mean, std, min, max, p1 p5 p50 p95 p99, the share clipped to black / white, a luma histogram — and with `reference` the difference'),
    profiles: z.array(z.object({ ...SOURCE, axis: z.enum(['x', 'y']), channel: CHANNEL.optional().describe('default luma') })).optional()
      .describe('the mean of a channel along every column (axis "x") or every row (axis "y") of a rect — the scan that finds where a line or an edge sits'),
    tracks: z.array(z.object({
      ...SOURCE,
      axis: z.enum(['x', 'y']).describe('walk along x (a mostly horizontal line) or y'),
      start: z.number().describe('the perpendicular document coordinate where the walk starts'),
      from: z.number(),
      to: z.number(),
      window: z.number().min(0).max(256).describe('how far either side of the previous point the next one may sit, px'),
      find: z.enum(['min', 'max', 'edge']).optional().describe('min: a dark line (default); max: a light line; edge: the steepest step across the line'),
      band: z.number().int().min(0).max(16).optional().describe('min / max: average this many px along the line before judging (default 2)'),
      channel: CHANNEL.optional(),
    })).optional().describe('follow a line through the picture, in document coordinates; answers with the smoothed line as [x, y] points, its perpendicular range and its jitter'),
    fields: z.array(z.object({
      ...SOURCE,
      step: z.number().positive().optional().describe('px between samples (default: about 48 across the rect)'),
      radius: z.number().positive().optional().describe('the structure tensor averaging radius in px (default: half the step)'),
    })).optional().describe('the direction field of a rect: at every sample the direction along the structure (0..179 degrees, +x towards +y) and its coherence 0..1, as rows of numbers and as an arrow map'),
  },
  async ({ projectDir, points, regions, deep, stats, profiles, tracks, fields }) => {
    const result = await probeProject(projectDir, {
      points: points?.map(([x, y]) => ({ x, y })),
      regions: regions?.map(([x, y, w, h]) => ({ x, y, w, h })),
      deep,
    });
    if (stats?.length || profiles?.length || tracks?.length || fields?.length) {
      const { measureProject } = await import('./measure.js');
      const asks = {
        ...(stats?.length ? { stats: stats.map(({ rect, ...rest }) => ({ ...rest, ...(rect ? { rect: { x: rect[0], y: rect[1], w: rect[2], h: rect[3] } } : {}) })) } : {}),
        ...(profiles?.length ? { profiles: profiles.map(({ rect, ...rest }) => ({ ...rest, ...(rect ? { rect: { x: rect[0], y: rect[1], w: rect[2], h: rect[3] } } : {}) })) } : {}),
        ...(tracks?.length ? { tracks: tracks.map(({ rect, channel, ...rest }) => ({ ...rest, ...(channel ? { ch: channel } : {}), ...(rect ? { rect: { x: rect[0], y: rect[1], w: rect[2], h: rect[3] } } : {}) })) } : {}),
        ...(fields?.length ? { fields: fields.map(({ rect, ...rest }) => ({ ...rest, ...(rect ? { rect: { x: rect[0], y: rect[1], w: rect[2], h: rect[3] } } : {}) })) } : {}),
      };
      Object.assign(result, await measureProject(projectDir, asks));
    }
    return text(JSON.stringify(result, null, 2));
  },
);

server.tool(
  'compo_face_grid',
  'The SEE capability, agent-side: split a reference layer and the same rect of the render into a cols×rows grid, compare per-cell mean colour (ΔE) and edge energy, and answer with the ranked worst cells + the ASCII heat — objective WHERE before any WHY. The reference is any image layer, visible or hidden (`photoLayer` — the face line\'s name for it), read in document space. `rect` crops [x, y, w, h] (default the whole canvas); `layers` compares those layers alone instead of the composite; `maskLayer` compares only inside that layer\'s mask — cells outside it are left out of every number and show a space in the heat.',
  {
    projectDir: z.string(),
    photoLayer: z.string().describe('the image layer whose pixels are the reference — hidden layers are fine'),
    cols: z.number().int().min(2).max(60).default(10),
    rows: z.number().int().min(2).max(60).default(12),
    rect: z.tuple([z.number(), z.number(), z.number(), z.number()]).optional().describe('document-space crop [x, y, w, h] (default the whole canvas)'),
    layers: z.array(z.string()).min(1).optional().describe('compare these layers alone instead of the whole composite'),
    maskLayer: z.string().optional().describe('compare only inside this layer\'s mask'),
  },
  async ({ projectDir, photoLayer, cols, rows, rect, layers, maskLayer }) => {
    const project = loadProject(projectDir);
    if (!project.manifest.layers.some((l) => l.id === photoLayer && l.kind === 'image')) {
      return text(`compo_face_grid: no image layer '${photoLayer}'`);
    }
    const { renderViewCanvas } = await import('./render-view.js');
    // both pictures at document resolution over the same rect, raw pixels
    const view = rect ? { rect: { x: rect[0], y: rect[1], w: rect[2], h: rect[3] } } : {};
    try {
      const ref = await renderViewCanvas(project, { ...view, layers: [photoLayer], backdrop: 'none' });
      const ren = await renderViewCanvas(project, { ...view, ...(layers ? { layers } : {}), backdrop: 'none' });
      const W = ref.canvas.width;
      const H = ref.canvas.height;
      const px = (canvas: typeof ref.canvas): Uint8ClampedArray => canvas.getContext('2d').getImageData(0, 0, W, H).data;
      let mask: Uint8Array | null = null;
      if (maskLayer) {
        const plane = px((await renderViewCanvas(project, { ...view, layers: [maskLayer], channel: 'mask' })).canvas);
        mask = new Uint8Array(W * H);
        for (let i = 0; i < mask.length; i++) mask[i] = plane[i * 4];
      }
      const { gridCompare } = await import('./paint/grid-compare.js');
      const result = gridCompare(px(ref.canvas), px(ren.canvas), W, H, cols, rows, mask);
      const { x, y, w, h } = ref.rect;
      return text(JSON.stringify({
        rect: ref.rect,
        canvas: { width: W, height: H },
        grid: `${cols}x${rows}`,
        meanDE: result.meanDE, p90DE: result.p90DE, maxDE: result.maxDE,
        heat: result.heat,
        worst: result.worst.map((k) => ({
          cell: `c${k.c}r${k.r}`,
          /** the cell's centre in document pixels */
          at: [Math.round(x + ((k.c + 0.5) * w) / cols), Math.round(y + ((k.r + 0.5) * h) / rows)],
          photo: [k.pr, k.pg, k.pb], render: [k.rr, k.rg, k.rb],
          dE: k.dE, edge: [k.ep, k.er], coverage: k.coverage,
        })),
      }, null, 2));
    } catch (e) {
      return text(`compo_face_grid: ${e instanceof Error ? e.message : String(e)}`);
    }
  },
);

server.tool(
  'compo_agent_folders',
  'Report the local MCP access toggle and the default/configured Agent workspace folder (lazily created on first call). Call this first when unsure where to create new projects or whether desktop MCP control is enabled.',
  {},
  async () => text(JSON.stringify(ensureAgentDir(), null, 2)),
);

await server.connect(new StdioServerTransport());
