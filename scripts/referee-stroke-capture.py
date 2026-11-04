# Capture psd-tools' own stroke path for the 策略谋划 layer: coverage, inside
# share, traced shape, bbox — via its parsed descriptor, not a hand-built one.
import numpy as np
from psd_tools import PSDImage
import importlib
C = importlib.import_module('psd_tools.composite.composite')
from psd_tools.composite.effects import stroke_bbox, draw_stroke_effect_split

CAP = {}
orig = C.Compositor._add_stroke_effects
def patched(self, layer, shape, canvas, outer, traces_mask):
    if getattr(layer, 'name', None) == '策略谋划' and 'coverage' not in CAP:
        for effect in C._readable(layer, 'stroke'):
            bbox = stroke_bbox(layer.bbox, effect.descriptor, layer._psd._max_alloc_bytes)
            sib = self._trace_shape(layer, bbox, shape, traces_mask)
            color, mask, inside = draw_stroke_effect_split(bbox, sib, effect.descriptor, layer._psd)
            h, w = bbox[3] - bbox[1], bbox[2] - bbox[0]
            if isinstance(sib, np.ndarray):
                sh = sib[:, :, 0]
            else:
                sh = np.full((h, w), float(sib), dtype=np.float32)
            CAP['bbox'] = np.array(bbox)
            CAP['coverage'] = mask[:, :, 0]
            CAP['inside'] = inside[:, :, 0]
            CAP['shape'] = sh
            CAP['color'] = color[:, :, 0] if color.ndim == 3 and color.shape[2] == 1 else color
            print('captured bbox', bbox, 'coverage sum', float(mask.sum()), 'shape sum', float(sh.sum()))
    return orig(self, layer, shape, canvas, outer, traces_mask)
C.Compositor._add_stroke_effects = patched

psd = PSDImage.open(r'materials\d1-resave\我超勇猛.psb')
img = psd.composite(force=True, color=1.0, alpha=1.0)
img.save(r'.probe\referee-full.png')
print('composited', img.size)
np.savez_compressed(r'.probe\referee-stroke.npz', **CAP)
print('saved npz')
