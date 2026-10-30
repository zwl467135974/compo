---
id: exposure
kind: capability
status: done
family: tone-color
op: updateLayer
ui: 图层面板「＋调」→ 曝光
verify: compo probe <dir> --at 320,240
ps: 同 PS 的曝光；差别：偏移和伽马在同一面板里，PS 也是。
---
# 曝光

## 什么时候用

整张过曝/欠曝的补救，按档位调整，比曲线直观。

## 三步上手

1. 建曝光调整层
2. 拖曝光（档），-10..10
3. 需要时再用偏移/伽马修黑场

## 参数怎么选

无独立参数——用工具选项栏或菜单里的值。

## 常见坑

- 曝光是线性乘法，高光会先溢出
- 配合蒙版只修人物，不修背景

## 和 PS 的差别

同 PS 的曝光；差别：偏移和伽马在同一面板里，PS 也是。

## 验证

```
compo probe <dir> --at 320,240
```
