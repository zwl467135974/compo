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

## The quality bar 质量标准 (2026-11-08, earned by ecommerce-listing; owner-set)

Every direction's corpus training runs at THIS bar — it is what turned
the first direction from "instrument-green, human-rejected" into
delivery-grade. The rules:

1. **Image-by-image owner gate 人审门** — instruments never suffice.
   Every deliverable is visually inspected against its RAW material
   before closure. The defect classes only this catches: flattened
   texture (a fix that removed detail), wrong-subject content (the
   trouser leg shipped as product), baked spill read as "light wrap".
2. **Real thresholds 真阈值** — every instrument clause runs at its real
   value. Disabling a clause to make a route pass (`--fringe-max 1`) is
   a false closure. Exemptions exist only for the documented
   undecidable class (bg ≡ product color family), and land WITH visual
   evidence in the run record.
3. **The detail-preservation ladder 细节保留阶梯** (the 无中生有
   capability ladder): **desat-preserve** (the contamination is chroma;
   the raw's luminance structure survives → remove chroma only, keep V)
   → **recolor** (thin bands where the neighbor IS the surface) →
   **heal** (the engine's multi-scale PatchMatch, for genuinely blown
   regions with no structure to keep). Always diff against the RAW
   before judging a fix done — a fix that removes detail is a defect.
4. **Latest-inputs rule 最新输入** — a task consumes the latest upstream
   deliverables; drivers parameterize input dates; downstream re-runs
   when upstream fixes land. A hardcoded stale input silently
   invalidates every downstream PASS.
5. **Route honesty 路线诚实** — a retired route's outputs never
   masquerade as current; the adopted route's deliverables ARE the
   corpus files, and a route change re-opens the tasks that consumed
   the old outputs.
6. **Attribution discipline 归因纪律** — every FAIL is a software
   defect (recorded to the fix queue) or a skill defect (recorded to
   training); no third excuse; nothing fixed mid-task unless it blocks
   the task entirely.
7. **Dated runs 带日期执行** — every run lands as
   `runs/<date>-<stem>/` with deliverable + verdict; the task's
   RECORDS.md carries the ladder table and every attribution.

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
