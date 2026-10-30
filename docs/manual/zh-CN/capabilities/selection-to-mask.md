---
id: selection-to-mask
kind: capability
status: done
family: selection-mask
ops: setMask, clearMask
ui: 选择 › 选区 → 图层蒙版；或右键菜单同一项
verify: compo probe <dir> --subject --region 0,0,160,160
ps: 同 PS 的「添加图层蒙版」；差别：我们只有「显示选区」一种，没有「隐藏选区」。
---
# 选区 → 图层蒙版

## 什么时候用

要把一次性选区变成可反复修改的蒙版时。这是非破坏编辑的入口。

## 三步上手

1. 建好选区
2. 选择 › 选区 → 图层蒙版
3. 点蒙版缩略图，用黑白画笔继续修

## 参数怎么选

无独立参数——用工具选项栏或菜单里的值。

## 常见坑

- 没有选区时菜单是灰的
- 选区里的彩色信息会丢——蒙版只存灰度

## 和 PS 的差别

同 PS 的「添加图层蒙版」；差别：我们只有「显示选区」一种，没有「隐藏选区」。

## 验证

```
compo probe <dir> --subject --region 0,0,160,160
```
