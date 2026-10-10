// Inventory the roguelike icon tree: exact on-disk filenames, dimensions, sizes.
// Ground truth for the variant exercise — readdirSync reveals real names
// (guards against shell/terminal encoding lying about CJK filenames).
const fs = require('node:fs');
const path = require('node:path');

const root = process.argv[2];
if (!root) {
  console.error('usage: node inventory-icons.cjs <icons-dir>');
  process.exit(1);
}

const files = [];
(function walk(d) {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p);
    else files.push(p);
  }
})(root);

for (const p of files) {
  const b = fs.readFileSync(p);
  const rec = {
    rel: path.relative(root, p).split(path.sep).join('/'),
    w: b.readUInt32BE(16),
    h: b.readUInt32BE(20),
    kb: Math.round(b.length / 1024),
  };
  console.log(JSON.stringify(rec));
}
console.error(`${files.length} files`);
