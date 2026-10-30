---
id: gif-delivery
kind: task
status: done
family: files
ui: 文件 › 导出… → GIF（动画）；只有带动画帧的工程才出现
verify: compo validate <dir>
ps: 同 PS 的「存储为 Web 所用格式」；差别：没有抖动/颜色表的手动控制。
---
# GIF 动画交付

## 什么时候用

聊天表情、加载动画、简单动图：一个工程多帧，导出成循环 GIF。

## 步骤

1. 导入 GIF 或给图层加动画帧
2. 检查每帧的时长
3. 文件 › 导出… 选 GIF
4. 在浏览器里确认循环与颜色

## 常见失败

- GIF 只有 256 色，渐变会出现色带
- 帧数太多文件会很大，抽帧

## 和 PS 的差别

同 PS 的「存储为 Web 所用格式」；差别：没有抖动/颜色表的手动控制。

## 验证

```
compo validate <dir>
```
