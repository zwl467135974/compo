---
id: select-all
kind: capability
status: done
family: basics
ui: 选择 › 全选 (Ctrl+A) / 反选 (Ctrl+Shift+I)
verify: compo validate <dir>
ps: 同 PS 的全选/反选；差别：没有「重新选择」（恢复上一次选区）入口。
---
# 全选与反选

## 什么时候用

一键选中整张画布（做全图调整、描边边框），或把当前选区反转（保留背景删主体）。

## 三步上手

1. Ctrl+A 全选（等同于整图选区）
2. 在已有选区上 Ctrl+Shift+I 反选
3. 反选后再做调整/删除

## 参数怎么选

无独立参数——用工具选项栏或菜单里的值。

## 常见坑

- 全选是「无视图层」的整图画布选区
- 反选要求先有选区，空选状态下反选会选中全部

## 和 PS 的差别

同 PS 的全选/反选；差别：没有「重新选择」（恢复上一次选区）入口。

## 验证

```
compo validate <dir>
```
