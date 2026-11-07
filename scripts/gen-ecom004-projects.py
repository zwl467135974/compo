# Generate the 6 SKU projects: proj-skuN = 600x700, base-product (hue-rotated
# via a hue-saturation adjustment layer) + the name strip N below.
import json, os, shutil

d = 'cases/task-corpus/ecom-004'
for n in range(6):
    proj = f'{d}/proj-sku{n}'
    os.makedirs(f'{proj}/images', exist_ok=True)
    shutil.copy(f'{d}/materials/base-product.png', f'{proj}/images/product.png')
    shutil.copy(f'{d}/materials/name-strip-{n}.png', f'{proj}/images/strip.png')
    manifest = {
        "format": "compo-project", "version": 3,
        "canvas": {"width": 600, "height": 700},
        "layers": [
            {"id": "bg", "kind": "image", "name": "bg", "imageFile": "images/white.png",
             "transform": {"x": 0, "y": 0}},
            {"id": "product", "kind": "image", "name": "product", "imageFile": "images/product.png",
             "transform": {"x": 0, "y": 0}},
            {"id": "hue", "kind": "adjustment", "name": f"hue-{n*60}",
             "adjustment": {"type": "hue-saturation", "hue": n * 60, "saturation": 0, "lightness": 0}},
            {"id": "strip", "kind": "image", "name": "strip", "imageFile": "images/strip.png",
             "transform": {"x": 0, "y": 600}},
        ],
    }
    json.dump(manifest, open(f'{proj}/manifest.json', 'w'), ensure_ascii=False, indent=1)
    # the white bg (a flat PNG)
    from PIL import Image
    Image.new('RGB', (600, 700), (255, 255, 255)).save(f'{proj}/images/white.png')
print('6 projects written')
