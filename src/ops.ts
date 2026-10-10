/**
 * Ops: the mutation surface for agents. Instead of hand-editing manifest.json,
 * agents submit a batch of typed operations. Ops are applied in order to an
 * in-memory copy, the result is fully re-validated, and only then is
 * manifest.json replaced atomically (tmp + rename).
 */
import { copyFileSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, extname, resolve } from 'node:path';
import { loadProject, validateProject } from './loader.js';
import type { Layer, Manifest } from './types.js';

export type Op =
  | { op: 'addLayer'; layer: Layer; imageSource?: string; above?: string }
  | { op: 'updateLayer'; id: string; patch: Partial<Omit<Layer, 'id' | 'kind'>> }
  | { op: 'removeLayer'; id: string }
  | { op: 'reorderLayer'; id: string; above?: string | null } // above=null → bottom
  | { op: 'setMask'; id: string; file?: string; source?: string; enabled?: boolean }
  | { op: 'clearMask'; id: string };

export interface ApplyReport {
  root: string;
  applied: number;
  layerIds: string[];
}

function findIndex(m: Manifest, id: string): number {
  const i = m.layers.findIndex((l) => l.id === id);
  if (i < 0) throw new Error(`op failed: no layer with id "${id}"`);
  return i;
}

/** Copies an external image into the project as `images/<id><ext>` and returns the project-relative path. */
function importImage(root: string, layerId: string, source: string): string {
  const ext = extname(source).toLowerCase();
  if (!['.png', '.jpg', '.jpeg', '.webp'].includes(ext)) {
    throw new Error(`imageSource must be .png/.jpg/.jpeg/.webp (got "${source}")`);
  }
  const rel = `images/${layerId}${ext}`;
  const abs = resolve(root, rel);
  mkdirSync(dirname(abs), { recursive: true });
  copyFileSync(resolve(source), abs);
  return rel;
}

function applyOne(m: Manifest, op: Op, root: string): void {
  switch (op.op) {
    case 'addLayer': {
      const layer = structuredClone(op.layer);
      if (!layer.id) layer.id = randomUUID();
      if (layer.kind !== 'image' && layer.kind !== 'adjustment') {
        throw new Error('addLayer: layer.kind must be "image" or "adjustment"');
      }
      if (m.layers.some((l) => l.id === layer.id)) {
        throw new Error(`addLayer: duplicate id "${layer.id}"`);
      }
      if (layer.kind === 'image') {
        if (op.imageSource) {
          layer.imageFile = importImage(root, layer.id, op.imageSource);
        }
        if (!layer.imageFile) {
          throw new Error('addLayer: image layers need imageFile or imageSource');
        }
      }
      const at = op.above != null ? findIndex(m, op.above) + 1 : m.layers.length;
      m.layers.splice(at, 0, layer);
      break;
    }
    case 'updateLayer': {
      const i = findIndex(m, op.id);
      const patch = structuredClone(op.patch);
      delete (patch as Partial<Layer>).imageFile; // assets change via addLayer/setMask ops, not patches
      Object.assign(m.layers[i], patch);
      break;
    }
    case 'removeLayer': {
      m.layers.splice(findIndex(m, op.id), 1);
      break;
    }
    case 'reorderLayer': {
      const i = findIndex(m, op.id);
      const [layer] = m.layers.splice(i, 1);
      const at = op.above == null ? 0 : findIndex(m, op.above) + 1;
      m.layers.splice(at, 0, layer);
      break;
    }
    case 'setMask': {
      const layer = m.layers[findIndex(m, op.id)];
      let file = op.file;
      if (op.source) file = importImage(root, `${op.id}.mask`, op.source);
      if (!file) throw new Error('setMask: needs file (project-relative) or source (external path to import)');
      layer.mask = { file, enabled: op.enabled ?? true, linked: true };
      break;
    }
    case 'clearMask': {
      delete m.layers[findIndex(m, op.id)].mask;
      break;
    }
    default:
      throw new Error(`unknown op: ${(op as { op: string }).op}`);
  }
}

/** Applies a batch of ops to the project on disk, atomically. Throws on any validation failure (nothing is written). */
export function applyOps(root: string, ops: Op[]): ApplyReport {
  const project = loadProject(root);
  const draft: Manifest = structuredClone(project.manifest);
  for (const op of ops) applyOne(draft, op, project.root);

  validateProject(project.root, draft); // throws → disk state untouched

  const manifestPath = resolve(project.root, 'manifest.json');
  const tmpPath = manifestPath + '.tmp';
  writeFileSync(tmpPath, JSON.stringify(draft, null, 2) + '\n', 'utf8');
  renameSync(tmpPath, manifestPath);
  return { root: project.root, applied: ops.length, layerIds: draft.layers.map((l) => l.id) };
}
