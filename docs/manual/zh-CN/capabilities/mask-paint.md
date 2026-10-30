---
id: mask-paint
kind: capability
status: done
family: selection-mask
ops: setMask, setMaskSource
ui: 图层面板「在蒙版上绘画」切换按钮，选中蒙版缩略图后画笔生效
verify: compo probe <dir> --at 64,96 --at 128,96
scenario: mask-region
expect: point[0].r>200;point[0].g<40;point[1].r<30
ps: 同 PS 的蒙版绘画；差别：切换是面板上一个显式按钮，不靠点缩略图隐式切换。
---
# 在蒙版上绘画

## 什么时候用

蒙版边缘不干净、要补回或去掉一块时。比重新抠一遍快得多。

## 三步上手

1. 点蒙版缩略图，进入蒙版绘画
2. 白色画笔补回、黑色画笔去掉
3. 硬度 0 的画笔做过渡，硬度 100 做硬边

## 参数怎么选

无独立参数——用工具选项栏或菜单里的值。

## 常见坑

- 画错方向最常见的原因：还在像素绘画模式
- 蒙版上不能用彩色——只有明度有意义

## 和 PS 的差别

同 PS 的蒙版绘画；差别：切换是面板上一个显式按钮，不靠点缩略图隐式切换。

## 验证

```
compo probe <dir> --at 64,96 --at 128,96
```
