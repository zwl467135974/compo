from PIL import Image
img = Image.open(r"D:\work\compo\demo\portrait.compo\compare-pen.png").convert("RGB")
W,H = img.size
px = img.load()
def gray(x,y):
    r,g,b=px[x,y]; return (r+g+b)//3
def segs(y,x0,x1,thr=210):
    xs=[x for x in range(x0,x1) if gray(x,y)<thr]
    if not xs: return []
    out=[];s=xs[0];p=xs[0]
    for x in xs[1:]:
        if x-p>2: out.append((s,p)); s=x
        p=x
    out.append((s,p))
    return [(a,b,min(gray(x,y) for x in range(a,b+1))) for a,b in out]

print("== LEFT EYE x1320-1420, y=314..376 step 2 ==")
for y in range(314,377,2):
    print(" y=",y, segs(y,1320,1420))
print()
print("== RIGHT EYE x1495-1600, y=314..376 step 2 ==")
for y in range(314,377,2):
    print(" y=",y, segs(y,1495,1600))
print()
print("== NOSE/MOUTH center x1400-1515, y=400..560 step 5 ==")
for y in range(400,561,5):
    print(" y=",y, segs(y,1400,1515))
