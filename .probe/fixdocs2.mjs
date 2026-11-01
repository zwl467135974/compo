import { readFileSync, writeFileSync } from 'node:fs';
const en = readFileSync('docs/ROADMAP.md', 'utf8');
const enOld = en.slice(en.indexOf('**R2 remainder (honest list'), en.indexOf('## 2026-10-31 campaign decision'));
const enNew = `**R2 remainder after the affine + fill increment (R2.14):** rotated/flipped
layers now render through the general affine draw (90° and flips exact;
arbitrary angles exact in the interior) and \`fill\` synthesis is
byte-identical. What stands between the Rust engine and the full current
capability is three items: (1) **the AAA rasterizer port** — Skia's
analytic anti-aliasing accumulates straight-edge coverage in fixed point
and lands up to ~21/255 BELOW the exact polygon area (measured on a plain
rotated solid rect); the same single port makes rotated-layer edges and
the ellipse fill (conics flattened, then AAA) bit-exact; (2) **GIF
staging** — a verbatim port of the hand-rolled src/gif.ts decoder (pure
TS, exact by construction); (3) **JPEG imageSource** — a decoder gated
against Skia's libjpeg-turbo (islow IDCT + fancy upsampling) output.

`;
writeFileSync('docs/ROADMAP.md', en.replace(enOld, enNew));
const zh = readFileSync('docs/ROADMAP.zh-CN.md', 'utf8');
const zhOld = zh.slice(zh.indexOf('**R2 尾巴（诚实清单'), zh.indexOf('## 2026-10-31 战役���策'));
const zhNew = `**仿射 + fill 增量（R2.14）之后的 R2 尾巴：** 旋转/翻转图层已走通用
仿射绘制（90° 与翻转精确；任意角度内部精确），\`fill\` 合成逐字节一致。
Rust 引擎与"完整当前能力"之间只剩三项：(1) **AAA 光栅化器移植**——Skia
的解析抗锯齿用定点累积直线边缘覆盖，结果比精确多边形面积系统性**低**
最多约 21/255（在纯色旋转矩形上实测）；同一个移植同时让旋转图层边缘和
椭圆填充（圆��曲线展平后 AAA）位级精确；(2) **GIF 暂存**——逐行移植
手写的 src/gif.ts 解码器（纯 TS，按构造精确）；(3) **JPEG imageSource**——
解码器对 Skia 的 libjpeg-turbo（islow IDCT + fancy 上采样）输出设门。

`;
writeFileSync('docs/ROADMAP.zh-CN.md', zh.replace(zhOld, zhNew));
console.log('en', enOld.length > 0 && readFileSync('docs/ROADMAP.md', 'utf8').includes('R2.14'), 'zh', zhOld.length > 0 && readFileSync('docs/ROADMAP.zh-CN.md', 'utf8').includes('R2.14'));
