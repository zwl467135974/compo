---
id: batch-resize
kind: task
status: done
family: batch
tool: compo_apply
ui: `compo batch script.json`：new → apply（importImage/文字）→ render
verify: compo validate <dir>
ps: PS 的「图像处理器 + 动作」；差别：脚本是 JSON，可进版本控制。
---
# 批量改尺寸与加水印

## 什么时候用

几十张图统一尺寸、统一角标，一条命令跑完。

## 步骤

1. 写 script.json，每张图一组步骤
2. `compo batch script.json`
3. 抽查三张的 probe 结果
4. 失败的那张单独重跑

## 常见失败

- 内存随并发上升，分批跑
- 源图尺寸不一，缩放比例要按每张算

## 和 PS 的差别

PS 的「图像处理器 + 动作」；差别：脚本是 JSON，可进版本控制。

## 验证

```
compo validate <dir>
```
