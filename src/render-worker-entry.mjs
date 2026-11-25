/**
 * The compo_render worker entry — plain JS so a bare `node` loader can spawn
 * it; the TS graph loads through tsx's tsImport (tsx ships with the repo's
 * dev deps, which `npx tsx src/mcp.ts` needs anyway). ONE tsImport call: a
 * second one would fork the src/cancel.ts singleton.
 *
 * Protocol: workerData.sab = a 4-byte SharedArrayBuffer cancel flag
 * (Atomics.store 1 = cancelled); in: { args }; out: { summary, image? } | { cancelled: true }.
 */
import { parentPort, workerData } from 'node:worker_threads';
import { tsImport } from 'tsx/esm/api';

const m = await tsImport('./render-job-entry.ts', import.meta.url);
const flag = new Int32Array(workerData.sab);
m.setCancelCheck(() => Atomics.load(flag, 0) === 1);

parentPort.on('message', async (msg) => {
  try {
    const res = await m.runRenderJob(msg.args);
    parentPort.postMessage({ summary: res.summary, image: res.image });
  } catch (e) {
    if (e instanceof m.CancelledError) parentPort.postMessage({ cancelled: true });
    else parentPort.postMessage({ summary: `FAILED: ${e instanceof Error ? e.message : String(e)}` });
  }
});
