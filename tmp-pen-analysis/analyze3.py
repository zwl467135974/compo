from PIL import Image
img = Image.open(r"D:\work\compo\demo\portrait.compo\compare-pen.png").convert("RGB")
W,H = img.size
px = img.load()
def gray(x,y):
    r,g,b = px[x,y]
    return (r+g+b)//3
def segs_at(y, x0=984, x1=W, gap=3, thr=200):
    xs=[x for x in range(x0,x1) if gray(x,y)<thr]
    if not xs: return []
    segs=[]; s=xs[0]; p=xs[0]
    for x in xs[1:]:
        if x-p>gap: segs.append((s,p)); s=x
        p=x
    segs.append((s,p))
    return segs

print("== forehead/face-apex zone, rows 100..330 every 10 (thr200) ==")
for y in range(100,331,10):
    print(" y=",y,segs_at(y))
print()
print("== chin/bottom zone rows 590..660 every 4 (thr200) ==")
for y in range(590,661,4):
    print(" y=",y,segs_at(y))
print()
print("== ear zones rows 350..500 every 6, restricted ==")
for y in range(350,501,6):
    print(" y=",y,"L-ear:",segs_at(y,1150,1300)," R-ear:",segs_at(y,1600,1700))
print()
# columns through chin: for x in 1300..1620 step 40, list dark y-extents below y=560
print("== columns y-extent below 560 (thr200) ==")
for x in range(1300,1621,40):
    ys=[y for y in range(560,700) if gray(x,y)<200]
    # group
    groups=[]
    if ys:
        s=ys[0];p=ys[0]
        for y in ys[1:]:
            if y-p>3: groups.append((s,p)); s=y
            p=y
        groups.append((s,p))
    print(" x=",x,groups)
