/**
 * 悬浮参考窗 (T15): a draggable floating panel showing a reference image
 * (loaded from the disk via the jailed fs API or a file picker) with zoom
 * and an eyedropper — click samples the image pixel into the foreground
 * color. Composition aid for 原画/概念设计 workflows.
 */

import { rgbToHex } from './color-panel.js';

export interface ReferenceWindowDeps {
  getFg(): [number, number, number];
  setFg(c: [number, number, number]): void;
  /** read a file from the jailed workspace fs (may be null in the browser
   *  without the dev fs); falls back to a file picker */
  readWorkspaceFile?(rel: string): Promise<Uint8Array | null>;
}

export function openReferenceWindow(deps: ReferenceWindowDeps): void {
  // one instance at a time
  if (document.getElementById('ref-window')) return;

  const wrap = document.createElement('div');
  wrap.id = 'ref-window';
  wrap.style.cssText = [
    'position:fixed', 'top:80px', 'right:24px', 'z-index:1000',
    'background:var(--panel,#252526)', 'border:1px solid var(--line,#3c3c3c)', 'border-radius:6px',
    'box-shadow:0 6px 24px rgba(0,0,0,.5)', 'width:340px', 'user-select:none',
  ].join(';');

  const head = document.createElement('div');
  head.style.cssText = 'display:flex;align-items:center;gap:6px;padding:6px 8px;cursor:move;background:var(--panel-head,#2d2d2d);border-radius:6px 6px 0 0;';
  const title = document.createElement('span');
  title.textContent = '参考窗';
  title.style.flex = '1';
  const eyedropBtn = document.createElement('button');
  eyedropBtn.textContent = '💧';
  eyedropBtn.title = '吸管：点击图像取样进前景色';
  let eyedrop = false;
  eyedropBtn.addEventListener('click', () => {
    eyedrop = !eyedrop;
    eyedropBtn.style.outline = eyedrop ? '2px solid #4a7dc9' : '';
    cv.style.cursor = eyedrop ? 'crosshair' : 'default';
  });
  const closeBtn = document.createElement('button');
  closeBtn.textContent = '✕';
  closeBtn.addEventListener('click', () => wrap.remove());
  head.append(title, eyedropBtn, closeBtn);

  const toolbar = document.createElement('div');
  toolbar.style.cssText = 'display:flex;gap:4px;padding:4px 8px;';
  const fileIn = document.createElement('input');
  fileIn.type = 'file';
  fileIn.accept = 'image/*';
  fileIn.style.display = 'none';
  const openBtn = document.createElement('button');
  openBtn.textContent = '打开图片…';
  openBtn.addEventListener('click', () => fileIn.click());
  const wsIn = document.createElement('input');
  wsIn.placeholder = '或输入仓库内路径 images/…';
  wsIn.style.flex = '1';
  const wsBtn = document.createElement('button');
  wsBtn.textContent = '读入';
  const zoomLabel = document.createElement('span');
  zoomLabel.className = 'hint';
  let zoom = 1;
  const zoomSet = (z: number): void => {
    zoom = Math.min(8, Math.max(0.1, z));
    draw();
    zoomLabel.textContent = `${Math.round(zoom * 100)}%`;
  };
  const zoomOut = document.createElement('button');
  zoomOut.textContent = '−';
  const zoomIn = document.createElement('button');
  zoomIn.textContent = '+';
  zoomOut.addEventListener('click', () => zoomSet(zoom / 1.25));
  zoomIn.addEventListener('click', () => zoomSet(zoom * 1.25));
  toolbar.append(openBtn, wsIn, wsBtn, zoomOut, zoomIn, zoomLabel);

  const cv = document.createElement('canvas');
  cv.width = 324;
  cv.height = 260;
  cv.style.cssText = 'display:block;margin:0 8px 8px;background:#1c1c1c;border:1px solid var(--line);';
  const ctx = cv.getContext('2d')!;
  let img: ImageBitmap | HTMLImageElement | null = null;

  const draw = (): void => {
    ctx.fillStyle = '#1c1c1c';
    ctx.fillRect(0, 0, cv.width, cv.height);
    if (!img) return;
    const w = 'width' in img ? img.width : 0;
    const h = 'height' in img ? img.height : 0;
    // fit on first load (zoom stays until the user touches it)
    const fit = Math.min(cv.width / Math.max(1, w), cv.height / Math.max(1, h), 1);
    const k = zoom === 1 ? fit : zoom;
    ctx.imageSmoothingEnabled = k < 3;
    ctx.drawImage(img as CanvasImageSource, (cv.width - w * k) / 2, (cv.height - h * k) / 2, w * k, h * k);
  };

  const loadSrc = (src: string): void => {
    const imgEl = new Image();
    imgEl.onload = () => {
      img = imgEl;
      zoom = 1;
      draw();
      zoomSet(1);
    };
    imgEl.src = src;
  };
  fileIn.addEventListener('change', () => {
    const f = fileIn.files?.[0];
    if (!f) return;
    loadSrc(URL.createObjectURL(f));
  });
  wsBtn.addEventListener('click', () => {
    const rel = wsIn.value.trim();
    if (!rel || !deps.readWorkspaceFile) return;
    void deps.readWorkspaceFile(rel).then(async (bytes) => {
      if (!bytes) return;
      const blob = new Blob([bytes as unknown as BlobPart], { type: 'image/png' });
      loadSrc(URL.createObjectURL(blob));
    });
  });

  cv.addEventListener('click', (e) => {
    if (!eyedrop || !img) return;
    const r = cv.getBoundingClientRect();
    const x = e.clientX - r.left;
    const y = e.clientY - r.top;
    const px = ctx.getImageData(x, y, 1, 1).data;
    if (px[3] === 0) return;
    deps.setFg([px[0], px[1], px[2]]);
    // ring feedback at the cursor
    ctx.strokeStyle = '#fff';
    ctx.beginPath();
    ctx.arc(x, y, 5, 0, Math.PI * 2);
    ctx.stroke();
    title.textContent = `参考窗 — ${rgbToHex([px[0], px[1], px[2]])} (前景色 ${rgbToHex(deps.getFg())})`;
  });

  // drag by the head
  head.addEventListener('pointerdown', (e) => {
    if (e.target === closeBtn) return;
    const r0 = wrap.getBoundingClientRect();
    const ox = e.clientX - r0.left;
    const oy = e.clientY - r0.top;
    const move = (ev: PointerEvent): void => {
      wrap.style.left = `${ev.clientX - ox}px`;
      wrap.style.top = `${ev.clientY - oy}px`;
      wrap.style.right = 'auto';
    };
    const up = (): void => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  });

  wrap.append(head, toolbar, fileIn, cv);
  document.body.append(wrap);
}
