# corpus/ — the task corpus 任务语料库

[English](README.md) | [中文](README.zh-CN.md)

The task-corpus campaign's working tree (origin:
[docs/task-corpus-2026-10-31.md](../docs/task-corpus-2026-10-31.md);
map: [docs/occupation-map.md](../docs/occupation-map.md)). One directory
per direction; inside a direction, one directory per task card.

任务语料战役的工作树。一个方向一个目录;方向内一张任务卡一个目录。

```
corpus/
  README.md / README.zh-CN.md      this file 本文件
  <direction>/                     e.g. ecommerce-listing
    README.md / README.zh-CN.md    direction doc: task inventory, spec
                                   digest, sources 方向文档:任务清单、
                                   规范摘要、素材源
    materials/
      raw/                         verified inputs 已验原始素材
      reference/                   deliverable references 交付参照
    <task-id>/                     one task card 任务卡
      TASK.md                      task, acceptance, attribution
      project/                     compo manifest fixture 工程夹具
      runs/                        dated execution records 执行记录
```

## Standing rules 长效规则

1. A material enters `materials/` only after registration (source URL,
   license label, sha256) — see each `MATERIALS.md`.
2. License labels: `cc0` · `pexels` · `unsplash` · `self-made` ·
   `tutorial-derived`(逐个核对作者授权)· `reference-only`(仅参照,
   不得二次分发).
3. A task card lands with materials + acceptance instrument, or it does
   not land (origin-note rule).
4. Every run in `runs/` is dated and ends with an attribution: software
   defect (→ fix, link the commit) or skill defect (→ train, link the
   skill file).
5. Binaries stay small (raw photos ≤ a few MB). If volumes grow we move
   to git-lfs; decide then.
6. Bilingual like the rest of the docs, same commit.
