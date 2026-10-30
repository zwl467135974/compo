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

let sessionPromise: Promise<OrtSessionLike | null> | null = null;

async function loadSession(): Promise<OrtSessionLike | null> {
  if (!sessionPromise) {
    sessionPromise = (async () => {
      const res = await fetch('/models/u2netp.onnx');
      if (!res.ok) return null;
      const bytes = await res.arrayBuffer();
      // the /wasm bundle entry: vite emits the wasm binary next to the code
      // chunk and ort resolves it via import.meta.url — nothing to configure
      const ort = (await import('onnxruntime-web/wasm')) as unknown as OrtLike;
      // single thread: threaded WASM would need COOP/COEP headers
      ort.env.wasm.numThreads = 1;
      return await ort.InferenceSession.create(bytes, { executionProviders: ['wasm'] });
    })().catch(() => null);
  }
  return sessionPromise;
}

/** One-shot test hook: `window.__compoMlOff = true` forces the heuristic. */
function mlDisabled(): boolean {
  return (globalThis as unknown as { __compoMlOff?: boolean }).__compoMlOff === true;
}

/** Matte (0..255, doc size) for the composite pixels, or null when ML is
 *  unavailable/disabled — the caller then uses the heuristic subject select. */
export async function mlSubjectMask(
  rgba: Uint8ClampedArray,
  W: number,
  H: number,
): Promise<Uint8Array | null> {
  if (mlDisabled() || W < 8 || H < 8) return null;
  try {
    const session = await loadSession();
    if (!session) return null;
    const ort = (await import('onnxruntime-web/wasm')) as unknown as OrtLike;
    // the wasm tier stays on u2netp: the 88 MB full model is a multi-second
    // wasm inference — the GUI upgrade path is the native bridge, not this
    const spec = ML_MODELS.u2netp;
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
