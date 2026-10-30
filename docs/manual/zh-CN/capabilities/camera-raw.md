---
id: camera-raw
kind: capability
status: done
family: tone-color
ui: 滤镜 › Camera Raw 调整…（对活动图层）
verify: compo probe <dir> --at 320,240
ps: 同 PS 的 Camera Raw 滤镜；差别：参数集是子集，没有 AI 降噪/超分。
---
# Camera Raw 调整

## 什么时候用

要一次拿到接近相机的影调：曝光、对比、高光/阴影、清晰度、去朦胧。

## 三步上手

1. 选中图像层
2. 滤镜 › Camera Raw 调整…
3. 调完确认，参数烘进像素（不是调整层）

## 参数怎么选

无独立参数——用工具选项栏或菜单里的值。

## 常见坑

- 它是破坏性的，先复制图层
- 去朦胧会明显改变黑场，别和曲线叠加过头

## 和 PS 的差别

同 PS 的 Camera Raw 滤镜；差别：参数集是子集，没有 AI 降噪/超分。

## 验证

```
compo probe <dir> --at 320,240
```
