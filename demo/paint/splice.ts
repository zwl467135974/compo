// splice: replace a block of a file between two marker strings with the
// contents of another file. Usage: npx tsx demo/paint/splice.ts <file> <startMarker> <endMarker> <replacementFile>
import { readFileSync, writeFileSync } from 'node:fs';
const [file, startMarker, endMarker, repl] = process.argv.slice(2);
let s = readFileSync(file, 'utf8');
const a = s.indexOf(startMarker), b = s.indexOf(endMarker, a + 1);
if (a < 0 || b < 0) throw new Error(`markers not found in ${file}: "${startMarker}" (${a}) / "${endMarker}" (${b})`);
s = s.slice(0, a) + readFileSync(repl, 'utf8') + s.slice(b);
writeFileSync(file, s);
console.log('spliced', file, 'chars', a, '..', b);
