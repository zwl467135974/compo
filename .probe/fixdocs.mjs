import { readFileSync, writeFileSync } from 'node:fs';
// 1. English file: fill the eaten backtick terms
let en = readFileSync('docs/ROADMAP.md', 'utf8');
en = en.replace('**R3 (ML matte) closed**:  runs the bundled models', '**R3 (ML matte) closed**: `compo-rs cut-subject` runs the bundled models')
       .replace("pinned by the raw-tensor diff: ort's  is ORT_ENABLE_LAYOUT", "pinned by the raw-tensor diff: ort's `Level3` is ORT_ENABLE_LAYOUT")
       .replace('pixels on one mask the batch then replaces), importImage/replaceImage\n synthesis', 'pixels on one mask the batch then replaces), importImage/replaceImage\n`fill` synthesis');
writeFileSync('docs/ROADMAP.md', en);
// 2. zh file: drop the English block that landed there, fix terms
let zh = readFileSync('docs/ROADMAP.zh-CN.md', 'utf8');
const enStart = zh.indexOf('## 2026-11-01 R2 CLOSED (byte-exact)');
const zhStart = zh.indexOf('## 2026-11-01 R2 关闭');
if (enStart >= 0 && zhStart > enStart) zh = zh.slice(0, enStart) + zh.slice(zhStart);
zh = zh.replace('**R3（ML 抠图）关闭**： 通过 onnxruntime-node 自带的', '**R3（ML 抠图）关闭**：`compo-rs cut-subject` 通过 onnxruntime-node 自带的')
       .replace('raw 张量对比钉出两颗雷：ort 的  是 ORT_ENABLE_LAYOUT', 'raw 张量对比钉出两颗雷：ort 的 `Level3` 是 ORT_ENABLE_LAYOUT')
       .replace('importImage/replaceImage 的  合成', 'importImage/replaceImage 的 `fill` 合成');
writeFileSync('docs/ROADMAP.zh-CN.md', zh);
console.log('en ok:', !en.includes('closed**:  runs'), '| zh english block removed:', !zh.includes('R2 CLOSED (byte-exact)'), '| zh terms:', zh.includes('`compo-rs cut-subject`') && zh.includes('`Level3`') && zh.includes('`fill` 合成'));
