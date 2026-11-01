const { spawnSync } = require('child_process');
const fs = require('fs');
const { loadImage } = require('@napi-rs/canvas');
const RUST = 'engine-rs/target/release/compo-rs.exe';
const dir = '.probe/jpeg-corpus';
(async () => {
  let pass = 0, fail = 0;
  for (const f of fs.readdirSync(dir).filter((f) => f.endsWith('.jpg'))) {
    const name = f.replace(/\.jpg$/, '');
    const img = await loadImage(dir + '/' + f);
    const r = spawnSync(RUST, ['__jpeg', dir + '/' + f, dir + '/rs-' + name + '.rgba'], { encoding: 'utf8' });
    if (r.status !== 0) { console.log('ERR ', name, (r.stderr || r.stdout).trim().slice(0, 70)); fail++; continue; }
    const a = fs.readFileSync(dir + '/skia-rgba/' + name + '.rgba');
    const b = fs.readFileSync(dir + '/rs-' + name + '.rgba');
    if (a.length !== b.length) { console.log('SIZE', name, a.length, b.length); fail++; continue; }
    let max = 0, n = 0, first = -1;
    for (let i = 0; i < a.length; i += 4) {
      for (let c = 0; c < 3; c++) {
        const d = Math.abs(a[i + c] - b[i + c]);
        if (d > 0) { n++; if (first < 0) first = i / 4; }
        if (d > max) max = d;
      }
    }
    if (max === 0) { console.log('ok  ', name, img.width + 'x' + img.height); pass++; }
    else { console.log('DIFF', name, 'max', max, 'on', n, 'channels, first@', first % img.width + ',' + Math.floor(first / img.width)); fail++; }
  }
  console.log(pass + ' exact, ' + fail + ' differing');
})();
