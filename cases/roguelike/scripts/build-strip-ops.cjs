// Emits a compo ops batch that lays a combo-segment's frames into a horizontal
// strip — the QA sheet the roguelike project assembles by hand today.
//
// usage: node build-strip-ops.cjs <framesDir> <prefix> <frameCount> [frameW=256] [frameH=256] > ops.json
//   framesDir  e.g. .../assets/characters/player/combo/spell_qi
//   prefix     e.g. seg0_ | seg0_down_ | seg0_up_
// NB: compo v1 validation requires explicit transform.width/height even for
// natural-size placement — measure the frames once and pass exact dims.
const path = require('node:path');

const [dir, prefix, countArg, wArg, hArg] = process.argv.slice(2);
if (!dir || !prefix || !countArg) {
  console.error('usage: node build-strip-ops.cjs <framesDir> <prefix> <frameCount> [frameW=256] [frameH=256]');
  process.exit(1);
}
const count = Number(countArg);
const frameW = Number(wArg ?? 256);
const frameH = Number(hArg ?? 256);

const ops = Array.from({ length: count }, (_, i) => ({
  op: 'addLayer',
  layer: {
    id: `f${String(i).padStart(2, '0')}`,
    kind: 'image',
    transform: { x: i * frameW, y: 0, width: frameW, height: frameH },
  },
  imageSource: path.join(dir, `${prefix}f${i}.png`),
}));

process.stdout.write(JSON.stringify(ops, null, 2) + '\n');
