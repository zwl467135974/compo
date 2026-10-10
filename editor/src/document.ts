/**
 * The editor's document model: a live manifest + loaded pixels, an undo/redo
 * history of manifest snapshots (session-only, like Compositor), and a cached
 * composite produced by the shared compositor core. M1 mutates only the
 * manifest — pixels arrive read-only; duplication copies files via backend.
 */
import { compose, type ComposePlatform, type DrawableImage } from '../../src/compose.js';
import type { Layer, Manifest } from '../../src/types.js';
import type { Backend, ProjectData } from './backend.js';

/* The browser platform: canvas elements satisfy the core's structural Canvas2D
 * dialect at runtime; the cast covers the type-level getContext-nullability
 * difference. The returned value IS the element — drawImage/toDataURL work.
 * First getContext call opts into readback-optimized storage (compose does
 * several getImageData passes per adjustment layer). */
const browserPlatform: ComposePlatform = {
  createCanvas(width: number, height: number) {
    const c = document.createElement('canvas');
    c.width = width;
    c.height = height;
    c.getContext('2d', { willReadFrequently: true });
    return c as unknown as ReturnType<ComposePlatform['createCanvas']>;
  },
};

const HISTORY_LIMIT = 100;

async function loadBitmap(dataUrl: string): Promise<DrawableImage> {
  const blob = await (await fetch(dataUrl)).blob();
  return createImageBitmap(blob);
}

export class DocumentModel {
  dir: string | null = null;
  manifest: Manifest | null = null;
  assets = new Map<string, DrawableImage>();
  /** raw data URLs, kept so save-as can rewrite every referenced file */
  dataUrls = new Map<string, string>();
  composite: HTMLCanvasElement | null = null;
  activeLayerId: string | null = null;
  dirty = false;

  private past: string[] = [];
  private future: string[] = [];

  constructor(
    private readonly backend: Backend,
    private readonly onChange: () => void,
  ) {}

  /** Notify listeners (panels, status bar) without touching history. */
  notify(): void {
    this.onChange();
  }

  async load(data: ProjectData): Promise<void> {
    const manifest = data.manifest as Manifest;
    this.dir = data.dir;
    this.manifest = manifest;
    this.assets.clear();
    this.dataUrls.clear();
    for (const [rel, dataUrl] of Object.entries(data.files)) {
      this.dataUrls.set(rel, dataUrl);
      this.assets.set(rel, await loadBitmap(dataUrl));
    }
    this.activeLayerId = manifest.layers.at(-1)?.id ?? null;
    this.past = [];
    this.future = [];
    this.dirty = false;
    this.recompose();
  }

  get layers(): Layer[] {
    return this.manifest?.layers ?? [];
  }

  activeLayer(): Layer | null {
    return this.layers.find((l) => l.id === this.activeLayerId) ?? null;
  }

  snapshot(): string {
    return JSON.stringify(this.manifest);
  }

  /** Mutate with an undo point taken before fn runs. */
  withUndo(label: string, fn: (m: Manifest) => void): void {
    if (!this.manifest) return;
    const before = this.snapshot();
    fn(this.manifest);
    this.pushHistory(before, label);
  }

  /** For drags: fn mutates live without history; call this once at the end. */
  pushHistory(before: string, label: string): void {
    this.past.push(before);
    if (this.past.length > HISTORY_LIMIT) this.past.shift();
    this.future = [];
    this.dirty = true;
    this.lastLabel = label;
    this.recompose();
  }

  lastLabel = '';

  private restore(json: string): void {
    this.manifest = JSON.parse(json);
    if (!this.layers.some((l) => l.id === this.activeLayerId)) {
      this.activeLayerId = this.layers.at(-1)?.id ?? null;
    }
    this.dirty = true;
    this.recompose();
  }

  undo(): boolean {
    const prev = this.past.pop();
    if (prev === undefined || !this.manifest) return false;
    this.future.push(this.snapshot());
    this.restore(prev);
    return true;
  }

  redo(): boolean {
    const next = this.future.pop();
    if (next === undefined || !this.manifest) return false;
    this.past.push(this.snapshot());
    this.restore(next);
    return true;
  }

  get canUndo(): boolean {
    return this.past.length > 0;
  }

  get canRedo(): boolean {
    return this.future.length > 0;
  }

  get pastCount(): number {
    return this.past.length;
  }

  get futureCount(): number {
    return this.future.length;
  }

  recompose(): void {
    if (!this.manifest) return;
    this.composite = compose(this.manifest, this.assets, browserPlatform) as unknown as HTMLCanvasElement;
    this.onChange();
  }

  async save(): Promise<void> {
    if (!this.manifest || !this.dir) return;
    await this.backend.writeManifest(this.dir, JSON.stringify(this.manifest, null, 2) + '\n');
    this.dirty = false;
    this.onChange();
  }

  async duplicateLayer(id: string): Promise<void> {
    const layer = this.layers.find((l) => l.id === id);
    if (!layer || !this.manifest || !this.dir || layer.kind !== 'image' || !layer.imageFile) return;
    const newId = (crypto.randomUUID instanceof Function ? crypto.randomUUID() : `${Date.now()}-dup`).slice(0, 8);
    const src = layer.imageFile;
    const dst = `images/${newId}${src.slice(src.lastIndexOf('.'))}`;
    await this.backend.copyImage(this.dir, src, dst);
    // load the copy as an asset so redo after undo still renders
    const dataUrl = this.dataUrls.get(src);
    if (dataUrl) {
      this.dataUrls.set(dst, dataUrl);
      this.assets.set(dst, this.assets.get(src)!);
    }
    const index = this.layers.findIndex((l) => l.id === id);
    this.withUndo('复制图层', (m) => {
      const copy: Layer = structuredClone(layer);
      copy.id = newId;
      copy.name = `${layer.name} 拷贝`;
      copy.imageFile = dst;
      m.layers.splice(index + 1, 0, copy);
    });
    this.activeLayerId = newId;
    this.recompose();
  }
}
