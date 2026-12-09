---
id: locks-provenance
kind: capability
status: done
family: layers-blend
tool: compo_apply
ui: 图层面板的「锁定图层」开关；每一行上的来源标记（👤 owner · 未记录 · α agent）
verify: compo validate <dir>
ps: PS 的图层锁定；差别：这里的锁同样约束 agent 的批量 op，而且图层记着是谁做的——PS 没有这份记录。
---
# 有约束力的锁，和图层是谁做的

## 什么时候用

只要一批 op 会动到可能是 owner 做的图层。过去这个锁在 agent 这一面只是建议——画笔类 op 认它，`replaceImage`、`removeLayer`、`setMask` 照样穿过去——也没有任何地方记着一个图层里是谁的心血，于是 agent 的一条规则把 owner 手绘的耳朵轮廓切成了虚线。现在锁挡住每一个 op；是 owner 的、或可能是 owner 的图层，被整层改写之前要先问。

## 三步上手

1. 发送这一批。图层受保护时得到的是拒绝：什么都没写入
2. 读它——点名图层、为什么受保护、出路在哪
3. 看一眼这个图层（`compo_render` 带 `layers: ["id"]`），然后往上画；或者确实要整层改写时，带上 `force: true` 再发一次

## 参数怎么选

- 任何 op 上的 `force: true`——这一批声明：对受保护图层的这次改动是故意的。只管这一个 op：下一个动同一图层的 op 需要自己的那一份
- `layer.madeBy`——`"owner"`（在编辑器里建的，或认领的）或 `"agent"`（op 建的）。没有：无记录
- `layer.touchedBy`——还有谁写过它的像素或蒙版；编辑器加 `"owner"`，ops 加 `"agent"`
- 笔画记录上的 `by`——这一笔是谁加的
- 锁定的图层拒绝一切改动它像素、蒙版、位置或存在与否的 op；不透明度、混合、可见性、顺序、重命名仍然自由，解锁也自由（`updateLayer { id, patch: { locked: null } }`）
- 整层改写，所以在 owner 的、可能是 owner 的图层上被拒绝：`removeLayer`、`replaceImage`、`importImage` 覆盖它的文件、`setLayerAnimation`、`setMask`、`clearMask`、`setMaskSource`、`pathToMask`、`applyImage`、`calculations`、`refineMask`、`setStrokes`、`warp`、`contentAwareScale`、`contentAwareMove`、`frequencySeparate`、`cleanMatte`、`softenBoundary`、`applyLensProfile`。画笔、填充、`heal`、`convStrokes`、`liquify`、`puppetWarp` 和人脸类 op 不会被拒绝——它们是往图层里加东西。文件夹的 `removeLayer` 对里面的每一个图层都按这两条规则判一遍
- 编辑器里：「锁定图层」开关挡住绘制、变换、移动和删除；每一行有一个标记——👤 owner 的（在这里建的或画过的）、α agent 的、· 没有记录

## 常见坑

- 来源记录出现之前的文档里，所有图层都没有记录，而没有记录就是受保护：在和 owner 共用的文档里，它们大多确实是 owner 的。`force` 的意思是「确实是这个意思」，不是用来让报错消失的
- 没有记录、但其实是 agent 自己的图层，说一次就放行：`updateLayer { id, patch: { madeBy: "agent" }, force: true }`——改动受保护图层的记录同样受守卫
- 手写的清单没有记录。在夹具和脚本里写明图层是谁做的（`madeBy: "agent"`），否则每次整层改写都要带 `force`
- `compo_cut_subject` 是整体换蒙版：它接受同一个 `force`
- 这份记录是加法字段——不改变文档版本号，渲染两种情况下完全一致

## 和 PS 的差别

PS 的锁只在点它的那个面板里挡得住工具；动作和脚本直接穿过去，也没有地方记着一个图层是谁做的。这里的锁是一句话，编辑器和批量 op 都读它；「谁做了什么」的记录，是批量 op 在毁掉任何东西之前先读的东西。

## 验证

```
compo validate <dir>
```

被拒绝的一批让清单逐字节不变；来源标记（`madeBy`、`touchedBy`）可以直接在清单里读到。
