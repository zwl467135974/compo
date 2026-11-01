import { readFileSync, writeFileSync } from 'node:fs';
let zh = readFileSync('docs/ROADMAP.zh-CN.md', 'utf8');
const before = (zh.match(/\uFFFD/g) || []).length;
zh = zh.replace(/`fill` \uFFFD+成逐字节一致/g, '`fill` 合成逐字节一致')
       .replace(/解\uFFFD+器对 Skia/g, '解码器对 Skia');
writeFileSync('docs/ROADMAP.zh-CN.md', zh);
const after = (zh.match(/\uFFFD/g) || []).length;
console.log('mojibake before', before, 'after', after);
