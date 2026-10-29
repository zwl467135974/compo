# -*- coding: utf-8 -*-
"""Convert fetched lensfun XML files into a compact JSON lens database.

Keeps: maker/model/cropfactor + per-focal distortion (all models),
TCA (poly3), and ONE vignetting entry per focal (widest aperture at
distance 1000 — the strongest vignette case). Source data is lensfun's,
CC-BY-SA-3.0; the attribution lives in the JSON header and NOTICE.
"""
import json
import os
import re
import sys
import xml.etree.ElementTree as ET

SRC = 'tmp/lensfun'
out_lenses = []

for fn in sorted(os.listdir(SRC)):
    if not fn.endswith('.xml'):
        continue
    path = os.path.join(SRC, fn)
    try:
        root = ET.parse(path).getroot()
    except ET.ParseError as e:
        print(f'skip {fn}: {e}', file=sys.stderr)
        continue
    for lens in root.findall('lens'):
        maker = (lens.findtext('maker') or '').strip()
        model = (lens.findtext('model') or '').strip()
        if not maker or not model:
            continue
        crop = lens.findtext('cropfactor')
        cal = lens.find('calibration')
        if cal is None:
            continue
        dist = []
        tca = []
        vig = {}
        for d in cal.findall('distortion'):
            f = d.get('focal')
            m = d.get('model')
            if not f or not m:
                continue
            try:
                fv = float(f)
            except ValueError:
                continue
            if m == 'ptlens':
                dist.append([fv, 0, float(d.get('a', 0)), float(d.get('b', 0)), float(d.get('c', 0))])
            elif m == 'poly3':
                dist.append([fv, 1, float(d.get('k1', 0))])
            elif m == 'poly5':
                dist.append([fv, 2, float(d.get('k1', 0)), float(d.get('k2', 0))])
            else:
                continue
        for t in cal.findall('tca'):
            f = t.get('focal')
            if not f or t.get('model') != 'poly3':
                continue
            try:
                fv = float(f)
            except ValueError:
                continue
            tca.append([fv, float(t.get('vr', 1)), float(t.get('vb', 1)),
                        float(t.get('br', 0)), float(t.get('bb', 0))])
        for v in cal.findall('vignetting'):
            if v.get('model') != 'pa':
                continue
            f = v.get('focal')
            ap = v.get('aperture')
            dist_ = v.get('distance')
            if not f or not ap:
                continue
            try:
                fv = float(f)
                av = float(ap)
            except ValueError:
                continue
            # keep the widest aperture at the farthest distance per focal
            if dist_ not in ('1000', 'infinity', None):
                continue
            key = fv
            cur = vig.get(key)
            if cur is None or av < cur[0]:
                vig[key] = (av, float(v.get('k1', 0)), float(v.get('k2', 0)), float(v.get('k3', 0)))
        if not dist and not tca and not vig:
            continue
        entry = {
            'm': maker,
            'n': model,
            **({'c': float(crop)} if crop else {}),
        }
        if dist:
            dist.sort(key=lambda q: q[0])
            entry['d'] = dist
        if tca:
            tca.sort(key=lambda q: q[0])
            entry['t'] = tca
        if vig:
            entry['v'] = [[k] + list(rest) for k, (ap, *rest) in sorted(vig.items())]
        out_lenses.append(entry)

db = {
    '_source': 'lensfun database (https://lensfun.github.io) — data under CC-BY-SA-3.0, see NOTICE.md',
    '_fetched': '2026-10-29',
    '_models': 'distortion: 0=ptlens(a,b,c) 1=poly3(k1) 2=poly5(k1,k2); tca poly3 per red/blue; vignette pa(k1,k2,k3) widest aperture',
    'lenses': out_lenses,
}
with open('data/lensfun.json', 'w', encoding='utf-8') as f:
    json.dump(db, f, ensure_ascii=False, separators=(',', ':'))
print(f'lenses with calibration: {len(out_lenses)}')
print(f'size: {os.path.getsize("data/lensfun.json") / 1e6:.2f} MB')
