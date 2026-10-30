---
id: perspective-fix
kind: task
status: done
family: filters
ui: 滤镜 › 自动 Upright 预填 → 几何校正微调 → 裁剪
verify: compo probe <dir> --at 320,240
ps: 同 PS 的透视裁切/Upright；差别：没有「自适应广角」的曲线约束。
---
# 建筑透视校正

## 什么时候用

仰拍的高楼要竖直，广角的畸变要拉直。

## 步骤

1. 自动 Upright 预填
2. 几何校正里微调透视
3. 裁剪掉露出的空白角
4. 需要时镜头校正修桶形

## 常见失败

- 校太猛会把楼拉宽
- 裁剪后分辨率下降，源图要够大

## 和 PS 的差别

同 PS 的透视裁切/Upright；差别：没有「自适应广角」的曲线约束。

## 验证

```
compo probe <dir> --at 320,240
```
