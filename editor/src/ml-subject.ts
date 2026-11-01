/**
 * ML subject select — the editor side of the bundled matte. Inference runs
 * on onnxruntime-web (WASM, single thread: no SharedArrayBuffer/COOP
 * requirements, so it works in every browser and the Tauri WebView2 alike —
 * the 平民 hard floor). Pre/post-processing is the shared dual-target core,
 * so this and the CLI produce identical mattes. Any failure (offline, model
 * missing, old engine) returns null and the caller falls back to the
 * region-grow heuristic.
 */
import { mlPreprocess, mlPostprocess, ML_MODELS } from '../../src/ml-matte-core.js';

interface OrtTensorLike {
  data: Float32Array;
}
interface OrtSessionLike {
  run(feeds: Record<string, unknown>): Promise<Record<string, OrtTensorLike>>;
  inputNames: string[];
  outputNames: string[];
}
interface OrtLike {
  InferenceSession: {
    create(bytes: ArrayBuffer, opts: Record<string, unknown>): Promise<OrtSessionLike>;
  };
  Tensor: new (type: string, data: Float32Array, dims: number[]) => unknown;
  env: { wasm: { numThreads: number } };
}
/** The subset of the global Tauri API this module needs (withGlobalTauri). */
interface TauriLike {
  core: {
    invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T>;
    convertFileSrc(path: string, protocol?: string): string;
  };
}

export type MlTier = keyof typeof ML_MODELS;

const sessionCache = new Map<string, Promise<OrtSessionLike | null>>();

function tauri(): TauriLike | null {
  return (globalThis as unknown as { __TAURI__?: TauriLike }).__TAURI__ ?? null;
}

/** Packaged app: the heavy tiers live in the bundle resources, reached via
 *  the asset protocol (ml_model_path resolves + verifies the tier). Dev /
 *  browser: the vite server (and gui/ assets) serve /models/<id>.onnx. */
async function modelUrl(tier: MlTier): Promise<string | null> {
  const t = tauri();
  if (t) {
    try {
      const path = await t.core.invoke<string | null>('ml_model_path', { name: tier });
      if (path) return t.core.convertFileSrc(path);
    } catch { /* older shell without the command → app assets */ }
  }
  const res = await fetch(`/models/${tier}.onnx`, { method: 'HEAD' });
  return res.ok ? `/models/${tier}.onnx` : null;
}

async function loadSession(tier: MlTier): Promise<OrtSessionLike | null> {
  const hit = sessionCache.get(tier);
  if (hit) return hit;
  const created = (async () => {
    const url = await modelUrl(tier);
    if (!url) return null;
    const res = await fetch(url);
    if (!res.ok) return null;
    const bytes = await res.arrayBuffer();
    // the /wasm bundle entry: vite emits the wasm binary next to the code
    // chunk and ort resolves it via import.meta.url — nothing to configure
    const ort = (await import('onnxruntime-web/wasm')) as unknown as OrtLike;
    // single thread: threaded WASM would need COOP/COEP headers
    ort.env.wasm.numThreads = 1;
    return await ort.InferenceSession.create(bytes, { executionProviders: ['wasm'] });
  })().catch(() => null);
  sessionCache.set(tier, created);
  return created;
}

/** One-shot test hook: `window.__compoMlOff = true` forces the heuristic. */
function mlDisabled(): boolean {
  return (globalThis as unknown as { __compoMlOff?: boolean }).__compoMlOff === true;
}

/** Matte (0..255, doc size) for the composite pixels, or null when ML is
 *  unavailable/disabled — the caller then uses the heuristic subject select.
 *  tier picks the bundled model: u2netp (4.6 MB, default, seconds) /
 *  u2net (88 MB) / birefnet_lite (114 MB, tens of seconds on WASM). */
export async function mlSubjectMask(
  rgba: Uint8ClampedArray,
  W: number,
  H: number,
  tier: MlTier = 'u2netp',
): Promise<Uint8Array | null> {
  if (mlDisabled() || W < 8 || H < 8) return null;
  try {
    const session = await loadSession(tier);
    if (!session) return null;
    const ort = (await import('onnxruntime-web/wasm')) as unknown as OrtLike;
    const spec = ML_MODELS[tier];
    const chw = mlPreprocess(rgba, W, H, spec);
    const feeds: Record<string, unknown> = {};
    feeds[session.inputNames[0]] = new ort.Tensor('float32', chw, [1, 3, spec.input, spec.input]);
    const out = await session.run(feeds);
    const raw = out[session.outputNames[0]].data;
    return mlPostprocess(raw, { data: rgba, width: W, height: H }, spec);
  } catch {
    return null;
  }
}
