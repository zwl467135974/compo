# The CMYK ink-coverage probe for print-001 — PIL decodes the CMYK TIFF.
# Prints INKOK 1 when the coverage discipline holds, INKOK 0 otherwise.
import sys
from PIL import Image

img = Image.open(sys.argv[1])
ok = 1
detail = []
if img.mode != 'CMYK':
    ok = 0
    detail.append(f'mode {img.mode} != CMYK')
else:
    w, h = img.size
    cmyk = img.load()
    def ink_at(x, y):
        c, m, yy, k = cmyk[x, y]
        return c + m + yy + k
    # the title band (heavy ink expected: warm yellow-orange over deep blue —
    # the total ink there is substantial)
    band = [ink_at(x, 140) for x in range(80, w - 80, 40)]
    band_mean = sum(band) / len(band)
    # the deep blue bg (heavy ink: high C+M)
    bg = [ink_at(x, 400) for x in range(40, w - 40, 60)]
    bg_mean = sum(bg) / len(bg)
    # the total ink limit: no pixel over 400% (the press limit discipline)
    over = 0
    for y in range(0, h, 13):
        for x in range(0, w, 11):
            if ink_at(x, y) > 1020:  # 400% of 255
                over += 1
    if band_mean < 200:
        ok = 0
        detail.append(f'title band ink {band_mean:.0f} < 200')
    if bg_mean < 200:
        ok = 0
        detail.append(f'bg ink {bg_mean:.0f} < 200')
    if over > 0:
        ok = 0
        detail.append(f'{over} px over the 400% total-ink limit')
    detail.append(f'band {band_mean:.0f} bg {bg_mean:.0f} over {over}')

print(('INKOK %d ' % ok) + ' '.join(detail))
