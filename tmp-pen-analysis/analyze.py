from PIL import Image
import sys
img = Image.open(r"D:\work\compo\demo\portrait.compo\compare-pen.png").convert("RGB")
W,H = img.size
print("size:", img.size)
px = img.load()

def is_dark(x,y,thr=128):
    r,g,b = px[x,y]
    return r<thr and g<thr and b<thr

# ---- LEFT half: black silhouette ----
minx,maxx,miny,maxy = 10**9,-1,10**9,-1
for y in range(0,H):
    for x in range(0,944):
        if is_dark(x,y):
            if x<minx:minx=x
            if x>maxx:maxx=x
            if y<miny:miny=y
            if y>maxy:maxy=y
print("LEFT silhouette bbox: x",minx,"-",maxx," y",miny,"-",maxy, " w=",maxx-minx+1," h=",maxy-miny+1)

# per-row extents, downsampled
rows=[]
for y in range(miny,maxy+1,10):
    xs=[x for x in range(0,944) if is_dark(x,y)]
    if xs: rows.append((y,min(xs),max(xs),max(xs)-min(xs)+1))
print("LEFT per-row extents (y, xmin, xmax, width) every 10px:")
for r in rows: print("  ",r)

# per-column extents to find chin/top
cols=[]
for x in range(minx,maxx+1,10):
    ys=[y for y in range(0,H) if is_dark(x,y)]
    if ys: cols.append((x,min(ys),max(ys)))
# top of head: min y overall and where
top_xs=[x for x in range(0,944) if is_dark(x,miny)]
bot_xs=[x for x in range(0,944) if is_dark(x,maxy)]
print("LEFT top y=",miny,"at x",min(top_xs),"-",max(top_xs))
print("LEFT bottom y=",maxy,"at x",min(bot_xs),"-",max(bot_xs))
