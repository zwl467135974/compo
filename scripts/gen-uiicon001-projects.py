# Generate the 12 export projects: icons/<name>@Nx.png = the icon at 64*N.
import os, shutil
d = 'cases/task-corpus/uiicon-001'
for name in ('gear', 'heart', 'star', 'chat'):
    for n, size in ((1, 64), (2, 128), (3, 192)):
        proj = f'{d}/icons/proj-{name}-{n}x'
        os.makedirs(f'{proj}/images', exist_ok=True)
        shutil.copy(f'{d}/materials/{name}@1x.png', f'{proj}/images/icon.png')
        manifest = {
            "format": "compo-project", "version": 3,
            "canvas": {"width": size, "height": size},
            "layers": [
                {"id": "icon", "kind": "image", "name": name, "imageFile": "images/icon.png",
                 "transform": {"x": 0, "y": 0, "width": size, "height": size}},
            ],
        }
        import json
        json.dump(manifest, open(f'{proj}/manifest.json', 'w'), indent=1)
print('12 export projects written')
