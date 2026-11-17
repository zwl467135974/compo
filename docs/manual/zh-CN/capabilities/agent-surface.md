---
id: agent-surface
kind: capability
status: done
family: batch
tool: compo_apply
ui: MCP：new / manifest / apply / asset_search / asset_import / cut_subject /
    render / export_psd / status / pack / unpack / stroke / face_paint /
    probe / face_grid
verify: compo validate <dir>
ps: PS 没有 agent 面；差别：桌面和 agent 共享同一套能力，只有效率不同。
---
# agent 工具面

## 什么时候用

15 个工具覆盖整个闭环：创建、读取、编辑、素材、抠图、渲染、交付、打包、
绘画（v2 + 人脸线）、验证（probe + 逐格网格）和状态查询。

## 三步上手

1. `compo_manifest` 读结构与 id
2. `compo_apply` 编辑，带 opId（**完整 op 表**——每个能力都
   format-first 落地，apply 就是 agent 的通用面）
3. `compo_render` 加 `compo_probe` / `compo_face_grid` 验收结果

## 领域组合

- `compo_cut_subject` — 一次调用出抠图
- `compo_stroke` — 笔刷族 headless（v2 笔画即数据）
- `compo_face_paint` — 人脸线全闭环原子批次：faceFit（实测轮廓）、
  faceRender、faceDetail、planStrokes（发丝/发缕/飞丝/反光条）、可选
  softenBoundary——opId 重放
- `compo_face_grid` — 逐格 ΔE 网格（照片图层 vs 渲染，最差格排序 +
  ASCII 热图）：人脸线客观的「哪里」

## 常见坑

- 编辑一律走 apply——不要手写 manifest.json
- 用 id 引用图层，不要用名字
- 每个 mutating 调用都带 opId：超时的调用重放，绝不双重应用

## 和 PS 的差别

PS 没有 agent 面；差别：桌面和 agent 共享同一套能力，只有效率不同。

## 验证

```
compo validate <dir>
```
