/**
 * 信息面板 — the numbers at the cursor (the iteration list's 3.2): position,
 * colour (RGB, hex, HSB) and alpha of the composite, the document's size and
 * depth, the zoom. The status bar has always shown the position; the colour
 * needed the eyedropper, which overwrites the foreground colour.
 */
import { rgbToHex } from './color-panel.js';
import { floating } from './histogram.js';
import type { DocumentModel } from './document.js';
import type { Viewport } from './viewport.js';

export interface InfoDeps {
  doc: DocumentModel;
  viewport: Viewport;
}

/** one instance at a time; returns what the cursor callback talks to */
let current: { move(x: number, y: number): void } | null = null;

export function openInfoPanel(deps: InfoDeps): void {
  if (document.getElementById('info-panel')) return;
  const { doc, viewport } = deps;
  const { wrap, body } = floating('info-panel', '信息', 268);
  const rows = new Map<string, HTMLElement>();
  for (const key of ['X, Y', 'R G B', '十六进制', 'H S B', 'A', '图层', '文档', '深度', '缩放']) {
    const line = document.createElement('div');
    line.style.cssText = 'display:flex;gap:8px;line-height:1.6;';
    const k = document.createElement('span');
    k.textContent = key;
    k.style.cssText = 'min-width:56px;color:var(--text-dim,#9a9a9a);';
    const v = document.createElement('span');
    v.textContent = '—';
    v.style.cssText = 'flex:1;font-variant-numeric:tabular-nums;';
    line.append(k, v);
    rows.set(key, v);
    body.append(line);
  }
  const set = (key: string, text: string): void => {
    const el = rows.get(key);
    if (el) el.textContent = text;
  };
  /** the document facts — they change only with the document and the zoom */
  const refresh = (): void => {
    if (!document.body.contains(wrap)) {
      window.clearInterval(timer);
      current = null;
      return;
    }
    const m = doc.manifest;
    set('图层', doc.layers.find((l) => l.id === doc.activeLayerId)?.name ?? (doc.activeLayerId ?? '—'));
    set('文档', m ? `${m.canvas.width} × ${m.canvas.height} px` : '—');
    // deep assets are the 16-bit / float planes of a format-v5 document
    set('深度', m ? (doc.deepAssets.size > 0 ? '16 位 / 浮点（深色深）' : '8 位 / 通道') : '—');
    set('缩放', `${Math.round(viewport.zoom * 100)}%`);
  };
  const timer = window.setInterval(refresh, 400);
  const move = (x: number, y: number): void => {
    const m = doc.manifest;
    const pic = doc.displayComposite ?? doc.composite;
    if (!m || !pic || x < 0 || y < 0 || x >= m.canvas.width || y >= m.canvas.height) {
      for (const key of ['X, Y', 'R G B', '十六进制', 'H S B', 'A']) set(key, '—');
      return;
    }
    const px = pic.getContext('2d')!.getImageData(Math.floor(x), Math.floor(y), 1, 1).data;
    const [r, g, b, a] = px;
    set('X, Y', `${Math.floor(x)}, ${Math.floor(y)}`);
    set('R G B', `${r} ${g} ${b}`);
    set('十六进制', a === 0 ? '（透明）' : rgbToHex([r, g, b]));
    set('H S B', hsbText(r, g, b));
    set('A', a === 255 ? '100%' : `${Math.round((a / 255) * 1000) / 10}%`);
  };
  current = { move };
  refresh();
  move(-1, -1);
}

/** the cursor callback in main.ts forwards here while the panel is open */
export function infoMove(x: number, y: number): void {
  current?.move(x, y);
}

function hsbText(r: number, g: number, b: number): string {
  const max = Math.max(r, g, b) / 255;
  const min = Math.min(r, g, b) / 255;
  const d = max - min;
  const s = max ? d / max : 0;
  let h = 0;
  if (d) {
    const rr = (max - r / 255) / d;
    const gg = (max - g / 255) / d;
    const bb = (max - b / 255) / d;
    h = r === Math.max(r, g, b) ? bb - gg : g === Math.max(r, g, b) ? 2 + rr - bb : 4 + gg - rr;
    h = ((h * 60) % 360 + 360) % 360;
  }
  return `${Math.round(h)}° ${Math.round(s * 100)}% ${Math.round(max * 100)}%`;
}
