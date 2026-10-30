---
id: sprite-sheet
kind: task
status: done
family: batch
tool: compo_apply
ui: `compo apply` 批量加层/对齐/导出；配合 probe 检查每个格子
verify: compo validate <dir>
ps: PS 没有精灵图概念；差别：我们用 ops 描述排布，可重复生成。
---
# 精灵图批处理

## 什么时候用

游戏素材：一页里几十个帧，要统一间距、统一底色、逐格验收。

## 步骤

1. 建目标尺寸工程
2. apply 批量导入帧并排列
3. probe 抽每格的中心色
4. 导出 PNG 并交付

## 常见失败

- 帧尺寸不一致会错位，先统一
- 格间距靠对齐/分布，不要手算坐标

## 和 PS 的差别

PS 没有精灵图概念；差别：我们用 ops 描述排布，可重复生成。

## 验证

```
compo validate <dir>
```
