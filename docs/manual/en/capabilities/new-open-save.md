---
id: new-open-save
kind: capability
status: done
family: files
ui: 文件 › 新建… / 打开… / 保存 / 另存为…；启动页也有「新建/打开项目」
verify: compo validate <dir>
ps: Photoshop’s document model, but the save unit is a project folder; a PSD is a single file.
---
# New, open, save

## When to use it

The everyday entry point. A project is a folder: manifest.json plus images/.

## Three steps

1. New: set the canvas size
2. Open: pick a project folder (not an image)
3. Save: writes the manifest and any changed images back

## Parameters

No standalone parameters — use the tool options bar or the menu value.

## Traps

- A project folder can be copied or zipped whole — nothing points outside it
- Save As copies the image assets, so the project grows

## Difference from Photoshop

Photoshop’s document model, but the save unit is a project folder; a PSD is a single file.

## Verify

```
compo validate <dir>
```
