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
import { FORMAT_ID, FORMAT_VERSION } from './types.js';
import { loadProject } from './loader.js';
import { renderProjectPng, renderProjectExr, renderProjectHdr } from './render.js';
import { probeProject } from './probe.js';
import { applyOps, type Op } from './ops.js';
import { mlModelAvailable, mlSubjectMatte, layerPngBytes } from './ml-matte.js';

const server = new McpServer({ name: 'compo', version: '0.1.0' });

const text = (t: string) => ({ content: [{ type: 'text' as const, text: t }] });

server.tool(
  'compo_new',
  'Create an empty compo image project (folder with manifest.json + images/)',
  { projectDir: z.string(), width: z.number().int().min(1).max(30000).default(512), height: z.number().int().min(1).max(30000).default(512) },
  async ({ projectDir, width, height }) => {
    mkdirSync(resolve(projectDir, 'images'), { recursive: true });
    writeFileSync(resolve(projectDir, 'manifest.json'), JSON.stringify({
      format: FORMAT_ID, version: FORMAT_VERSION, canvas: { width, height }, layers: [],
    }, null, 2) + '\n', 'utf8');
    return text(`created ${resolve(projectDir)} (${width}×${height})`);
  },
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
  'compo_apply',
  'Apply a batch of ops to a project atomically (addLayer/updateLayer/removeLayer/reorderLayer/setMask/clearMask/importImage/replaceImage). Engine re-validates before saving; on failure nothing is written.',
  { projectDir: z.string(), ops: z.array(z.record(z.any())) },
  async ({ projectDir, ops }) => {
    try {
      const report = await applyOps(projectDir, ops as Op[]);
      return text(JSON.stringify(report, null, 2));
    } catch (e) {
      return text(`FAILED (nothing written):\n${e instanceof Error ? e.message : String(e)}`);
    }
  },
);

server.tool(
  'compo_cut_subject',
  'ML subject matte (bundled u2netp, CPU): computes a model segmentation of the layer, refines it onto image edges with the guided filter, and installs it as the layer mask through the atomic setMask op. Defaults to the topmost pixel layer. Combine with compo_probe to verify coverage.',
  { projectDir: z.string(), layerId: z.string().optional() },
  async ({ projectDir, layerId }) => {
    try {
      const dir = resolve(projectDir);
      const models = process.env.COMPO_MODELS ?? resolve('models');
      if (!mlModelAvailable(models)) return text(`FAILED: no bundled model at ${models} — expected models/u2netp.onnx`);
      const p = loadProject(dir);
      const layer = layerId
        ? p.manifest.layers.find((l) => l.id === layerId)
        : [...p.manifest.layers].reverse().find((l) => l.kind === 'image' && !l.isGroup && l.imageFile);
      if (!layer || layer.kind !== 'image' || !layer.imageFile) {
        return text(`FAILED: ${layerId ? `layer "${layerId}" is not a pixel layer` : 'no pixel layer to matte'}`);
      }
      const matte = await mlSubjectMatte(layerPngBytes(dir, layer.imageFile), models);
      if (!matte) return text('FAILED: matte inference failed');
      const tmp = join(tmpdir(), `compo-ml-${layer.id}.png`);
      writeFileSync(tmp, matte);
      await applyOps(dir, [{ op: 'setMask', id: layer.id, source: tmp } as Op]);
      rmSync(tmp, { force: true });
      const after = loadProject(dir);
      return text(JSON.stringify({ layer: layer.id, mask: after.manifest.layers.find((l) => l.id === layer.id)?.mask?.file, model: 'u2netp' }));
    } catch (e) {
      return text(`FAILED (nothing written):\n${e instanceof Error ? e.message : String(e)}`);
    }
  },
);

server.tool(
  'compo_render',
  'Composite the project and write a flattened image. Depth: 8 (default, dithered PNG) or 16 (PNG-16); format "exr" writes linear half-float EXR, "hdr" Radiance .hdr — both keep HDR values; "cmyk" writes a flattened CMYK TIFF through an ICC output profile (cmykProfile: name from compo cmyk list, default the first installed).',
  {
    projectDir: z.string(),
    out: z.string().optional(),
    depth: z.union([z.literal(8), z.literal(16)]).default(8),
    format: z.union([z.literal('png'), z.literal('exr'), z.literal('hdr'), z.literal('cmyk'), z.literal('cmyk-jpeg'), z.literal('pdf'), z.literal('pdf-cmyk')]).default('png'),
    quality: z.number().min(1).max(100).default(90),
    cmykProfile: z.string().optional(),
  },
  async ({ projectDir, out, depth, format, quality, cmykProfile }) => {
    const p = loadProject(projectDir);
    const name = p.root.split(/[\\/]/).pop() ?? 'render';
    if (format === 'cmyk' || format === 'cmyk-jpeg' || format === 'pdf-cmyk') {
      const { renderProjectCmyk, renderProjectCmykJpeg, renderProjectPdfCmyk } = await import('./render.js');
      const { listCmykProfiles } = await import('./cmyk-node.js');
      const which = cmykProfile ?? listCmykProfiles()[0]?.name;
      if (!which) return text('FAILED: no CMYK profiles found on this machine (compo cmyk list shows what is installed)');
      const { bytes, profile } = format === 'cmyk' ? await renderProjectCmyk(p, which)
        : format === 'cmyk-jpeg' ? await renderProjectCmykJpeg(p, which, quality)
        : await renderProjectPdfCmyk(p, which, quality);
      const suffix = format === 'cmyk' ? '-cmyk.tif' : format === 'cmyk-jpeg' ? '-cmyk.jpg' : '-cmyk.pdf';
      const target = out ? resolve(out) : resolve(p.root, '..', `${name}${suffix}`);
      writeFileSync(target, bytes);
      return text(`${target} (${bytes.byteLength} bytes, profile: ${profile})`);
    }
    if (format === 'pdf') {
      const { renderProjectPdf } = await import('./render.js');
      const target = out ? resolve(out) : resolve(p.root, '..', `${name}.pdf`);
      const bytes = await renderProjectPdf(p);
      writeFileSync(target, bytes);
      return text(`${target} (${bytes.byteLength} bytes)`);
    }
    const suffix = format === 'exr' ? '.exr' : format === 'hdr' ? '.hdr' : depth === 16 ? '-16.png' : '.png';
    const target = out ? resolve(out) : resolve(p.root, '..', `${name}${suffix}`);
    const bytes = format === 'exr' ? await renderProjectExr(p) : format === 'hdr' ? await renderProjectHdr(p) : await renderProjectPng(p, depth);
    writeFileSync(target, bytes);
    return text(`${target} (${bytes.byteLength} bytes)`);
  },
);

server.tool(
  'compo_export_psd',
  'Write the project as a Photoshop PSD: image layers become flattened pixel layers (transform, mask, clip chain and effects baked into the pixels, cropped to their ink bounds) keeping their name/opacity/blend mode, groups stay real groups, and the merged composite is our own render. Adjustment layers are not live in the PSD yet — they still affect the composite and are listed as baked.',
  { projectDir: z.string(), out: z.string().optional() },
  async ({ projectDir, out }) => {
    const p = loadProject(projectDir);
    const name = p.root.split(/[\\/]/).pop() ?? 'export';
    const target = out ? resolve(out) : resolve(p.root, '..', `${name}.psd`);
    const { exportPsd } = await import('./psd-write.js');
    const { preloadAssetsDeep } = await import('./render.js');
    const { createCanvas } = await import('@napi-rs/canvas');
    const { assets } = await preloadAssetsDeep(p);
    const { bytes, report } = exportPsd(p.manifest, assets, { createCanvas } as never);
    writeFileSync(target, bytes);
    return text(JSON.stringify({ path: target, bytes: bytes.byteLength, ...report }, null, 2));
  },
);

server.tool(
  'compo_probe',
  'Objective verification without a vision model: exact RGBA at points, and region stats (mean/min/max/coverage) for any number of regions of the render. deep: true reads the float composite instead of the dithered 8-bit view — 0..1 floats, HDR above 1.',
  {
    projectDir: z.string(),
    points: z.array(z.tuple([z.number(), z.number()])).optional(),
    regions: z.array(z.tuple([z.number(), z.number(), z.number(), z.number()])).optional(),
    deep: z.boolean().default(false),
  },
  async ({ projectDir, points, regions, deep }) => {
    const result = await probeProject(projectDir, {
      points: points?.map(([x, y]) => ({ x, y })),
      regions: regions?.map(([x, y, w, h]) => ({ x, y, w, h })),
      deep,
    });
    return text(JSON.stringify(result, null, 2));
  },
);

await server.connect(new StdioServerTransport());
