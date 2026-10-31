# corpus/ —— 任务语料库

[English](README.md) | [中文](README.zh-CN.md)

任务语料战役的工作树(源头:
[docs/task-corpus-2026-10-31.zh-CN.md](../docs/task-corpus-2026-10-31.zh-CN.md);
图谱:[docs/occupation-map.zh-CN.md](../docs/occupation-map.zh-CN.md))。
一个方向一个目录;方向内一张任务卡一个目录。

```
corpus/
  README.md / README.zh-CN.md      本文件
  <direction>/                     如 ecommerce-listing
    README.md / README.zh-CN.md    方向文档:任务清单、规范摘要、素材源
    materials/
      raw/                         已验原始素材
      reference/                   交付参照
    <task-id>/                     一张任务卡
      TASK.md                      任务、验收、归因
      project/                     compo manifest 夹具
      runs/                        带日期的执行记录
```

## 长效规则

1. 素材先登记(来源 URL、授权标签、sha256)再进 `materials/`——见各
   目录的 `MATERIALS.md`。
2. 授权标签:`cc0` · `pexels` · `unsplash` · `self-made` ·
   `tutorial-derived`(逐个核对作者授权)· `reference-only`(仅参照,
   不得二次分发)。
3. 任务卡带素材、带验收手段才算落地,否则不算(源头规则)。
4. `runs/` 里每次执行都带日期,并以归因收尾:软件缺陷(→ 修,链到
   提交)或技能缺陷(→ 练,链到技能文件)。
5. 二进制保持小体量(原始照片每张几 MB 内)。体量增大后转 git-lfs,
   届时再定。
6. 与 docs/ 其余部分一致:双语,同一提交。
