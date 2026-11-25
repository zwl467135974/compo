---
id: cli-apply
kind: capability
status: done
family: batch
tool: compo_apply
ui: `compo apply <dir> <ops.json | -> [--dry-run] [--preview [out.png]] [--thumbs N] [--maps N]`；MCP `compo_apply`
verify: compo validate <dir>
ps: PS 的「动作/批处理」；差别：ops 是数据不是录制，可复现、可版本控制。
---
# 批量编辑：compo apply

## 什么时候用

一次提交一批结构改动，要么全成要么全不改。agent 的主要编辑入口。回复是一份回执——改了什么、写了什么、每个改动的图层长什么样——试运行则在什么都还没保存时给出同样的回答。

## 三步上手

1. 写一个 ops 数组（JSON 文件，或用 `-` 读标准输入）
2. `compo apply dir ops.json`——这批改动重做代价大时，先加 `--dry-run --preview preview.png`
3. 读报告：`touched`、`removed`、`written` 和逐层回执；再用 `compo probe` 取精确像素

## 参数怎么选

- `--dry-run` / `dryRun: true`——在临时副本上跑，什么都不保存
- `--preview [out]` / `preview: true`——把结果也渲染出来：写到 `out`，或经 MCP 作为图像返回（≤ 1024 px）
- `--thumbs N`、`--maps N` / `thumbs: N`——像素或蒙版被写入的图层的逐层图像数量（默认 4，0 为不附）

## 常见坑

- 任何一个 op 失败，整批回滚
- 引用不存在的图层 id 会直接失败
- 前面的 op 写出的图片文件，在后面的 op 失败后仍留在磁盘上——回滚的是清单
- `updateLayer` 补丁里的 `null` 表示清除该字段；经 JSON 解除剪贴只有这一条路
- 组用 `addLayer { layer: { id, kind: "image", isGroup: true } }` 创建，不带像素

## 和 PS 的差别

PS 的「动作/批处理」；差别：ops 是数据不是录制，可复现、可版本控制。

## 验证

```
compo validate <dir>
```

报告里的 `written` 就是这一批产出的文件；像素用 `compo probe` 读。
