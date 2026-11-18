/**
 * ML face parsing — the editor side of the optional face-parsing model.
 * Same shape as ml-subject.ts: onnxruntime-web (WASM, single thread — the
 * 平民 hard floor), the model served from /models/ (dev) or the Tauri
 * asset protocol (packaged), any failure → null (the button says so).
 * The model is an OPTIONAL 50 MB fetch (not bundled by default — see the
 * face-paint manual's walls); inference ~0.5-2 s WASM, once per click.
 */
import { FACE_PARSE_CLASSES, rleEncodeFaceParse, type FaceParseData } from '../../src/paint/face-parse-core.js';

const PARSE_MODEL = 'face-parse-r18.onnx';

interface OrtTensorLike { data: Float32Array; dims: number[] }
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

interface TauriLike {
  core: {
    invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T>;
    convertFileSrc(path: string, protocol?: string): string;
  };
}

function tauri(): TauriLike | null {
  return (globalThis as unknown as { __TAURI__?: TauriLike }).__TAURI__ ?? null;
}

async function modelUrl(): Promise<string | null> {
  const t = tauri();
  if (t) {
    try {
      const path = await t.core.invoke<string | null>('ml_model_path', { name: 'face-parse-r18' });
      if (path) return t.core.convertFileSrc(path);
    } catch { /* older shell → dev-server fetch */ }
  }
  const res = await fetch(`/models/${PARSE_MODEL}`, { method: 'HEAD' });
  return res.ok ? `/models/${PARSE_MODEL}` : null;
}

let sessionP: Promise<OrtSessionLike | null> | null = null;

async function loadSession(): Promise<OrtSessionLike | null> {
  if (sessionP) return sessionP;
  sessionP = (async () => {
    const url = await modelUrl();
    if (!url) return null;
    const res = await fetch(url);
    if (!res.ok) return null;
    const bytes = await res.arrayBuffer();
    const ort = (await import('onnxruntime-web/wasm')) as unknown as OrtLike;
    ort.env.wasm.numThreads = 1;
    return await ort.InferenceSession.create(bytes, { executionProviders: ['wasm'] });
  })().catch(() => null);
  return sessionP;
}

/** the semantic label map (box resolution) for the RGBA pixels, or null
 *  when the optional model is not served/installed */
export async function parseFaceMaskWeb(buf: Uint8ClampedArray, w: number, h: number): Promise<FaceParseData | null> {
  const session = await loadSession();
  if (!session) return null;
  const S = 512;
  const tex = new Float32Array(3 * S * S);
  for (let y = 0; y < S; y++) {
    const sy = Math.min(h - 1, Math.round((y / S) * h));
    for (let x = 0; x < S; x++) {
      const sx = Math.min(w - 1, Math.round((x / S) * w));
      const p = (sy * w + sx) * 4;
      const i = y * S + x;
      tex[i] = buf[p] / 255;
      tex[S * S + i] = buf[p + 1] / 255;
      tex[2 * S * S + i] = buf[p + 2] / 255;
    }
  }
  const Ort = (await import('onnxruntime-web/wasm')) as unknown as OrtLike;
  const out = await session.run({ input: new Ort.Tensor('float32', tex, [1, 3, S, S]) } as unknown as Record<string, unknown>);
  const t = out[session.outputNames[0]];
  const [, C, OH, OW] = t.dims;
  const data = t.data;
  const labels = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const sy = Math.min(OH - 1, Math.round((y / h) * OH));
    for (let x = 0; x < w; x++) {
      const sx = Math.min(OW - 1, Math.round((x / w) * OW));
      const si = sy * OW + sx;
      let best = 0, bv = -Infinity;
      for (let c = 0; c < C; c++) { const v = data[c * OH * OW + si]; if (v > bv) { bv = v; best = c; } }
      labels[y * w + x] = best;
    }
  }
  return { W: w, H: h, labels };
}

export { FACE_PARSE_CLASSES, rleEncodeFaceParse };
