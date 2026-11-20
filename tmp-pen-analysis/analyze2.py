from PIL import Image
img = Image.open(r"D:\work\compo\demo\portrait.compo\compare-pen.png").convert("RGB")
W,H = img.size
px = img.load()
def is_dark(x,y,thr=128):
    r,g,b = px[x,y]
    return r<thr and g<thr and b<thr

# LEFT: row spans with gap detection to separate face vs ears
print("LEFT row spans (segments of consecutive dark, y in ear zone):")
for y in range(400, 580, 5):
    xs=[x for x in range(0,944) if is_dark(x,y)]
    if not xs: continue
    segs=[]; s=xs[0]; p=xs[0]
    for x in xs[1:]:
        if x-p>3:
            segs.append((s,p)); s=x
        p=x
    segs.append((s,p))
    print("  y=",y,segs)

# LEFT ear vertical extents: left ear = dark pixels x<280 and left of face; right ear x>660
# find connected separate protrusions: columns where dark appears above/below face boundary
# simpler: for x in 210..290 find y-extent of dark; for x in 650..715
def yext(x0,x1):
    ys=[y for y in range(0,H) for x in range(x0,x1) if is_dark(x,y)]
    return (min(ys),max(ys)) if ys else None
print("LEFT ear-left zone x217-230 y-extent:", yext(217,230))
print("LEFT ear-right zone x695-710 y-extent:", yext(695,710))

# RIGHT half: overall dark bbox
minx,maxx,miny,maxy = 10**9,-1,10**9,-1
for y in range(0,H):
    for x in range(984,W):
        if is_dark(x,y):
            if x<minx:minx=x
            if x>maxx:maxx=x
            if y<miny:miny=y
            if y>maxy:maxy=y
print("RIGHT dark bbox: x",minx,"-",maxx," y",miny,"-",maxy)

# RIGHT: per-row spans in the face zone (rows 100..660), to find face outline vs hair
# print segments every 20px
def segs_at(y, x0=984, x1=W, gap=3):
    xs=[x for x in range(x0,x1) if is_dark(x,y)]
    if not xs: return []
    segs=[]; s=xs[0]; p=xs[0]
    for x in xs[1:]:
        if x-p>gap:
            segs.append((s,p)); s=x
        p=x
    segs.append((s,p))
    return segs
print("RIGHT row segments every 40px:")
for y in range(0, 700, 40):
    print("  y=",y,segs_at(y))
