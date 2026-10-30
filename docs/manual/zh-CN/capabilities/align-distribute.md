---
id: align-distribute
kind: capability
status: done
family: layers-blend
ops: updateLayer
ui: 图层 › 对齐 — 左/水平居中/右/顶/垂直居中/底；分布 — 水平/垂直中心/等间距
verify: compo validate <dir>
ps: 同 PS 的对齐/分布；差别：没有「对齐到选区/画布」的切换。
---
# 对齐与分布

## 什么时候用

多个图层要排整齐时：按钮组、卡片阵列、图标注。

## 三步上手

1. 多选要对齐的图层
2. 选一个对齐边
3. 分布至少选三个对象，按中心或等间距

## 参数怎么选

无独立参数——用工具选项栏或菜单里的值。

## 常见坑

- 单选时对齐菜单是灰的
- 对齐用的是图层包围盒，不是像素内容

## 和 PS 的差别

同 PS 的对齐/分布；差别：没有「对齐到选区/画布」的切换。

## 验证

```
compo validate <dir>
```
