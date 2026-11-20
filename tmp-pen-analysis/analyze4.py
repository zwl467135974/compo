from PIL import Image
img = Image.open(r"D:\work\compo\demo\portrait.compo\compare-pen.png").convert("RGB")
W,H = img.size
px = img.load()
def gray(x,y): 
    r,g,b=px[x,y]; return (r+g+b)//3

# trace dark curve: for each y, segments with min-gray and x-range, left side x 1180..1470, right side mirror
def segs(y,x0,x1,thr=210):
    xs=[x for x in range(x0,x1) if gray(x,y)<thr]
    if not xs: return []
    out=[];s=xs[0];p=xs[0]
    for x in xs[1:]:
        if x-p>2: out.append((s,p)); s=x
        p=x
    out.append((s,p))
    return [(a,b,min(gray(x,y) for x in range(a,b+1))) for a,b in out]

print("== left-side lines y=90..340 step 10 (x 1190..1440): (xmin,xmax,mingray) ==")
for y in range(90,341,10):
    print(" y=",y, segs(y,1190,1440))
print()
print("== fine: y=240..340 step 2 ==")
for y in range(240,341,2):
    print(" y=",y, segs(y,1190,1440))
