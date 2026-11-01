// Node-side text rasterization (F11): a text layer's spec → PNG pixels.
// The editor rasterizes through the DOM canvas; this is the same job on
// @napi-rs/canvas so agents can create live text layers via ops — the spec
// stays the source of truth and the editor re-rasterizes on edit.
import { createCanvas } from '@napi-rs/canvas';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export interface TextInput {
  content: string;
  font: string;
  size: number;
  color: [number, number, number];
  align?: string;
  boxW?: number;
  lineHeight?: number;
  bold?: boolean;
  italic?: boolean;
}

function wrapLine(probe: ReturnType<ReturnType<typeof createCanvas>['getContext']>, line: string, boxW: number): string[] {
  const out: string[] = [];
  let cur = '';
  for (const ch of line) {
    if (probe.measureText(cur + ch).width > boxW && cur) { out.push(cur); cur = ch; }
    else cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}

/** Rasterizes the text spec to a PNG at abs. width = the slot box (boxW or
 *  canvasW), height = lines × lineHeight. Returns the written px count. */
export function rasterizeTextPng(abs: string, text: TextInput, canvasW: number): number {
  const size = text.size;
  const weight = text.bold ? 'bold ' : '';
  const style = text.italic ? 'italic ' : '';
  const font = `${style}${weight}${size}px ${text.font}`;
  const lh = Math.round(size * (text.lineHeight ?? 1.25));
  const probe = createCanvas(8, 8).getContext('2d');
  probe.font = font;
  const wrap = (line: string) => (text.boxW ? wrapLine(probe, line, text.boxW) : [line]);
  const lines = text.content.split('\n').flatMap(wrap);
  const width = Math.max(1, Math.min(text.boxW ?? canvasW, canvasW));
  const height = Math.max(1, lines.length * lh + 4);
  const cv = createCanvas(width, height);
  const x = cv.getContext('2d');
  x.font = font;
  x.fillStyle = `rgb(${text.color[0]},${text.color[1]},${text.color[2]})`;
  x.textAlign = (text.align ?? 'left') as CanvasTextAlign;
  x.textBaseline = 'top';
  lines.forEach((line, li) => {
    const tx = text.align === 'center' ? width / 2 : text.align === 'right' ? width : 0;
    x.fillText(line, tx, li * lh + 2);
  });
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, cv.toBuffer('image/png'));
  return lines.length;
}
