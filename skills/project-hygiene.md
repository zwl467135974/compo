---
name: project-hygiene
description: When a project folder has grown: layers deleted, imports replaced, stages that read each other's files.
---

# Project hygiene: the image files the manifest does not name

**Tool:** `compo_prune`
**UI:** 文件 › 「项目卫生…」
**Photoshop:** Photoshop's file holds everything in one document, so it has no orphan problem — and no way to see what a folder-based project is carrying. Here the listing is a command, on both surfaces.

## When
When a project folder has grown: layers deleted, imports replaced, stages that read each other's files. The portrait's folder held twelve image files no manifest field named.

## Steps
1. Look: `compo prune <dir>` (or `compo_prune`) lists every file under `images/` that no manifest field names, largest first, with its date
2. Decide, file by file. The manifest names layer pixels, masks (disabled ones too), pattern tiles, smart-object originals, animation frames, spot channels and the revisions' overlays — everything else under `images/` is listed, but listed does not mean junk
3. Delete what you decided is junk: `compo prune <dir> --delete`, or `delete: true` on the tool — it removes what is listed and nothing else In the editor, 文件 › 「项目卫生…」 is the same list with a tick box per file and 删除所选 for the ticked ones. It reads the document in memory, so a layer not saved yet keeps its file.

## Traps
- **A file the manifest does not name may be an input.** The portrait's twelve were nine leftovers and three files the stroke stage read as files. That is why listing is the command and deleting is a second step
- Only inside `images/`: a path that would climb out is refused before anything is removed, and the manifest is never a candidate. Files beside the project are the owner's — the command does not judge them
- Run it when no batch is in flight: a batch writes its files before its manifest lands, and an in-flight file looks unreferenced for a moment
- Deleting cannot be undone. `snapshots/` is never touched, and a history snapshot that kept a layer's old bytes still holds them after a cleanup

## Verify
```
compo prune <dir>
```

After a cleanup it answers `every file under images/ is named by the
manifest`, and `compo validate <dir>` still passes.
