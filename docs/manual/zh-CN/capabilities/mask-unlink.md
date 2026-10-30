---
id: mask-unlink
kind: capability
status: done
family: selection-mask
op: setMask
ui: 图层面板蒙版缩略图旁的链图标，点击切换
verify: compo validate <dir>
ps: 同 PS 的蒙版链接；差别：解链状态在面板上一直可见，PS 只在悬停时显示。
---
# 解链与重新链接蒙版

## 什么时候用

要让蒙版停在原地、只移动图层内容时（做位移、做边框）。

## 三步上手

1. 点链图标解链
2. 用移动工具单独移动图层内容
3. 再点一次链图标恢复跟随

## 参数怎么选

无独立参数——用工具选项栏或菜单里的值。

## 常见坑

- 解链后容易忘记，后续变换会对不上
- 蒙版的独立位置存在 maskPlacement 里，换工程也保留

## 和 PS 的差别

同 PS 的蒙版链接；差别：解链状态在面板上一直可见，PS 只在悬停时显示。

## 验证

```
compo validate <dir>
```
