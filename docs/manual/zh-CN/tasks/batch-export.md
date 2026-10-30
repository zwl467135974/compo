---
id: batch-export
kind: task
status: done
family: files
ui: 文件 › 导出… 选缩放 100/200/50/25%；或 `compo batch`
verify: compo render <dir> -o /tmp/manual-1x.png
ps: PS 用「导出为」或「图像处理器」；差别：我们的批量是脚本，不依赖 PS 进程。
---
# 多尺寸导出

## 什么时候用

一套素材要出多个尺寸：商店图、缩略图、2x 切图。

## 步骤

1. 先确认画布是最大尺寸
2. 导出 100%，再导 50%/25%
3. 批量时写 batch 脚本
4. 用 probe 检查关键点没被裁

## 常见失败

- 缩放是重采样，文字会先糊
- 小尺寸别用同一套描边宽度

## 和 PS 的差别

PS 用「导出为」或「图像处理器」；差别：我们的批量是脚本，不依赖 PS 进程。

## 验证

```
compo render <dir> -o /tmp/manual-1x.png
```
