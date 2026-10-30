---
name: new-open-save
description: The everyday entry point.
---

# New, open, save

**UI:** 文件 › 新建… / 打开… / 保存 / 另存为…；启动页也有「新建/打开项目」
**Photoshop:** Photoshop’s document model, but the save unit is a project folder; a PSD is a single file.

## When
The everyday entry point. A project is a folder: manifest.json plus images/.

## Steps
1. New: set the canvas size
2. Open: pick a project folder (not an image)
3. Save: writes the manifest and any changed images back

## Traps
- A project folder can be copied or zipped whole — nothing points outside it
- Save As copies the image assets, so the project grows

## Verify
```
compo validate <dir>
```
