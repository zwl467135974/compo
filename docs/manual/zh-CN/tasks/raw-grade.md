---
id: raw-grade
kind: task
status: done
family: tone-color
ui: 打开 RAW → 曝光/曲线调整层 → 导出
verify: compo probe <dir> --at 320,240
ps: PS 走 Camera Raw 一次成型；我们用调整层堆，可回改但没有 RAW 的去马赛克参数。
---
# RAW 冲图并调色

## 什么时候用

相机原片的第一次定调：先修曝光和白平衡，再谈风格。

## 步骤

1. 导入 RAW，先看直方图
2. 曝光调整层修整体
3. 曲线定黑白场
4. 色彩平衡做冷暖
5. 导出 16-bit 或 JPEG

## 常见失败

- 先加饱和度再修曝光会把高光烧死
- 调整层顺序错了要重排，不是重调

## 和 PS 的差别

PS 走 Camera Raw 一次成型；我们用调整层堆，可回改但没有 RAW 的去马赛克参数。

## 验证

```
compo probe <dir> --at 320,240
```
