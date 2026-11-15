/**
 * 拾色器 + 调色盘面板 (T15): the HSV wheel picker (hue ring + SV square —
 * the checklist's item) opens from the toolbar's fg/bg swatches, shows the
 * recent colors and the v12 swatches (manifest.swatches) as clickable chips,
 * and the 色板 panel manages the palettes (append the fg via setSwatches).
 */

import { openShell } from './dialogs.js';

export function hexToRgb(hex: string): [number, number, number] {
  const m = /^#?([0-9a-f]{6}|[0-9a-f]{3})$/i.exec(hex.trim());
  if (!m) return [0, 0, 0];
  const h = m[1].length === 3 ? m[1].split('').map((c) => c + c).join('') : m[1];
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

export function rgbToHex([r, g, b]: [number, number, number]): string {
  return `#${[r, g, b].map((v) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, '0')).join('')}`;
}

export function rgbToHsv([r, g, b]: [number, number, number]): [number, number, number] {
  const rr = r / 255;
  const gg = g / 255;
  const bb = b / 255;
  const max = Math.max(rr, gg, bb);
  const min = Math.min(rr, gg, bb);
  const d = max - min;
  let h = 0;
  if (d > 0) {
    if (max === rr) h = ((gg - bb) / d) % 6;
    else if (max === gg) h = (bb - rr) / d + 2;
    else h = (rr - gg) / d + 4;
  }
  return [((h * 60) + 360) % 360, max === 0 ? 0 : d / max, max];
}

export function hsvToRgb(h: number, s: number, v: number): [number, number, number] {
  const c = v * s;
  const hp = ((h % 360) + 360) % 360 / 60;
  const x = c * (1 - Math.abs((hp % 2) - 1));
  const m = v - c;
  const t: [number, number, number] = hp < 1 ? [c, x, 0] : hp < 2 ? [x, c, 0] : hp < 3 ? [0, c, x] : hp < 4 ? [0, x, c] : hp < 5 ? [x, 0, c] : [c, 0, x];
  return t.map((q) => Math.round((q + m) * 255)) as [number, number, number];
}

/** Session recent colors (front = newest, unique, hex) — main.ts owns the
 *  array and pushes onto it as colors get USED. */
export interface RecentColors {
  list: string[];
  push(hex: string): void;
}

export interface ColorPanelHooks {
  recent?: RecentColors;
  /** the doc's v12 swatches (name → colors) + a callback appending a color */
  swatches?: { palettes(): Array<{ name: string; colors: string[] }>; addTo(name: string, hex: string): void; create(name: string, hex: string): void };
}

/** The HSV wheel picker. `onOk` receives the picked color. */
export function openColorPicker(current: [number, number, number], hooks: ColorPanelHooks, onOk: (c: [number, number, number]) => void): void {
  const { body, close } = openShell('拾色器');
  let [h, s, v] = rgbToHsv(current);

  const SIZE = 220;
  const CX = SIZE / 2;
  const R_OUT = SIZE / 2 - 4;
  const R_IN = R_OUT - 22;
  const SQ = 118;
  const SQ0 = CX - SQ / 2;
  const cvs = document.createElement('canvas');
  cvs.width = SIZE;
  cvs.height = SIZE;
  cvs.style.cssText = 'display:block; margin:0 auto; cursor:crosshair; touch-action:none;';
  const ctx = cvs.getContext('2d')!;

  const draw = (): void => {
    ctx.clearRect(0, 0, SIZE, SIZE);
    // hue ring
    for (let a = 0; a < 360; a += 0.5) {
      const r0 = (a * Math.PI) / 180;
      ctx.beginPath();
      ctx.strokeStyle = `hsl(${a}, 100%, 50%)`;
      ctx.lineWidth = 2;
      for (let r = R_IN + 1; r <= R_OUT; r += 2) {
        ctx.moveTo(CX + Math.cos(r0) * r, CX + Math.sin(r0) * r);
        ctx.lineTo(CX + Math.cos(r0) * (r + 2), CX + Math.sin(r0) * (r + 2));
      }
      ctx.stroke();
    }
    // SV square (hue tinted field: white → hue horizontally, → black vertically)
    const [hr, hg, hb] = hsvToRgb(h, 1, 1);
    const gradW = ctx.createLinearGradient(SQ0, 0, SQ0 + SQ, 0);
    gradW.addColorStop(0, '#fff');
    gradW.addColorStop(1, `rgb(${hr},${hg},${hb})`);
    ctx.fillStyle = gradW;
    ctx.fillRect(SQ0, SQ0, SQ, SQ);
    const gradB = ctx.createLinearGradient(0, SQ0, 0, SQ0 + SQ);
    gradB.addColorStop(0, 'rgba(0,0,0,0)');
    gradB.addColorStop(1, '#000');
    ctx.fillStyle = gradB;
    ctx.fillRect(SQ0, SQ0, SQ, SQ);
    // markers
    const hr0 = (h * Math.PI) / 180;
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(CX + Math.cos(hr0) * ((R_IN + 1 + R_OUT) / 2), CX + Math.sin(hr0) * ((R_IN + 1 + R_OUT) / 2), 8, 0, Math.PI * 2);
    ctx.stroke();
    const [cr, cg, cb] = hsvToRgb(h, s, v);
    ctx.fillStyle = cr > 200 && cg > 200 && cb > 200 ? '#000' : '#fff';
    ctx.fillRect(SQ0 + s * SQ - 3, SQ0 + (1 - v) * SQ - 3, 6, 6);
    preview();
  };

  const preview = (): void => {
    const [r, g, b] = hsvToRgb(h, s, v);
    swatch.style.background = rgbToHex([r, g, b]);
    hexIn.value = rgbToHex([r, g, b]);
    if (rgbIn !== document.activeElement) rgbIn.value = `${r},${g},${b}`;
    if (hsvIn !== document.activeElement) hsvIn.value = `${Math.round(h)},${Math.round(s * 100)},${Math.round(v * 100)}`;
  };

  const pickPos = (ev: PointerEvent): { x: number; y: number } => {
    const r0 = cvs.getBoundingClientRect();
    return { x: ev.clientX - r0.left, y: ev.clientY - r0.top };
  };
  const applySquare = (x: number, y: number): void => {
    s = Math.min(1, Math.max(0, (x - SQ0) / SQ));
    v = Math.min(1, Math.max(0, 1 - (y - SQ0) / SQ));
    draw();
  };
  const applyRing = (x: number, y: number): void => {
    const dx = x - CX;
    const dy = y - CX;
    const deg = (Math.atan2(dy, dx) * 180) / Math.PI;
    h = ((deg % 360) + 360) % 360;
    draw();
  };
  let mode: 'ring' | 'square' | null = null;
  cvs.addEventListener('pointerdown', (ev) => {
    ev.preventDefault();
    cvs.setPointerCapture(ev.pointerId);
    const { x, y } = pickPos(ev);
    const r = Math.hypot(x - CX, y - CX);
    mode = r >= R_IN - 6 ? 'ring' : x >= SQ0 - 4 && x <= SQ0 + SQ + 4 && y >= SQ0 - 4 && y <= SQ0 + SQ + 4 ? 'square' : null;
    if (mode === 'ring') applyRing(x, y);
    else if (mode === 'square') applySquare(x, y);
  });
  cvs.addEventListener('pointermove', (ev) => {
    if (!mode || ev.buttons !== 1) return;
    const { x, y } = pickPos(ev);
    if (mode === 'ring') applyRing(x, y);
    else applySquare(x, y);
  });
  cvs.addEventListener('pointerup', () => {
    mode = null;
  });

  const swatch = document.createElement('div');
  swatch.style.cssText = 'width:36px;height:36px;border:1px solid var(--line);border-radius:3px;margin:8px auto;';

  const mkRow = (label: string): { row: HTMLLabelElement; input: HTMLInputElement } => {
    const row = document.createElement('label');
    row.className = 'dlg-row';
    row.innerHTML = `<span>${label}</span>`;
    const input = document.createElement('input');
    input.style.flex = '1';
    row.append(input);
    body.append(row);
    return { row, input };
  };
  const hexRow = mkRow('Hex');
  const hexIn = hexRow.input;
  const rgbRow = mkRow('RGB');
  const rgbIn = rgbRow.input;
  const hsvRow = mkRow('HSV');
  const hsvIn = hsvRow.input;
  hexIn.addEventListener('change', () => {
    const rgb = hexToRgb(hexIn.value);
    [h, s, v] = rgbToHsv(rgb);
    draw();
  });
  rgbIn.addEventListener('change', () => {
    const m = rgbIn.value.split(',').map((q) => Number(q.trim()));
    if (m.length === 3 && m.every((q) => Number.isFinite(q))) {
      [h, s, v] = rgbToHsv([m[0], m[1], m[2]]);
      draw();
    }
  });
  hsvIn.addEventListener('change', () => {
    const m = hsvIn.value.split(',').map((q) => Number(q.trim()));
    if (m.length === 3 && m.every((q) => Number.isFinite(q))) {
      h = m[0];
      s = Math.min(1, Math.max(0, m[1] / 100));
      v = Math.min(1, Math.max(0, m[2] / 100));
      draw();
    }
  });

  body.append(cvs, swatch);

  // ---- 最近用色 ----
  const chip = (hex: string, onClick: () => void, title?: string): HTMLButtonElement => {
    const b = document.createElement('button');
    b.style.cssText = `width:22px;height:22px;background:${hex};border:1px solid var(--line);border-radius:3px;cursor:pointer;`;
    b.title = title ?? hex;
    b.addEventListener('click', onClick);
    return b;
  };
  if (hooks.recent) {
    const head = document.createElement('p');
    head.className = 'hint';
    head.textContent = '最近用色';
    body.append(head);
    const strip = document.createElement('div');
    strip.style.cssText = 'display:flex;flex-wrap:wrap;gap:4px;justify-content:center;';
    for (const hex of hooks.recent.list) strip.append(chip(hex, () => {
      [h, s, v] = rgbToHsv(hexToRgb(hex));
      draw();
    }));
    body.append(strip);
  }

  // ---- v12 色板 ----
  if (hooks.swatches) {
    const head = document.createElement('p');
    head.className = 'hint';
    head.textContent = '调色盘（v12 色板）';
    body.append(head);
    for (const pal of hooks.swatches.palettes()) {
      const row = document.createElement('div');
      row.style.cssText = 'display:flex;flex-wrap:wrap;gap:4px;align-items:center;justify-content:center;margin:2px 0;';
      const name = document.createElement('span');
      name.className = 'hint';
      name.textContent = pal.name;
      name.style.marginRight = '4px';
      row.append(name);
      for (const hex of pal.colors) row.append(chip(hex, () => {
        [h, s, v] = rgbToHsv(hexToRgb(hex));
        draw();
      }));
      const add = document.createElement('button');
      add.textContent = '+';
      add.title = `把当前色加进 ${pal.name}`;
      add.addEventListener('click', () => {
        hooks.swatches!.addTo(pal.name, rgbToHex(hsvToRgb(h, s, v)));
      });
      row.append(add);
      body.append(row);
    }
    const newBtn = document.createElement('button');
    newBtn.textContent = '新建调色盘（收当前色）';
    newBtn.addEventListener('click', () => {
      hooks.swatches!.create(`调色盘 ${new Date().toLocaleTimeString()}`, rgbToHex(hsvToRgb(h, s, v)));
    });
    body.append(newBtn);
  }

  body.closest('.dialog')!.querySelector('[data-act="ok"]')!.addEventListener('click', () => {
    const c = hsvToRgb(h, s, v);
    hooks.recent?.push(rgbToHex(c));
    onOk(c);
    close();
  });
  body.closest('.dialog')!.querySelector('[data-act="cancel"]')!.addEventListener('click', close);
  draw();
}
