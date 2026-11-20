from PIL import Image, ImageDraw
img = Image.open(r"D:\work\compo\demo\portrait.compo\compare-pen.png").convert("RGB")
W,H = img.size
px = img.load()
def is_darkL(x,y,thr=128):
    r,g,b = px[x,y]; return r<thr and g<thr and b<thr

# overlay: left silhouette edge translated (+988,-83) onto right half, in red
ov = img.copy()
d = ImageDraw.Draw(ov)
for y in range(0,H):
    for x in range(0,944):
        if is_darkL(x,y):
            # edge = has a non-dark 4-neighbour
            if (not is_darkL(x-1,y)) or (not is_darkL(x+1,y)) or (not is_darkL(x,y-1)) or (not is_darkL(x,y+1)):
                nx,ny = x+988, y-83
                if 0<=nx<W and 0<=ny<H:
                    d.point((nx,ny), fill=(255,0,0))
ov.save(r"D:\work\compo\tmp-pen-analysis\overlay.png")

# grid crop helper: crop + gridlines every 25px labeled in original coords
def gridcrop(box, scale, out):
    c = img.crop(box).resize(((box[2]-box[0])*scale,(box[3]-box[1])*scale), Image.NEAREST)
    d = ImageDraw.Draw(c)
    for gx in range(box[0]//25*25, box[2]+1, 25):
        X=(gx-box[0])*scale
        d.line([(X,0),(X,c.size[1])], fill=(0,160,255), width=1)
        d.text((X+2,2), str(gx), fill=(255,0,0))
    for gy in range(box[1]//25*25, box[3]+1, 25):
        Y=(gy-box[1])*scale
        d.line([(0,Y),(c.size[0],Y)], fill=(0,160,255), width=1)
        d.text((2,Y+2), str(gy), fill=(255,0,0))
    c.save(out)

gridcrop((1300,300,1620,400), 3, r"D:\work\compo\tmp-pen-analysis\eyes3x.png")   # eyes+brows
gridcrop((1240,560,1720,680), 2, r"D:\work\compo\tmp-pen-analysis\chin2x.png")   # bottom cut
gridcrop((1150,330,1300,500), 3, r"D:\work\compo\tmp-pen-analysis\lear3x.png")   # left ear
print("saved")
