---
id: healing-brush
kind: capability
status: done
family: retouch
op: heal
ui: 工具栏「修复画笔」(J)，Alt+点击取样，再涂抹
verify: compo probe <dir> --region 300,220,40,40
ps: 同 PS 的修复画笔；差别：取样源不显示十字预览。
---
# 修复画笔

## 什么时候用

瑕疵周围有干净纹理可借时：修旧照片、修皮肤、去电线。

## 三步上手

1. Alt+点击取一块干净源
2. 在瑕疵上涂
3. 每笔重新取样，避免纹理重复

## 参数怎么选

无独立参数——用工具选项栏或菜单里的值。

## 常见坑

- 源和目标的明度差太大时会出现色块
- 硬边附近要小笔刷多次

## 和 PS 的差别

同 PS 的修复画笔；差别：取样源不显示十字预览。

## 验证

```
compo probe <dir> --region 300,220,40,40
```
